use super::*;
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

fn parse(source: &str, active_line: Option<usize>) -> Preview {
    Preview::parse("test".into(), 1, source.into(), active_line)
}

/// 模拟 Rune 在原文上应用隐藏与替换区间，校验两种展示方式等价。
fn display(preview: &Preview) -> String {
    let decorations = preview.decorations();
    let mut edits = decorations.replacements.clone();
    edits.extend(
        decorations
            .concealed
            .iter()
            .cloned()
            .map(|r| (r, String::new())),
    );
    edits.sort_by_key(|(r, _)| r.start);
    let mut out = String::new();
    let mut pos = 0;
    for (range, value) in edits {
        assert!(pos <= range.start && !range.is_empty());
        assert!(!preview.source[range.clone()].contains(['\n', '\r']));
        out.push_str(&preview.source[pos..range.start]);
        out.push_str(&value);
        pos = range.end;
    }
    out.push_str(&preview.source[pos..]);
    out
}

#[test]
fn active_line_reveals_syntax_without_affecting_other_lines() {
    let source = "# 🦀 实时预览\r\n- [x] **写代码**\r\n- [ ] _测试_\r\n";
    let preview = parse(source, Some(1));
    assert_eq!(preview.lines[0].kind, LineKind::Heading(1));
    assert_eq!(preview.lines[1].kind, LineKind::Source);
    assert_eq!(preview.lines[2].kind, LineKind::Task(false));
    assert_eq!(preview.lines[3].raw(&preview.source), "");
    assert_eq!(
        display(&preview),
        "🦀 实时预览\r\n- [x] **写代码**\r\n☐ 测试\r\n"
    );
    let moved = parse(source, Some(2));
    assert_eq!(
        display(&moved),
        "🦀 实时预览\r\n☑ 写代码\r\n- [ ] _测试_\r\n"
    );
    assert_eq!(&*moved.source, source);
}

#[test]
fn nested_inline_styles_use_source_byte_offsets() {
    let source = "### **中 _文_** ~~old~~ [链接](https://example.org) `a = b` &amp;";
    let preview = parse(source, None);
    let line = &preview.lines[0];
    assert_eq!(display(&preview), "中 文 old 链接 a = b &");
    assert_eq!(line.text(), display(&preview));
    let styles = &preview.decorations().styles;
    let style = |needle: &str| {
        styles
            .iter()
            .find(|(r, _)| &source[r.clone()] == needle)
            .unwrap()
            .1
    };
    assert_eq!(style("文").heading, Some(3));
    assert!(style("文").bold && style("文").italic);
    assert!(style("old").strike && style("链接").link && style("a = b").code);
    let text = line.text();
    assert!(
        line.styled_ranges()
            .any(|(r, s)| &text[r] == "文" && s.italic)
    );
}

#[test]
fn code_blocks_preserve_spaces_and_ignore_markdown_markers() {
    let preview = parse(
        "~~~rust\r\n  **a**\r\n- [X] b\r\n~~~\r\n\r\n    let c = 1;",
        None,
    );
    assert_eq!(preview.lines[0].kind, LineKind::Fence);
    assert_eq!(preview.lines[1].kind, LineKind::Code);
    assert!(preview.lines[1].spans[0].style.code);
    assert_eq!(preview.lines[3].kind, LineKind::Fence);
    assert_eq!(preview.lines[5].kind, LineKind::Code);
    assert_eq!(
        display(&preview),
        "rust\r\n  **a**\r\n- [X] b\r\n\r\n\r\nlet c = 1;"
    );
    assert_eq!(preview.toggle_task(2), None);
    let unclosed = parse("```\n**literal**", Some(0));
    assert_eq!(unclosed.lines[1].kind, LineKind::Code);
    assert_eq!(display(&unclosed), "```\n**literal**");
}

#[test]
fn lists_preserve_nesting_and_quotes_are_distinct() {
    let preview = parse("3. one\n   - two\n4. three\n\n> four\n\n---", None);
    assert_eq!(preview.lines[0].kind, LineKind::List);
    assert_eq!(preview.lines[1].text(), "  • two");
    assert_eq!(preview.lines[4].kind, LineKind::Quote);
    assert_eq!(preview.lines[6].kind, LineKind::Rule);
    assert!(display(&preview).starts_with("3. one\n  • two\n4. three\n\nfour\n"));
}

