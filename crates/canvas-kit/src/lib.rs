//! Rune Canvas 统一画布核心算法库（桌面端与 WASM 共用的单一真相源）。
//! 涵盖脑图布局、全文模糊检索、卡片自身折叠、自适应尺寸避让、双链自动建边与关联子图分析。
#![forbid(unsafe_code)]

pub mod fold;
pub mod links;
pub mod mindmap;
pub mod resize;
pub mod search;
pub mod smart_drop;

pub(crate) fn fresh_id(canvas: &canvas_schema::Canvas, prefix: &str) -> String {
    let mut n = canvas.nodes().len() + canvas.edges().len() + 1;
    loop {
        let id = format!("{prefix}-{n}");
        let used = canvas.nodes().iter().any(|x| x.id == id)
            || canvas.edges().iter().any(|x| x.id == id);
        if !used {
            return id;
        }
        n += 1;
    }
}
