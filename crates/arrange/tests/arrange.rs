use arrange::{Item, Mode, Options, Order, Update, plan, translate};
use std::f64::consts::FRAC_PI_2;

fn card(x: i64, y: i64, width: i64, height: i64) -> Item {
    Item {
        x,
        y,
        width,
        height,
        ..Item::default()
    }
}

fn selected(item: Item) -> Item {
    Item {
        selected: true,
        ..item
    }
}
fn group(item: Item) -> Item {
    Item {
        group: true,
        ..item
    }
}
fn ink(item: Item) -> Item {
    Item {
        fixed: true,
        ..item
    }
}

fn opts(mode: Mode) -> Options {
    Options {
        mode,
        order: Order::Layer,
        padding: 8,
        gap: 10,
        ..Options::default()
    }
}

fn apply(items: &[Item], diff: Vec<Update>) -> Vec<Item> {
    let mut result = items.to_vec();
    assert!(diff.windows(2).all(|w| w[0].index < w[1].index));
    for u in diff {
        let i = u.index;
        result[i] = Item {
            x: u.x,
            y: u.y,
            width: u.width,
            height: u.height,
            ..items[i]
        };
        assert_ne!(result[i], items[i]);
        assert!(!items[i].locked);
        if items[i].fixed {
            assert_eq!((u.width, u.height), (items[i].width, items[i].height));
        }
    }
    result
}

fn run(items: &[Item], options: Options) -> Vec<Item> {
    apply(items, plan(items, &[], options).unwrap())
}

#[test]
fn defaults_and_empty_selection_are_safe() {
    assert_eq!(
        Options::default(),
        Options {
            mode: Mode::Grid,
            gap: 24,
            padding: 24,
            columns: 0,
            fit: true,
            order: Order::Visual
        }
    );
    assert!(plan(&[], &[], Options::default()).unwrap().is_empty());
    let item = card(1, 2, 30, 40);
    for single in [item, selected(item), selected(group(item))] {
        assert!(plan(&[single], &[], Options::default()).unwrap().is_empty());
    }
}

#[test]
fn six_alignments_use_the_full_selection_envelope() {
    let input = [
        selected(card(-20, -40, 40, 20)),
        selected(card(140, 80, 60, 80)),
    ];
    for (mode, a, b) in [
        (Mode::Left, (-20, -40), (-20, 80)),
        (Mode::CenterX, (70, -40), (60, 80)),
        (Mode::Right, (160, -40), (140, 80)),
        (Mode::Top, (-20, -40), (140, -40)),
        (Mode::CenterY, (-20, 50), (140, 20)),
        (Mode::Bottom, (-20, 140), (140, 80)),
    ] {
        let r = run(&input, opts(mode));
        assert_eq!([(r[0].x, r[0].y), (r[1].x, r[1].y)], [a, b], "{mode:?}");
        assert!(plan(&r, &[], opts(mode)).unwrap().is_empty());
    }
}

#[test]
fn justify_uses_selection_boundaries_while_same_size_keeps_origins() {
    let input = [
        selected(card(-20, -40, 40, 20)),
        selected(card(140, 80, 60, 80)),
    ];
    let x = run(&input, opts(Mode::JustifyX));
    assert!(x.iter().all(|i| i.x == -20 && i.width == 220));
    let y = run(&input, opts(Mode::JustifyY));
    assert!(y.iter().all(|i| i.y == -40 && i.height == 200));
    for (mode, w, h) in [
        (Mode::SameSize, 60, 80),
        (Mode::SameWidth, 60, 20),
        (Mode::SameHeight, 40, 80),
    ] {
        let r = run(&input, opts(mode));
        assert_eq!(r[0], selected(card(-20, -40, w, h)));
        assert_eq!(r[1], input[1]);
    }
}

#[test]
fn spacing_uses_equal_gaps_then_equal_centers_if_space_is_negative() {
    let input = [
        selected(card(-80, 0, 40, 90)),
        selected(card(-30, 5, 10, 90)),
        selected(card(70, 80, 20, 90)),
    ];
    let x = run(&input, opts(Mode::DistributeX));
    assert_eq!((x[0].x, x[1].x, x[2].x), (-80, 10, 70));
    let y = run(&input, opts(Mode::DistributeY));
    assert_eq!((y[0].y, y[1].y, y[2].y), (0, 40, 80));
    let overlap = [
        selected(card(0, 0, 100, 20)),
        selected(card(10, 0, 120, 20)),
        selected(card(80, 0, 100, 20)),
    ];
    let r = run(&overlap, opts(Mode::DistributeX));
    assert_eq!((r[0].x, r[1].x, r[2].x), (0, 30, 80));
}