#[test]
fn line_mapping_preserves_mixed_line_endings_and_final_empty_line() {
    let source = "🦀\r\n\n汉字\r";
    let preview = parse(source, None);
    assert_eq!(line_range(source, 0), Some(0..4));
    assert_eq!(line_range(source, 1), Some(6..6));
    assert_eq!(line_range(source, 2), Some(7..13));
    assert_eq!(line_range(source, 3), Some(14..14));
    assert_eq!(line_range(source, 4), None);
    assert_eq!(line_range("", 0), Some(0..0));
    assert_eq!(line_at(source, 5), 0);
    assert_eq!(line_at(source, 6), 1);
    for byte in 0..=source.len() + 1 {
        assert_eq!(line_at(source, byte), preview.line_at(byte));
    }
    assert_eq!(replace_line(source, 2, "你好").unwrap(), "🦀\r\n\n你好\r");
    assert_eq!(replace_line(source, 4, "a"), None);
}

#[test]
fn toggling_the_marker_does_not_rewrite_the_rest_of_the_file() {
    let source = "首行\r\n> 2. [X] 进度 [ ]\r\n";
    let toggled = "首行\r\n> 2. [ ] 进度 [ ]\r\n";
    assert_eq!(parse(source, None).toggle_task(1).as_deref(), Some(toggled));
    assert_eq!(toggle_task(source, 1).as_deref(), Some(toggled));
    assert_eq!(
        toggle_task(toggled, 1).unwrap(),
        source.replace("[X]", "[x]")
    );
    assert_eq!(toggle_task("不是任务 [x]", 0), None);
    assert_eq!(toggle_task("- [x]紧邻", 0), None);
}

#[test]
fn incomplete_markdown_keeps_offsets_and_caret_lines_editable() {
    let source = "👩‍💻 _style_ &amp;\n- [x] **a**\n\n[中](x)\n> `one\n> two`\n~~~\n# literal\n~~~";
    // 覆盖用户逐字键入时的未闭合链接、围栏与多行行内代码状态。
    for end in source.char_indices().map(|(i, _)| i).chain([source.len()]) {
        let partial = &source[..end];
        let active = line_at(partial, end);
        let preview = parse(partial, Some(active));
        let current = &preview.lines[active];
        assert_eq!(current.raw(partial), current.text());
        let visible: Vec<_> = preview.lines.iter().map(Line::text).collect();
        assert_eq!(display(&preview), visible.join("\n"));
        let mut cursor = 0;
        for (range, _) in &preview.decorations().styles {
            assert!(cursor <= range.start && partial.get(range.clone()).is_some());
            cursor = range.end;
        }
    }
}

#[test]
fn workers_coalesce_pending_and_finished_previews_and_wake_the_ui() {
    let pool = PreviewPool::new(2);
    let (tx, rx) = mpsc::channel();
    pool.set_waker(move || {
        let _ = tx.send(());
    });
    pool.submit("first", "old", None);
    rx.recv_timeout(Duration::from_secs(3)).unwrap();
    assert!(pool.is_busy());
    let source: Arc<str> = "# New".into();
    for line in 0..100 {
        pool.submit("first", source.clone(), Some(line));
    }
    let expected = pool.submit("first", source.clone(), Some(0));
    pool.submit("second", "### Other", None);
    let stop = Instant::now() + Duration::from_secs(3);
    let mut results = vec![];
    while pool.is_busy() {
        assert!(Instant::now() < stop);
        if let Some(preview) = pool.try_recv() {
            results.push(preview);
        } else {
            let _ = rx.recv_timeout(Duration::from_millis(10));
        }
    }
    assert_eq!(results.len(), 2);
    let newest = results.iter().find(|p| p.id == "first").unwrap();
    assert_eq!(newest.revision, expected);
    assert!(Arc::ptr_eq(&newest.source, &source));
    assert_eq!(newest.lines[0].kind, LineKind::Source);
    assert!(pool.try_recv().is_none());
}

