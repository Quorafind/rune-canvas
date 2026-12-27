//! 在视口逻辑点中定位选区工具栏。只依赖选中对象和当前投影，不保存上次的屏幕位置。
use super::{Layout, State};
use animation::{Point, Rect, Side};

const GUTTER: f64 = 10.;
const HANDLE_GAP: f64 = 17.;

fn union(a: Rect, b: Rect) -> Rect {
    let left = a.x.min(b.x);
    let top = a.y.min(b.y);
    Rect::new(
        left,
        top,
        (a.x + a.width).max(b.x + b.width) - left,
        (a.y + a.height).max(b.y + b.height) - top,
    )
}

fn project(s: &State, rect: Rect) -> Rect {
    let p = s.camera.world_to_screen(Point::new(rect.x, rect.y));
    let z = s.camera.zoom();
    Rect::new(p.x, p.y, rect.width * z, rect.height * z)
}

// 导入的折线可含不等长分段，需按弧长而非顶点序号取中点。
fn route_center(route: &[Point]) -> Option<Point> {
    let mut remaining = 0.5 * route.windows(2).map(|p| p[0].distance(p[1])).sum::<f64>();
    for pair in route.windows(2) {
        let len = pair[0].distance(pair[1]);
        if len > 0. && remaining <= len {
            return Some(pair[0] + (pair[1] - pair[0]) * (remaining / len));
        }
        remaining -= len;
    }
    route.last().copied()
}

struct Target {
    bounds: Rect,
    ports: [Option<Rect>; 2],
}

impl Target {
    // 短斜边的端口可能就在标签上方或下方。保持中点对齐，只沿候选方向推开
    // 确实发生碰撞的端口。最多经过两个端口，顺序与连线起止方向无关。
    fn clear_ports(&self, mut bar: Rect, side: Side) -> Rect {
        for _ in 0..self.ports.len() {
            let Some(port) = self.ports.iter().flatten().find(|p| bar.intersects(**p)) else {
                break;
            };
            match side {
                Side::Top => bar.y = port.y - bar.height - 1.,
                Side::Bottom => bar.y = port.y + port.height + 1.,
                Side::Left => bar.x = port.x - bar.width - 1.,
                Side::Right => bar.x = port.x + port.width + 1.,
            }
        }
        bar
    }
}

fn target(s: &State, viewport: Rect, ink: Option<Rect>) -> Option<Target> {
    if let Some(i) = s.scene.selected_edge() {
        let edge = s.scene.canvas.edges().get(i)?;
        let curve = s.scene.edge(i)?;
        let mid = s
            .scene
            .native_route(edge, curve)
            .and_then(|route| route_center(&route))
            .unwrap_or_else(|| curve.sample(0.5));
        let center = s.camera.world_to_screen(mid);
        if !viewport.contains(center) {
            return None;
        }
        let dy = if edge.label.is_some() {
            11. * s.camera.zoom()
        } else {
            0.
        };
        let ports = [curve.start, curve.end].map(|p| {
            let p = s.camera.world_to_screen(p);
            let radius = HANDLE_GAP - 1.;
            Some(Rect::new(
                p.x - radius,
                p.y - radius,
                2. * radius,
                2. * radius,
            ))
        });
        return Some(Target {
            bounds: Rect::new(center.x, center.y - dy, 0., 2. * dy),
            ports,
        });
    }
    s.scene
        .selected_indices()
        .filter(|&i| !s.scene.hidden(i))
        .filter_map(|i| {
            let visual = project(s, s.scene.visual_bounds(i));
            // 旋转图形的可见包围框与节点手柄位置不同，工具栏需要同时让开两者。
            visual
                .intersects(viewport)
                .then(|| union(visual, s.screen_rect(i)))
        })
        .chain(ink.filter(|r| r.intersects(viewport)))
        .reduce(union)
        .map(|bounds| Target {
            bounds,
            ports: [None; 2],
        })
}