#[test]
fn visual_layer_and_reverse_order_are_deterministic() {
    let nodes = [
        selected(card(300, 0, 50, 20)),
        selected(card(100, 10, 80, 30)),
        selected(card(200, 25, 70, 20)),
    ];
    for (order, want) in [
        (Order::Visual, [270, 100, 190]),
        (Order::Layer, [100, 160, 250]),
        (Order::Reverse, [100, 240, 160]),
    ] {
        let r = run(
            &nodes,
            Options {
                order,
                ..opts(Mode::Row)
            },
        );
        assert_eq!([r[0].x, r[1].x, r[2].x], want);
        assert!(r.iter().all(|i| i.y == 0));
    }
    let r = run(&nodes, opts(Mode::Column));
    assert_eq!([r[0].y, r[1].y, r[2].y], [0, 30, 70]);
    assert!(r.iter().all(|i| i.x == 100));
}

#[test]
fn group_layout_moves_nested_descendants_once_and_fits_only_full_members() {
    let input = [
        selected(group(card(100, 200, 1400, 800))),
        group(card(500, 300, 300, 300)),
        card(530, 350, 100, 56),
        ink(card(560, 366, 10, 10)),
        card(1000, 600, 80, 80),
        ink(card(1250, 800, 30, 20)),
        card(1470, 500, 80, 90),
    ];
    let r = run(&input, opts(Mode::Row));
    assert_eq!(r[0], selected(group(card(100, 200, 446, 348))));
    assert_eq!(r[1], group(card(108, 240, 300, 300)));
    assert_eq!(r[2], card(138, 290, 100, 56));
    assert_eq!(r[3], ink(card(168, 306, 10, 10)));
    assert_eq!(r[4], card(418, 240, 80, 80));
    assert_eq!(r[5], ink(card(508, 240, 30, 20)));
    assert_eq!(r[6], input[6]);
    let fixed_outer = run(
        &input,
        Options {
            fit: false,
            ..opts(Mode::Row)
        },
    );
    assert_eq!(fixed_outer[0], input[0]);
    assert_eq!(fixed_outer[1..], r[1..]);
}

#[test]
fn ink_follows_the_smallest_container_and_never_resizes() {
    let mut input = [
        selected(card(0, 0, 200, 200)),
        selected(card(40, 40, 60, 65)),
        ink(card(50, 60, 20, 10)),
        selected(ink(card(700, 300, 3, 1))),
    ];
    let r = run(&input, opts(Mode::Row));
    assert_eq!(r[2], ink(card(220, 20, 20, 10)));
    assert_eq!(r[3], selected(ink(card(280, 0, 3, 1))));
    assert_eq!(run(&input, opts(Mode::SameSize))[3], input[3]);
    input[1].selected = false;
    let r = apply(&input, translate(&input, 35, 28).unwrap());
    assert_eq!(r[2], input[2]);
    assert_eq!(r[0].x, 35);
}

#[test]
fn locked_member_pins_rigid_group_and_movable_siblings_clear_it() {
    let input = [
        selected(group(card(0, 0, 1000, 1000))),
        group(card(10, 10, 300, 300)),
        Item {
            locked: true,
            ..card(80, 80, 140, 130)
        },
        card(800, 900, 100, 60),
    ];
    let r = run(&input, opts(Mode::Row));
    assert_eq!(r[1..3], input[1..3]);
    assert_eq!(r[3].x, 320);
    assert!(r[0].x <= 10 && r[0].x + r[0].width >= 420);
    assert!(translate(&input, 50, 70).unwrap().is_empty());
}

#[test]
fn equal_sized_groups_use_layer_order_and_fit_never_moves_contents() {
    let root = group(card(0, 0, 400, 400));
    let child = card(60, 100, 140, 80);
    let input = [root, selected(root), child];
    let r = run(&input, opts(Mode::Fit));
    assert_eq!(r[0], root);
    assert_eq!(r[1], selected(group(card(52, 60, 156, 128))));
    assert_eq!(r[2], child);
    let input = [selected(root), selected(root), child];
    let r = run(&input, opts(Mode::Fit));
    assert_eq!(r[0], selected(group(card(44, 20, 172, 176))));
    let moved = apply(&input, translate(&input, 100, 20).unwrap());
    assert_eq!(moved[2], card(160, 120, 140, 80));
}

