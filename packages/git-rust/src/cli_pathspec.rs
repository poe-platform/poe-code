use crate::GitError;

fn split_magic(path: &str) -> (&str, &str) {
    if path.starts_with(":(") {
        if let Some(end) = path.find(')') {
            return path.split_at(end + 1);
        }
    } else if path.starts_with(":!") || path.starts_with(":^") || path.starts_with(":/") {
        return path.split_at(2);
    }
    ("", path)
}

pub(crate) fn repository_path(root: &str, cwd: &str, path: &str) -> String {
    let (magic, pattern) = split_magic(path);
    let top = magic == ":/"
        || magic
            .trim_start_matches(":(")
            .trim_end_matches(')')
            .split(',')
            .any(|m| m == "top");
    let path = crate::cli::repository_path(root, if top { root } else { cwd }, pattern);
    format!("{magic}{path}")
}

pub(crate) struct Pathspec {
    path: String,
    pattern: Option<glob::Pattern>,
    glob: bool,
    exclude: bool,
}

impl Pathspec {
    pub(crate) fn new(path: &str) -> Result<Self, GitError> {
        let (magic, path) = split_magic(path);
        let mut glob = false;
        let mut literal = false;
        let mut exclude = false;
        for mode in magic
            .trim_start_matches(":(")
            .trim_end_matches(')')
            .split(',')
        {
            match mode {
                "" | "top" | ":/" => {}
                "glob" => glob = true,
                "literal" => literal = true,
                "exclude" | ":!" | ":^" => exclude = true,
                _ => {
                    return Err(GitError::internal(&format!(
                        "unsupported pathspec magic '{mode}'"
                    )));
                }
            }
        }
        if glob && literal {
            return Err(GitError::internal("'literal' and 'glob' are incompatible"));
        }
        let path = path.trim_end_matches('/').to_string();
        let pattern = if literal {
            None
        } else {
            // Ordinary Git pathspecs let '*' cross '/', and '**' is just '*'.
            // Only glob magic gives '**/' its zero-or-more-directories meaning.
            let mut pattern = String::new();
            let mut chars = path.chars().peekable();
            while let Some(c) = chars.next() {
                if c == '\\' {
                    if let Some(escaped) = chars.next() {
                        pattern.push_str(&glob::Pattern::escape(&escaped.to_string()));
                    } else {
                        pattern.push(c);
                    }
                } else {
                    pattern.push(c);
                    if c == '*' && !glob {
                        while chars.peek() == Some(&'*') {
                            chars.next();
                        }
                    }
                }
            }
            match glob::Pattern::new(&pattern) {
                Ok(pattern) => Some(pattern),
                Err(_) if !glob => None,
                Err(e) => {
                    return Err(GitError::internal(&format!(
                        "invalid pathspec '{path}': {e}"
                    )));
                }
            }
        };
        Ok(Self {
            path,
            pattern,
            glob,
            exclude,
        })
    }

    fn matches(&self, path: &str) -> bool {
        self.path == "."
            || self.path == path
            || path
                .strip_prefix(&self.path)
                .is_some_and(|rest| rest.starts_with('/'))
            || self.pattern.as_ref().is_some_and(|pattern| {
                pattern.matches_with(
                    path,
                    glob::MatchOptions {
                        require_literal_separator: self.glob,
                        ..Default::default()
                    },
                )
            })
    }

    pub(crate) fn matches_paths(path: &str, paths: &[Self]) -> bool {
        (!paths.iter().any(|p| !p.exclude) || paths.iter().any(|p| !p.exclude && p.matches(path)))
            && !paths.iter().any(|p| p.exclude && p.matches(path))
    }
}