#[test]
fn obsidian_frontmatter_callouts_tables_and_inlines_preserve_offsets() {
    let source = concat!(
        "---\n",
        "title: 画布规范\n",
        "tags: [rune]\n",
        "---\n",
        "> [!tip]+ 实用提示\n",
        "> 支持 ==高亮==、[[架构设计|设计文档]]、#项目/一阶段 %%隐藏备注%% 与 $E=mc^2$[^1]\n",
        "\n",
        "| 列A | 列B |\n",
        "| :--- | ---: |\n",
        "| **甲** | `乙` |\n",
        "\n",
        "- [-] 已取消\n",
        "- [/] 进行中\n",
        "\n",
        "$$\n",
        "a^2 + b^2 = c^2\n",
        "$$\n",
        "\n",
        "[^1]: 脚注说明\n",
    );
    let preview = parse(source, None);
    assert_eq!(preview.lines[0].kind, LineKind::FrontmatterFence);
    assert_eq!(preview.lines[1].kind, LineKind::FrontmatterProp);
    assert_eq!(preview.lines[3].kind, LineKind::FrontmatterFence);
    assert_eq!(preview.lines[4].kind, LineKind::CalloutHeader(CalloutKind::Tip));
    assert_eq!(preview.lines[5].kind, LineKind::CalloutBody(CalloutKind::Tip));
    assert_eq!(preview.lines[7].kind, LineKind::TableHeader);
    assert_eq!(preview.lines[8].kind, LineKind::TableDelimiter);
    assert_eq!(preview.lines[9].kind, LineKind::TableRow);
    assert_eq!(preview.lines[7].table_aligns, vec![TableAlign::Left, TableAlign::Right]);
    assert_eq!(preview.lines[9].table_cells.len(), 2);
    assert_eq!(preview.lines[11].kind, LineKind::Task(true));
    assert_eq!(preview.lines[11].task_status, Some('-'));
    assert_eq!(preview.lines[12].kind, LineKind::Task(false));
    assert_eq!(preview.lines[12].task_status, Some('/'));
    assert_eq!(preview.lines[15].kind, LineKind::MathBlock);
    assert_eq!(preview.lines[18].kind, LineKind::FootnoteDef);

    // 验证所有装饰区间合法、隐藏注释与标记后显示一致
    let visible: Vec<_> = preview.lines.iter().map(Line::text).collect();
    assert_eq!(display(&preview), visible.join("\n"));
    let body_text = preview.lines[5].text();
    assert!(body_text.contains("高亮"));
    assert!(body_text.contains("设计文档"));
    assert!(!body_text.contains("架构设计"));
    assert!(!body_text.contains("隐藏备注"));
    assert!(body_text.contains("#项目/一阶段"));
    assert!(body_text.contains("E=mc^2"));
    assert!(body_text.contains("[1]"));

    let d = preview.decorations();
    assert!(d.highlights.iter().any(|r| &source[r.clone()] == "高亮"));
    assert!(d.styles.iter().any(|(r, s)| &source[r.clone()] == "设计文档" && s.wikilink));
    assert!(d.styles.iter().any(|(r, s)| &source[r.clone()] == "#项目/一阶段" && s.tag));
    assert!(d.styles.iter().any(|(r, s)| &source[r.clone()] == "E=mc^2" && s.math));
    assert!(d.line_fills.iter().any(|(_, k)| *k == LineFillKind::CalloutHeader(CalloutKind::Tip)));
    assert!(d.line_fills.iter().any(|(_, k)| *k == LineFillKind::Frontmatter));
    assert!(d.line_fills.iter().any(|(_, k)| *k == LineFillKind::TableHeader));

    // 逐字符渐进输入压力验证：任意半截输入都不越界、不重叠且光标行展示源码
    for end in source.char_indices().map(|(i, _)| i).chain([source.len()]) {
        let partial = &source[..end];
        let active = line_at(partial, end);
        let p = parse(partial, Some(active));
        assert_eq!(p.lines[active].raw(partial), p.lines[active].text());
        let rows: Vec<_> = p.lines.iter().map(Line::text).collect();
        assert_eq!(display(&p), rows.join("\n"));
    }
}
