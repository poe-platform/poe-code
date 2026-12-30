use crate::commands::plumbing::{read_blob, read_commit};
use crate::commands::worktree::{collect_tree_map, list_files, reset_index};
use crate::utils::join;
use crate::cli_pathspec::Pathspec;
use crate::{GitError, GitIndexManager, MemoryFs};
use std::collections::{BTreeMap, BTreeSet};

type Snapshot = BTreeMap<String, (String, Vec<u8>)>;

fn snapshot(fs: &MemoryFs, root: &str, gitdir: &str, source: &str, paths: &[Pathspec], unmerged: &BTreeSet<String>) -> Result<Snapshot, GitError> {
    if source == ":index" {
        return GitIndexManager::acquire(fs, gitdir, |index| {
            index
                .entries()
                .into_iter()
                .filter(|e| !unmerged.contains(&e.path) && Pathspec::matches_paths(&e.path, paths))
                .map(|e| {
                    Ok((
                        e.path,
                        (
                            format!("{:06o}", e.mode),
                            read_blob(fs, gitdir, &e.oid, None)?.blob,
                        ),
                    ))
                })
                .collect()
        });
    }
    if source == ":worktree" {
        return list_files(fs, gitdir, None)?
            .into_iter()
            .filter(|p| Pathspec::matches_paths(p, paths))
            .filter_map(|p| {
                let full = join(&[root, &p]);
                let stat = fs.lstat(&full).ok()?;
                let bytes = if stat.is_symbolic_link() {
                    fs.readlink(&full).ok()?
                } else {
                    fs.read(&full)?
                };
                Some(Ok((p, (format!("{:06o}", stat.mode), bytes))))
            })
            .collect();
    }
    if source == ":empty" {
        return Ok(BTreeMap::new());
    }
    let oid = crate::cli_history::resolve(fs, gitdir, source)?;
    let mut tree = BTreeMap::new();
    collect_tree_map(fs, gitdir, &oid, "", &mut tree)?;
    tree.into_iter()
        .filter(|(p, _)| Pathspec::matches_paths(p, paths))
        .map(|(p, e)| Ok((p, (e.mode, read_blob(fs, gitdir, &e.oid, None)?.blob))))
        .collect()
}

#[derive(Clone, Copy, Default)]
pub(crate) enum DiffMode {
    #[default]
    Patch,
    Names,
    Status,
    Raw,
    Stat,
    ShortStat,
    NumStat,
    DirStat,
    WordDiff,
}
pub(crate) struct DiffOptions {
    pub mode: DiffMode,
    pub context: usize,
    pub quiet: bool,
    pub exit_code: bool,
    pub reverse: bool,
    pub check: bool,
}
impl Default for DiffOptions {
    fn default() -> Self {
        Self {
            mode: DiffMode::Patch,
            context: 3,
            quiet: false,
            exit_code: false,
            reverse: false,
            check: false,
        }
    }
}