#[test]
fn projected_rotated_bounds_control_packing_and_group_membership() {
    let input = [
        selected(group(card(0, 0, 600, 480))),
        Item {
            angle: FRAC_PI_2,
            ..card(100, 100, 40, 100)
        },
        card(200, 100, 20, 20),
        Item {
            angle: FRAC_PI_2,
            ..card(475, 25, 100, 20)
        },
    ];
    let r = run(&input, opts(Mode::Row));
    assert_eq!((r[1].x, r[1].y), (38, 10));
    assert_eq!((r[2].x, r[2].y), (118, 40));
    assert_eq!(r[3], input[3]);
    assert_eq!(r[0].width, 146);
}

#[test]
fn grid_and_masonry_use_variable_sizes_and_clamp_columns() {
    let input = [
        selected(card(0, 0, 80, 120)),
        selected(card(0, 0, 120, 30)),
        selected(card(0, 0, 100, 20)),
    ];
    let grid = run(&input, opts(Mode::Grid));
    assert_eq!((grid[1].x, grid[2].y), (110, 130));
    let tiled = run(&input, opts(Mode::Masonry));
    assert_eq!((tiled[1].x, tiled[2].x, tiled[2].y), (130, 130, 40));
    let wide = Options {
        columns: usize::MAX,
        ..opts(Mode::Grid)
    };
    assert_eq!(run(&input, wide), run(&input, opts(Mode::Row)));
}

#[test]
fn circle_preserves_selection_center_and_clearance() {
    let cards = [
        selected(card(0, 0, 80, 50)),
        selected(card(200, 0, 80, 50)),
        selected(card(200, 200, 80, 50)),
        selected(card(0, 200, 80, 50)),
    ];
    let r = run(&cards, opts(Mode::Circle));
    assert_eq!((r[0].x, r[1].y, r[2].x, r[3].y), (100, 100, 100, 100));
    for (i, a) in r.iter().enumerate() {
        for b in &r[i + 1..] {
            assert!((a.x - b.x).abs() >= a.width + 10 || (a.y - b.y).abs() >= a.height + 10);
        }
    }
}

#[test]
fn directed_flow_maps_descendants_to_roots_and_handles_cycles() {
    let input = [
        selected(group(card(100, 100, 200, 200))),
        card(120, 130, 80, 80),
        selected(card(500, 600, 80, 60)),
        selected(card(800, 860, 120, 60)),
        selected(card(920, 100, 80, 60)),
    ];
    let links = [[1, 2], [2, 3], [2, 3], [3, 2], [3, 4], [4, 4], [999, 2]];
    for mode in [Mode::FlowRight, Mode::FlowDown] {
        let r = apply(&input, plan(&input, &links, opts(mode)).unwrap());
        let axis = |i: usize| {
            if mode == Mode::FlowRight {
                r[i].x
            } else {
                r[i].y
            }
        };
        assert!(axis(0) < axis(2) && axis(2) == axis(3) && axis(3) < axis(4));
        assert_eq!((r[1].x - r[0].x, r[1].y - r[0].y), (20, 30));
    }
}

#[test]
fn invalid_input_and_extreme_values_never_wrap_updates() {
    let input = [
        selected(card(i64::MAX - 2, 0, 30, 40)),
        selected(card(i64::MAX, 0, 3, 1)),
    ];
    assert!(plan(&input, &[], opts(Mode::Row)).is_err());
    assert!(translate(&input, 5, 0).is_err());
    let mut bad = input;
    bad[1].angle = f64::NAN;
    assert!(plan(&bad, &[], opts(Mode::Left)).is_err());
    let exact = apply(&input, translate(&input, -1, 0).unwrap());
    assert_eq!(exact[1].x, i64::MAX - 1);
    assert_eq!(exact[0].x, i64::MAX - 3);
    let ok = [selected(card(0, 0, 50, 30)), selected(card(0, 100, 10, 20))];
    assert_eq!(
        run(
            &ok,
            Options {
                gap: -9,
                ..opts(Mode::Row)
            }
        )[1]
        .x,
        50
    );
}

#[test]
fn ten_thousand_nested_groups_are_iterative_and_do_not_double_move() {
    let mut group_stack: Vec<_> = (1..=10_000)
        .rev()
        .map(|n| selected(group(card(-n, -n, n * 2, n * 2))))
        .collect();
    group_stack.push(ink(card(0, 0, 1, 1)));
    let updates = translate(&group_stack, 3, -7).unwrap();
    assert_eq!(updates.len(), group_stack.len());
    assert_eq!(updates.last().unwrap().x, 3);
    assert_eq!(updates.last().unwrap().y, -7);
}
