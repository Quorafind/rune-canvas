use animation::{Point, Rect, Spring, snap_to_grid};
use canvas_schema::{Canvas, Node, NodeKind};

use crate::{
    Change, Scene, SnapSettings, hit,
    snap::{self, Axis, Guide},
};

const MIN_SIZE: i64 = 32;

pub(super) fn bounds(node: &Node) -> Rect {
    Rect::new(
        node.x as f64,
        node.y as f64,
        node.width as f64,
        node.height as f64,
    )
}

pub(super) fn encloses(nodes: &[Node], group: usize, i: usize) -> bool {
    let outer = bounds(&nodes[group]);
    let inner = hit::projected(&nodes[i], bounds(&nodes[i]));
    // 同范围组只有靠下的那个可作为外层，避免两个组相互包含。
    outer.contains_rect(inner)
        && (outer != inner || group < i || !matches!(nodes[i].kind, NodeKind::Group { .. }))
}

#[derive(Clone, Copy, PartialEq)]
pub(super) struct Pose {
    index: usize,
    x: i64,
    y: i64,
    width: i64,
    height: i64,
}

impl Pose {
    fn capture(index: usize, node: &Node) -> Self {
        Self {
            index,
            x: node.x,
            y: node.y,
            width: node.width,
            height: node.height,
        }
    }

    pub fn swap(canvas: &mut Canvas, poses: &mut [Self]) {
        for p in poses {
            let n = &mut canvas.nodes_mut()[p.index];
            let current = Self::capture(p.index, n);
            (n.x, n.y, n.width, n.height) = (p.x, p.y, p.width, p.height);
            *p = current;
        }
    }
}

pub(super) struct Transform {
    pub initial: Vec<Pose>,
    pub guides: [Option<Guide>; 2],
    focus: Pose,
    footprint: Rect,
    targets: Option<Box<[Axis; 2]>>,
    resize: bool,
    minimum: i64,
    snap: [Spring; 2],
}

impl Scene {
    /// 当前是否处于节点平移手势，若是则返回所有参与平移的节点索引（含组内成员）。
    pub fn moving_node_indices(&self) -> Option<Vec<usize>> {
        let drag = self.gesture.as_ref()?;
        match &drag.action {
            crate::Action::Transform(t) if !t.resize => {
                Some(t.initial.iter().map(|p| p.index).collect())
            }
            _ => None,
        }
    }

    /// 一次提交排列引擎给出的绝对位置和尺寸。调用方已计算组内成员的位移，
    /// 这里只交换指定的几何字段，不重复平移后代，也不重新推断折叠归属。
    pub fn apply_geometry(&mut self, changes: &[(usize, [i64; 4])]) -> bool {
        let nodes = self.canvas.nodes();
        if self.dragging() || changes.len() > nodes.len() {
            return false;
        }
        // 先完成全量校验。无效和无变化的批次均不消耗撤销或重做记录。
        let mut poses = Vec::with_capacity(changes.len());
        let mut last = None;
        for &(index, [x, y, width, height]) in changes {
            let Some(node) = nodes.get(index) else {
                return false;
            };
            if last.is_some_and(|previous| previous >= index)
                || width <= 0
                || height <= 0
                || x.checked_add(width).is_none()
                || y.checked_add(height).is_none()
            {
                return false;
            }
            last = Some(index);
            let pose = Pose {
                index,
                x,
                y,
                width,
                height,
            };
            if pose != Pose::capture(index, node) {
                poses.push(pose);
            }
        }
        !poses.is_empty() && self.commit(Change::Geometry(poses))
    }

    /// 移动、复制和调整层级采用相同的分组范围，每个后代只纳入一次。
    pub(super) fn family(&self) -> Vec<usize> {
        let nodes = self.canvas.nodes();
        let groups: Vec<_> = self
            .selected_indices()
            .filter(|&i| matches!(nodes[i].kind, NodeKind::Group { .. }))
            .collect();
        if groups.is_empty() {
            return self.selected_indices().collect();
        }
        (0..nodes.len())
            .filter(|&i| {
                // 已折叠的组作为整体参与拖动，原范围上的新节点不被带走。
                let visible = self.owner(i);
                self.selected(visible)
                    || groups
                        .iter()
                        .any(|&g| !self.collapsed(g) && encloses(nodes, g, visible))
            })
            .collect()
    }
}

impl Transform {
    pub fn new(scene: &Scene, index: usize, resize: bool) -> Self {
        let nodes = scene.canvas.nodes();
        let focus = Pose::capture(index, &nodes[index]);
        // 按下时冻结分组关系。遍历文档一次，选中父组与子节点时也只移动一次。
        let initial = if resize {
            vec![focus]
        } else {
            scene
                .family()
                .into_iter()
                .map(|i| Pose::capture(i, &nodes[i]))
                .collect()
        };
        // 多选时使用整个可见选区的包围盒。右下缩放手柄以未旋转的节点框为准。
        let footprint = if resize {
            bounds(&nodes[index])
        } else {
            initial
                .iter()
                .filter(|pose| !scene.hidden(pose.index))
                .map(|pose| scene.visual_bounds(pose.index))
                .reduce(snap::union)
                .unwrap_or_else(|| bounds(&nodes[index]))
        };
        Self {
            initial,
            focus,
            footprint,
            targets: None,
            resize,
            minimum: if hit::linear(&nodes[index]) {
                1
            } else {
                MIN_SIZE
            },
            guides: [None; 2],
            snap: [Spring::with_rate(0.0, 48.0); 2],
        }
    }