// 当选区大到占满视口时，内侧候选仍要给连线端口、缩放手柄留出点击区域。
fn on_handles(s: &State, bar: Rect, ink: Option<Rect>) -> bool {
    let margin = Rect::new(
        bar.x - HANDLE_GAP,
        bar.y - HANDLE_GAP,
        bar.width + 2. * HANDLE_GAP,
        bar.height + 2. * HANDLE_GAP,
    );
    let corner = |r: Rect| margin.contains(Point::new(r.x + r.width, r.y + r.height));
    ink.is_some_and(corner)
        || s.scene.selected_indices().any(|i| {
            let r = s.screen_rect(i);
            corner(r)
                || Side::ALL
                    .iter()
                    .any(|&side| margin.contains(r.anchor(side)))
        })
}

pub(super) fn position(s: &State, w: f32, h: f32, ui: Layout, count: usize) -> Option<(f32, f32)> {
    let viewport = Rect::new(0., 0., w.into(), h.into());
    let ink = crate::drawing::selection_screen(s);
    let target = target(s, viewport, ink)?;
    let bounds = target.bounds;
    let width = f64::from(ui.width(count, 0));
    let height = f64::from(ui.height());
    let right = viewport.width - GUTTER - width;
    let bottom = viewport.height - f64::from(ui.margin) - height * 2. - GUTTER;
    if right < GUTTER || bottom < GUTTER {
        return None;
    }
    let center = Point::new(
        0.5 * (bounds.x.max(0.) + (bounds.x + bounds.width).min(viewport.width)),
        0.5 * (bounds.y.max(0.) + (bounds.y + bounds.height).min(viewport.height)),
    );
    let x = (center.x - width * 0.5).clamp(GUTTER, right);
    let y = (center.y - height * 0.5).clamp(GUTTER, bottom);
    let toolbar = |x, y| Rect::new(x, y, width, height);
    let top_bar_y = f64::from(crate::tabs::TAB_BAR_H) + 10.;
    let header_height = top_bar_y + height;
    let doc_width = f64::from(ui.title_limit(w) + ui.margin + if w < 900. { 112. } else { 180. });
    let actions_width = f64::from(ui.actions_width(w) + ui.margin) + GUTTER;
    let blockers = [
        Some(Rect::new(0., 0., viewport.width, f64::from(crate::tabs::TAB_BAR_H))),
        Some(Rect::new(0., 0., doc_width, header_height)),
        Some(Rect::new(
            viewport.width * 0.5 - if w < 920. { 44. } else { 82. },
            top_bar_y - 4.,
            if w < 920. { 88. } else { 164. },
            height + 4.,
        )),
        Some(Rect::new(
            viewport.width - actions_width,
            0.,
            actions_width,
            header_height,
        )),
        s.mindmap_config().enabled.then(|| {
            Rect::new(
                viewport.width * 0.5 - 178.,
                header_height + 4.,
                356.,
                height,
            )
        }),
        s.search_open.then(|| {
            Rect::new(
                viewport.width - 366.,
                header_height + 4.,
                356.,
                84.,
            )
        }),
        s.layers_open.then(|| {
            Rect::new(
                f64::from(ui.margin),
                header_height + 4.,
                f64::from(super::layers_panel::WIDTH) + 8.,
                (viewport.height - header_height - f64::from(ui.margin + ui.height())).max(120.),
            )
        }),
        s.palette_open
            .then(|| Rect::new(12., 70., 264., if h < 580. { 333. } else { 411. })),
        s.audio
            .active()
            .then(|| Rect::new(viewport.width - 354., header_height + 4., 342., 84.)),
        s.message.as_ref().map(|_| {
            Rect::new(
                viewport.width * 0.5 - 240.,
                if s.audio.active() {
                    header_height + 76.
                } else {
                    header_height + 6.
                },
                480.,
                90.,
            )
        }),
        super::minimap::bounds(s, w, h, ui),
        target.ports[0],
        target.ports[1],
    ];
    let fits = |r: &Rect| {
        r.x >= GUTTER
            && r.y >= GUTTER
            && r.x <= right
            && r.y <= bottom
            && blockers.iter().flatten().all(|b| !r.intersects(*b))
    };
    // 调色板挡住了居中位置时，允许沿选区上沿或下沿滑动，但不把工具栏挪离选区。
    let along = |top: f64, side: Side| {
        let centered = target.clear_ports(toolbar(x, top), side);
        if fits(&centered) {
            return Some(centered);
        }
        blockers
            .iter()
            .flatten()
            .filter(|b| centered.intersects(**b))
            .flat_map(|b| {
                [
                    toolbar(b.x + b.width + 1., centered.y),
                    toolbar(b.x - width - 1., centered.y),
                ]
            })
            .filter(fits)
            .filter(|r| r.center().x >= bounds.x && r.center().x <= bounds.x + bounds.width)
            .min_by(|a, b| (a.x - x).abs().total_cmp(&(b.x - x).abs()))
    };
    let chosen = along(bounds.y - HANDLE_GAP - height, Side::Top)
        .or_else(|| along(bounds.y + bounds.height + HANDLE_GAP, Side::Bottom))
        .or_else(|| {
            [
                target.clear_ports(
                    toolbar(bounds.x + bounds.width + HANDLE_GAP, y),
                    Side::Right,
                ),
                target.clear_ports(toolbar(bounds.x - HANDLE_GAP - width, y), Side::Left),
            ]
            .into_iter()
            .find(fits)
        })
        .or_else(|| {
            // 仅在原对象足够大时贴内侧，不把离开视口的工具栏钉在窗口边缘。
            if bounds.height < height + 2. * HANDLE_GAP {
                return None;
            }
            let top = (bounds.y + HANDLE_GAP).max(header_height + 1.);
            let base = (bounds.y + bounds.height - height - HANDLE_GAP).min(bottom);
            [toolbar(x, top), toolbar(x, base), toolbar(x, y)]
                .into_iter()
                .find(|r| fits(r) && bounds.contains(r.center()) && !on_handles(s, *r, ink))
        })?;
    Some((chosen.x as f32, chosen.y as f32))
}

