use crate::models::TreeEntry;
use crate::{GitError, MemoryFs};
use std::collections::BTreeMap;

struct ExportRule {
    pattern: glob::Pattern,
    anchored: bool,
    directory: bool,
    ignored: Option<bool>,
    substituted: Option<bool>,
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
                let mut ignored = None;
                let mut substituted = None;
                for word in words {
                    match word {
                        "export-ignore" => ignored = Some(true),
                        "-export-ignore" | "!export-ignore" => ignored = Some(false),
                        _ if word.starts_with("export-ignore=") => ignored = Some(false),
                        "export-subst" => substituted = Some(true),
                        "-export-subst" | "!export-subst" => substituted = Some(false),
                        _ if word.starts_with("export-subst=") => substituted = Some(false),
                        _ => {}
                    }
                }
                if ignored.is_none() && substituted.is_none() {
                    continue;
                }
                let directory = pattern.ends_with('/');
                let pattern = pattern.trim_end_matches('/');
                let anchored = pattern.contains('/');
                if let Ok(pattern) = glob::Pattern::new(pattern.trim_start_matches('/')) {
                    rules.push(ExportRule {
                        pattern,
                        anchored,
                        directory,
                        ignored,
                        substituted,
                    });
                }
            }
            attributes.insert(directory.to_string(), rules);
        }
        Ok(Self(attributes))
    }

    pub(crate) fn is_ignored(&self, path: &str, is_directory: bool) -> bool {
        // Git prunes excluded directories before considering child overrides.
        std::iter::successors(Some(path), |path| {
            path.rsplit_once('/').map(|(parent, _)| parent)
        })
        .any(|candidate| self.attribute_is_set(candidate, is_directory || candidate != path, |rule| rule.ignored))
    }

    pub(crate) fn is_substituted(&self, path: &str) -> bool {
        self.attribute_is_set(path, false, |rule| rule.substituted)
    }

    fn attribute_is_set(
        &self,
        path: &str,
        is_directory: bool,
        attribute: fn(&ExportRule) -> Option<bool>,
    ) -> bool {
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
                    && let Some(value) = attribute(rule)
                {
                    return value;
                }
            }
        }
        false
    }
}

pub(crate) fn substitute(
    mut bytes: &[u8],
    oid: &str,
    commit: &crate::models::git_commit::CommitObject,
) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(start) = bytes.windows(8).position(|window| window == b"$Format:") {
        let format = &bytes[start + 8..];
        let Some(end) = format.iter().position(|&byte| byte == b'$') else {
            break;
        };
        out.extend_from_slice(&bytes[..start]);
        // Only the format is text; preserve arbitrary bytes in and around it.
        for chunk in format[..end].utf8_chunks() {
            out.extend_from_slice(
                crate::cli::format_commit(oid, Some(commit), chunk.valid(), None)
                    .unwrap()
                    .as_bytes(),
            );
            out.extend_from_slice(chunk.invalid());
        }
        bytes = &format[end + 1..];
    }
    out.extend_from_slice(bytes);
    out
}
