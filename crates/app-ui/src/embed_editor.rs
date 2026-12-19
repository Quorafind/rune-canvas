//! 嵌入编辑器只持有草稿，预览交给后台。应用成功后才改动文档和撤销栈。
use exchange::Embed;
use pdf_engine::Viewport;
use rune::{
    Color, Cursor, Drag, El, Key, KeyEvent, Phase, ScrollSpec, TextEdit, TextStyle, Tx, col, el,
    icon, row, text, text_input,
};

use crate::{
    icons,
    paint::{accent, ink, muted, outline, paper},
    state::State,
};

pub const PREVIEW: &str = "rune-preview-editor";
type Bounds = [f64; 4];
const READING_PAGE: &str = "正在读取 PDF 页面…";
const TYPESETTING: &str = "正在生成预览…";

pub struct Editor {
    pub anchor: Option<animation::Point>,
    index: Option<usize>,
    draft: Draft,
    error: Option<String>,
}

enum Draft {
    Code { latex: bool, source: Box<TextEdit> },
    Pdf(Box<Pdf>),
}

struct Pdf {
    file: String,
    number: TextEdit,
    // 输入过程中可能暂时没有有效数字，继续显示最后一次请求的页面。
    page: u32,
    fields: [TextEdit; 4],
    // 仅在拖动时存在，相对于整页可见矩形，左上为 (0, 0)。
    selection: Option<Bounds>,
}

impl Pdf {
    fn set_crop(&mut self, rect: Option<Bounds>) {
        self.fields = std::array::from_fn(|i| {
            TextEdit::new(rect.map_or_else(String::new, |r| r[i].to_string()))
        });
        self.selection = None;
    }

    fn set_page(&mut self, page: u32) {
        if self.page != page {
            self.page = page;
            self.set_crop(None);
        }
    }

    fn parse_page(&self, total: Option<u32>) -> Result<u32, String> {
        let n = self
            .number
            .text
            .trim()
            .parse::<u32>()
            .ok()
            .filter(|&n| n > 0)
            .ok_or_else(|| "页码应为从 1 开始的整数".to_owned())?;
        if let Some(total) = total
            && n > total
        {
            return Err(format!("页码超出范围，请输入 1 至 {total}"));
        }
        Ok(n)
    }

    fn crop(&self, viewport: Viewport) -> Result<Option<Bounds>, String> {
        if self.fields.iter().all(|f| f.text.trim().is_empty()) {
            return Ok(None);
        }
        let mut rect = viewport.bounds;
        for (field, edge) in self.fields.iter().zip(&mut rect) {
            let value = field.text.trim();
            if !value.is_empty() {
                *edge = value
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .ok_or_else(|| "请输入有效的裁切坐标".to_owned())?;
            }
        }
        let [l, b, r, t] = rect;
        let [x0, y0, x1, y1] = viewport.bounds;
        if l >= r || b >= t {
            return Err("左边界须小于右边界，下边界须小于上边界".into());
        }
        if l < x0 || b < y0 || r > x1 || t > y1 {
            return Err("裁切坐标超出原页范围".into());
        }
        Ok(Some(rect))
    }
}

impl Editor {
    fn new(index: Option<usize>, spec: Embed) -> Self {
        let code = |latex, value: String| {
            let mut source = Box::new(TextEdit::new(value));
            if index.is_none() {
                source.set_selection(0, source.text.len());
            }
            Draft::Code { latex, source }
        };
        let draft = match spec {
            Embed::Latex { source } => code(true, source),
            Embed::Mermaid { source } => code(false, source),
            Embed::Pdf { file, page, rect } => {
                let mut pdf = Box::new(Pdf {
                    file,
                    number: TextEdit::new(page.to_string()),
                    page,
                    fields: Default::default(),
                    selection: None,
                });
                pdf.set_crop(rect);
                Draft::Pdf(pdf)
            }
        };
        Self {
            anchor: None,
            index,
            draft,
            error: None,
        }
    }

    fn pdf_mut(&mut self) -> Option<&mut Pdf> {
        match &mut self.draft {
            Draft::Pdf(pdf) => Some(pdf),
            _ => None,
        }
    }

