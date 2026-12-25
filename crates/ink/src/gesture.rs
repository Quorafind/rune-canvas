use std::collections::{BTreeSet, HashMap, VecDeque};
use std::sync::Arc;

use animation::{Point, Rect};
use canvas_schema::Canvas;

use crate::contour::{Knot, capsule_intersection, spine};
use crate::{Brush, Sample, Stroke, StrokeData, read, write};

const HISTORY_LIMIT: usize = 64;

/// 仅复制句柄。撤销记录与保存线程可共享尚未修改的笔迹和不可变几何。
#[derive(Debug, Clone, Default)]
struct Frame {
    strokes: Vec<Stroke>,
    selected: BTreeSet<usize>,
}

#[derive(Debug, Clone)]
enum Operation {
    Draw,
    Erase {
        at: Point,
        radius: f64,
        split: bool,
    },
    Transform {
        press: Point,
        bounds: Rect,
        resize: bool,
        toggle_on_click: Option<usize>,
        last_delta: Point,
    },
}

#[derive(Debug, Default, Clone)]
pub struct Ink {
    current: Frame,
    gesture: Option<(Operation, Frame)>,
    history: VecDeque<Frame>,
    future: Vec<Frame>,
    sequence: u64,
}

impl Ink {
    pub fn new(strokes: Vec<Stroke>) -> Self {
        let sequence = strokes
            .iter()
            .filter_map(|s| s.id.strip_prefix("rune-ink-")?.parse::<u64>().ok())
            .max()
            .unwrap_or_default();
        Self {
            current: Frame {
                strokes,
                selected: BTreeSet::new(),
            },
            sequence,
            ..Self::default()
        }
    }

    pub fn from_canvas(canvas: &Canvas) -> serde_json::Result<Self> {
        read(canvas).map(Self::new)
    }

    pub fn write_to(&self, canvas: &mut Canvas) -> serde_json::Result<()> {
        write(canvas, self.strokes())
    }

    pub fn strokes(&self) -> &[Stroke] {
        &self.current.strokes
    }

    pub fn hit(&self, point: Point, tolerance: f64) -> Option<usize> {
        self.strokes()
            .iter()
            .rposition(|s| !s.hidden && s.opacity > 0. && s.hit(point, tolerance))
    }