/// 候选位置围绕原选区和按钮生成。优先让出录音控件、工具条及拖拽手柄，
/// 其次减少内容遮挡，最后选择最靠近排列按钮的位置。
pub(super) fn panel_bounds(
    s: &State,
    size: (f32, f32),
    ui: Layout,
    bar: Rect,
    panel: Point,
) -> Rect {
    let viewport = Rect::new(0., 0., size.0.into(), size.1.into());
    let ink = crate::drawing::selection_screen(s);
    let subject = target(s, viewport, ink).map_or(bar, |t| t.bounds);
    let left = GUTTER;
    let right = (viewport.width - panel.x - GUTTER).max(left);
    let bottom =
        (viewport.height - f64::from(ui.margin + ui.height()) - panel.y - GUTTER).max(GUTTER);
    let top = (f64::from(crate::tabs::TAB_BAR_H) + 10. + f64::from(ui.height()) + 6.).min(bottom);
    let popup =
        |x: f64, y: f64| Rect::new(x.clamp(left, right), y.clamp(top, bottom), panel.x, panel.y);
    let trigger = Point::new(
        bar.x + 5. + f64::from(1.5 * ui.side + ui.gap),
        bar.center().y,
    );
    let x = trigger.x - panel.x * 0.5;
    let y = bar.y;
    let avoid = Rect::new(viewport.width - 352., 72., 338., 80.);
    let rank = |p: &Rect| {
        let dx = ((p.x + p.width).min(subject.x + subject.width) - p.x.max(subject.x)).max(0.);
        let dy = ((p.y + p.height).min(subject.y + subject.height) - p.y.max(subject.y)).max(0.);
        (
            s.audio.active() && p.intersects(avoid),
            p.intersects(bar),
            on_handles(s, *p, ink),
            (dx * dy).round() as u64,
            p.center().distance(trigger).round() as u64,
        )
    };
    let gap = 8.;
    [
        popup(x, bar.y - gap - panel.y),
        popup(x, bar.y + bar.height + gap),
        popup(bar.x - panel.x - gap, y),
        popup(bar.x + bar.width + gap, y),
        popup(subject.x - panel.x - HANDLE_GAP, y),
        popup(subject.x + subject.width + HANDLE_GAP, y),
        popup(x, subject.y - panel.y - HANDLE_GAP),
        popup(x, subject.y + subject.height + HANDLE_GAP),
    ]
    .into_iter()
    .min_by_key(rank)
    .unwrap_or_else(|| popup(x, y))
}

