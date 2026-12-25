use super::{
    ExecutionBudget, FuseFileSystem, TreeEntry, VfsEntryKind, collect_operand, operand_stat,
    resolve_posix_path, tree_matches_pattern,
};

struct Rule {
    pattern: String,
    basename: bool,
    directory: bool,
    exception: bool,
}

pub(super) struct IgnoreFile {
    base: String,
    rules: Vec<Rule>,
}

impl IgnoreFile {
    pub(super) fn read(
        path: &str,
        fs: &dyn FuseFileSystem,
        budget: &ExecutionBudget,
    ) -> Result<Self, String> {
        let filename =
            if operand_stat(fs, budget, path, true)?.metadata.kind == VfsEntryKind::Directory {
                resolve_posix_path(path, ".gitignore")
            } else {
                path.to_owned()
            };
        let bytes = collect_operand(fs, budget, &filename)?;
        let text = crate::vfs::bytes_to_stream_string(&bytes);
        let mut rules = Vec::new();
        for line in text.split('\n') {
            budget.tick_iteration()?;
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let exception = line.starts_with('!');
            let mut line = line;
            while line.ends_with(' ') && !line.ends_with("\\ ") {
                line = &line[..line.len() - 1];
            }
            // tree removes one level of backslash quoting when reading rules.
            let mut chars = line.chars();
            let mut pattern = String::new();
            while let Some(c) = chars.next() {
                pattern.push(if c == '\\' {
                    chars.next().unwrap_or(c)
                } else {
                    c
                });
            }
            if exception {
                pattern.remove(0);
            }
            if pattern.is_empty() {
                continue;
            }
            let directory = pattern.ends_with('/');
            let basename = pattern.find('/').is_none_or(|i| i == pattern.len() - 1);
            let pattern = pattern.strip_prefix('/').unwrap_or(&pattern);
            let pattern = pattern.strip_suffix('/').unwrap_or(pattern).to_owned();
            rules.push(Rule {
                pattern,
                basename,
                directory,
                exception,
            });
        }
        Ok(Self {
            base: path.to_owned(),
            rules,
        })
    }

    pub(super) fn directory(
        path: &str,
        parents: bool,
        fs: &dyn FuseFileSystem,
        budget: &ExecutionBudget,
    ) -> Option<Self> {
        let mut directory = path.to_owned();
        loop {
            if let Ok(mut file) =
                Self::read(&resolve_posix_path(&directory, ".gitignore"), fs, budget)
            {
                file.base = path.to_owned();
                return Some(file);
            }
            if !parents || directory == "/" || budget.check_exceeded().is_err() {
                return None;
            }
            directory = resolve_posix_path(&directory, "..");
        }
    }
}

pub(super) fn ignored(
    files: &[IgnoreFile],
    entry: &TreeEntry,
    ignore_case: bool,
    budget: &ExecutionBudget,
) -> bool {
    let mut excluded = false;
    for file in files {
        for rule in &file.rules {
            if budget.tick_iteration().is_err() {
                return true;
            }
            if rule.directory && !entry.is_dir {
                continue;
            }
            let matched = if rule.basename {
                tree_matches_pattern(&rule.pattern, &entry.name, ignore_case)
            } else if let Some(relative) = entry
                .path
                .strip_prefix(file.base.trim_end_matches('/'))
                .and_then(|s| s.strip_prefix('/'))
            {
                path_matches(&rule.pattern, relative, ignore_case, budget)
            } else {
                false
            };
            if matched {
                // Exceptions win across all files, regardless of rule order.
                if rule.exception {
                    return false;
                }
                excluded = true;
            }
        }
    }
    excluded
}

fn path_matches(pattern: &str, path: &str, ignore_case: bool, budget: &ExecutionBudget) -> bool {
    let components: Vec<_> = path.split('/').collect();
    for alternative in pattern.split('|') {
        let mut matched = vec![false; components.len() + 1];
        matched[0] = true;
        // Ordinary globs stay within one component; ** spans components.
        for part in alternative.split('/') {
            if part == "**" {
                for i in 1..matched.len() {
                    if budget.tick_iteration().is_err() {
                        return false;
                    }
                    matched[i] |= matched[i - 1];
                }
            } else {
                for i in (1..matched.len()).rev() {
                    if budget.tick_iteration().is_err() {
                        return false;
                    }
                    matched[i] = matched[i - 1]
                        && tree_matches_pattern(part, components[i - 1], ignore_case);
                }
                matched[0] = false;
            }
        }
        if matched[components.len()] {
            return true;
        }
    }
    false
}