    pub fn selected_indices(&self) -> impl Iterator<Item = usize> + '_ {
        self.current.selected.iter().copied()
    }

    pub fn selected(&self, index: usize) -> bool {
        self.current.selected.contains(&index)
    }

    pub fn has_selection(&self) -> bool {
        !self.current.selected.is_empty()
    }

    fn group_members(&self, index: usize) -> Vec<usize> {
        let Some(stroke) = self.current.strokes.get(index) else {
            return Vec::new();
        };
        let Some(gid) = stroke.group_id.as_deref() else {
            return vec![index];
        };
        self.current
            .strokes
            .iter()
            .enumerate()
            .filter_map(|(i, s)| (s.group_id.as_deref() == Some(gid)).then_some(i))
            .collect()
    }

    pub fn select(&mut self, index: usize, additive: bool) {
        if index >= self.strokes().len() {
            return;
        }
        let members = self.group_members(index);
        if !additive {
            self.clear_selection();
            for i in members {
                self.current.selected.insert(i);
            }
            return;
        }
        let all_selected = members.iter().all(|i| self.current.selected.contains(i));
        if all_selected {
            for i in members {
                self.current.selected.remove(&i);
            }
        } else {
            for i in members {
                self.current.selected.insert(i);
            }
        }
    }

    pub fn select_rect(&mut self, area: Rect, additive: bool) {
        self.select_rect_mode(area, additive, false);
    }

    pub fn select_rect_mode(&mut self, area: Rect, additive: bool, intersect: bool) {
        if !additive {
            self.clear_selection();
        }
        let mut hit_groups: Vec<String> = Vec::new();
        for (i, stroke) in self.current.strokes.iter().enumerate() {
            if stroke.hidden {
                continue;
            }
            let matched = if intersect {
                area.intersects(stroke.bounds())
            } else {
                area.contains_rect(stroke.bounds())
            };
            if matched {
                self.current.selected.insert(i);
                if let Some(gid) = &stroke.group_id
                    && !hit_groups.contains(gid)
                {
                    hit_groups.push(gid.clone());
                }
            }
        }
        if !hit_groups.is_empty() {
            for (i, stroke) in self.current.strokes.iter().enumerate() {
                if !stroke.hidden
                    && let Some(gid) = &stroke.group_id
                    && hit_groups.iter().any(|g| g == gid)
                {
                    self.current.selected.insert(i);
                }
            }
        }
    }

    pub fn selection_snapshot(&self) -> BTreeSet<usize> {
        self.current.selected.clone()
    }

    pub fn restore_selection(&mut self, selected: BTreeSet<usize>) {
        self.current.selected = selected
            .into_iter()
            .filter(|&i| i < self.current.strokes.len())
            .collect();
    }

    pub fn preview_select_rect(
        &mut self,
        base: &BTreeSet<usize>,
        area: Option<Rect>,
        additive: bool,
        intersect: bool,
    ) {
        self.current.selected = if additive {
            base.iter()
                .copied()
                .filter(|&i| i < self.current.strokes.len())
                .collect()
        } else {
            BTreeSet::new()
        };
        if let Some(rect) = area {
            self.select_rect_mode(rect, true, intersect);
        }
    }

    pub fn has_hidden(&self) -> bool {
        self.current.strokes.iter().any(|s| s.hidden)
    }

    /// 批量设置指定笔迹的隐藏状态（写入 `stroke.hidden` 并支持撤销）。
    pub fn set_hidden(&mut self, indices: &[usize], hidden: bool) -> bool {
        if self.dragging() || indices.is_empty() {
            return false;
        }
        let mut any = false;
        for &i in indices {
            if let Some(s) = self.current.strokes.get(i)
                && s.hidden != hidden
            {
                any = true;
                break;
            }
        }
        if !any {
            return false;
        }
        let before = self.current.clone();
        for &i in indices {
            if let Some(s) = self.current.strokes.get_mut(i) {
                Arc::make_mut(&mut s.data).hidden = hidden;
                if hidden {
                    self.current.selected.remove(&i);
                }
            }
        }
        self.commit(before)
    }

    /// 一键恢复显示所有已隐藏的自由笔迹。
    pub fn show_all_hidden(&mut self) -> bool {
        if self.dragging() || !self.has_hidden() {
            return false;
        }
        let before = self.current.clone();
        for s in &mut self.current.strokes {
            if s.hidden {
                Arc::make_mut(&mut s.data).hidden = false;
            }
        }
        self.commit(before)
    }

    /// 单步调整指定笔迹（或逻辑组合）的绘制层级（delta > 0 上移，delta < 0 下移）。
    pub fn move_indices_order(&mut self, indices: &[usize], delta: isize) -> bool {
        if self.dragging() || indices.is_empty() || delta == 0 {
            return false;
        }
        let mut set: BTreeSet<usize> = indices
            .iter()
            .copied()
            .filter(|&i| i < self.current.strokes.len())
            .collect();
        if set.is_empty() {
            return false;
        }
        let len = self.current.strokes.len();
        let before = self.current.clone();
        let moved: Vec<Stroke> = set
            .iter()
            .map(|&i| self.current.strokes[i].clone())
            .collect();
        let mut remaining: Vec<Stroke> = self
            .current
            .strokes
            .iter()
            .enumerate()
            .filter(|(i, _)| !set.contains(i))
            .map(|(_, s)| s.clone())
            .collect();
        let insert_at = if delta > 0 {
            let hi = *set.iter().next_back().unwrap();
            if hi + 1 >= len {
                return false;
            }
            let target_id = self.current.strokes[hi + 1].id.clone();
            remaining
                .iter()
                .position(|s| s.id == target_id)
                .map_or(remaining.len(), |p| p + 1)
        } else {
            let lo = *set.iter().next().unwrap();
            if lo == 0 {
                return false;
            }
            let target_id = self.current.strokes[lo - 1].id.clone();
            remaining
                .iter()
                .position(|s| s.id == target_id)
                .unwrap_or(0)
        };
        let selected_ids: Vec<String> = self
            .current
            .selected
            .iter()
            .filter_map(|&i| self.current.strokes.get(i).map(|s| s.id.clone()))
            .collect();
        remaining.splice(insert_at..insert_at, moved);
        self.current.strokes = remaining;
        set.clear();
        for (i, s) in self.current.strokes.iter().enumerate() {
            if selected_ids.iter().any(|id| id == &s.id) {
                set.insert(i);
            }
        }
        self.current.selected = set;
        self.commit(before)
    }

    pub fn has_grouped_selection(&self) -> bool {
        self.current
            .selected
            .iter()
            .any(|&i| self.current.strokes.get(i).is_some_and(|s| s.group_id.is_some()))
    }

    pub fn can_group_selection(&self) -> bool {
        if self.current.selected.len() < 2 {
            return false;
        }
        let mut iter = self
            .current
            .selected
            .iter()
            .filter_map(|&i| self.current.strokes.get(i));
        let Some(first) = iter.next() else {
            return false;
        };
        let Some(gid) = first.group_id.as_deref() else {
            return true;
        };
        !iter.all(|s| s.group_id.as_deref() == Some(gid))
    }

    /// 将当前选中的 >= 2 条笔迹赋予同一逻辑 `groupId`，合为一幅可整体选中的自由绘图（可撤销）。
    pub fn group_selected(&mut self) -> bool {
        if self.dragging() || !self.can_group_selection() {
            return false;
        }
        let before = self.current.clone();
        self.sequence = self.sequence.wrapping_add(1);
        let group_id = format!("ink-grp-{}", self.sequence);
        for &i in &before.selected {
            Arc::make_mut(&mut self.current.strokes[i].data).group_id = Some(group_id.clone());
        }
        self.commit(before)
    }

    /// 拆散当前选中笔迹所属的逻辑组合，清除 `groupId` 并保留全部成员选中以便继续微调。
    pub fn ungroup_selected(&mut self) -> bool {
        if self.dragging() || !self.has_grouped_selection() {
            return false;
        }
        let target_groups: Vec<String> = self
            .current
            .selected
            .iter()
            .filter_map(|&i| self.current.strokes.get(i)?.group_id.clone())
            .collect();
        if target_groups.is_empty() {
            return false;
        }
        let before = self.current.clone();
        for (i, stroke) in self.current.strokes.iter_mut().enumerate() {
            if let Some(gid) = &stroke.group_id
                && target_groups.iter().any(|g| g == gid)
            {
                Arc::make_mut(&mut stroke.data).group_id = None;
                self.current.selected.insert(i);
            }
        }
        self.commit(before)
    }

    pub fn select_all(&mut self) {
        self.current.selected = self
            .current
            .strokes
            .iter()
            .enumerate()
            .filter_map(|(i, s)| (!s.hidden).then_some(i))
            .collect();
    }

    pub fn clear_selection(&mut self) {
        self.current.selected.clear();
    }

    pub fn selection_bounds(&self) -> Option<Rect> {
        self.selected_indices()
            .map(|i| self.strokes()[i].bounds())
            .reduce(union)
    }

    pub fn dragging(&self) -> bool {
        self.gesture.is_some()
    }

    pub fn moving_strokes(&self) -> bool {
        matches!(
            self.gesture,
            Some((Operation::Transform { resize: false, .. }, _))
        )
    }

    pub fn resizing_strokes(&self) -> bool {
        matches!(
            self.gesture,
            Some((Operation::Transform { resize: true, .. }, _))
        )
    }

    pub fn moving_delta(&self) -> Point {
        match &self.gesture {
            Some((
                Operation::Transform {
                    resize: false,
                    last_delta,
                    ..
                },
                _,
            )) => *last_delta,
            _ => Point::ZERO,
        }
    }

    pub fn set_erase_whole(&mut self, whole: bool) {
        if let Some((Operation::Erase { split, .. }, _)) = self.gesture.as_mut() {
            *split = !whole;
        }
    }

    pub fn begin(
        &mut self,
        brush: Brush,
        color: impl Into<String>,
        width: f64,
        opacity: f64,
        first: Sample,
    ) {
        self.cancel();
        if !first.point().is_finite() {
            return;
        }
        self.gesture = Some((Operation::Draw, self.current.clone()));
        self.clear_selection();
        let stroke = Stroke::new(
            next_id(&mut self.sequence),
            brush,
            color,
            width,
            opacity,
            vec![first],
        );
        self.current.strokes.push(stroke);
    }

    pub fn begin_erase(&mut self, at: Point, radius: f64) {
        self.eraser(at, radius, false);
    }
    pub fn begin_cut(&mut self, at: Point, radius: f64) {
        self.eraser(at, radius, true);
    }

    fn eraser(&mut self, at: Point, radius: f64, split: bool) {
        self.cancel();
        if !at.is_finite() || !radius.is_finite() || radius < 0. {
            return;
        }
        self.gesture = Some((Operation::Erase { at, radius, split }, self.current.clone()));
        self.clear_selection();
        self.erase(at, at, radius, split);
    }

    fn erase(&mut self, from: Point, to: Point, radius: f64, split: bool) {
        let strokes = &mut self.current.strokes;
        let touches = |s: &Stroke| !s.hidden && s.geometry().touches(from, to, radius);
        if !split {
            strokes.retain(|s| !touches(s));
            return;
        }
        let Some(first) = strokes.iter().position(touches) else {
            return;
        };
        for stroke in strokes.split_off(first) {
            if touches(&stroke) {
                let pieces = cut(&stroke, from, to, radius);
                for (i, samples) in pieces.into_iter().enumerate() {
                    let id = if i == 0 {
                        stroke.id.clone()
                    } else {
                        next_id(&mut self.sequence)
                    };
                    let mut piece = Stroke::new(
                        id,
                        stroke.brush,
                        stroke.color.clone(),
                        stroke.width,
                        stroke.opacity,
                        samples,
                    );
                    if stroke.group_id.is_some() {
                        Arc::make_mut(&mut piece.data).group_id = stroke.group_id.clone();
                    }
                    strokes.push(piece);
                }
            } else {
                strokes.push(stroke);
            }
        }
    }

    /// resize 为真时拖动右下角，左上角作为锚点。所有位移均从按下时的快照计算。
    pub fn begin_transform(&mut self, at: Point, resize: bool) {
        self.begin_transform_with_toggle(at, resize, None);
    }

    pub fn begin_transform_with_toggle(
        &mut self,
        at: Point,
        resize: bool,
        toggle_on_click: Option<usize>,
    ) {
        self.cancel();
        let Some(bounds) = self.selection_bounds() else {
            return;
        };
        if at.is_finite() {
            self.gesture = Some((
                Operation::Transform {
                    press: at,
                    bounds,
                    resize,
                    toggle_on_click,
                    last_delta: Point::ZERO,
                },
                self.current.clone(),
            ));
        }
    }

    pub fn push(&mut self, sample: Sample) {
        self.push_with_mods(sample, false);
    }

    pub fn push_with_mods(&mut self, sample: Sample, constrain: bool) {
        let point = sample.point();
        if !point.is_finite() {
            return;
        }
        let Some((operation, before)) = self.gesture.as_mut() else {
            return;
        };
        match operation {
            Operation::Draw => {
                let Some(stroke) = self.current.strokes.last_mut() else {
                    return;
                };
                let samples = &mut Arc::make_mut(&mut stroke.data).samples;
                let sample = Sample::new(point, sample.pressure, sample.time);
                if let Some(last) = samples.last()
                    && last.point().distance(point) < 1e-5
                {
                    // 抬笔时不让压力归零把单击圆点抹掉。
                    if sample.pressure <= last.pressure {
                        return;
                    }
                    samples.pop();
                }
                samples.push(sample);
                stroke.invalidate();
            }
            Operation::Erase { at, radius, split } => {
                let previous = std::mem::replace(at, point);
                let (radius, split) = (*radius, *split);
                if previous != point {
                    self.erase(previous, point, radius, split);
                }
            }
            Operation::Transform {
                press,
                bounds,
                resize,
                last_delta,
                ..
            } => {
                let mut delta = point - *press;
                if !*resize && constrain {
                    if delta.x.abs() >= delta.y.abs() {
                        delta.y = 0.0;
                    } else {
                        delta.x = 0.0;
                    }
                }
                let scale = if *resize {
                    let sx = (1. + delta.x / bounds.width.max(0.01)).clamp(0.01, 1e4);
                    let sy = (1. + delta.y / bounds.height.max(0.01)).clamp(0.01, 1e4);
                    if constrain {
                        let s = if (sx - 1.).abs() >= (sy - 1.).abs() {
                            sx
                        } else {
                            sy
                        };
                        Point::new(s, s)
                    } else {
                        Point::new(sx, sy)
                    }
                } else {
                    Point::new(1., 1.)
                };
                let offset = if *resize { Point::ZERO } else { delta };
                *last_delta = offset;
                let origin = Point::new(bounds.x, bounds.y);
                for &index in &before.selected {
                    let source = &before.strokes[index];
                    let output = &mut self.current.strokes[index];
                    transform(source, output, origin, scale, offset);
                }
            }
        }
    }

    pub fn finish(&mut self) -> bool {
        self.finish_with_moved(true)
    }

    pub fn finish_with_moved(&mut self, moved: bool) -> bool {
        let Some((op, before)) = self.gesture.take() else {
            return false;
        };
        if !moved
            && let Operation::Transform {
                toggle_on_click: Some(index),
                ..
            } = op
        {
            self.current = before;
            self.select(index, true);
            return false;
        }
        self.commit(before)
    }

    pub fn cancel(&mut self) {
        if let Some((_, before)) = self.gesture.take() {
            self.current = before;
        }
    }

    fn commit(&mut self, before: Frame) -> bool {
        if before.strokes == self.current.strokes {
            return false;
        }
        if self.history.len() == HISTORY_LIMIT {
            self.history.pop_front();
        }
        self.history.push_back(before);
        self.future.clear();
        true
    }

    pub fn can_undo(&self) -> bool {
        !self.history.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.future.is_empty()
    }

    pub fn undo(&mut self) -> bool {
        self.cancel();
        let Some(previous) = self.history.pop_back() else {
            return false;
        };
        self.future
            .push(std::mem::replace(&mut self.current, previous));
        true
    }

    pub fn redo(&mut self) -> bool {
        self.cancel();
        let Some(next) = self.future.pop() else {
            return false;
        };
        self.history
            .push_back(std::mem::replace(&mut self.current, next));
        true
    }

    pub fn clear_history(&mut self) {
        self.history.clear();
        self.future.clear();
    }

    fn style(&mut self, reshape: bool, update: impl Fn(&mut StrokeData)) -> bool {
        if self.dragging() || !self.has_selection() {
            return false;
        }
        let before = self.current.clone();
        for &i in &before.selected {
            let stroke = &mut self.current.strokes[i];
            update(Arc::make_mut(&mut stroke.data));
            if reshape {
                stroke.invalidate();
            }
        }
        self.commit(before)
    }

    pub fn recolor(&mut self, color: impl Into<String>) -> bool {
        let color = color.into();
        self.style(false, |stroke| stroke.color.clone_from(&color))
    }

    pub fn set_width(&mut self, width: f64) -> bool {
        width.is_finite() && self.style(true, |stroke| stroke.width = width.clamp(0.01, 1e6))
    }

    pub fn set_opacity(&mut self, opacity: f64) -> bool {
        opacity.is_finite() && self.style(false, |stroke| stroke.opacity = opacity.clamp(0., 1.))
    }

    pub fn delete_selected(&mut self) -> bool {
        if self.dragging() || !self.has_selection() {
            return false;
        }
        let before = self.current.clone();
        let mut i = 0;
        self.current.strokes.retain(|_| {
            let keep = !before.selected.contains(&i);
            i += 1;
            keep
        });
        self.clear_selection();
        self.commit(before)
    }

    /// 按索引批量移除笔迹并清空选区，作为一个可撤销步骤。
    pub fn remove_indices(&mut self, indices: &[usize]) -> bool {
        if self.dragging() || indices.is_empty() {
            return false;
        }
        let remove: BTreeSet<usize> = indices
            .iter()
            .copied()
            .filter(|&i| i < self.current.strokes.len())
            .collect();
        if remove.is_empty() {
            return false;
        }
        let before = self.current.clone();
        let mut i = 0;
        self.current.strokes.retain(|_| {
            let keep = !remove.contains(&i);
            i += 1;
            keep
        });
        self.clear_selection();
        self.commit(before)
    }

    /// 追加外部笔迹并设为当前选区（如跨子画布移出），作为一个可撤销步骤。
    pub fn append_strokes_selected(&mut self, strokes: Vec<Stroke>) -> bool {
        if self.dragging() || strokes.is_empty() {
            return false;
        }
        let before = self.current.clone();
        let mut existing: std::collections::HashSet<String> = self
            .current
            .strokes
            .iter()
            .map(|s| s.id.clone())
            .collect();
        self.clear_selection();
        for mut stroke in strokes {
            if stroke.id.is_empty() || existing.contains(&stroke.id) {
                let mut id = next_id(&mut self.sequence);
                while existing.contains(&id) {
                    id = next_id(&mut self.sequence);
                }
                Arc::make_mut(&mut stroke.data).id = id;
            }
            existing.insert(stroke.id.clone());
            self.current.selected.insert(self.current.strokes.len());
            self.current.strokes.push(stroke);
        }
        self.commit(before)
    }

    /// 移动按下时已冻结的成员，沿用同一个快照和撤销记录，不改变用户的显式选区。
    pub fn translate_indices(&mut self, indices: &[usize], delta: Point) -> bool {
        if delta == Point::ZERO || !delta.is_finite() {
            return false;
        }
        self.translate_each(indices.iter().map(|&i| (i, delta)))
    }

    /// 一次排列多条笔迹，保留选区和绘制顺序，整批只产生一条撤销记录。
    /// 忽略越界下标和非有限增量；同一笔迹采用最后一个有效增量，不叠加。
    pub fn move_strokes(&mut self, changes: &[(usize, Point)]) -> bool {
        let mut offsets = HashMap::new();
        for &(i, delta) in changes {
            if i < self.current.strokes.len() && delta.is_finite() {
                offsets.insert(i, delta);
            }
        }
        self.translate_each(offsets)
    }

    fn translate_each(&mut self, changes: impl IntoIterator<Item = (usize, Point)>) -> bool {
        if self.dragging() {
            return false;
        }
        let mut before = None;
        for (i, delta) in changes {
            if delta == Point::ZERO || i >= self.current.strokes.len() {
                continue;
            }
            let snapshot = before.get_or_insert_with(|| self.current.clone());
            let source = &snapshot.strokes[i];
            // 两个有限浮点数相加也可能溢出。整笔跳过，避免部分采样失真。
            if source
                .samples
                .iter()
                .any(|p| !(p.point() + delta).is_finite())
            {
                continue;
            }
            transform(
                source,
                &mut self.current.strokes[i],
                Point::ZERO,
                Point::new(1., 1.),
                delta,
            );
        }
        before.is_some_and(|snapshot| self.commit(snapshot))
    }

    pub fn duplicate_selected(&mut self) -> bool {
        if self.dragging() || !self.has_selection() {
            return false;
        }
        self.append(&self.copy_selected(), Point::new(20., 20.))
    }

    /// 克隆指定索引的笔迹并精确平移 offset，保留组内独立 groupId，选区切换到新副本。
    pub fn duplicate_indices_by(&mut self, indices: &[usize], offset: Point) -> bool {
        if self.dragging() || indices.is_empty() || !offset.is_finite() {
            return false;
        }
        let mut set = BTreeSet::new();
        for &i in indices {
            if i < self.current.strokes.len() {
                set.insert(i);
            }
        }
        if set.is_empty() {
            return false;
        }
        let picked: Vec<Stroke> = set
            .into_iter()
            .map(|i| self.current.strokes[i].clone())
            .collect();
        self.append(&picked, offset)
    }

    /// 保留选中笔画之间的绘制次序，共享冻结的采样与几何。
    pub fn copy_selected(&self) -> Vec<Stroke> {
        self.selected_indices()
            .map(|i| self.strokes()[i].clone())
            .collect()
    }

    /// 将整组选框中心移到 at。粘贴后的笔迹使用新的 ID，并成为当前选区。
    pub fn paste(&mut self, strokes: &[Stroke], at: Point) -> bool {
        if self.dragging() || !at.is_finite() || strokes.iter().any(|s| s.samples.is_empty()) {
            return false;
        }
        let Some(bounds) = strokes.iter().map(Stroke::bounds).reduce(union) else {
            return false;
        };
        self.append(strokes, at - bounds.center())
    }

    fn append(&mut self, strokes: &[Stroke], offset: Point) -> bool {
        let before = self.current.clone();
        self.clear_selection();
        let mut group_map: HashMap<String, String> = HashMap::new();
        for source in strokes {
            let mut copy = source.clone();
            transform(source, &mut copy, Point::ZERO, Point::new(1., 1.), offset);
            let mut id = next_id(&mut self.sequence);
            if id == source.id {
                id = next_id(&mut self.sequence);
            }
            let data = Arc::make_mut(&mut copy.data);
            data.id = id;
            if let Some(old_gid) = source.group_id.as_ref() {
                let new_gid = group_map
                    .entry(old_gid.clone())
                    .or_insert_with(|| {
                        self.sequence = self.sequence.wrapping_add(1);
                        format!("ink-grp-{}", self.sequence)
                    })
                    .clone();
                data.group_id = Some(new_gid);
            }
            self.current.selected.insert(self.current.strokes.len());
            self.current.strokes.push(copy);
        }
        self.commit(before)
    }

    pub fn bring_to_front(&mut self) -> bool {
        self.reorder(true)
    }
    pub fn send_to_back(&mut self) -> bool {
        self.reorder(false)
    }
    /// 用历史快照整体替换笔迹集合，作为一个可撤销步骤。
    pub fn replace_strokes(&mut self, strokes: Vec<Stroke>) -> bool {
        if self.dragging() || self.current.strokes == strokes {
            return false;
        }
        let before = self.current.clone();
        self.current = Frame {
            strokes,
            selected: BTreeSet::new(),
        };
        self.commit(before)
    }
    fn reorder(&mut self, front: bool) -> bool {
        if self.dragging() || !self.has_selection() {
            return false;
        }
        let before = self.current.clone();
        self.current.strokes.clear();
        self.clear_selection();
        for selected in [!front, front] {
            for (i, stroke) in before.strokes.iter().enumerate() {
                if before.selected.contains(&i) == selected {
                    if selected {
                        self.current.selected.insert(self.current.strokes.len());
                    }
                    self.current.strokes.push(stroke.clone());
                }
            }
        }
        self.commit(before)
    }
}

