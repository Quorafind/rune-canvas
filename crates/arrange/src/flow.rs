//! 两种流向共享层次和层内顺序，坐标与尺寸由调用方计算。

pub(super) fn layers(count: usize, links: &[[usize; 2]]) -> Vec<Vec<usize>> {
    if count == 0 {
        return Vec::new();
    }
    if links.is_empty() {
        return vec![(0..count).collect()];
    }
    let mut next = vec![Vec::new(); count];
    for &[a, b] in links {
        if a < count && b < count && a != b {
            next[a].push(b);
        }
    }
    let mut prev = vec![Vec::new(); count];
    for (a, targets) in next.iter_mut().enumerate() {
        targets.sort_unstable();
        targets.dedup();
        for &b in targets.iter() {
            prev[b].push(a);
        }
    }

    let (component, rank) = component_ranks(&next, &prev);
    let height = rank.iter().copied().max().unwrap_or_default() + 1;
    if height == 1 {
        return vec![(0..count).collect()];
    }
    let mut rows = vec![Vec::new(); height];
    for (node, &id) in component.iter().enumerate() {
        rows[rank[id]].push(node);
    }
    reduce_crossings(&mut rows, &prev, &component, &rank);
    rows
}

/// 两遍深度优先都使用显式栈，避免长链耗尽桌面或 WebAssembly 的调用栈。
fn component_ranks(next: &[Vec<usize>], prev: &[Vec<usize>]) -> (Vec<usize>, Vec<usize>) {
    let n = next.len();
    let mut seen = vec![false; n];
    let mut finished = Vec::with_capacity(n);
    let mut stack = Vec::new();
    for root in 0..n {
        if seen[root] {
            continue;
        }
        seen[root] = true;
        stack.push((root, 0));
        while let Some((node, index)) = stack.last_mut() {
            if let Some(&child) = next[*node].get(*index) {
                *index += 1;
                if !seen[child] {
                    seen[child] = true;
                    stack.push((child, 0));
                }
            } else {
                finished.push(*node);
                stack.pop();
            }
        }
    }

    let mut component = vec![usize::MAX; n];
    let mut pending = Vec::new();
    let mut rank = Vec::new();
    // Kosaraju 的第二遍按缩点图的拓扑序遍历。反向搜索遇到其他分量时，
    // 对方已经完成分层，可直接用其最长路径更新本分量，环内部不增加层数。
    for root in finished.into_iter().rev() {
        if component[root] != usize::MAX {
            continue;
        }
        let id = rank.len();
        let mut depth = 0;
        component[root] = id;
        pending.push(root);
        while let Some(node) = pending.pop() {
            for &parent in &prev[node] {
                let source = component[parent];
                if source == usize::MAX {
                    component[parent] = id;
                    pending.push(parent);
                } else if source != id {
                    depth = depth.max(rank[source] + 1);
                }
            }
        }
        rank.push(depth);
    }
    (component, rank)
}

/// 按上一层父节点的重心做稳定排序。环内各点共用一个重心，
/// 重心相同保留调用方的顺序。跨层长边不展开虚拟节点，避免长链上的平方开销。
fn reduce_crossings(
    rows: &mut [Vec<usize>],
    prev: &[Vec<usize>],
    component: &[usize],
    rank: &[usize],
) {
    let mut positions = vec![0; component.len()];
    let mut sum = vec![0u128; rank.len()];
    let mut weight = vec![0u128; rank.len()];
    for (depth, row) in rows.iter_mut().enumerate() {
        if depth > 0 && row.len() > 1 {
            for &node in row.iter() {
                let id = component[node];
                for &source in &prev[node] {
                    if rank[component[source]] + 1 == depth {
                        sum[id] += positions[source] as u128;
                        weight[id] += 1;
                    }
                }
            }
            // 每个非根分量至少有一个前驱恰好位于上一层。交叉相乘避免浮点误差。
            row.sort_by(|&a, &b| {
                let (i, j) = (component[a], component[b]);
                (sum[i] * weight[j]).cmp(&(sum[j] * weight[i]))
            });
        }
        for (position, &node) in row.iter().enumerate() {
            positions[node] = position;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::layers;

    #[test]
    fn empty_and_disconnected_inputs_keep_the_requested_order() {
        assert!(layers(0, &[[0, 1]]).is_empty());
        assert_eq!(layers(4, &[]), [vec![0, 1, 2, 3]]);
        assert_eq!(
            layers(4, &[[2, 2], [3, 4], [usize::MAX, 1]]),
            [vec![0, 1, 2, 3]]
        );
    }

    #[test]
    fn longest_path_handles_multiple_roots_shortcuts_and_isolated_nodes() {
        let links = [[5, 1], [2, 1], [1, 4], [5, 4], [4, 3]];
        assert_eq!(
            layers(6, &links),
            [vec![0, 2, 5], vec![1], vec![4], vec![3]]
        );
    }

    #[test]
    fn cycles_share_one_layer_and_do_not_swallow_their_successors() {
        let links = [
            [4, 1],
            [1, 2],
            [2, 0],
            [0, 1],
            [0, 3],
            [3, 5],
            [5, 3],
            [5, 6],
        ];
        assert_eq!(
            layers(7, &links),
            [vec![4], vec![0, 1, 2], vec![3, 5], vec![6]]
        );
    }

    #[test]
    fn uncrossing_uses_the_updated_order_of_each_previous_layer() {
        let links = [[0, 3], [1, 2], [2, 4], [3, 5]];
        assert_eq!(layers(6, &links), [vec![0, 1], vec![3, 2], vec![5, 4]]);
    }

    #[test]
    fn repeated_edges_and_input_permutations_do_not_break_barycenter_ties() {
        let mut links = [[0, 3], [2, 3], [1, 4], [2, 3], [2, 3], [4, 4]];
        let expected = [vec![0, 1, 2], vec![3, 4]];
        assert_eq!(layers(5, &links), expected);
        links.reverse();
        assert_eq!(layers(5, &links), expected);
    }

    #[test]
    fn long_chains_with_shortcuts_and_a_large_cycle_are_stack_safe() {
        let n = 25_000;
        let mut links: Vec<_> = (1..n).flat_map(|i| [[i - 1, i], [0, i]]).collect();
        let rows = layers(n, &links);
        assert_eq!(rows.len(), n);
        assert!(rows.iter().enumerate().all(|(i, row)| row == &[i]));
        links.push([n - 1, 0]);
        assert_eq!(layers(n, &links), [(0..n).collect::<Vec<_>>()]);
    }
}