    fn displaced(&self, delta: Point) -> Rect {
        let mut r = self.footprint;
        if self.resize {
            r.width += delta.x;
            r.height += delta.y;
        } else {
            r.x += delta.x;
            r.y += delta.y;
        }
        r
    }

    pub fn apply(&mut self, scene: &mut Scene, delta: Point, zoom: f64, settings: SnapSettings) {
        let aligning = delta != Point::ZERO && (settings.snap_objects || settings.smart_guides);
        if aligning && self.targets.is_none() {
            // 首次越过拖动阈值才创建索引。按初始快照排除整批移动的成员，其后每轴二分查找。
            let mut moving = self.initial.iter().map(|p| p.index).peekable();
            self.targets = Some(snap::index((0..scene.canvas.nodes().len()).filter_map(
                |i| {
                    if moving.next_if_eq(&i).is_some() || scene.hidden(i) {
                        return None;
                    }
                    Some(scene.visual_bounds(i))
                },
            )));
        }
        let p = self.focus;
        let mut start = Point::new(self.footprint.x, self.footprint.y);
        if self.resize {
            start += Point::new(p.width as f64, p.height as f64);
        }
        let raw = start + delta;
        let step = settings.grid_size as f64;
        let grid = snap_to_grid(raw, step, (5.0 / zoom).min(step * 0.45));
        let proposed = self.displaced(delta);
        let mut lines = [None; 2];
        let mut grid_guides = [None; 2];
        let mut axes = [0_i64; 2];
        for (i, (distance, snapped, unsnapped, size)) in [
            (delta.x, grid.x, raw.x, p.width),
            (delta.y, grid.y, raw.y, p.height),
        ]
        .into_iter()
        .enumerate()
        {
            // 垂直拖拽不改变 x，点击也不会令非对齐节点跳到网格。
            let active = distance.abs() >= 0.5;
            let on_grid = active && settings.grid_snap && (snapped % step).abs() < 1e-6;
            let mut correction = if on_grid { snapped - unsnapped } else { 0.0 };
            if aligning && let Some(targets) = &self.targets {
                let mut span = snap::interval(proposed, i == 0);
                if !settings.snap_objects {
                    span[1] += correction;
                    if !self.resize {
                        span[0] += correction;
                    }
                }
                let tolerance = if active {
                    settings.guide_tolerance as f64 / zoom
                } else {
                    1e-6
                };
                let center = proposed.center();
                let cross = if i == 0 { center.y } else { center.x };
                if let Some((offset, line)) =
                    targets[i].nearest(span, cross, self.resize, tolerance)
                {
                    // 明确的对象对齐优先于网格，参考线开关不改变吸附结果。
                    if settings.snap_objects && active {
                        correction = offset;
                    }
                    lines[i] = Some(line);
                }
            }
            let amount = (distance + correction).round() as i64;
            let limited = self.resize && size.saturating_add(amount) < self.minimum && amount != 0;
            axes[i] = if limited {
                self.minimum.saturating_sub(size)
            } else {
                amount
            };
            if limited {
                lines[i] = None;
            } else if on_grid {
                grid_guides[i] = Some(snapped);
            }
            if limited || !active || (!settings.grid_snap && !settings.snap_objects) {
                self.snap[i].snap(0.);
            } else {
                self.snap[i].set_target(correction);
            }
        }
        let moved = self.displaced(Point::new(axes[0] as f64, axes[1] as f64));
        self.guides = std::array::from_fn(|i| {
            if !settings.smart_guides {
                return None;
            }
            let vertical = i == 0;
            if let Some(line) = lines[i] {
                return Some(line.segment(vertical, moved));
            }
            let [start, end] = snap::interval(moved, !vertical);
            Some((vertical, grid_guides[i]?, start, end))
        });
        for pose in &self.initial {
            let n = &mut scene.canvas.nodes_mut()[pose.index];
            if self.resize {
                n.width = pose.width.saturating_add(axes[0]);
                n.height = pose.height.saturating_add(axes[1]);
            } else {
                n.x = pose.x.saturating_add(axes[0]);
                n.y = pose.y.saturating_add(axes[1]);
            }
        }
    }

    // 手柄直接跟随输入，只对网格造成的额外偏移施加阻尼。文档始终保持整数坐标。
    pub fn interpolate(&self, index: usize, rect: &mut Rect) {
        if self
            .initial
            .binary_search_by_key(&index, |p| p.index)
            .is_err()
        {
            return;
        }
        let [dx, dy] = self.snap.map(|s| s.value() - s.target());
        if self.resize {
            rect.width = (rect.width + dx).max(0.0);
            rect.height = (rect.height + dy).max(0.0);
        } else {
            rect.x += dx;
            rect.y += dy;
        }
    }

    pub fn changed(&self, canvas: &Canvas) -> bool {
        self.initial
            .iter()
            .any(|p| *p != Pose::capture(p.index, &canvas.nodes()[p.index]))
    }

    pub fn tick(&mut self, dt: f64) -> bool {
        self.snap[0].tick(dt) | self.snap[1].tick(dt)
    }
}
