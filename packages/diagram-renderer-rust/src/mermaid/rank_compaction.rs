// Tight-tree ranks and negative-cut exchanges, matching the TypeScript ranker.
pub(super) fn compact(rank: &mut [usize], edges: &[(usize, usize)], mut work: usize) -> Option<()> {
    let mut charge = |n| {
        work = work.checked_sub(n)?;
        Some(())
    };
    let mut ranks: Vec<i64> = rank.iter().map(|&r| r as i64).collect();
    let mut tree = std::collections::BTreeSet::new();
    let mut connected = vec![false; rank.len()];
    let mut components = Vec::new();
    for seed in 0..rank.len() {
        if connected[seed] {
            continue;
        }
        let mut member = vec![false; rank.len()];
        member[seed] = true;
        let mut component = vec![seed];
        loop {
            charge(edges.len() + component.len())?;
            let boundary = edges
                .iter()
                .enumerate()
                .filter(|(_, (a, b))| member[*a] != member[*b])
                .min_by_key(|(_, (a, b))| ranks[*b] - ranks[*a] - 1);
            let Some((i, &(a, b))) = boundary else {
                break;
            };
            let slack = ranks[b] - ranks[a] - 1;
            let shift = if member[a] { slack } else { -slack };
            for &id in &component {
                ranks[id] += shift;
            }
            let next = if member[a] { b } else { a };
            member[next] = true;
            component.push(next);
            tree.insert(i);
        }
        for &id in &component {
            connected[id] = true;
        }
        components.push(component);
    }
    // Bound degenerate exchanges as well as charging all scans to the work budget.
    for _ in 0..rank.len().saturating_mul(edges.len()).saturating_mul(4) {
        let mut exchange = None;
        for &leaving in &tree {
            charge(rank.len() + tree.len() + edges.len() * 2)?;
            let mut adjacency = vec![Vec::new(); rank.len()];
            for &i in &tree {
                if i == leaving {
                    continue;
                }
                let (a, b) = edges[i];
                adjacency[a].push(b);
                adjacency[b].push(a);
            }
            let mut side = vec![false; rank.len()];
            let mut queue = vec![edges[leaving].1];
            side[queue[0]] = true;
            let mut cursor = 0;
            while cursor < queue.len() {
                for &next in &adjacency[queue[cursor]] {
                    if !side[next] {
                        side[next] = true;
                        queue.push(next);
                    }
                }
                cursor += 1;
            }
            let mut cut = 0;
            let mut entering = None;
            let mut delta = i64::MAX;
            for (i, &(a, b)) in edges.iter().enumerate() {
                if side[a] == side[b] {
                    continue;
                }
                cut += if side[b] { 1 } else { -1 };
                if side[a] {
                    let slack = ranks[b] - ranks[a] - 1;
                    if slack < delta {
                        delta = slack;
                        entering = Some(i);
                    }
                }
            }
            if cut < 0
                && let Some(entering) = entering
            {
                for id in queue {
                    ranks[id] += delta;
                }
                exchange = Some((leaving, entering));
                break;
            }
        }
        let Some((leaving, entering)) = exchange else {
            break;
        };
        tree.remove(&leaving);
        tree.insert(entering);
    }
    for component in components {
        let min = component.iter().map(|&id| ranks[id]).min()?;
        for id in component {
            rank[id] = (ranks[id] - min) as usize;
        }
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::compact;
    #[test]
    fn every_four_node_dag_has_minimum_total_edge_span() {
        let possible = [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)];
        for mask in 0..64 {
            let edges: Vec<_> = possible
                .iter()
                .enumerate()
                .filter(|(i, _)| mask & (1 << i) != 0)
                .map(|(_, e)| *e)
                .collect();
            let mut rank = [0; 4];
            for &(a, b) in &edges {
                rank[b] = rank[b].max(rank[a] + 1);
            }
            compact(&mut rank, &edges, 1_000_000).unwrap();
            let optimum = (0..256)
                .filter_map(|candidate| {
                    let r: [usize; 4] = std::array::from_fn(|i| (candidate >> (i * 2)) & 3);
                    edges
                        .iter()
                        .all(|&(a, b)| r[b] > r[a])
                        .then(|| edges.iter().map(|&(a, b)| r[b] - r[a]).sum::<usize>())
                })
                .min()
                .unwrap();
            assert!(edges.iter().all(|&(a, b)| rank[b] > rank[a]));
            assert_eq!(
                edges.iter().map(|&(a, b)| rank[b] - rank[a]).sum::<usize>(),
                optimum,
                "DAG {mask}"
            );
        }
        assert!(compact(&mut [0, 1], &[(0, 1)], 0).is_none());
    }
}
