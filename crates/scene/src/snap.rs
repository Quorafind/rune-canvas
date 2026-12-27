//! 吸附半径以屏幕逻辑点定义，目标和返回的参考线均在世界坐标中。
use animation::Rect;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SnapSettings {
    pub grid_snap: bool,
    pub grid_size: i64,
    pub smart_guides: bool,
    pub snap_objects: bool,
    pub guide_tolerance: i64,
    pub snap_ports: bool,
}

impl Default for SnapSettings {
    fn default() -> Self {
        Self {
            grid_snap: true,
            grid_size: 20,
            smart_guides: true,
            snap_objects: true,
            guide_tolerance: 6,
            snap_ports: true,
        }
    }
}

impl SnapSettings {
    pub(super) fn effective(mut self, bypass: bool) -> Self {
        self.grid_size = self.grid_size.clamp(4, 160);
        self.guide_tolerance = self.guide_tolerance.clamp(2, 24);
        if bypass {
            self.grid_snap = false;
            self.snap_objects = false;
            self.smart_guides = false;
            self.snap_ports = false;
        }
        self
    }
}

pub(super) fn union(a: Rect, b: Rect) -> Rect {
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    Rect::new(
        x,
        y,
        (a.x + a.width).max(b.x + b.width) - x,
        (a.y + a.height).max(b.y + b.height) - y,
    )
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuideKind {
    Edge,
    Center,
    Grid,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GuideLine {
    pub vertical: bool,
    pub axis: f64,
    pub start: f64,
    pub end: f64,
    pub kind: GuideKind,
}

pub(super) fn interval(rect: Rect, x_axis: bool) -> [f64; 2] {
    if x_axis {
        [rect.x, rect.x + rect.width]
    } else {
        [rect.y, rect.y + rect.height]
    }
}

#[derive(Clone, Copy)]
pub(super) struct Line {
    at: f64,
    start: f64,
    end: f64,
}

impl Line {
    fn cross(self) -> f64 {
        (self.start + self.end) * 0.5
    }

    pub fn segment(self, vertical: bool, rect: Rect, kind: GuideKind) -> GuideLine {
        let [start, end] = interval(rect, !vertical);
        GuideLine {
            vertical,
            axis: self.at,
            start: start.min(self.start),
            end: end.max(self.end),
            kind,
        }
    }
}

#[derive(Default)]
pub(super) struct Axis {
    edges: Vec<Line>,
    centers: Vec<Line>,
}

impl Axis {
    fn add(&mut self, rect: Rect, x: bool) {
        let [a, b] = interval(rect, x);
        let [start, end] = interval(rect, !x);
        let line = |at| Line { at, start, end };
        self.edges.extend([line(a), line(b)]);
        self.centers.push(line((a + b) * 0.5));
    }

    fn prepare(&mut self) {
        // 同列/同行按另一轴中心排序，避免吸到相同坐标上距选区很远的对象。
        for entries in [&mut self.edges, &mut self.centers] {
            entries.sort_unstable_by(|a, b| {
                a.at.total_cmp(&b.at)
                    .then_with(|| a.cross().total_cmp(&b.cross()))
            });
        }
    }

    fn nearest_in(
        lines: &[Line],
        values: &[f64],
        cross: f64,
        tolerance: f64,
    ) -> Option<(f64, Line)> {
        let mut best = None;
        let mut limit = (tolerance, f64::INFINITY);
        for &at in values {
            let i = lines.partition_point(|l| l.at < at);
            for reference in &lines[i.saturating_sub(1)..(i + 1).min(lines.len())] {
                let delta = reference.at - at;
                if delta.abs() > limit.0 {
                    continue;
                }
                let slot = lines.partition_point(|l| {
                    l.at < reference.at || (l.at == reference.at && l.cross() < cross)
                });
                for line in &lines[slot.saturating_sub(1)..(slot + 1).min(lines.len())] {
                    let score = (delta.abs(), (line.cross() - cross).abs());
                    if line.at == reference.at && score < limit {
                        limit = score;
                        best = Some((delta, *line));
                    }
                }
            }
        }
        best
    }

    pub fn nearest_edge(
        &self,
        [low, high]: [f64; 2],
        cross: f64,
        resize_side: Option<bool>,
        tolerance: f64,
    ) -> Option<(f64, Line)> {
        match resize_side {
            Some(false) => Self::nearest_in(&self.edges, &[low], cross, tolerance),
            Some(true) => Self::nearest_in(&self.edges, &[high], cross, tolerance),
            None => Self::nearest_in(&self.edges, &[low, high], cross, tolerance),
        }
    }

    pub fn nearest_center(
        &self,
        [low, high]: [f64; 2],
        cross: f64,
        resize: bool,
        tolerance: f64,
    ) -> Option<(f64, Line)> {
        if resize {
            None
        } else {
            Self::nearest_in(&self.centers, &[(low + high) * 0.5], cross, tolerance)
        }
    }

    /// 边缘对齐另一边缘，中心只对齐中心。缩放时仅移动被拖拽的一侧边。
    pub fn nearest(
        &self,
        span: [f64; 2],
        cross: f64,
        resize_side: Option<bool>,
        tolerance: f64,
    ) -> Option<(f64, Line, GuideKind)> {
        let edge = self.nearest_edge(span, cross, resize_side, tolerance);
        let center = self.nearest_center(span, cross, resize_side.is_some(), tolerance);
        match (edge, center) {
            (Some((ed, el)), Some((cd, cl))) => {
                let es = (ed.abs(), (el.cross() - cross).abs());
                let cs = (cd.abs(), (cl.cross() - cross).abs());
                if cs < es {
                    Some((cd, cl, GuideKind::Center))
                } else {
                    Some((ed, el, GuideKind::Edge))
                }
            }
            (Some((d, l)), None) => Some((d, l, GuideKind::Edge)),
            (None, Some((d, l))) => Some((d, l, GuideKind::Center)),
            (None, None) => None,
        }
    }
}

pub(super) fn index(targets: impl Iterator<Item = Rect>) -> Box<[Axis; 2]> {
    let mut axes = Box::<[Axis; 2]>::default();
    for rect in targets {
        axes[0].add(rect, true);
        axes[1].add(rect, false);
    }
    for axis in axes.iter_mut() {
        axis.prepare();
    }
    axes
}

/// 连线期间节点不移动，按长轴中位数一次划分包围盒树。只索引可见候选，
/// 每次移针只对命中的叶片做精确端口测试。
pub(super) struct Targets {
    items: Vec<(usize, Rect)>,
    root: Branch,
}

struct Branch {
    bounds: Rect,
    children: Option<Box<[Branch; 2]>>,
}

impl Branch {
    fn build(items: &mut [(usize, Rect)]) -> Self {
        let bounds = items
            .iter()
            .map(|&(_, rect)| rect)
            .reduce(union)
            .unwrap_or_default();
        let children = (items.len() > 12).then(|| {
            let axis = |r: Rect| {
                if bounds.width >= bounds.height {
                    r.center().x
                } else {
                    r.center().y
                }
            };
            let middle = items.len() / 2;
            items.select_nth_unstable_by(middle, |a, b| axis(a.1).total_cmp(&axis(b.1)));
            let (left, right) = items.split_at_mut(middle);
            Box::new([Self::build(left), Self::build(right)])
        });
        Self { bounds, children }
    }

    fn visit(&self, items: &[(usize, Rect)], area: Rect, f: &mut impl FnMut(usize)) {
        if !self.bounds.intersects(area) {
            return;
        }
        if let Some(children) = &self.children {
            let (left, right) = items.split_at(items.len() / 2);
            children[0].visit(left, area, f);
            children[1].visit(right, area, f);
        } else {
            for &(i, bounds) in items {
                if bounds.intersects(area) {
                    f(i);
                }
            }
        }
    }
}

impl Targets {
    pub fn new(mut items: Vec<(usize, Rect)>) -> Box<Self> {
        Box::new(Self {
            root: Branch::build(&mut items),
            items,
        })
    }

    pub fn visit(&self, area: Rect, mut f: impl FnMut(usize)) {
        self.root.visit(&self.items, area, &mut f);
    }
}
