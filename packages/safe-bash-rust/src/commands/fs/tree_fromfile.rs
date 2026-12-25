use super::{
    CommandInput, ExecutionBudget, FuseFileSystem, TreeEntry, bytes_to_stream_string,
    collect_operand,
};
use crate::budget::alloc::AllocationScope;
use std::collections::BTreeMap;

fn entry(display: String, name: String, is_dir: bool) -> TreeEntry {
    TreeEntry {
        path: display.clone(),
        display,
        name,
        is_dir,
        listed_children: Some(Vec::new()),
        ..Default::default()
    }
}

pub(super) fn read(
    operand: &str,
    path: &str,
    stdin: &mut CommandInput,
    tabs: bool,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    memory: &AllocationScope,
) -> Result<TreeEntry, String> {
    let bytes = if operand == "." {
        if let Some(source) = stdin.file {
            source.admit_bounded_read()?;
        }
        let mut bytes = Vec::new();
        let mut chunk = Vec::new();
        loop {
            stdin.next_stdin_chunk(&mut chunk)?;
            if chunk.is_empty() {
                break;
            }
            budget.check_cancelled()?;
            if chunk.len() > budget.limits.max_input_bytes.saturating_sub(bytes.len()) {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxInputBytes",
                    budget.limits.max_input_bytes,
                )));
            }
            memory
                .reserve(chunk.len().saturating_mul(4))
                .map_err(|e| budget.record_exceeded(e))?;
            bytes.extend_from_slice(&chunk);
        }
        bytes
    } else {
        let bytes = collect_operand(fs, budget, path)?;
        memory
            .reserve(bytes.len().saturating_mul(4))
            .map_err(|e| budget.record_exceeded(e))?;
        bytes
    };
    let text = bytes_to_stream_string(&bytes);
    // Index siblings by parent and name, so repeated paths merge without
    // rescanning the tree or consulting the filesystem for any listed path.
    let mut index: BTreeMap<(usize, &str), usize> = BTreeMap::new();
    let mut nodes = vec![(0, entry(operand.into(), operand.into(), true))];
    let mut parents = vec![0];
    for line in text.split_terminator('\n') {
        budget.tick_loop()?;
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        budget.limits.check_path(line)?;
        let mut parent = 0;
        let line = if tabs {
            let depth = line.bytes().take_while(|&byte| byte == b'\t').count();
            if depth >= budget.limits.max_pathname_components {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxPathnameComponents",
                    budget.limits.max_pathname_components,
                )));
            }
            parent = *parents
                .get(depth)
                .ok_or("tab listing skips an indentation level")?;
            parents.truncate(depth + 1);
            nodes[parent].1.is_dir = true;
            &line[depth..]
        } else {
            line
        };
        let mut parts = line
            .splitn(if tabs { 1 } else { usize::MAX }, '/')
            .filter(|part| !part.is_empty())
            .peekable();
        while let Some(name) = parts.next() {
            budget.tick_loop()?;
            let is_dir = !tabs && (parts.peek().is_some() || line.ends_with('/'));
            let key = (parent, name);
            let child = if let Some(&child) = index.get(&key) {
                child
            } else {
                let display_len = nodes[parent].1.display.len().saturating_add(name.len() + 1);
                memory
                    .reserve(
                        2 * std::mem::size_of::<TreeEntry>()
                            + 128
                            + display_len.saturating_mul(2)
                            + name.len(),
                    )
                    .map_err(|e| budget.record_exceeded(e))?;
                let display = format!("{}/{name}", nodes[parent].1.display.trim_end_matches('/'));
                let child = nodes.len();
                nodes.push((parent, entry(display, name.into(), is_dir)));
                index.insert(key, child);
                child
            };
            nodes[child].1.is_dir |= is_dir;
            parent = child;
        }
        if tabs {
            parents.push(parent);
        }
    }
    // Children always follow their parents in the arena. Assemble bottom-up,
    // keeping parsing iterative even for deeply nested input.
    while nodes.len() > 1 {
        budget.tick_loop()?;
        let (parent, child) = nodes.pop().unwrap();
        nodes[parent]
            .1
            .listed_children
            .as_mut()
            .unwrap()
            .push(child);
    }
    Ok(nodes.pop().unwrap().1)
}