    fn spec(&self) -> Embed {
        match &self.draft {
            Draft::Pdf(pdf) => Embed::Pdf {
                file: pdf.file.clone(),
                page: pdf.page,
                rect: None,
            },
            Draft::Code {
                latex: true,
                source,
            } => Embed::Latex {
                source: source.text.clone(),
            },
            Draft::Code {
                latex: false,
                source,
            } => Embed::Mermaid {
                source: source.text.clone(),
            },
        }
    }
}

pub fn open(s: &mut State, index: Option<usize>, spec: Embed, tx: &mut Tx) {
    s.cancel_drag();
    s.finish_edit();
    s.input.last_click = None;
    s.input.space = false;
    s.menu_open = false;
    s.palette_open = false;
    s.help = false;
    s.message = None;
    let key = if matches!(spec, Embed::Pdf { .. }) {
        "embed-page"
    } else {
        "embed-source"
    };
    s.embed_editor = Some(Editor::new(index, spec));
    tx.focus_when_shown(key, false);
}

/// 原页始终按整页请求。改变裁切无需反复栅格化 PDF。
pub fn preview(s: &State) -> Option<Embed> {
    let value = s.embed_editor.as_ref()?.spec();
    // 逐字输入时也保留相同的排版槽，包括临时清空或语法尚未闭合的状态。
    // 页面则必须先校验文件引用，防止构造错误的附件请求。
    if matches!(value, Embed::Pdf { .. }) {
        value.validate().ok()?;
    }
    Some(value)
}

fn close(s: &mut State, tx: &mut Tx) {
    s.embed_editor = None;
    tx.blur();
}

fn total_pages(s: &State) -> Option<u32> {
    s.pages.info(PREVIEW).map(|(count, _)| count)
}

fn viewport(s: &State, pdf: &Pdf) -> Option<Viewport> {
    if s.pages.current_page(PREVIEW) != Some(pdf.page) || s.pages.error(PREVIEW).is_some() {
        return None;
    }
    s.pages.viewport(PREVIEW)
}

fn draft_value(s: &State, editor: &Editor) -> Result<Embed, String> {
    let mut value = editor.spec();
    value.validate()?;
    if let (Draft::Pdf(pdf), Embed::Pdf { rect, .. }) = (&editor.draft, &mut value) {
        pdf.parse_page(total_pages(s))?;
        if !s.links.contains_key(&pdf.file) {
            return Err("未找到本地 PDF 附件".into());
        }
        if let Some(error) = s.pages.error(PREVIEW) {
            return Err(error.to_owned());
        }
        let page = viewport(s, pdf).ok_or_else(|| READING_PAGE.to_owned())?;
        *rect = pdf.crop(page)?;
    } else if let Some(error) = s.diagrams.error(PREVIEW) {
        return Err(error.to_owned());
    } else if !s.diagrams.ready_for(PREVIEW, &value) {
        // 页面中可能仍显示上一版成功的图，不让尚未验证的源码覆盖现有节点。
        return Err(TYPESETTING.to_owned());
    }
    Ok(value)
}

fn apply(s: &mut State, tx: &mut Tx) {
    let Some(editor) = s.embed_editor.as_ref() else {
        return;
    };
    // 校验失败原因实时显示在下方，加载完成后自动解除。
    let Ok(spec) = draft_value(s, editor) else {
        return;
    };
    match s.apply_embed(editor.index, spec, editor.anchor) {
        Ok(()) => {
            s.message = None;
            close(s, tx);
        }
        Err(error) => {
            if let Some(editor) = s.embed_editor.as_mut() {
                editor.error = Some(error);
            }
        }
    }
}

fn turn_page(s: &mut State, next: bool) {
    let total = total_pages(s).unwrap_or(u32::MAX);
    let Some(editor) = s.embed_editor.as_mut() else {
        return;
    };
    editor.error = None;
    let Some(pdf) = editor.pdf_mut() else {
        return;
    };
    let page = if next {
        pdf.page.saturating_add(1)
    } else {
        pdf.page.saturating_sub(1)
    };
    let page = page.clamp(1, total.max(1));
    pdf.set_page(page);
    pdf.number = TextEdit::new(page.to_string());
}

