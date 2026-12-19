//! 按投影包围盒建立平衡空间索引，查找完全包含目标的最小容器。
use std::cmp::Reverse;

use crate::{Item, geometry::Rect};

type Rank = (u128, Reverse<usize>);

fn rank(rect: Rect, layer: usize) -> Rank {
    (rect.area(), Reverse(layer))
}

struct Branch {
    hull: Rect,
    low: Rank,
    high: Rank,
    children: Option<Box<[Branch; 2]>>,
}

impl Branch {
    // 只在构建空间索引时按中位数递归，深度不依赖用户的分组层级。
    fn build(ids: &mut [usize], rects: &[Rect]) -> Self {
        let sides = |r: Rect| [r.x, r.y, r.right(), r.bottom()];
        let mut mins = sides(rects[ids[0]]);
        let mut maxs = mins;
        let mut low = rank(rects[ids[0]], ids[0]);
        let mut high = low;
        for &id in &ids[1..] {
            let key = rank(rects[id], id);
            for (axis, value) in sides(rects[id]).into_iter().enumerate() {
                mins[axis] = mins[axis].min(value);
                maxs[axis] = maxs[axis].max(value);
            }
            low = low.min(key);
            high = high.max(key);
        }
        let hull = Rect {
            x: mins[0],
            y: mins[1],
            w: maxs[2] - mins[0],
            h: maxs[3] - mins[1],
        };
        let children = (ids.len() > 8).then(|| {
            // 沿四条边中变化最大的维度切分，同心而宽高各异的矩形也能有效剪枝。
            let axis = (0..4).max_by_key(|&i| maxs[i] - mins[i]).unwrap();
            let mid = ids.len() / 2;
            ids.select_nth_unstable_by_key(mid, |&i| {
                let r = rects[i];
                (sides(r)[axis], rank(r, i))
            });
            let (a, b) = ids.split_at_mut(mid);
            Box::new([Self::build(a, rects), Self::build(b, rects)])
        });
        Self {
            hull,
            low,
            high,
            children,
        }
    }

    fn nearest(&self, ids: &[usize], rects: &[Rect], target: Rect, min: Rank, best: &mut Rank) {
        if self.high <= min || self.low >= *best || !self.hull.contains(target) {
            return;
        }
        if let Some(children) = &self.children {
            let (a, b) = ids.split_at(ids.len() / 2);
            let parts = [a, b];
            let first = usize::from(children[0].low > children[1].low);
            for child in [first, 1 - first] {
                children[child].nearest(parts[child], rects, target, min, best);
            }
        } else {
            for &i in ids {
                let key = rank(rects[i], i);
                if key > min && key < *best && rects[i].contains(target) {
                    *best = key;
                }
            }
        }
    }
}

struct Index<'a> {
    ids: Vec<usize>,
    rects: &'a [Rect],
    tree: Option<Branch>,
}

impl<'a> Index<'a> {
    fn new(rects: &'a [Rect], include: impl Fn(usize) -> bool) -> Self {
        let mut ids: Vec<_> = (0..rects.len()).filter(|&i| include(i)).collect();
        let tree = (!ids.is_empty()).then(|| Branch::build(&mut ids, rects));
        Self { ids, rects, tree }
    }

    fn parent(&self, i: usize, group: bool) -> Option<usize> {
        let tree = self.tree.as_ref()?;
        let rect = self.rects[i];
        // 同范围的组，只有更靠下的层可以作为父组。一般卡片及笔迹不限图层。
        let min = rank(rect, if group { i } else { usize::MAX });
        let mut best = (u128::MAX, Reverse(usize::MAX));
        tree.nearest(&self.ids, self.rects, rect, min, &mut best);
        let Reverse(id) = best.1;
        (id != usize::MAX).then_some(id)
    }
}

/// 只对选中的容器建立索引，各节点独立查询最近父组；未选中的上级不会劫持多选。
pub(super) fn group_parents(
    items: &[Item],
    rects: &[Rect],
    eligible: &[bool],
) -> Vec<Option<usize>> {
    let groups = Index::new(rects, |i| eligible[i] && items[i].group);
    items
        .iter()
        .enumerate()
        .map(|(i, item)| groups.parent(i, item.group))
        .collect()
}

pub(super) struct Members {
    pub owner: Vec<Option<usize>>,
    pub pinned: Vec<bool>,
    pub roots: Vec<usize>,
}

impl Members {
    pub fn collect(items: &[Item], rects: &[Rect], outer: Option<usize>) -> Self {
        let eligible: Vec<_> = items
            .iter()
            .enumerate()
            .map(|(i, item)| {
                outer.map_or(item.selected, |g| {
                    rects[g].contains(rects[i]) && (!item.group || rects[i] != rects[g] || g < i)
                })
            })
            .collect();
        let mut owner = group_parents(items, rects, &eligible);
        // 压缩整个父链。即使输入是一万层嵌套组，移动量也只分发给每个图元一次。
        for i in 0..items.len() {
            if eligible[i] && owner[i].is_none() {
                owner[i] = Some(i);
            }
        }
        for i in 0..items.len() {
            let Some(mut root) = owner[i] else { continue };
            while let Some(next) = owner[root] {
                if root == next {
                    break;
                }
                root = next;
            }
            let mut child = i;
            while let Some(next) = owner[child] {
                if next == root {
                    break;
                }
                owner[child] = Some(root);
                child = next;
            }
        }
        // 位于卡片上的笔迹跟随最小容器。独立且位于所选组内的笔迹仍是可排列的图元。
        if items.iter().any(|i| i.fixed) {
            let cards = Index::new(rects, |i| {
                !items[i].fixed && (outer.is_none() || eligible[i])
            });
            for (i, item) in items.iter().enumerate() {
                if item.fixed
                    && let Some(card) = cards.parent(i, false)
                    && let Some(root) = owner[card]
                {
                    owner[i] = Some(root);
                }
            }
        }
        let mut pinned = vec![false; items.len()];
        let mut roots = Vec::new();
        for (i, &entry) in owner.iter().enumerate() {
            if let Some(root) = entry {
                pinned[root] |= items[i].locked;
                if i == root {
                    roots.push(i);
                }
            }
        }
        Self {
            owner,
            pinned,
            roots,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nearest_matches_exhaustive_minimum_for_mixed_overlaps_and_ties() {
        let mut seed = 21_u64;
        let mut sample = || {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
            ((seed >> 32) % 40) as i128
        };
        let mut rects: Vec<_> = (0..512)
            .map(|_| Rect {
                x: sample(),
                y: sample(),
                w: sample() + 1,
                h: sample() + 1,
            })
            .collect();
        rects.extend([rects[0]; 64]);
        let index = Index::new(&rects, |_| true);
        for (i, &target) in rects.iter().enumerate() {
            let brute = rects
                .iter()
                .enumerate()
                .filter(|&(j, &candidate)| {
                    candidate.contains(target) && (candidate != target || j < i)
                })
                .min_by_key(|&(j, &candidate)| rank(candidate, j))
                .map(|(j, _)| j);
            assert_eq!(index.parent(i, true), brute);
        }
    }
}
