//! Remove complete drawing objects while retaining surviving part dependencies.
use super::super::drawings;
use super::*;
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn alternate(node: &Element) -> bool {
    node.namespace == MC && node.tag.rsplit(':').next() == Some("AlternateContent")
}
fn depth_limit(depth: usize) -> Result<(), String> {
    if depth > 256 {
        Err("Drawing exceeds its editing depth limit".into())
    } else {
        Ok(())
    }
}
fn scan(
    nodes: &[Node],
    ordinal: &mut usize,
    groups: &mut Vec<(std::ops::Range<usize>, bool)>,
    depth: usize,
) -> Result<(), String> {
    depth_limit(depth)?;
    for node in nodes {
        let Node::Element(node) = node else { continue };
        if is_anchor(node) {
            *ordinal += 1;
        }
        let first = *ordinal;
        if alternate(node) {
            let mut single = true;
            for branch in children(node) {
                let start = *ordinal;
                scan(&branch.children, ordinal, groups, depth + 1)?;
                single &= *ordinal - start <= 1;
            }
            if first != *ordinal {
                groups.push((first..*ordinal, single));
            }
        } else {
            scan(&node.children, ordinal, groups, depth + 1)?;
        }
    }
    Ok(())
}
fn remove(nodes: &mut Vec<Node>, ordinal: &mut usize, removed: &BTreeSet<usize>) {
    nodes.retain_mut(|node| {
        let Node::Element(node) = node else {
            return true;
        };
        if is_anchor(node) {
            let index = *ordinal;
            *ordinal += 1;
            if removed.contains(&index) {
                *ordinal += drawings::walk(&node.children)
                    .filter(|n| is_anchor(n))
                    .count();
                return false;
            }
        }
        let first = *ordinal;
        remove(&mut node.children, ordinal, removed);
        !(alternate(node)
            && first != *ordinal
            && drawings::walk(&node.children).all(|n| !is_anchor(n)))
    });
}
fn references<'a>(
    nodes: &'a [Node],
    scopes: &mut Vec<&'a Element>,
    found: &mut BTreeSet<String>,
) -> Result<(), String> {
    depth_limit(scopes.len())?;
    for node in nodes {
        let Node::Element(node) = node else { continue };
        scopes.push(node);
        for (key, value) in &node.attrs {
            if let Some((prefix, _)) = key.split_once(':') {
                let declaration = format!("xmlns:{prefix}");
                if scopes
                    .iter()
                    .rev()
                    .find_map(|scope| attr(scope, &declaration))
                    == Some(REL)
                {
                    found.insert(value.clone());
                }
            }
        }
        references(&node.children, scopes, found)?;
        scopes.pop();
    }
    Ok(())
}
impl Drawing {
    /// Delete anchors by their original document-order indices. A single-object
    /// AlternateContent wrapper is one logical object: all its representations
    /// are removed together. The returned indices include those alternatives.
    /// Ambiguous partial multi-object alternatives, invalid indices and exhausted
    /// budgets fail atomically. Unreferenced deleted assets leave the part graph;
    /// shared assets, surviving object XML and unrelated relationships remain.
    pub fn remove_objects(
        &mut self,
        indices: &[usize],
        work: &mut usize,
    ) -> Result<Vec<usize>, String> {
        if indices.is_empty() {
            return Ok(Vec::new());
        }
        *work = work
            .checked_sub(indices.len().saturating_mul(32))
            .ok_or("Drawing exceeds its editing limit")?;
        let (_, bytes) = self
            .parts
            .get(&self.root)
            .ok_or("Missing drawing root part")?;
        let mut nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let mut count = 0;
        let mut groups = Vec::new();
        scan(&nodes, &mut count, &mut groups, 0)?;
        let mut removed: BTreeSet<_> = indices.iter().copied().collect();
        if removed.iter().any(|i| *i >= count) {
            return Err("Unknown drawing object".into());
        }
        // Outer alternatives expand before inner ones. Never discard a sibling
        // just because it shares an alternate-representation wrapper.
        for (range, single) in groups.into_iter().rev() {
            if removed.range(range.clone()).next().is_none() {
                continue;
            }
            if !single && range.clone().any(|i| !removed.contains(&i)) {
                return Err("Cannot remove part of a multi-object alternate drawing".into());
            }
            removed.extend(range);
        }
        let mut old_refs = BTreeSet::new();
        references(&nodes, &mut Vec::new(), &mut old_refs)?;
        remove(&mut nodes, &mut 0, &removed);
        let mut live_refs = BTreeSet::new();
        references(&nodes, &mut Vec::new(), &mut live_refs)?;
        old_refs.retain(|id| !live_refs.contains(id));
        let mut next = self.clone();
        next.parts
            .get_mut(&self.root)
            .ok_or("Missing drawing root part")?
            .1 = Arc::new(drawings::serialize(&nodes, work)?.into_bytes());
        let rel_name = rel_path(&self.root);
        if let Some((_, bytes)) = next.parts.get_mut(&rel_name) {
            let mut rels = drawings::parse(&office_xml::decode(bytes)?, work)?;
            let mut changed = false;
            drawings::visit(&mut rels, |node| {
                if node.tag.rsplit(':').next() == Some("Relationships") {
                    node.children.retain(|child| {
                        let keep = match child {
                            Node::Element(child) => {
                                !attr(child, "Id").is_some_and(|id| old_refs.contains(id))
                            }
                            _ => true,
                        };
                        changed |= !keep;
                        keep
                    });
                }
                Ok(())
            })?;
            if changed {
                *bytes = Arc::new(drawings::serialize(&rels, work)?.into_bytes());
            }
        }
        let mut pending = vec![next.root.clone()];
        let mut reachable = BTreeSet::new();
        while let Some(name) = pending.pop() {
            if !reachable.insert(name.clone()) {
                continue;
            }
            *work = work
                .checked_sub(name.len().saturating_add(256))
                .ok_or("Drawing exceeds its editing limit")?;
            if !next.parts.contains_key(&name) {
                return Err("Missing drawing dependency".into());
            }
            let rel = rel_path(&name);
            if let Some((_, bytes)) = next.parts.get(&rel) {
                *work = work
                    .checked_sub(bytes.len().saturating_mul(64))
                    .ok_or("Drawing exceeds its editing limit")?;
                reachable.insert(rel);
                for target in targets(bytes)?.into_iter().flatten() {
                    pending.push(resolve(&name, &target));
                }
            }
        }
        next.parts.retain(|name, _| reachable.contains(name));
        next.validate()?;
        *self = next;
        Ok(removed.into_iter().collect())
    }
}