fn next_id(sequence: &mut u64) -> String {
    *sequence = sequence.wrapping_add(1);
    format!("rune-ink-{sequence}")
}

fn transform(source: &Stroke, output: &mut Stroke, origin: Point, scale: Point, offset: Point) {
    if offset == Point::ZERO && scale == Point::new(1., 1.) {
        output.clone_from(source);
        return;
    }
    let target = Arc::make_mut(&mut output.data);
    for (a, b) in source.samples.iter().zip(&mut target.samples) {
        b.x = origin.x + (a.x - origin.x) * scale.x + offset.x;
        b.y = origin.y + (a.y - origin.y) * scale.y + offset.y;
    }
    target.width = (source.width * (scale.x * scale.y).sqrt()).clamp(0.01, 1e6);
    output.invalidate();
}

pub(super) fn union(a: Rect, b: Rect) -> Rect {
    let (x, y) = (a.x.min(b.x), a.y.min(b.y));
    Rect::new(
        x,
        y,
        (a.x + a.width).max(b.x + b.width) - x,
        (a.y + a.height).max(b.y + b.height) - y,
    )
}

#[derive(Clone, Copy)]
struct Split {
    source: f64,
    point: Point,
}

impl Split {
    fn between(a: Knot, b: Knot, t: f64) -> Self {
        Self {
            source: a.source + (b.source - a.source) * t,
            point: a.point + (b.point - a.point) * t,
        }
    }