fn changed(s: &mut State, _: &mut Tx) {
    let count = total_pages(s);
    if let Some(editor) = s.embed_editor.as_mut() {
        editor.error = None;
        if let Some(pdf) = editor.pdf_mut()
            && let Ok(n) = pdf.parse_page(count)
        {
            pdf.set_page(n);
        }
    }
}

fn keyboard(s: &mut State, e: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(editor) = s.embed_editor.as_ref() else {
        return false;
    };
    match e.key {
        Key::Enter if e.mods.cmd => apply(s, tx),
        Key::PageUp | Key::PageDown if matches!(editor.draft, Draft::Pdf(_)) => {
            turn_page(s, e.key == Key::PageDown);
        }
        _ => return false,
    }
    true
}

fn button(
    key: &'static str,
    title: &'static str,
    primary: bool,
    press: fn(&mut State, &mut Tx),
) -> El {
    el().key(key)
        .role("button")
        .label(title)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .h(34.)
        .px(15.)
        .center()
        .radius(9.)
        .press_scale(0.96)
        .fill(if primary { accent() } else { paper() })
        .hover(if primary {
            Color::srgb(0x185950)
        } else {
            Color::srgb(0xe8eeeb)
        })
        .on_press(press)
        .child(
            text(title)
                .font(TextStyle::new(13., 550.))
                .color(if primary { Color::WHITE } else { ink() }),
        )
}

fn caption(label: &'static str) -> El {
    text(label).font(TextStyle::new(12.5, 550.)).color(muted())
}

fn code_body(s: &State, latex: bool, edit: &TextEdit, w: f32, h: f32) -> El {
    let left = ((w - 16.) * 0.47).round();
    let right = w - left - 16.;
    let area = h - 28.;
    let placeholder = if latex {
        r"\frac{a}{b}"
    } else {
        "flowchart LR\n  A --> B"
    };
    let input = text_input(edit, TextStyle::new(14., 400.).mono().lh(22.))
        .key("embed-source")
        .label("编辑源码")
        .w_full()
        .min_h(area - 28.)
        .shrink_by(0.)
        .wrap()
        .color(ink())
        .placeholder(placeholder, muted())
        .caret(accent(), accent().alpha(0.16))
        .return_inserts_newline(true)
        .on_edit_opt(|s: &mut State| match &mut s.embed_editor.as_mut()?.draft {
            Draft::Code { source, .. } => Some(source.as_mut()),
            _ => None,
        })
        .on_input_change(changed)
        .on_submit(apply);
    let field = col()
        .key("embed-scroll")
        .size(left, area)
        .padding(12.)
        .radius(11.)
        .fill(paper())
        .border(1., if edit.focused { accent() } else { outline() })
        .scroll(ScrollSpec::default())
        .child(input);
    let preview = el()
        .key("embed-render")
        .size(right, area)
        .center()
        .radius(11.)
        .border(1., outline())
        .clip_rounded(11.)
        .child(s.diagrams.view(PREVIEW, right - 24., area - 24.));
    let section = |width, title, body| {
        col()
            .size(width, h)
            .gap(8.)
            .child(caption(title).h(20.))
            .child(body)
    };
    row()
        .size(w, h)
        .gap(16.)
        .child(section(
            left,
            if latex {
                "公式源码"
            } else {
                "图表源码"
            },
            field,
        ))
        .child(section(right, "实时预览", preview))
}

fn fit_page(w: f32, h: f32, [pw, ph]: [f64; 2]) -> [f32; 4] {
    let scale = (f64::from(w) / pw).min(f64::from(h) / ph);
    let (width, height) = ((pw * scale) as f32, (ph * scale) as f32);
    [(w - width) * 0.5, (h - height) * 0.5, width, height]
}

