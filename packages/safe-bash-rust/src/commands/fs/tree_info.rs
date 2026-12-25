use super::{
    ExecutionBudget, FuseFileSystem, VfsEntryKind, bytes_to_stream_string, collect_operand,
    operand_stat,
};

struct Comment {
    patterns: Vec<String>,
    lines: Vec<String>,
}

pub(super) struct InfoFile {
    path: String,
    depth: Option<usize>,
    comments: Vec<Comment>,
}

impl InfoFile {
    pub(super) fn load(
        path: &str,
        display: &str,
        depth: Option<usize>,
        fs: &dyn FuseFileSystem,
        budget: &ExecutionBudget,
    ) -> Result<Option<Self>, String> {
        let regular = operand_stat(fs, budget, path, true)
            .is_ok_and(|stat| stat.metadata.kind == VfsEntryKind::File);
        let mut directory = path;
        let bytes = loop {
            let source = if regular {
                path.to_owned()
            } else {
                format!("{directory}/.info")
            };
            match collect_operand(fs, budget, &source) {
                Ok(bytes) => break bytes,
                Err(_) => {
                    budget.check_cancelled()?;
                    // A root also searches its parents, retaining the root's rule scope.
                    if regular || depth != Some(0) || directory == "/" {
                        return Ok(None);
                    }
                    directory = directory.rsplit_once('/').map_or("/", |(parent, _)| {
                        if parent.is_empty() { "/" } else { parent }
                    });
                }
            }
        };
        let text = bytes_to_stream_string(&bytes);
        let mut comments = Vec::new();
        let mut patterns = Vec::new();
        let mut lines = Vec::new();
        for line in text.split_terminator('\n') {
            budget.tick_loop()?;
            if line.starts_with('#') {
                continue;
            }
            let mut line = line;
            while line.ends_with(' ') && !line.ends_with("\\ ") {
                line = &line[..line.len() - 1];
            }
            let mut chars = line.chars();
            let mut unescaped = String::new();
            while let Some(ch) = chars.next() {
                unescaped.push(if ch == '\\' {
                    chars.next().unwrap_or(ch)
                } else {
                    ch
                });
            }
            if unescaped.is_empty() {
                continue;
            }
            if let Some(line) = unescaped.strip_prefix('\t') {
                lines.push(line.to_owned());
            } else {
                if !lines.is_empty() {
                    if !patterns.is_empty() {
                        comments.push(Comment {
                            patterns: std::mem::take(&mut patterns),
                            lines: std::mem::take(&mut lines),
                        });
                    }
                    lines.clear();
                }
                patterns.push(unescaped.strip_prefix('/').unwrap_or(&unescaped).to_owned());
            }
        }
        if !patterns.is_empty() {
            comments.push(Comment { patterns, lines });
        }
        Ok(Some(Self {
            path: display.to_owned(),
            depth,
            comments,
        }))
    }
}

fn matches(
    pattern: &str,
    path: &str,
    is_dir: bool,
    ignore_case: bool,
    budget: &ExecutionBudget,
) -> Result<bool, String> {
    for pattern in pattern.split('|') {
        let pattern = if let Some(pattern) = pattern.strip_suffix('/') {
            if !is_dir {
                continue;
            }
            pattern
        } else {
            pattern
        };
        // Match components so * cannot consume /; ** can span directories.
        let parts: Vec<_> = path.split('/').collect();
        let mut matched = vec![false; parts.len() + 1];
        matched[0] = true;
        for part in pattern.split('/') {
            if part == "**" {
                for i in 1..matched.len() {
                    budget.tick_loop()?;
                    matched[i] |= matched[i - 1];
                }
            } else {
                for i in (1..matched.len()).rev() {
                    budget.tick_loop()?;
                    matched[i] = matched[i - 1]
                        && crate::shell::expand::glob_match_ext(part, parts[i - 1], ignore_case);
                }
                matched[0] = false;
            }
        }
        if matched[parts.len()] {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn comments(
    files: &[InfoFile],
    entry: &super::TreeEntry,
    depth: usize,
    ignore_case: bool,
    budget: &ExecutionBudget,
) -> Result<Option<Vec<String>>, String> {
    if depth == 0 {
        return Ok(None);
    }
    for file in files.iter().rev() {
        for comment in &file.comments {
            for pattern in &comment.patterns {
                if matches(pattern, &entry.display, entry.is_dir, ignore_case, budget)?
                    || (file.depth == Some(depth - 1)
                        && matches(pattern, &entry.name, entry.is_dir, ignore_case, budget)?)
                    || matches(
                        &format!("{}/{pattern}", file.path),
                        &entry.display,
                        entry.is_dir,
                        ignore_case,
                        budget,
                    )?
                {
                    return Ok(Some(comment.lines.clone()));
                }
            }
        }
    }
    Ok(None)
}

pub(super) fn write_comments(
    out: &mut String,
    lines: &[String],
    prefix: &str,
    last: bool,
    branches: &[String; 3],
    ansi: bool,
) {
    let utf8 = branches[0] == "├── ";
    let prefix = if ansi {
        format!("\x1b(0{prefix}{}\x1b(B", if last { "    " } else { "x   " })
    } else {
        let prefix = format!("{prefix}{}", if last { "    " } else { &branches[2] });
        if utf8 {
            prefix.replace("│   ", "│\u{a0}\u{a0} ")
        } else {
            prefix
        }
    };
    for (index, line) in lines.iter().enumerate() {
        let marker = if !utf8 {
            "["
        } else if lines.len() == 1 {
            "{"
        } else if index == 0 {
            "⎧"
        } else if index + 1 == lines.len() {
            "⎩"
        } else if index == 1 {
            "⎨"
        } else {
            "⎪"
        };
        out.push_str(&format!("{prefix} {marker} {line}\n"));
    }
}
