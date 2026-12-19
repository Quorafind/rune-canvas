//! cargo run --release --locked -p arrange --example arrange_bench
//! 只计时 Rust 纯几何计算及返回差量的分配，不包含界面、序列化或媒体处理。

use arrange::{Item, Mode, Options, Update, plan, translate};
use std::{hint::black_box, time::Instant};

fn measure(label: &str, size: usize, mut run: impl FnMut() -> Result<Vec<Update>, String>) {
    let changes = run().unwrap().len();
    let mut times = [0_u128; 21];
    for elapsed in &mut times {
        let now = Instant::now();
        let result = black_box(run().unwrap());
        *elapsed = now.elapsed().as_nanos();
        assert_eq!(result.len(), changes);
    }
    times.sort_unstable();
    println!(
        "{label:20} {size:>6} {changes:>7} {:>10.3} {:>10.3}",
        times[10] as f64 / 1e6,
        times[19] as f64 / 1e6
    );
}

fn item(i: usize) -> Item {
    let slot = (i * 7919) % 10000;
    Item {
        x: (slot % 100 * 300) as i64,
        y: (slot / 100 * 240) as i64,
        width: 100 + (i % 17) as i64,
        height: 80 + (i % 29) as i64,
        selected: true,
        ..Item::default()
    }
}

fn main() {
    println!("case                  items changes  median/ms     p95/ms");
    for n in [1_000, 10_000] {
        let flat: Vec<_> = (0..n).map(item).collect();
        let links: Vec<_> = (1..n).map(|i| [i - 1, i]).collect();
        for mode in [Mode::Grid, Mode::Masonry, Mode::FlowRight] {
            measure(&format!("flat/{mode:?}"), n, || {
                plan(
                    &flat,
                    &links,
                    Options {
                        mode,
                        ..Options::default()
                    },
                )
            });
        }
        measure("flat/translate", n, || translate(&flat, -80, 60));

        let mut inner = vec![Item {
            group: true,
            selected: true,
            width: 30_000,
            height: 24_000,
            ..Item::default()
        }];
        for i in 0..n {
            let mut card = item(i);
            card.selected = false;
            inner.push(card);
            if i % 4 == 0 {
                inner.push(Item {
                    x: card.x + 8,
                    y: card.y + 8,
                    width: 30,
                    height: 15,
                    fixed: true,
                    ..Item::default()
                });
            }
        }
        measure("group/ink/grid", inner.len(), || {
            plan(&inner, &[], Options::default())
        });

        let mut groups = Vec::with_capacity(2 * n);
        for i in 0..n {
            let card = item(i);
            groups.push(Item {
                group: true,
                width: 240,
                height: 200,
                ..card
            });
            groups.push(Item {
                selected: false,
                x: card.x + 20,
                y: card.y + 60,
                ..card
            });
        }
        measure("groups/grid", groups.len(), || {
            plan(&groups, &[], Options::default())
        });
        measure("groups/translate", groups.len(), || {
            translate(&groups, -80, 60)
        });

        let deep: Vec<_> = (0..n)
            .map(|i| {
                let size = 2 * (n - i) as i64;
                Item {
                    x: i as i64,
                    y: i as i64,
                    width: size,
                    height: size,
                    group: true,
                    selected: true,
                    ..Item::default()
                }
            })
            .collect();
        measure("nested/translate", n, || translate(&deep, 50, -22));
        // 所有矩形同心且互相穿插，不存在包含关系，不能误合并或逐一两两比较。
        let crossed: Vec<_> = (0..n)
            .map(|i| {
                let w = 5000 + (i * 7919 % n) as i64;
                let h = 2_000_000_000 / w;
                Item {
                    x: -w,
                    y: -h,
                    width: 2 * w,
                    height: 2 * h,
                    group: true,
                    selected: true,
                    ..Item::default()
                }
            })
            .collect();
        measure("crossed/grid", n, || {
            plan(&crossed, &[], Options::default())
        });
    }
}