// 只有纸张本身捕获拖动。Rune 给出的局部坐标已扣除面板的边距和页面留白。
fn selection(start: [f32; 2], end: [f32; 2], size: [f32; 2]) -> Option<Bounds> {
    let [w, h] = size;
    if w <= 0. || h <= 0. {
        return None;
    }
    let constrain = |[x, y]: [f32; 2]| [x.clamp(0., w), y.clamp(0., h)];
    let [x0, y0] = constrain(start);
    let [x1, y1] = constrain(end);
    if (x1 - x0).abs() < 2. || (y1 - y0).abs() < 2. {
        return None;
    }
    Some(
        [
            x0.min(x1) / w,
            y0.min(y1) / h,
            x0.max(x1) / w,
            y0.max(y1) / h,
        ]
        .map(f64::from),
    )
}

fn drag_crop(s: &mut State, d: &mut Drag, tx: &mut Tx) {
    let Some(viewport) = s.pages.viewport(PREVIEW) else {
        return;
    };
    let Some(editor) = s.embed_editor.as_mut() else {
        return;
    };
    editor.error = None;
    let Some(pdf) = editor.pdf_mut() else {
        return;
    };
    if d.cancelled() || s.pages.current_page(PREVIEW) != Some(pdf.page) {
        pdf.selection = None;
        return;
    }
    if d.phase == Phase::Down {
        tx.blur();
        // 从已有角点按下时，以对角为固定点调整边界。其他位置开始全新框选。
        let mut anchor = [d.x, d.y];
        if let Ok(Some(crop)) = pdf.crop(viewport)
            && let Some([l, t, r, b]) = viewport.normalized(None, crop)
        {
            let [l, t, r, b] = [
                l as f32 * d.w,
                t as f32 * d.h,
                r as f32 * d.w,
                b as f32 * d.h,
            ];
            for (x, y) in [(l, t), (r, t), (r, b), (l, b)] {
                if (x - d.x).hypot(y - d.y) <= 8. {
                    anchor = [l + r - x, t + b - y];
                    break;
                }
            }
        }
        d.set_data_xy(anchor);
    }
    let rect = selection(d.data_xy(), [d.x, d.y], [d.w, d.h]);
    if d.phase != Phase::Up {
        pdf.selection = rect;
        return;
    }
    pdf.selection = None;
    if d.dx.hypot(d.dy) < 2. {
        return;
    }
    if let Some(mut raw) = rect.and_then(|r| viewport.selection(None, r)) {
        // 仅对新拖出的坐标取两位小数，避免改动导入或手填的高精度边界。
        for (i, n) in raw.iter_mut().enumerate() {
            *n = ((*n * 100.).round() / 100.)
                .clamp(viewport.bounds[i % 2], viewport.bounds[i % 2 + 2]);
        }
        if raw[0] < raw[2] && raw[1] < raw[3] {
            pdf.set_crop(Some(raw));
        }
    }
}

fn page_view(s: &State, pdf: &Pdf, w: f32, h: f32) -> El {
    let frame = el()
        .size(w, h)
        .fill(Color::srgb(0xeaf0ee))
        .radius(12.)
        .border(1., outline())
        .clip_rounded(12.);
    let Some(page) = viewport(s, pdf) else {
        return frame
            .center()
            .child(s.pages.view(PREVIEW, w - 24., h - 24.));
    };
    let Some(points) = page.display_points(None) else {
        return frame;
    };
    let [x, y, pw, ph] = fit_page(w - 24., h - 24., points);
    let mut page_view = s
        .pages
        .view(PREVIEW, pw, ph)
        .absolute(x + 12., y + 12.)
        .key("embed-crop")
        .label("在原页上拖动裁切")
        .shadow(1., 6., ink().alpha(0.14))
        .cursor(Cursor::Crosshair)
        .on_drag(drag_crop);
    let active = pdf
        .selection
        .or_else(|| page.normalized(None, pdf.crop(page).ok()??));
    if let Some([left, top, right, bottom]) = active {
        let (l, t, r, b) = (
            left as f32 * pw,
            top as f32 * ph,
            right as f32 * pw,
            bottom as f32 * ph,
        );
        for (x, y, w, h) in [
            (0., 0., pw, t),
            (0., t, l, b - t),
            (r, t, pw - r, b - t),
            (0., b, pw, ph - b),
        ] {
            if w > 0. && h > 0. {
                page_view = page_view.child(el().absolute(x, y).size(w, h).fill(ink().alpha(0.36)));
            }
        }
        page_view = page_view.child(
            el().absolute(l, t)
                .size(r - l, b - t)
                .border(1.8, accent())
                .fill(accent().alpha(0.04)),
        );
        for (x, y) in [(l, t), (r, t), (r, b), (l, b)] {
            page_view = page_view.child(
                el().absolute(x - 3.5, y - 3.5)
                    .size(7., 7.)
                    .fill(Color::WHITE)
                    .border(1.5, accent())
                    .radius(2.),
            );
        }
    }
    frame.child(page_view)
}

