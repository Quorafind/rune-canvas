use animation::{Point, Rect, Spring, snap_to_grid};
use canvas_schema::{Canvas, Node, NodeKind};

use crate::{
    Change, Scene, SnapSettings, hit,
    snap::{self, Axis, GuideKind, GuideLine},
};

const MIN_SIZE: i64 = 16;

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
    base_initial: Vec<Pose>,
    pub guides: [Vec<GuideLine>; 2],
    pub focus: Pose,
    footprint: Rect,
    targets: Option<Box<[Axis; 2]>>,
    resize: bool,
    minimum: i64,
    snap: [Spring; 2],
    last_axes: [i64; 2],
}

impl Scene {
    /// 当前是否处于节点平移手势，若是则返回所有参与平移的节点索引（含组内成员及脑图子树）。
    pub fn moving_node_indices(&self) -> Option<Vec<usize>> {
        let drag = self.gesture.as_ref()?;
        match &drag.action {
            crate::Action::Transform(t) if !t.resize => {
                Some(t.initial.iter().map(|p| p.index).collect())
            }
            _ => None,
        }
    }

    /// 返回当前平移手势的主节点索引。
    pub fn moving_focus_index(&self) -> Option<usize> {
        let drag = self.gesture.as_ref()?;
        match &drag.action {
            crate::Action::Transform(t) if !t.resize => Some(t.focus.index),
            _ => None,
        }
    }

    /// 返回当前是否处于节点缩放手势。
    pub fn resizing(&self) -> bool {
        matches!(
            self.action(),
            Some(crate::Action::Transform(t)) if t.resize
        )
    }

    /// 返回当前平移手势经过吸附与轴向锁定后的整数世界位移。
    pub fn moving_delta(&self) -> Point {
        match self.action() {
            Some(crate::Action::Transform(t)) if !t.resize => {
                Point::new(t.last_axes[0] as f64, t.last_axes[1] as f64)
            }
            _ => Point::ZERO,
        }
    }

    /// 若节点正参与平移手势，返回其按下时的初始世界矩形（用于 Alt 复制预览原件位置）。
    pub fn moving_initial_rect(&self, index: usize) -> Option<Rect> {
        let Some(crate::Action::Transform(t)) = self.action() else {
            return None;
        };
        if t.resize {
            return None;
        }
        let pos = t.initial.binary_search_by_key(&index, |p| p.index).ok()?;
        let p = t.initial[pos];
        let mut rect = Rect::new(p.x as f64, p.y as f64, p.width as f64, p.height as f64);
        if let Some(s) = self.folds.get(&index) {
            rect.height -= (rect.height - 40.0).max(0.0) * s.value();
        }
        Some(rect)
    }

    /// 脑图模式下按住拖动修饰键时动态附加/撤销随行子树节点，确保松开修饰键后额外节点无损复位。
    pub fn set_drag_extra_nodes(&mut self, extra: &[usize]) {
        let Some(mut drag) = self.gesture.take() else {
            return;
        };
        if let crate::Action::Transform(t) = &mut drag.action
            && !t.resize
        {
            t.set_extra_nodes(self, extra);
        }
        self.gesture = Some(drag);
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
        let base_initial = initial.clone();
        Self {
            initial,
            base_initial,
            focus,
            footprint,
            targets: None,
            resize,
            minimum: if hit::linear(&nodes[index]) {
                1
            } else {
                MIN_SIZE
            },
            guides: [Vec::new(), Vec::new()],
            snap: [Spring::with_rate(0.0, 48.0); 2],
            last_axes: [0, 0],
        }
    }