#[cfg(test)]
mod tests {
    use super::*;
    use animation::Camera;
    use canvas_schema::{Edge, Node, NodeKind};
    use ink::{Brush, Ink, Sample, Stroke};

    fn note(name: &str, x: i64, y: i64, w: i64, h: i64) -> Node {
        Node::new(
            name,
            x,
            y,
            w,
            h,
            NodeKind::Text {
                text: "测试".into(),
            },
        )
    }

    fn bar(s: &State) -> Rect {
        let ui = Layout::new(1000.);
        let (x, y) = position(s, 1000., 600., ui, 7).expect("选区操作栏应在屏幕中出现");
        Rect::new(
            x.into(),
            y.into(),
            ui.width(7, 0).into(),
            ui.height().into(),
        )
    }

    fn near(actual: f64, expected: f64) {
        assert!(
            (actual - expected).abs() < 0.001,
            "屏幕坐标 {actual} 偏离预期 {expected}"
        );
    }

    #[test]
    fn follows_drag_and_camera_then_leaves_the_view() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("a", 280, 230, 180, 110));
        let initial = bar(&s);
        assert_eq!(initial.center().x, 370.);
        assert_eq!(initial.y + initial.height + HANDLE_GAP, 230.);
        let press = Point::new(370., 285.);
        s.scene.down(press, 1., false);
        let moved = press + Point::new(40., 20.);
        s.scene.move_to(moved, 1.);
        assert_eq!(bar(&s).center(), initial.center() + moved - press);
        s.scene.up(moved, 1.);
        s.camera = Camera::new(Point::new(70., 15.), 1.25);
        let zoomed = bar(&s);
        near(zoomed.center().x, s.screen_rect(0).center().x);
        near(zoomed.y + zoomed.height + HANDLE_GAP, s.screen_rect(0).y);
        s.camera = Camera::new(Point::new(2000., 0.), 1.);
        assert!(position(&s, 1000., 600., Layout::new(1000.), 7).is_none());
    }

    #[test]
    fn selection_union_and_edge_midpoint_are_independent_of_the_window_center() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("a", 100, 230, 180, 120));
        s.scene.add(note("b", 470, 180, 100, 120));
        s.scene.select_all();
        let both = bar(&s);
        assert_eq!(both.center().x, 335.);
        assert_eq!(both.y + both.height + HANDLE_GAP, 180.);
        s.ink = Ink::new(vec![Stroke::new(
            "dot",
            Brush::Pen,
            "#22675e",
            2.,
            1.,
            vec![Sample::new(Point::new(652., 166.), None, 0.)],
        )]);
        s.ink.select_all();
        let mixed = bar(&s);
        let ink = crate::drawing::selection_screen(&s).unwrap();
        near(mixed.y + mixed.height + HANDLE_GAP, ink.y);
        near(mixed.center().x, (100. + ink.x + ink.width) * 0.5);
        s.scene.clear_selection();
        near(bar(&s).center().x, ink.center().x);
        s.ink.clear_selection();
        s.scene.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
        s.scene.select_edge(0);
        let mid = s.scene.edge(0).unwrap().sample(0.5);
        let edge = bar(&s);
        near(edge.center().x, mid.x);
        assert!(edge.y + edge.height + HANDLE_GAP <= mid.y);
        assert_eq!(
            route_center(&[Point::ZERO, Point::new(0., 40.), Point::new(120., 40.)]),
            Some(Point::new(40., 40.))
        );
    }

    #[test]
    fn near_edges_prefers_below_then_sides_then_clear_interior() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("top", 15, 6, 90, 70));
        let below = bar(&s);
        assert_eq!(below.x, GUTTER);
        assert_eq!(below.y, 76. + HANDLE_GAP);
        s.scene.add(note("tall", 20, -130, 180, 900));
        assert_eq!(bar(&s).x, 200. + HANDLE_GAP);
        s.scene.add(note("huge", -100, -100, 1300, 900));
        let inside = bar(&s);
        assert!(inside.y > 60. && inside.y + inside.height < 540.);
        assert!(!on_handles(&s, inside, None));
    }

    #[test]
    fn short_diagonal_edge_toolbar_clears_both_ports_above_and_below() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("a", 704, 503, 120, 100));
        s.scene.add(note("b", 929, 435, 120, 100));
        let ui = Layout::new(1000.);
        let width = f64::from(ui.width(5, 0));
        let height = f64::from(ui.height());
        for (from, to) in [("a", "b"), ("b", "a")] {
            let mut edge = Edge::new("ab", from, to);
            edge.label = Some("转场".into());
            s.scene.canvas.edges_mut().clear();
            s.scene.canvas.edges_mut().push(edge);
            s.scene.select_edge(0);
            let curve = s.scene.edge(0).unwrap();
            for shift in [0., -398.] {
                s.camera = Camera::new(Point::new(0., shift), 1.);
                let mid = s.camera.world_to_screen(curve.sample(0.5));
                let proposed = Rect::new(
                    mid.x - width * 0.5,
                    mid.y - 11. - HANDLE_GAP - height,
                    width,
                    height,
                );
                // 原先仅依赖标签高度的候选会覆盖坐标 (929,485) 的挂载点。
                assert!(proposed.contains(Point::new(929., 485. + shift)));
                let (x, y) = position(&s, 1000., 600., ui, 5).unwrap();
                let bar = Rect::new(x.into(), y.into(), width, height);
                near(bar.center().x, mid.x);
                for port in [curve.start, curve.end] {
                    let point = s.camera.world_to_screen(port);
                    if shift == 0. {
                        assert!(bar.y + height + HANDLE_GAP <= point.y);
                    } else {
                        assert!(bar.y >= point.y + HANDLE_GAP);
                    }
                }
            }
        }
    }

    #[test]
    fn long_connection_stays_centered_and_zoomed_out_ports_get_a_screen_space_gap() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("a", 220, 410, 80, 80));
        s.scene.add(note("b", 620, 110, 80, 80));
        s.scene.canvas.edges_mut().push(Edge::new("ab", "a", "b"));
        s.scene.select_edge(0);
        let mid = s.scene.edge(0).unwrap().sample(0.5);
        let normal = bar(&s);
        near(normal.center().x, mid.x);
        near(normal.y + normal.height + HANDLE_GAP, mid.y);
        s.camera = Camera::new(Point::new(300., 175.), 0.25);
        let zoomed = bar(&s);
        let upper = s.camera.world_to_screen(s.scene.edge(0).unwrap().end);
        near(zoomed.center().x, s.camera.world_to_screen(mid).x);
        near(zoomed.y + zoomed.height + HANDLE_GAP, upper.y);
    }

    #[test]
    fn palette_can_displace_a_toolbar_but_not_outside_the_selection() {
        let mut s = State::open(crate::state::DEMO.into());
        s.scene.add(note("a", 180, 250, 320, 170));
        s.palette_open = true;
        let top = bar(&s);
        assert!(top.x > 266. && top.center().x <= 500.);
        assert_eq!(top.y + top.height + HANDLE_GAP, 250.);
        s.scene.clear_selection();
        s.ink = Ink::new(
            [-100., 1800.]
                .into_iter()
                .map(|x| {
                    Stroke::new(
                        x.to_string(),
                        Brush::Pen,
                        "#22675e",
                        2.,
                        1.,
                        vec![Sample::new(Point::new(x, 156.), None, 0.)],
                    )
                })
                .collect(),
        );
        s.ink.select_all();
        assert!(position(&s, 1000., 600., Layout::new(1000.), 7).is_none());
    }
}