const FIELDS: [(&str, &str); 4] = [
    ("embed-left", "左"),
    ("embed-bottom", "下"),
    ("embed-right", "右"),
    ("embed-top", "上"),
];

fn number(pdf: &Pdf, index: Option<usize>, placeholder: String) -> El {
    let (key, label, draft) = match index {
        None => ("embed-page", "PDF 页码", &pdf.number),
        Some(i) => (FIELDS[i].0, FIELDS[i].1, &pdf.fields[i]),
    };
    text_input(draft, TextStyle::new(13., 500.).mono().lh(22.))
        .key(key)
        .label(label)
        .single_line()
        .h(32.)
        .grow(1.)
        .min_w(0.)
        .px(8.)
        .py(5.)
        .color(ink())
        .caret_color(accent())
        .radius(8.)
        .fill(Color::WHITE)
        .placeholder(placeholder, muted())
        .border(1., if draft.focused { accent() } else { outline() })
        .on_edit_opt(move |s: &mut State| {
            let pdf = s.embed_editor.as_mut()?.pdf_mut()?;
            match index {
                None => Some(&mut pdf.number),
                Some(i) => pdf.fields.get_mut(i),
            }
        })
        .on_input_change(changed)
        .on_submit(|_: &mut State, tx| tx.blur())
}

fn turn_button(next: bool, enabled: bool) -> El {
    let key = if next { "embed-next" } else { "embed-prev" };
    let name = if next { "下一页" } else { "上一页" };
    let arrow = icon(&icons::RIGHT, 16.).color(if enabled { ink() } else { outline() });
    let base = el()
        .key(key)
        .label(name)
        .role("button")
        .help(name)
        .focusable(true)
        .size(32., 32.)
        .radius(8.)
        .center()
        .fill(paper())
        .child(if next {
            arrow
        } else {
            arrow.rotate(std::f32::consts::PI)
        });
    if enabled {
        base.cursor(Cursor::Pointer)
            .hover(Color::srgb(0xe4eeea))
            .on_press(move |s: &mut State| turn_page(s, next))
    } else {
        base.disabled(true)
    }
}

fn pdf_body(s: &State, pdf: &Pdf, w: f32, h: f32) -> El {
    const SIDE: f32 = 214.;
    let total = total_pages(s);
    let count = total.map_or_else(|| "…".to_owned(), |n| n.to_string());
    let pager = row()
        .w_full()
        .gap(7.)
        .items_center()
        .child(turn_button(false, pdf.page > 1))
        .child(number(pdf, None, String::new()))
        .child(
            text(format!("/ {count}"))
                .font(TextStyle::new(13., 450.))
                .color(muted()),
        )
        .child(turn_button(true, total.is_some_and(|n| pdf.page < n)));
    let coords = viewport(s, pdf).map(|v| v.bounds);
    let field = |index: usize| {
        let hint = coords.map_or_else(|| "—".to_owned(), |r| r[index].to_string());
        row()
            .w((SIDE - 10.) / 2.)
            .gap(6.)
            .items_center()
            .child(caption(FIELDS[index].1))
            .child(number(pdf, Some(index), hint))
    };
    let reset = button("embed-reset", "恢复整页", false, |s, tx| {
        if let Some(editor) = s.embed_editor.as_mut() {
            editor.error = None;
            if let Some(pdf) = editor.pdf_mut() {
                pdf.set_crop(None);
            }
        }
        tx.blur();
    });
    let controls = col()
        .size(SIDE, h)
        .gap(10.)
        .child(caption("页码"))
        .child(pager)
        .child(el().h(1.).w_full().fill(outline()))
        .child(caption("裁切边界  ·  PDF 点"))
        .child(row().gap(10.).child(field(0)).child(field(2)))
        .child(row().gap(10.).child(field(1)).child(field(3)))
        .child(
            text("以 PDF 原始左下角为坐标原点，留空的边界沿用原页。")
                .font(TextStyle::new(12., 400.).lh(18.))
                .color(muted())
                .w_full()
                .wrap(),
        )
        .child(reset);
    row()
        .size(w, h)
        .gap(18.)
        .child(page_view(s, pdf, w - SIDE - 18., h))
        .child(controls)
}