    fn sample(self, raw: &[Sample]) -> Sample {
        let i = (self.source.floor() as usize).min(raw.len() - 1);
        let t = self.source.fract();
        let a = raw[i];
        let b = raw[(i + 1).min(raw.len() - 1)];
        let pressure = match (a.pressure, b.pressure) {
            _ if t == 0. => a.pressure,
            (Some(p), Some(q)) => Some(p + (q - p) * t),
            (p, q) => p.or(q),
        };
        Sample::new(self.point, pressure, a.time + (b.time - a.time) * t)
    }
}

/// 仅给切口生成新采样，避免连续擦除时反复对整条曲线重采样导致其它区域变形。
fn piece(raw: &[Sample], start: Split, end: Split) -> Option<Vec<Sample>> {
    if end.source - start.source <= 1e-8 {
        return None;
    }
    let from = start.source.floor() as usize + 1;
    let to = end.source.ceil() as usize;
    let mut out = Vec::with_capacity(to - from + 2);
    out.push(start.sample(raw));
    out.extend_from_slice(&raw[from..to]);
    out.push(end.sample(raw));
    Some(out)
}

/// 在实际绘制的平滑中心线上求进出擦除区的参数。稀疏采样的弧线会偏离折线很多。
fn cut(stroke: &Stroke, from: Point, to: Point, radius: f64) -> Vec<Vec<Sample>> {
    let mut result = Vec::new();
    let path = spine(stroke);
    let Some(&first) = path.first() else {
        return result;
    };
    let mut start = Split::between(first, first, 0.);
    let nib = if stroke.brush == Brush::Pen {
        0.55
    } else {
        0.5
    };
    for pair in path.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let Some((t0, t1)) =
            capsule_intersection(a.point, b.point, from, to, radius + stroke.width * nib)
        else {
            continue;
        };
        result.extend(piece(&stroke.samples, start, Split::between(a, b, t0)));
        start = Split::between(a, b, t1);
    }
    if let Some(&last) = path.last() {
        result.extend(piece(
            &stroke.samples,
            start,
            Split::between(last, last, 1.),
        ));
    }
    result
}