pub(crate) fn quote_path(path: &str, quote_high_bytes: bool) -> String {
    if !path.chars().any(|c| {
        c <= '\u{1f}' || c == '\u{7f}' || c == '"' || c == '\\'
            || (quote_high_bytes && !c.is_ascii())
    }) {
        return path.to_string();
    }
    let mut out = String::from("\"");
    for c in path.chars() {
        match c {
            '\u{7}' => out.push_str("\\a"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{b}' => out.push_str("\\v"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if c <= '\u{1f}' || c == '\u{7f}' || (quote_high_bytes && !c.is_ascii()) => {
                for byte in c.encode_utf8(&mut [0; 4]).bytes() {
                    out.push_str(&format!("\\{byte:03o}"));
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn diff(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    before: &str,
    after: &str,
    paths: &[String],
    options: &DiffOptions,
) -> Result<(String, bool), GitError> {
    let paths = paths.iter().map(|p| Pathspec::new(p)).collect::<Result<Vec<_>, _>>()?;
    let unmerged: BTreeSet<String> = if after == ":index" {
        GitIndexManager::acquire(fs, gitdir, |index| {
            Ok(index.unmerged_paths().into_iter()
                .filter(|path| Pathspec::matches_paths(path, &paths)).collect())
        })?
    } else {
        BTreeSet::new()
    };
    let old = snapshot(fs, root, gitdir, before, &paths, &BTreeSet::new())?;
    let new = snapshot(fs, root, gitdir, after, &paths, &unmerged)?;
    let (old, new) = if options.reverse { (new, old) } else { (old, new) };
    let names: BTreeSet<_> = old.keys().chain(new.keys()).chain(unmerged.iter()).collect();
    let quote_high_bytes = crate::commands::plumbing::get_config(fs, gitdir, "core.quotePath")
        .and_then(|value| value.as_bool())
        .unwrap_or(true);
    let mut out = String::new();
    let mut changed = false;
    let mut stats = Vec::new();
    for p in names {
        let is_unmerged = unmerged.contains(p);
        if !is_unmerged && old.get(p) == new.get(p) {
            continue;
        }
        changed = true;
        if options.quiet {
            return Ok((String::new(), true));
        }
        let status = if is_unmerged {
            'U'
        } else if !old.contains_key(p) {
            'A'
        } else if !new.contains_key(p) {
            'D'
        } else {
            'M'
        };
        match options.mode {
            DiffMode::Names => {
                out.push_str(&format!("{}\n", quote_path(p, quote_high_bytes)));
                continue;
            }
            DiffMode::Status => {
                out.push_str(&format!("{status}\t{}\n", quote_path(p, quote_high_bytes)));
                continue;
            }
            DiffMode::Raw if !options.check => {
                let left = if is_unmerged && options.reverse { new.get(p) } else { old.get(p) };
                let right = if is_unmerged { None } else { new.get(p) };
                let [old_oid, new_oid] = [left, right].map(|entry| {
                    entry.map(|(_, bytes)| crate::ObjectFormat::from_repo(fs, gitdir)
                        .hash_object("blob", bytes)[..7].to_string())
                        .unwrap_or_else(|| "0000000".to_string())
                });
                out.push_str(&format!(":{} {} {old_oid} {new_oid} {status}\t{}\n",
                    left.map(|(mode, _)| mode.as_str()).unwrap_or("000000"),
                    right.map(|(mode, _)| mode.as_str()).unwrap_or("000000"),
                    quote_path(p, quote_high_bytes)));
                continue;
            }
            _ => {}
        }
        if is_unmerged {
            if !options.check {
                match options.mode {
                    DiffMode::Stat | DiffMode::ShortStat | DiffMode::NumStat => {
                        stats.push((p.to_string(), 0, 0, false, 0, 0));
                    }
                    DiffMode::DirStat => {}
                    _ => out.push_str(&format!("* Unmerged path {p}\n")),
                }
            }
            continue;
        }
        let left = old.get(p).map(|(_, b)| b.as_slice()).unwrap_or_default();
        let right = new.get(p).map(|(_, b)| b.as_slice()).unwrap_or_default();
        if options.check {
            check_whitespace(p, left, right, &mut out);
            continue;
        }
        if matches!(
            options.mode,
            DiffMode::Stat | DiffMode::ShortStat | DiffMode::NumStat | DiffMode::DirStat
        ) {
            let binary = left.contains(&0) || right.contains(&0);
            let (added, deleted) = if binary {
                (0, 0)
            } else {
                line_counts(left, right)
            };
            stats.push((
                p.to_string(),
                added,
                deleted,
                binary,
                left.len(),
                right.len(),
            ));
            continue;
        }
        let old_path = quote_path(&format!("a/{p}"), quote_high_bytes);
        let new_path = quote_path(&format!("b/{p}"), quote_high_bytes);
        out.push_str(&format!("diff --git {old_path} {new_path}\n"));
        match (old.get(p), new.get(p)) {
            (None, Some((mode, _))) => out.push_str(&format!("new file mode {mode}\n")),
            (Some((mode, _)), None) => out.push_str(&format!("deleted file mode {mode}\n")),
            (Some((a, _)), Some((b, _))) if a != b => {
                out.push_str(&format!("old mode {a}\nnew mode {b}\n"))
            }
            _ => {}
        }
        if old.contains_key(p) && new.contains_key(p) && left == right {
            continue;
        }
        let [old_oid, new_oid] = [old.get(p), new.get(p)].map(|entry| {
            entry
                .map(|(_, bytes)| crate::ObjectFormat::from_repo(fs, gitdir).hash_object("blob", bytes)[..7].to_string())
                .unwrap_or_else(|| "0000000".to_string())
        });
        let mode = match (old.get(p), new.get(p)) {
            (Some((old_mode, _)), Some((new_mode, _))) if old_mode == new_mode => {
                format!(" {old_mode}")
            }
            _ => String::new(),
        };
        out.push_str(&format!("index {old_oid}..{new_oid}{mode}\n"));
        if left == right {
            continue;
        }
        if left.contains(&0) || right.contains(&0) {
            out.push_str(&format!("Binary files {old_path} and {new_path} differ\n"));
            continue;
        }
        let a = String::from_utf8_lossy(left);
        let b = String::from_utf8_lossy(right);
        let delimiter = if p.contains(' ') { "\t" } else { "" };
        out.push_str(&format!(
            "--- {}\n+++ {}\n",
            if old.contains_key(p) {
                format!("{old_path}{delimiter}")
            } else {
                "/dev/null".into()
            },
            if new.contains_key(p) {
                format!("{new_path}{delimiter}")
            } else {
                "/dev/null".into()
            }
        ));
        if matches!(options.mode, DiffMode::WordDiff) {
            for (ol, nl) in a.lines().zip(b.lines()) {
                if ol == nl {
                    out.push_str(&format!(" {ol}\n"));
                } else {
                    out.push_str(&format!("[-{ol}-]{{+{nl}+}}\n"));
                }
            }
            for ol in a.lines().skip(b.lines().count()) {
                out.push_str(&format!("[-{ol}-]\n"));
            }
            for nl in b.lines().skip(a.lines().count()) {
                out.push_str(&format!("{{+{nl}+}}\n"));
            }
        } else {
            out.push_str(&patch(&a, &b, options.context));
        }
    }
    let files_changed = stats.iter().filter(|s| !unmerged.contains(&s.0)).count();
    if matches!(options.mode, DiffMode::NumStat) {
        for (path, a, d, binary, _, _) in &stats {
            let path = quote_path(path, quote_high_bytes);
            if *binary {
                out.push_str(&format!("-\t-\t{path}\n"));
            } else {
                out.push_str(&format!("{a}\t{d}\t{path}\n"));
            }
        }
    } else if matches!(options.mode, DiffMode::ShortStat) && !stats.is_empty() {
        let added: usize = stats.iter().map(|s| s.1).sum();
        let deleted: usize = stats.iter().map(|s| s.2).sum();
        out.push_str(&format!(
            " {} file{} changed",
            files_changed,
            if files_changed == 1 { "" } else { "s" }
        ));
        if added > 0 {
            out.push_str(&format!(", {added} insertion{}(+)", if added == 1 { "" } else { "s" }));
        }
        if deleted > 0 {
            out.push_str(&format!(", {deleted} deletion{}(-)", if deleted == 1 { "" } else { "s" }));
        }
        out.push('\n');
    } else if matches!(options.mode, DiffMode::DirStat) && !stats.is_empty() {
        let mut dir_totals: BTreeMap<String, usize> = BTreeMap::new();
        let mut grand_total = 0usize;
        for (path, a, d, _, _, _) in &stats {
            let dir = path.split_once('/').map(|(d, _)| format!("{d}/")).unwrap_or_else(|| "/".to_string());
            let delta = (*a + *d).max(1);
            *dir_totals.entry(dir).or_insert(0) += delta;
            grand_total += delta;
        }
        for (dir, total) in dir_totals {
            let pct = (total as f64 * 100.0) / (grand_total.max(1) as f64);
            out.push_str(&format!("  {pct:4.1}% {dir}\n"));
        }
    }
    if matches!(options.mode, DiffMode::Stat) && !stats.is_empty() {
        let width = stats.iter().map(|s| quote_path(&s.0, quote_high_bytes).chars().count()).max().unwrap_or(0);
        let count_width = stats
            .iter()
            .filter(|s| !s.3)
            .map(|s| (s.1 + s.2).to_string().len())
            .max()
            .unwrap_or(1);
        let mut added = 0;
        let mut deleted = 0;
        for (path, a, d, binary, old_len, new_len) in &stats {
            let is_unmerged = unmerged.contains(path);
            let path = quote_path(path, quote_high_bytes);
            if is_unmerged {
                out.push_str(&format!(" {path:width$} | Unmerged\n"));
                continue;
            }
            if *binary {
                out.push_str(&format!(
                    " {path:width$} | Bin {old_len} -> {new_len} bytes\n"
                ));
            } else {
                added += a;
                deleted += d;
                let total = a + d;
                let available = 80usize.saturating_sub(width + count_width + 6).max(1);
                let max = stats.iter().map(|s| s.1 + s.2).max().unwrap_or(0);
                let scaled = if max > available {
                    total * available / max
                } else {
                    total
                };
                let plus = if total == 0 {
                    0
                } else {
                    (a * scaled).div_ceil(total)
                };
                out.push_str(&format!(
                    " {path:width$} | {total:count_width$} {}{}\n",
                    "+".repeat(plus),
                    "-".repeat(scaled.saturating_sub(plus))
                ));
            }
        }
        out.push_str(&format!(
            " {} file{} changed",
            files_changed,
            if files_changed == 1 { "" } else { "s" }
        ));
        if added > 0 {
            out.push_str(&format!(
                ", {added} insertion{}(+)",
                if added == 1 { "" } else { "s" }
            ));
        }
        if deleted > 0 {
            out.push_str(&format!(
                ", {deleted} deletion{}(-)",
                if deleted == 1 { "" } else { "s" }
            ));
        }
        out.push('\n');
    }
    Ok((out, changed))
}

fn lcs_row(old: &[&str], new: &[&str]) -> Vec<usize> {
    crate::execution::reserve((new.len() + 1).saturating_mul(std::mem::size_of::<usize>()));
    let mut row = vec![0usize; new.len() + 1];
    for a in old {
        crate::execution::reserve(0);
        let mut diagonal = 0;
        for (j, b) in new.iter().enumerate() {
            let previous = row[j + 1];
            row[j + 1] = if a == b {
                diagonal + 1
            } else {
                row[j + 1].max(row[j])
            };
            diagonal = previous;
        }
    }
    row
}

// Hirschberg alignment keeps memory linear in line count, including large files.
pub(crate) fn matching_lines(old: &[&str], new: &[&str], a: usize, b: usize, pairs: &mut Vec<(usize, usize)>) {
    let mut prefix = 0;
    while prefix < old.len().min(new.len()) && old[prefix] == new[prefix] {
        pairs.push((a + prefix, b + prefix));
        prefix += 1;
    }
    let old = &old[prefix..];
    let new = &new[prefix..];
    let a = a + prefix;
    let b = b + prefix;
    let mut suffix = 0;
    while suffix < old.len().min(new.len())
        && old[old.len() - 1 - suffix] == new[new.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let left = &old[..old.len() - suffix];
    let right = &new[..new.len() - suffix];
    if left.len() == 1 {
        if let Some(j) = right.iter().position(|line| *line == left[0]) {
            pairs.push((a, b + j));
        }
    } else if !left.is_empty() && !right.is_empty() {
        let midpoint = left.len() / 2;
        let forward = lcs_row(&left[..midpoint], right);
        let reverse_old: Vec<_> = left[midpoint..].iter().rev().copied().collect();
        let reverse_new: Vec<_> = right.iter().rev().copied().collect();
        let backward = lcs_row(&reverse_old, &reverse_new);
        let split = (0..=right.len())
            .max_by_key(|j| forward[*j] + backward[right.len() - *j])
            .unwrap_or(0);
        drop(forward);
        drop(backward);
        drop(reverse_old);
        drop(reverse_new);
        matching_lines(&left[..midpoint], &right[..split], a, b, pairs);
        matching_lines(
            &left[midpoint..],
            &right[split..],
            a + midpoint,
            b + split,
            pairs,
        );
    }
    for i in 0..suffix {
        pairs.push((a + left.len() + i, b + right.len() + i));
    }
}

/// Check added lines only, using the same matching as patch generation.
fn check_whitespace(path: &str, left: &[u8], right: &[u8], out: &mut String) {
    if left.contains(&0) || right.contains(&0) {
        return;
    }
    let a = String::from_utf8_lossy(left);
    let b = String::from_utf8_lossy(right);
    let old: Vec<_> = a.split_inclusive('\n').collect();
    let new: Vec<_> = b.split_inclusive('\n').collect();
    let mut pairs = Vec::new();
    matching_lines(&old, &new, 0, 0, &mut pairs);
    let mut unchanged = pairs.iter().map(|(_, j)| *j).peekable();
    for (j, line) in new.iter().enumerate() {
        if unchanged.peek() == Some(&j) {
            unchanged.next();
            continue;
        }
        let line = line.strip_suffix('\n').unwrap_or(line);
        let number = j + 1;
        if ["<<<<<<<", "=======", ">>>>>>>", "|||||||"].iter().any(|marker| {
            line.strip_prefix(marker).is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\t', '\r']))
        }) {
            out.push_str(&format!("{path}:{number}: leftover conflict marker\n"));
        }
        let mut errors = Vec::new();
        if line.ends_with([' ', '\t', '\r']) {
            errors.push("trailing whitespace");
        }
        let indent: String = line.chars().take_while(|c| matches!(c, ' ' | '\t')).collect();
        if indent.contains(" \t") {
            errors.push("space before tab in indent");
        }
        if !errors.is_empty() {
            out.push_str(&format!("{path}:{number}: {}.\n+{}\n", errors.join(", "), line.trim_end_matches('\r')));
        }
    }
    let blank = |line: &&&str| line.bytes().all(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'));
    let old_blanks = old.iter().rev().take_while(blank).count();
    let new_blanks = new.iter().rev().take_while(blank).count();
    if new_blanks > old_blanks {
        out.push_str(&format!("{path}:{}: new blank line at EOF.\n", new.len() - new_blanks + 1));
    }
}

fn line_counts(left: &[u8], right: &[u8]) -> (usize, usize) {
    let a = String::from_utf8_lossy(left);
    let b = String::from_utf8_lossy(right);
    let old: Vec<_> = a.split_inclusive('\n').collect();
    let new: Vec<_> = b.split_inclusive('\n').collect();
    let mut pairs = Vec::new();
    matching_lines(&old, &new, 0, 0, &mut pairs);
    (new.len() - pairs.len(), old.len() - pairs.len())
}

pub(crate) fn patch(a: &str, b: &str, context: usize) -> String {
    let old: Vec<_> = a.split_inclusive('\n').collect();
    let new: Vec<_> = b.split_inclusive('\n').collect();
    let mut pairs = Vec::new();
    matching_lines(&old, &new, 0, 0, &mut pairs);
    let mut lines = Vec::new();
    let (mut i, mut j) = (0, 0);
    for (x, y) in pairs.into_iter().chain(Some((old.len(), new.len()))) {
        while i < x {
            lines.push(('-', old[i]));
            i += 1;
        }
        while j < y {
            lines.push(('+', new[j]));
            j += 1;
        }
        if x < old.len() {
            lines.push((' ', old[x]));
            i += 1;
            j += 1;
        }
    }
    let mut hunks: Vec<(usize, usize)> = Vec::new();
    for (i, (mark, _)) in lines.iter().enumerate() {
        if *mark == ' ' {
            continue;
        }
        let start = i.saturating_sub(context);
        let end = i.saturating_add(context).saturating_add(1).min(lines.len());
        if let Some(last) = hunks.last_mut()
            && start <= last.1
        {
            last.1 = end;
        } else {
            hunks.push((start, end));
        }
    }
    let mut out = String::new();
    let (mut old_line, mut new_line, mut cursor) = (0, 0, 0);
    for (start, end) in hunks {
        for (mark, _) in &lines[cursor..start] {
            old_line += usize::from(*mark != '+');
            new_line += usize::from(*mark != '-');
        }
        let old_count = lines[start..end]
            .iter()
            .filter(|(mark, _)| *mark != '+')
            .count();
        let new_count = lines[start..end]
            .iter()
            .filter(|(mark, _)| *mark != '-')
            .count();
        let range = |line: usize, count: usize| {
            if count == 1 {
                (line + 1).to_string()
            } else {
                format!("{},{}", if count == 0 { line } else { line + 1 }, count)
            }
        };
        let heading = old[..old_line]
            .iter()
            .rev()
            .find(|line| {
                line.as_bytes()
                    .first()
                    .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_' || *c == b'$')
            })
            .map(|line| format!(" {}", line.trim_end().chars().take(80).collect::<String>()))
            .unwrap_or_default();
        out.push_str(&format!(
            "@@ -{} +{} @@{heading}\n",
            range(old_line, old_count),
            range(new_line, new_count)
        ));
        for (mark, text) in &lines[start..end] {
            out.push(*mark);
            out.push_str(text);
            if !text.ends_with('\n') {
                out.push_str("\n\\ No newline at end of file\n");
            }
        }
        old_line += old_count;
        new_line += new_count;
        cursor = end;
    }
    out
}

pub fn show(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    target: &str,
    output: &crate::cli_history::HistoryOutput<'_>,
    paths: &[String],
) -> Result<Vec<u8>, GitError> {
    let mut oid = crate::cli_history::resolve(fs, gitdir, target)?;
    let mut out = String::new();
    while crate::_read_object(fs, gitdir, &oid, "content")?.obj_type == "tag" {
        let tag = crate::read_tag(fs, gitdir, &oid)?.tag;
        out.push_str(&format!("tag {}\n", tag.tag));
        if output.format != "oneline" {
            out.push_str(&format!(
                "Tagger: {} <{}>\n",
                tag.tagger.name, tag.tagger.email
            ));
        }
        if output.format == "medium" {
            out.push_str(&format!(
                "Date:   {}\n",
                crate::cli_history::date(&tag.tagger)
            ));
        }
        out.push_str(&format!("\n{}\n", tag.message));
        if matches!(output.format, "short" | "medium" | "full") {
            out.push('\n');
        }
        if let Some(signature) = tag.gpgsig {
            out.push_str(&signature);
            out.push('\n');
        }
        oid = tag.object;
    }
    match crate::_read_object(fs, gitdir, &oid, "content")?
        .obj_type
        .as_str()
    {
        "blob" => {
            let mut bytes = out.into_bytes();
            bytes.extend(read_blob(fs, gitdir, &oid, None)?.blob);
            return Ok(bytes);
        }
        "tree" => {
            out.push_str(&format!("tree {target}\n\n"));
            for entry in crate::read_tree(fs, gitdir, &oid, None)?.tree {
                out.push_str(&entry.path);
                if entry.entry_type == "tree" {
                    out.push('/');
                }
                out.push('\n');
            }
            return Ok(out.into_bytes());
        }
        _ => {}
    }
    let commit = read_commit(fs, gitdir, &oid)?;
    out.push_str(&crate::cli_history::render_history(
        fs,
        root,
        gitdir,
        &[commit],
        output,
        paths,
    )?);
    Ok(out.into_bytes())
}

pub fn restore(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    paths: &[String],
    source: &str,
    staged: bool,
    worktree: bool,
) -> Result<(), GitError> {
    let resolved;
    let source = if source.starts_with(':') {
        source
    } else {
        resolved = crate::cli_history::resolve(fs, gitdir, source)?;
        &resolved
    };
    let tree = snapshot(fs, root, gitdir, source, &[], &BTreeSet::new())?;
    let tracked = list_files(fs, gitdir, None)?;
    let names: BTreeSet<_> = tree.keys().cloned().chain(tracked).collect();
    let selected: Vec<_> = names
        .into_iter()
        .filter(|p| {
            paths
                .iter()
                .any(|f| f == "." || p == f || p.starts_with(&format!("{f}/")))
        })
        .collect();
    if selected.is_empty() {
        return Err(GitError::not_found("pathspec"));
    }
    for p in selected {
        if staged {
            reset_index(fs, Some(root), gitdir, &p, Some(source))?;
        }
        if worktree {
            let full = join(&[root, &p]);
            match tree.get(&p) {
                Some((mode, bytes)) => {
                    crate::assert_no_symlink_in_leading_path(fs, root, &p)?;
                    if mode == "120000" {
                        fs.writelink(&full, bytes)
                            .map_err(|e| GitError::internal(&e.message))?;
                    } else {
                        fs.write_with_mode(
                            &full,
                            bytes,
                            u32::from_str_radix(mode, 8).unwrap_or(0o100644),
                        );
                    }
                }
                None => {
                    let _ = fs.unlink(&full);
                }
            }
        }
    }
    Ok(())
}

fn directory_can_be_cleaned(
    fs: &MemoryFs,
    root: &str,
    directory: &str,
    is_excluded: &impl Fn(&str, bool) -> bool,
    only_ignored: bool,
) -> Result<bool, GitError> {
    let base = format!("{}/", root.trim_end_matches('/'));
    let mut pending = vec![directory.to_string()];
    while let Some(directory) = pending.pop() {
        let names = fs
            .readdir(&directory)
            .map_err(|e| GitError::internal(&e.message))?;
        if only_ignored && names.is_empty() {
            let path = directory
                .strip_prefix(&base)
                .ok_or_else(|| GitError::internal("clean path outside repository"))?;
            if is_excluded(path, true) {
                return Ok(false);
            }
        }
        for name in names {
            if name == ".git" {
                return Ok(false);
            }
            let full = join(&[&directory, &name]);
            let stat = fs
                .lstat(&full)
                .map_err(|e| GitError::internal(&e.message))?;
            let path = full
                .strip_prefix(&base)
                .ok_or_else(|| GitError::internal("clean path outside repository"))?;
            if (!only_ignored || !stat.is_directory()) && is_excluded(path, stat.is_directory()) {
                return Ok(false);
            }
            if stat.is_directory() {
                pending.push(full);
            }
        }
    }
    Ok(true)
}

pub fn clean(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    cwd: &str,
    args: &[&str],
) -> Result<String, GitError> {
    let (mut dry, mut force, mut directories, mut ignored) = (false, false, false, false);
    let mut only_ignored = false;
    let mut paths = Vec::new();
    let mut exclusions = Vec::new();
    let mut args = args.iter().copied();
    while let Some(arg) = args.next() {
        match arg {
            "--" => {
                paths.extend(args.map(|path| crate::cli::repository_path(root, cwd, path)));
                break;
            }
            "--exclude" => exclusions.extend(crate::managers::parse_ignore_rules(
                args.next()
                    .ok_or_else(|| GitError::internal("clean --exclude requires a pattern"))?,
            )),
            "--dry-run" => dry = true,
            "--force" => force = true,
            "--directories" => directories = true,
            "--ignored" => ignored = true,
            _ if arg.starts_with("--exclude=") => {
                exclusions.extend(crate::managers::parse_ignore_rules(&arg[10..]));
            }
            _ if arg.starts_with('-') && !arg.starts_with("--") && arg != "-" => {
                let mut flags = arg[1..].chars();
                while let Some(flag) = flags.next() {
                    match flag {
                        'n' => dry = true,
                        'f' => force = true,
                        'd' => directories = true,
                        'x' => ignored = true,
                        'X' => only_ignored = true,
                        'q' => {}
                        'e' => {
                            let pattern = if flags.as_str().is_empty() {
                                args.next().ok_or_else(|| {
                                    GitError::internal("clean -e requires a pattern")
                                })?
                            } else {
                                flags.as_str()
                            };
                            exclusions.extend(crate::managers::parse_ignore_rules(pattern));
                            break;
                        }
                        _ => {
                            return Err(GitError::internal(&format!(
                                "unknown clean option: -{flag}"
                            )));
                        }
                    }
                }
            }
            _ if arg.starts_with("--") => {
                return Err(GitError::internal(&format!("unknown clean option: {arg}")));
            }
            _ => paths.push(crate::cli::repository_path(root, cwd, arg)),
        }
    }
    if !dry && !force {
        return Err(GitError::internal("clean requires -f or -n"));
    }
    if ignored && only_ignored {
        return Err(GitError::internal(
            "options '-x' and '-X' cannot be used together",
        ));
    }
    let directories = directories || !paths.is_empty();
    let is_excluded = |path: &str, is_dir: bool| {
        let (excluded, unexcluded) = crate::managers::evaluate_ignore(&exclusions, path, is_dir);
        let excluded = excluded
            || (!unexcluded
                && !ignored
                && crate::GitIgnoreManager::is_ignored(
                    fs,
                    root,
                    Some(gitdir),
                    &if is_dir {
                        format!("{path}/")
                    } else {
                        path.to_string()
                    },
                ));
        if only_ignored {
            !excluded
        } else {
            excluded
        }
    };
    let tracked = list_files(fs, gitdir, None)?;
    let base = format!("{}/", root.trim_end_matches('/'));
    let display_base = format!("{}/", cwd.trim_end_matches('/'));
    let mut pending = vec![cwd.to_string()];
    let mut candidates = Vec::new();
    while let Some(directory) = pending.pop() {
        for name in fs
            .readdir(&directory)
            .map_err(|e| GitError::internal(&e.message))?
        {
            if name == ".git" {
                continue;
            }
            let full = join(&[&directory, &name]);
            let Some(path) = full.strip_prefix(&base) else {
                continue;
            };
            let stat = fs
                .lstat(&full)
                .map_err(|e| GitError::internal(&e.message))?;
            let selected = paths.is_empty()
                || paths
                    .iter()
                    .any(|f| f == "." || path == f || path.starts_with(&format!("{f}/")));
            let tracked_entry = tracked
                .iter()
                .any(|p| p == path || p.starts_with(&format!("{path}/")));
            if (!only_ignored || !stat.is_directory()) && is_excluded(path, stat.is_directory()) {
                continue;
            }
            if stat.is_directory() {
                if fs.exists(&join(&[&full, ".git"])) {
                    continue;
                }
                if !tracked_entry
                    && selected
                    && (directories || only_ignored)
                    && directory_can_be_cleaned(fs, root, &full, &is_excluded, only_ignored)?
                {
                    if directories {
                        candidates.push((
                            full.clone(),
                            format!("{}/", full.strip_prefix(&display_base).unwrap_or(path)),
                            true,
                        ));
                    }
                } else if tracked_entry || directories || only_ignored {
                    pending.push(full);
                }
            } else if !tracked_entry && selected {
                candidates.push((
                    full.clone(),
                    full.strip_prefix(&display_base).unwrap_or(path).to_string(),
                    false,
                ));
            }
        }
    }
    candidates.sort_by(|a, b| a.1.cmp(&b.1));
    let mut output = String::new();
    for (full, display, directory) in candidates {
        output.push_str(&format!(
            "{} {display}\n",
            if dry { "Would remove" } else { "Removing" }
        ));
        if !dry {
            if directory {
                fs.rm_recursive(&full)
            } else {
                fs.unlink(&full)
            }
            .map_err(|e| GitError::internal(&e.message))?;
        }
    }
    Ok(output)
}