pub fn view(s: &State, w: f32, h: f32) -> Option<El> {
    let editor = s.embed_editor.as_ref()?;
    let width = (w - 44.).min(1024.);
    let height = (h - 40.).min(640.);
    let (cw, ch) = (width - 40., height - 148.);
    let (title, subtitle, body) = match &editor.draft {
        Draft::Code { latex, source } => {
            let (kind, hint) = if *latex {
                ("LaTeX 公式", "直接输入公式，无需 $$ 分隔符")
            } else {
                ("Mermaid 图表", "输入 Mermaid 源码，无需代码围栏")
            };
            (kind, hint, code_body(s, *latex, source, cw, ch))
        }
        Draft::Pdf(pdf) => ("PDF 页面", pdf.file.as_str(), pdf_body(s, pdf, cw, ch)),
    };
    let close_button = el()
        .key("embed-close")
        .label("关闭编辑器")
        .help("关闭编辑器  Esc")
        .role("button")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .size(32., 32.)
        .center()
        .radius(9.)
        .hover(paper())
        .on_press(close)
        .child(icon(&icons::CLOSE, 18.).color(muted()));
    let header = row()
        .w_full()
        .h(38.)
        .gap(14.)
        .items_center()
        .child(text(title).font(TextStyle::new(18., 620.)).color(ink()))
        .child(
            text(subtitle.to_owned())
                .font(TextStyle::new(12.5, 450.))
                .color(muted())
                .truncate_middle()
                .grow(1.),
        )
        .child(close_button);
    let validation = draft_value(s, editor).err();
    let mut confirm = button(
        "embed-apply",
        if editor.index.is_some() {
            "应用更改"
        } else {
            "插入画布"
        },
        true,
        apply,
    );
    if validation.is_some() {
        let dim = Color::srgb(0x728986);
        confirm = confirm
            .disabled(true)
            .cursor(Cursor::NotAllowed)
            .fill(dim)
            .hover(dim);
    }
    let problem = editor.error.clone().or(validation);
    let hint = if matches!(editor.draft, Draft::Pdf(_)) {
        "拖动框选，拖动角点调整范围  ·  PageUp / PageDown 翻页"
    } else if cfg!(target_os = "macos") {
        "Enter 换行  ·  ⌘ Enter 应用"
    } else {
        "Enter 换行  ·  Ctrl+Enter 应用"
    };
    let tone = match problem.as_deref() {
        Some(READING_PAGE | TYPESETTING) => accent(),
        Some(_) => Color::srgb(0xab4735),
        None => muted(),
    };
    let status = problem.unwrap_or_else(|| hint.to_owned());
    let footer = row()
        .items_center()
        .w_full()
        .h(38.)
        .gap(10.)
        .child(
            text(status.clone())
                .help(status)
                .font(TextStyle::new(12.5, 450.))
                .color(tone)
                .truncate()
                .grow(1.),
        )
        .child(button("embed-cancel", "取消", false, close))
        .child(confirm);
    let panel = col()
        .key("embed-editor")
        .role("dialog")
        .label(title)
        .modal_tx(false, close)
        .on_escape(close)
        .on_key_preview(keyboard)
        .size(width, height)
        .padding(20.)
        .gap(16.)
        .radius(18.)
        .fill(Color::WHITE)
        .border(1., outline())
        .shadow(12., 44., ink().alpha(0.18))
        .child(header)
        .child(body)
        .child(footer);
    Some(
        el().absolute(0., 0.)
            .size(w, h)
            .center()
            .fill(ink().alpha(0.22))
            .child(panel),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(rect: Option<Bounds>) -> Editor {
        Editor::new(
            Some(5),
            Embed::Pdf {
                file: "资料/图册.pdf".into(),
                page: 3,
                rect,
            },
        )
    }

    #[test]
    fn source_keeps_multiline_text_and_mode() {
        for spec in [
            Embed::Latex {
                source: "\\begin{aligned}\nx &= 2y\n\\end{aligned}".into(),
            },
            Embed::Mermaid {
                source: "flowchart LR\nA[春] --> B[夏]".into(),
            },
        ] {
            let editor = Editor::new(None, spec.clone());
            assert_eq!(editor.spec(), spec);
            let Draft::Code { source, .. } = editor.draft else {
                panic!("缺少源码输入框")
            };
            assert_eq!(source.anchor, 0);
            assert_eq!(source.focus, source.text.len());
        }
    }

    #[test]
    fn pdf_requests_full_page_and_preserves_unedited_precision() {
        let rect = Some([0.123456789, 100.000007, 432., 512.601]);
        let mut editor = page(rect);
        assert!(matches!(
            editor.spec(),
            Embed::Pdf {
                page: 3,
                rect: None,
                ..
            }
        ));
        let pdf = editor.pdf_mut().unwrap();
        let viewport = Viewport::new([600., 800.]);
        assert_eq!(pdf.crop(viewport).unwrap(), rect);
        pdf.set_page(3);
        assert_eq!(pdf.crop(viewport).unwrap(), rect);
        pdf.set_page(4);
        assert_eq!(pdf.crop(viewport).unwrap(), None);
    }

    #[test]
    fn numeric_inputs_validate_and_default_to_native_boundaries() {
        let mut editor = page(None);
        let pdf = editor.pdf_mut().unwrap();
        let viewport = Viewport {
            bounds: [-20., 10., 480., 620.],
            rotation: 90,
        };
        for bad in ["", "0", "2.5", "6"] {
            pdf.number = TextEdit::new(bad);
            assert!(pdf.parse_page(Some(5)).is_err());
        }
        pdf.number = TextEdit::new(" 4 ");
        assert_eq!(pdf.parse_page(Some(5)), Ok(4));
        for bad in ["NaN", "-inf", "xyz", "481", "-21", "480"] {
            pdf.fields[0] = TextEdit::new(bad);
            assert!(pdf.crop(viewport).is_err());
        }
        pdf.fields[0] = TextEdit::new("0");
        assert_eq!(pdf.crop(viewport).unwrap(), Some([0., 10., 480., 620.]));
        pdf.set_crop(None);
        assert_eq!(pdf.crop(viewport).unwrap(), None);
    }

    #[test]
    fn reverse_drag_uses_fitted_paper_and_ignores_margins() {
        let [x, y, w, h] = fit_page(600., 300., [400., 600.]);
        assert_eq!([x, y, w, h], [200., 0., 200., 300.]);
        assert!(selection([6., 6.], [6., 100.], [w, h]).is_none());
        let area = selection([150., 225.], [-12., 75.], [w, h]).unwrap();
        assert_eq!(area, [0., 0.25, 0.75, 0.75]);
        let page = Viewport::new([400., 600.]);
        assert_eq!(page.selection(None, area), Some([0., 150., 300., 450.]));
        for rotation in [0, 90, 180, 270] {
            let page = Viewport {
                bounds: [100., 200., 600., 900.],
                rotation,
            };
            let raw = page.selection(None, area).unwrap();
            assert_eq!(page.normalized(None, raw), Some(area));
        }
    }
}
