use crate::models::TreeEntry;
use crate::{GitError, MemoryFs};
use std::collections::BTreeMap;

struct ExportRule {
    pattern: glob::Pattern,
    anchored: bool,
    directory: bool,
    ignored: bool,
}

pub(crate) struct ExportAttributes(BTreeMap<String, Vec<ExportRule>>);

impl ExportAttributes {
    pub(crate) fn from_tree(
        fs: &MemoryFs,
        gitdir: &str,
        tree: &BTreeMap<String, TreeEntry>,
    ) -> Result<Self, GitError> {
        let mut attributes = BTreeMap::new();
        for (path, entry) in tree {
            let (directory, name) = path.rsplit_once('/').unwrap_or(("", path));
            if name != ".gitattributes" || entry.mode == "120000" {
                continue;
            }
            let blob = crate::commands::plumbing::read_blob(fs, gitdir, &entry.oid, None)?;
            let mut rules = Vec::new();
            for line in String::from_utf8_lossy(&blob.blob).lines() {
                let mut words = line.split_whitespace();
                let Some(pattern) = words.next() else {
                    continue;
                };
                if pattern.starts_with(['#', '!']) {
                    continue;
                }
                let ignored = words
                    .filter_map(|word| match word {
                        "export-ignore" => Some(true),
                        "-export-ignore" | "!export-ignore" => Some(false),
                        _ if word.starts_with("export-ignore=") => Some(false),
                        _ => None,
                    })
                    .next_back();
                let Some(ignored) = ignored else { continue };
                let directory = pattern.ends_with('/');
                let pattern = pattern.trim_end_matches('/');
                let anchored = pattern.contains('/');
                if let Ok(pattern) = glob::Pattern::new(pattern.trim_start_matches('/')) {
                    rules.push(ExportRule {
                        pattern,
                        anchored,
                        directory,
                        ignored,
                    });
                }
            }
            attributes.insert(directory.to_string(), rules);
        }
        Ok(Self(attributes))
    }

    pub(crate) fn is_ignored(&self, path: &str) -> bool {
        // Git prunes excluded directories before considering child overrides.
        std::iter::successors(Some(path), |path| {
            path.rsplit_once('/').map(|(parent, _)| parent)
        })
        .any(|candidate| self.attribute_is_set(candidate, candidate != path))
    }

    fn attribute_is_set(&self, path: &str, is_directory: bool) -> bool {
        // Check nearest attributes first; the last matching assignment wins.
        let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
        for directory in std::iter::successors(Some(parent), |directory| {
            if directory.is_empty() {
                None
            } else {
                Some(directory.rsplit_once('/').map_or("", |(parent, _)| parent))
            }
        }) {
            let Some(rules) = self.0.get(directory) else {
                continue;
            };
            let relative = if directory.is_empty() {
                path
            } else {
                &path[directory.len() + 1..]
            };
            for rule in rules.iter().rev() {
                let candidate = if rule.anchored {
                    relative
                } else {
                    relative.rsplit('/').next().unwrap()
                };
                if (!rule.directory || is_directory)
                    && rule.pattern.matches_with(
                        candidate,
                        glob::MatchOptions {
                            require_literal_separator: true,
                            ..Default::default()
                        },
                    )
                {
                    return rule.ignored;
                }
            }
        }
        false
    }
}