    pub fn set_extra_nodes(&mut self, scene: &mut Scene, extra: &[usize]) {
        let mut desired: Vec<usize> = self.base_initial.iter().map(|p| p.index).collect();
        for &idx in extra {
            if idx < scene.canvas.nodes().len() && !desired.contains(&idx) {
                desired.push(idx);
            }
        }
        desired.sort_unstable();
        if self.initial.len() == desired.len()
            && self
                .initial
                .iter()
                .zip(&desired)
                .all(|(p, &idx)| p.index == idx)
        {
            return;
        }
        // 先还原旧集合中的节点到初始位，再重建新集合并按最近一次位移应用，保证不产生累积漂移。
        for pose in &self.initial {
            let n = &mut scene.canvas.nodes_mut()[pose.index];
            n.x = pose.x;
            n.y = pose.y;
        }
        let nodes = scene.canvas.nodes();
        self.initial = desired
            .into_iter()
            .map(|i| Pose::capture(i, &nodes[i]))
            .collect();
        self.footprint = self
            .initial
            .iter()
            .filter(|pose| !scene.hidden(pose.index))
            .map(|pose| scene.visual_bounds(pose.index))
            .reduce(snap::union)
            .unwrap_or_else(|| bounds(&nodes[self.focus.index]));
        self.targets = None;
        for pose in &self.initial {
            let n = &mut scene.canvas.nodes_mut()[pose.index];
            n.x = pose.x.saturating_add(self.last_axes[0]);
            n.y = pose.y.saturating_add(self.last_axes[1]);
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

    pub fn apply(
        &mut self,
        scene: &mut Scene,
        mut delta: Point,
        zoom: f64,
        settings: SnapSettings,
        axis_lock: bool,
        keep_aspect: bool,
    ) {
        if !self.resize && axis_lock {
            if delta.x.abs() >= delta.y.abs() {
                delta.y = 0.0;
            } else {
                delta.x = 0.0;
            }
        }
        let aspect = if self.resize && keep_aspect && self.focus.width > 0 && self.focus.height > 0
        {
            let fw = self.focus.width as f64;
            let fh = self.focus.height as f64;
            let rx = ((fw + delta.x) / fw - 1.0).abs();
            let ry = ((fh + delta.y) / fh - 1.0).abs();
            let x_primary = rx >= ry;
            let factor = if x_primary {
                (fw + delta.x) / fw
            } else {
                (fh + delta.y) / fh
            };
            let min_factor = (self.minimum as f64 / fw).max(self.minimum as f64 / fh);
            let clamped = factor.max(min_factor);
            delta = Point::new(fw * clamped - fw, fh * clamped - fh);
            Some((fw, fh, x_primary, min_factor))
        } else {
            None
        };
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
        let mut object_hit = [false; 2];
        let mut grid_guides = [None; 2];
        let mut axes = [0_i64; 2];
        let mut limited_axes = [false; 2];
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
                if let Some((offset, _, _)) =
                    targets[i].nearest(span, cross, self.resize, tolerance)
                {
                    // 明确的对象对齐优先于网格，参考线开关不改变吸附结果。
                    if settings.snap_objects && active {
                        correction = offset;
                    }
                    object_hit[i] = true;
                }
            }
            let amount = (distance + correction).round() as i64;
            let limited = self.resize && size.saturating_add(amount) < self.minimum && amount != 0;
            limited_axes[i] = limited;
            axes[i] = if limited {
                self.minimum.saturating_sub(size)
            } else {
                amount
            };
            if !limited && on_grid && !object_hit[i] {
                grid_guides[i] = Some(snapped);
            }
            if limited || !active || (!settings.grid_snap && !settings.snap_objects) {
                self.snap[i].snap(0.);
            } else {
                self.snap[i].set_target(correction);
            }
        }
        if let Some((fw, fh, x_primary, min_factor)) = aspect {
            let factor = if x_primary {
                ((fw + axes[0] as f64) / fw).max(min_factor)
            } else {
                ((fh + axes[1] as f64) / fh).max(min_factor)
            };
            axes[0] = ((fw * factor).round() as i64).max(self.minimum) - p.width;
            axes[1] = ((fh * factor).round() as i64).max(self.minimum) - p.height;
        }
        self.last_axes = axes;
        let moved = self.displaced(Point::new(axes[0] as f64, axes[1] as f64));
        self.guides = std::array::from_fn(|i| {
            let mut out = Vec::new();
            if !settings.smart_guides || limited_axes[i] {
                return out;
            }
            let vertical = i == 0;
            let distance = if vertical { delta.x } else { delta.y };
            let active = distance.abs() >= 0.5;
            if aligning && let Some(targets) = &self.targets {
                let span = snap::interval(moved, vertical);
                let center = moved.center();
                let cross = if vertical { center.y } else { center.x };
                let tol = settings.guide_tolerance as f64 / zoom;
                let edge_tol = if active { tol } else { 1e-6 };
                let center_tol = if active { tol.max(0.501) } else { 0.501 };
                let edge = targets[i].nearest_edge(span, cross, self.resize, edge_tol);
                let ctr = targets[i].nearest_center(span, cross, self.resize, center_tol);
                match (edge, ctr) {
                    (Some((ed, el)), Some((cd, cl))) => {
                        let edge_first = ed.abs() <= cd.abs();
                        if edge_first {
                            out.push(el.segment(vertical, moved, GuideKind::Edge));
                            if cd.abs() <= 0.501 {
                                out.push(cl.segment(vertical, moved, GuideKind::Center));
                            }
                        } else {
                            out.push(cl.segment(vertical, moved, GuideKind::Center));
                            if ed.abs() <= 0.501 {
                                out.push(el.segment(vertical, moved, GuideKind::Edge));
                            }
                        }
                    }
                    (Some((_, el)), None) => out.push(el.segment(vertical, moved, GuideKind::Edge)),
                    (None, Some((_, cl))) => {
                        out.push(cl.segment(vertical, moved, GuideKind::Center))
                    }
                    (None, None) => {}
                }
            }
            if out.is_empty() && let Some(at) = grid_guides[i] {
                let [start, end] = snap::interval(moved, !vertical);
                out.push(GuideLine {
                    vertical,
                    axis: at,
                    start,
                    end,
                    kind: GuideKind::Grid,
                });
            }
            out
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
