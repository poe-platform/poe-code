use crate::{GitError, MemoryFs, models::CommitObject, utils::Author};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    rc::Rc,
};

#[derive(Clone)]
struct Attribution {
    oid: String,
    commit: Rc<CommitObject>,
    path: String,
    line: usize,
    previous: Option<(String, String)>,
}

pub(crate) fn run(
    fs: &MemoryFs,
    root: &str,
    cwd: &str,
    gitdir: &str,
    args: &[&str],
) -> Result<String, GitError> {
    let mut long = false;
    let mut porcelain = false;
    let mut line_porcelain = false;
    let mut whitespace = false;
    let mut moves = None;
    let mut copies = 0;
    let mut copy_score = 40;
    let mut range = None;
    let mut positional = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i] {
            "-l" => long = true,
            "-p" | "--porcelain" => porcelain = true,
            "--line-porcelain" => {
                porcelain = true;
                line_porcelain = true;
            }
            "-w" => whitespace = true,
            "--" => {
                positional.extend_from_slice(&args[i + 1..]);
                break;
            }
            "-L" => {
                i += 1;
                let value = args
                    .get(i)
                    .ok_or_else(|| GitError::internal("-L requires a range"))?;
                let (a, b) = value
                    .split_once(',')
                    .ok_or_else(|| GitError::internal("invalid line range"))?;
                let start: usize = a
                    .parse()
                    .map_err(|_| GitError::internal("invalid line range"))?;
                let end: usize = b
                    .parse()
                    .map_err(|_| GitError::internal("invalid line range"))?;
                if start == 0 || end < start {
                    return Err(GitError::internal("invalid line range"));
                }
                range = Some((start, end));
            }
            arg if arg.starts_with("-M") || arg.starts_with("-C") => {
                let score = if arg.len() > 2 {
                    Some(
                        arg[2..]
                            .parse::<usize>()
                            .map_err(|_| GitError::internal("invalid blame similarity score"))?,
                    )
                } else {
                    None
                };
                if arg.starts_with("-M") {
                    moves = Some(score.unwrap_or(20));
                } else {
                    copies += 1;
                    if let Some(score) = score {
                        copy_score = score;
                    }
                    moves.get_or_insert(20);
                }
            }
            arg if arg.starts_with('-') => {
                return Err(GitError::internal(&format!(
                    "unsupported blame option: {arg}"
                )));
            }
            arg => positional.push(arg),
        }
        i += 1;
    }
    if positional.is_empty() || positional.len() > 2 {
        return Err(GitError::internal("blame requires [revision] file"));
    }
    let path = crate::cli::repository_path(root, cwd, positional.last().unwrap());
    let oid = crate::cli_history::resolve_commit(
        fs,
        gitdir,
        if positional.len() == 2 {
            positional[0]
        } else {
            "HEAD"
        },
    )?;
    let head_text = content(fs, gitdir, &oid, &path)?;
    let text = if positional.len() == 2 {
        head_text.clone()
    } else {
        fs.read_str(&crate::utils::join(&[root, &path]))
            .ok_or_else(|| GitError::internal(&format!("no such path: {path}")))?
    };
    let lines: Vec<_> = text.lines().collect();
    let head_lines = comparison_lines(&head_text, whitespace);
    let current_lines = comparison_lines(&text, whitespace);
    let mut pairs = Vec::new();
    crate::cli_files::matching_lines(
        &head_lines.iter().map(String::as_str).collect::<Vec<_>>(),
        &current_lines.iter().map(String::as_str).collect::<Vec<_>>(),
        0,
        0,
        &mut pairs,
    );
    if let Some(score) = moves {
        match_blocks(&head_lines, &current_lines, &mut pairs, score);
    }
    let uncommitted = Author {
        name: "Not Committed Yet".into(),
        email: "not.committed.yet".into(),
        timestamp: crate::environment::timestamp(),
        timezone_offset: 0.0,
    };
    let uncommitted = Rc::new(CommitObject {
        message: "Version of file in the working tree".into(),
        tree: String::new(),
        parent: vec![oid.clone()],
        author: uncommitted.clone(),
        committer: uncommitted,
        gpgsig: None,
    });
    let mut attribution: Vec<_> = (0..lines.len())
        .map(|line| Attribution {
            oid: "0".repeat(oid.len()),
            commit: uncommitted.clone(),
            path: path.clone(),
            line,
            previous: Some((oid.clone(), path.clone())),
        })
        .collect();
    let mut pending = vec![(oid, path.clone(), pairs)];
    while let Some((oid, path, mut mapping)) = pending.pop() {
        if mapping.is_empty() {
            continue;
        }
        let commit = Rc::new(crate::read_commit(fs, gitdir, &oid)?.commit);
        let current_text = content(fs, gitdir, &oid, &path)?;
        let current_lines = comparison_lines(&current_text, whitespace);
        let mut previous = None;
        for parent in &commit.parent {
            let parent_text = content(fs, gitdir, parent, &path).ok();
            if let Some(parent_text) = &parent_text {
                previous.get_or_insert_with(|| (parent.clone(), path.clone()));
                let parent_lines = comparison_lines(parent_text, whitespace);
                let mut aligned = Vec::new();
                crate::cli_files::matching_lines(
                    &parent_lines.iter().map(String::as_str).collect::<Vec<_>>(),
                    &current_lines.iter().map(String::as_str).collect::<Vec<_>>(),
                    0,
                    0,
                    &mut aligned,
                );
                if let Some(score) = moves {
                    match_blocks(&parent_lines, &current_lines, &mut aligned, score);
                }
                let inherited = inherit(&mut mapping, &aligned);
                if !inherited.is_empty() {
                    pending.push((parent.clone(), path.clone(), inherited));
                }
            }
            if mapping.is_empty() {
                break;
            }
            // Copies search changed/deleted parent files. Repeating -C searches
            // all files when the target is new; a third -C always searches all.
            if copies > 0 || parent_text.is_none() {
                let mut before = BTreeMap::new();
                let mut after = BTreeMap::new();
                crate::commands::worktree::collect_tree_map(fs, gitdir, parent, "", &mut before)?;
                crate::commands::worktree::collect_tree_map(fs, gitdir, &oid, "", &mut after)?;
                for (candidate, entry) in &before {
                    if candidate == &path {
                        continue;
                    }
                    let renamed = parent_text.is_none()
                        && !after.contains_key(candidate)
                        && after
                            .get(&path)
                            .is_some_and(|target| target.oid == entry.oid);
                    let search_all = copies >= 3 || copies >= 2 && parent_text.is_none();
                    if !renamed
                        && (copies == 0
                            || !search_all
                                && after.get(candidate).is_some_and(|now| now.oid == entry.oid))
                    {
                        continue;
                    }
                    let Ok(source) = content(fs, gitdir, parent, candidate) else {
                        continue;
                    };
                    let source_lines = comparison_lines(&source, whitespace);
                    let mut aligned: Vec<_> = (0..current_lines.len())
                        .filter(|line| !mapping.iter().any(|(current, _)| current == line))
                        .map(|line| (usize::MAX, line))
                        .collect();
                    if renamed {
                        aligned.extend(mapping.iter().map(|(line, _)| (*line, *line)));
                    } else {
                        match_blocks(&source_lines, &current_lines, &mut aligned, copy_score);
                    }
                    aligned.retain(|(source, _)| *source != usize::MAX);
                    let inherited = inherit(&mut mapping, &aligned);
                    if !inherited.is_empty() {
                        pending.push((parent.clone(), candidate.clone(), inherited));
                    }
                    if mapping.is_empty() {
                        break;
                    }
                }
            }
        }
        for (original, final_line) in mapping {
            attribution[final_line] = Attribution {
                oid: oid.clone(),
                commit: commit.clone(),
                path: path.clone(),
                line: original,
                previous: previous.clone(),
            };
        }
    }
    let width = attribution
        .iter()
        .map(|a| a.commit.author.name.chars().count())
        .max()
        .unwrap_or(0);
    let show_path = attribution.iter().any(|a| a.path != path);
    let path_width = attribution
        .iter()
        .map(|a| quote_path(&a.path).chars().count())
        .max()
        .unwrap_or(0);
    let line_width = lines.len().max(1).to_string().len();
    let mut output = String::new();
    let mut seen = HashSet::new();
    let mut filenames = HashMap::new();
    let (start, end) = range.unwrap_or((1, lines.len()));
    let mut group_end = 0;
    for (i, (line, a)) in lines.iter().zip(&attribution).enumerate() {
        let number = i + 1;
        if number < start || number > end {
            continue;
        }
        if porcelain {
            output.push_str(&format!("{} {} {number}", a.oid, a.line + 1));
            if i >= group_end {
                group_end = i + 1;
                while group_end < attribution.len().min(end) {
                    let next = &attribution[group_end];
                    if next.oid != a.oid
                        || next.path != a.path
                        || next.line != a.line + group_end - i
                    {
                        break;
                    }
                    group_end += 1;
                }
                output.push_str(&format!(" {}", group_end - i));
            }
            output.push('\n');
            let first = seen.insert(a.oid.clone());
            if first || line_porcelain {
                for (label, author) in [
                    ("author", &a.commit.author),
                    ("committer", &a.commit.committer),
                ] {
                    output.push_str(&format!(
                        "{label} {}\n{label}-mail <{}>\n{label}-time {}\n{label}-tz {}\n",
                        author.name,
                        author.email,
                        author.timestamp,
                        crate::utils::format_timezone_offset(author.timezone_offset)
                    ));
                }
                output.push_str(&format!(
                    "summary {}\n",
                    a.commit.message.lines().next().unwrap_or("")
                ));
                if a.commit.parent.is_empty() {
                    output.push_str("boundary\n");
                }
            }
            if first || line_porcelain || filenames.get(&a.oid) != Some(&a.path) {
                if let Some((oid, path)) = &a.previous {
                    output.push_str(&format!("previous {oid} {}\n", quote_path(path)));
                }
                output.push_str(&format!("filename {}\n", quote_path(&a.path)));
                filenames.insert(a.oid.clone(), a.path.clone());
            }
            output.push_str(&format!("\t{line}\n"));
        } else {
            let revision = if long {
                a.oid.clone()
            } else if a.commit.parent.is_empty() {
                format!("^{}", &a.oid[..7])
            } else {
                a.oid[..8].into()
            };
            let revision = if show_path {
                format!("{revision} {:path_width$}", quote_path(&a.path))
            } else {
                revision
            };
            let date = crate::cli_history::iso_date(&a.commit.author);
            output.push_str(&format!(
                "{revision} ({:width$} {} {number:line_width$}) {line}\n",
                a.commit.author.name,
                &date[..10]
            ));
        }
    }
    Ok(output)
}

fn comparison_lines(text: &str, whitespace: bool) -> Vec<String> {
    text.lines()
        .map(|line| {
            if whitespace {
                line.chars().filter(|c| !c.is_ascii_whitespace()).collect()
            } else {
                line.to_string()
            }
        })
        .collect()
}

fn inherit(mapping: &mut Vec<(usize, usize)>, aligned: &[(usize, usize)]) -> Vec<(usize, usize)> {
    let lookup: HashMap<_, _> = aligned.iter().map(|(a, b)| (*b, *a)).collect();
    let mut inherited = Vec::new();
    mapping.retain(|(current, final_line)| {
        if let Some(previous) = lookup.get(current) {
            inherited.push((*previous, *final_line));
            false
        } else {
            true
        }
    });
    inherited
}

// Match still-unattributed contiguous blocks, using Git's alphanumeric score.
// Storage stays linear in the file size; WASM budget checks bound the search.
fn match_blocks(old: &[String], new: &[String], pairs: &mut Vec<(usize, usize)>, threshold: usize) {
    let mut matched = vec![false; new.len()];
    for (_, line) in pairs.iter() {
        matched[*line] = true;
    }
    let mut current = 0;
    while current < new.len() {
        if matched[current] {
            current += 1;
            continue;
        }
        let mut best = (0, 0, 0);
        for previous in 0..old.len() {
            let mut length = 0;
            let mut score = 1;
            while previous + length < old.len()
                && current + length < new.len()
                && !matched[current + length]
                && old[previous + length] == new[current + length]
            {
                score += new[current + length]
                    .bytes()
                    .filter(u8::is_ascii_alphanumeric)
                    .count();
                length += 1;
            }
            if length > 0 && score > best.2 {
                best = (previous, length, score);
            }
        }
        if best.2 > threshold {
            for offset in 0..best.1 {
                pairs.push((best.0 + offset, current + offset));
                matched[current + offset] = true;
            }
            current += best.1;
        } else {
            current += 1;
        }
    }
}

fn quote_path(path: &str) -> String {
    if path
        .bytes()
        .all(|b| (b' '..=b'~').contains(&b) && b != b'"' && b != b'\\')
    {
        return path.into();
    }
    let mut out = String::from("\"");
    for byte in path.bytes() {
        match byte {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'\n' => out.push_str("\\n"),
            b'\t' => out.push_str("\\t"),
            b'\r' => out.push_str("\\r"),
            b' '..=b'~' => out.push(char::from(byte)),
            _ => out.push_str(&format!("\\{byte:03o}")),
        }
    }
    out.push('"');
    out
}

fn content(fs: &MemoryFs, gitdir: &str, oid: &str, path: &str) -> Result<String, GitError> {
    let blob = crate::commands::plumbing::read_blob(fs, gitdir, oid, Some(path))?;
    String::from_utf8(blob.blob).map_err(|_| GitError::internal("cannot blame non-UTF-8 file"))
}
