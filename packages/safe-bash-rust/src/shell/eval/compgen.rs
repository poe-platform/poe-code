use super::*;
use crate::commands::search::{KNOWN_COMMAND_NAMES, is_external_command};
use crate::vfs::VfsEntryKind;
use crate::vfs::fuse_runtime::{
    FuseReadDirectoryOptions, FuseReadOptions, read_fuse_directory, read_fuse_file,
};

const USAGE: &str = "compgen: usage: compgen [-V varname] [-abcdefgjksuv] [-o option] [-A action] [-G globpat] [-W wordlist] [-F function] [-C command] [-X filterpat] [-P prefix] [-S suffix] [word]\n";

const ACTIONS: &[&str] = &[
    "alias",
    "arrayvar",
    "binding",
    "builtin",
    "disabled",
    "enabled",
    "export",
    "function",
    "group",
    "helptopic",
    "hostname",
    "job",
    "keyword",
    "running",
    "service",
    "setopt",
    "shopt",
    "signal",
    "stopped",
    "user",
    "variable",
    "command",
    "file",
    "directory",
];
const OPTIONS: &[&str] = &[
    "bashdefault",
    "default",
    "dirnames",
    "filenames",
    "fullquote",
    "noquote",
    "nosort",
    "nospace",
    "plusdirs",
];

impl EvalState<'_> {
    pub(super) fn builtin_compgen(
        &mut self,
        args: &[String],
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let mut actions = BTreeSet::new();
        let mut options = BTreeSet::new();
        let mut arguments = BTreeMap::new();
        let mut index = 0;
        let mut selected = false;
        let error = |message: String, status| BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("compgen: {message}\n"),
            exit_code: status,
        };
        while let Some(argument) = args.get(index) {
            if argument == "--help" {
                return Ok(BuiltinOutcome {
                    stdout: "compgen: compgen [-V varname] [-abcdefgjksuv] [-o option] [-A action] [-G globpat] [-W wordlist] [-F function] [-C command] [-X filterpat] [-P prefix] [-S suffix] [word]\n    Display possible completions depending on the options.\n    \n    Intended to be used from within a shell function generating possible\n    completions.  If the optional WORD argument is present, generate matches\n    against WORD.\n    \n    If the -V option is supplied, store the possible completions in the indexed\n    array VARNAME instead of printing them to the standard output.\n    \n    Exit Status:\n    Returns success unless an invalid option is supplied or an error occurs.\n".to_owned(),
                    stderr: String::new(),
                    exit_code: 2,
                });
            }
            if argument == "--" {
                index += 1;
                break;
            }
            if !argument.starts_with('-') || argument == "-" {
                break;
            }
            index += 1;
            let mut flags = argument[1..].char_indices().peekable();
            while let Some((offset, flag)) = flags.next() {
                selected = true;
                let action = match flag {
                    'a' => Some("alias"),
                    'b' => Some("builtin"),
                    'c' => Some("command"),
                    'd' => Some("directory"),
                    'e' => Some("export"),
                    'f' => Some("file"),
                    'g' => Some("group"),
                    'j' => Some("job"),
                    'k' => Some("keyword"),
                    's' => Some("service"),
                    'u' => Some("user"),
                    'v' => Some("variable"),
                    _ => None,
                };
                if let Some(action) = action {
                    actions.insert(action);
                    continue;
                }
                if !"AoGWFCXPSV".contains(flag) {
                    let mut out = error(format!("-{flag}: invalid option"), 2);
                    out.stderr.push_str(USAGE);
                    return Ok(out);
                }
                let value = if flags.peek().is_some() {
                    &argument[offset + 1 + flag.len_utf8()..]
                } else if let Some(value) = args.get(index) {
                    index += 1;
                    value
                } else {
                    let mut out = error(format!("-{flag}: option requires an argument"), 2);
                    out.stderr.push_str(USAGE);
                    return Ok(out);
                };
                match flag {
                    'A' => {
                        let Some(action) = ACTIONS.iter().find(|action| **action == value) else {
                            return Ok(error(format!("{value}: invalid action name"), 2));
                        };
                        actions.insert(*action);
                    }
                    'o' => {
                        if !OPTIONS.contains(&value) {
                            return Ok(error(format!("{value}: invalid option name"), 2));
                        }
                        options.insert(value);
                    }
                    _ => {
                        arguments.insert(flag, value);
                    }
                }
                break;
            }
        }
        let word = args.get(index).map(String::as_str).unwrap_or("");
        let mut out = BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
        if !selected {
            return Ok(out);
        }
        let array = arguments.get(&'V').copied();
        if let Some(name) = array {
            if !is_valid_shell_ident(name) {
                return Ok(error(format!("`{name}': not a valid identifier"), 2));
            }
        }
        for flag in ['F', 'C'] {
            if arguments.contains_key(&flag) {
                self.queue_pending_stderr(
                    &format!("compgen: warning: -{flag} option may not work as you expect\n"),
                    0,
                );
            }
        }
        let mut candidates = Vec::new();
        for action in ACTIONS.iter().filter(|action| actions.contains(**action)) {
            candidates.extend(self.completion_action(action, word)?);
            self.check_completions(&candidates)?;
        }
        if let Some(pattern) = arguments.get(&'G') {
            let mut env = self.env.clone();
            env.insert("\0shopt_nullglob".into(), "1".into());
            env.remove("GLOBIGNORE");
            env.remove("\0shopt_failglob");
            let matches = expand_globs_in_word_with_projection(
                pattern,
                pattern,
                self.cwd,
                self.fs.as_ref(),
                self.budget,
                &env,
            );
            candidates.extend(matches.into_iter().filter(|path| {
                shell_stat(
                    self.fs.as_ref(),
                    self.budget,
                    &absolute_operand(self.cwd, path),
                    false,
                )
                .is_ok()
            }));
        }
        self.check_completions(&candidates)?;
        if let Some(words) = arguments.get(&'W') {
            for raw in completion_words(words, effective_ifs(self.env)) {
                let expanded = if self.is_braceexpand_enabled() {
                    expand_braces_with_limits(
                        &raw,
                        self.budget.limits.max_expansion_fields,
                        self.budget.limits.max_expansion_bytes,
                    )?
                    .0
                } else {
                    vec![raw]
                };
                for raw in expanded {
                    let raw = self.expand_tilde_in_word(&raw, false);
                    let mut segments = Vec::new();
                    self.collect_word_segments(&raw, false, false, true, &mut segments)?;
                    candidates.extend(
                        self.expand_word_segments(segments, true, false)?
                            .into_iter()
                            .filter(|name| name.starts_with(word)),
                    );
                    self.check_completions(&candidates)?;
                }
            }
        }
        let mut retry = false;
        if let Some(function) = arguments.get(&'F') {
            if !self.functions.contains_key(*function) {
                self.queue_pending_stderr(
                    &format!("completion: function `{function}' not found\n"),
                    0,
                );
            } else {
                self.assign_variable("COMP_LINE", "", false)?;
                for name in ["COMP_POINT", "COMP_KEY", "COMP_TYPE"] {
                    self.assign_variable(name, "0", false)?;
                }
                self.assign_variable("COMP_CWORD", "-1", false)?;
                self.assign_variable("COMP_WORDS", "\0__ARRAY_LITERAL__()", false)?;
                let result = self.dispatch_words(
                    &[(*function).into(), "compgen".into(), word.into(), "".into()],
                    stdin,
                    DispatchMode::Shell,
                );
                let (_, associative, is_array, entries, _) =
                    get_var_meta_info("COMPREPLY", self.env);
                let replies = if associative {
                    Vec::new()
                } else if is_array {
                    entries.into_iter().map(|(_, value)| value).collect()
                } else {
                    self.env
                        .get("COMPREPLY")
                        .cloned()
                        .into_iter()
                        .collect::<Vec<_>>()
                };
                for name in [
                    "COMP_LINE",
                    "COMP_POINT",
                    "COMP_KEY",
                    "COMP_TYPE",
                    "COMP_CWORD",
                    "COMP_WORDS",
                    "COMPREPLY",
                ] {
                    self.builtin_unset(&[name.into()]);
                }
                let result = result?;
                out.stdout.push_str(&result.stdout);
                self.queue_pending_stderr(&result.stderr, stream_byte_len(&result.stderr));
                retry = result.exit_code == 124;
                if retry {
                    candidates.clear();
                } else {
                    candidates.extend(replies);
                }
                self.check_completions(&candidates)?;
            }
        }
        if let Some(command) = arguments.get(&'C').filter(|_| !retry) {
            let quoted_bytes = word
                .len()
                .saturating_add(word.matches('\'').count().saturating_mul(3));
            if command
                .len()
                .saturating_add(quoted_bytes)
                .saturating_add(14)
                > self.budget.limits.max_expansion_bytes
            {
                return Err(brace_limit_err(
                    "maxExpansionBytes",
                    self.budget.limits.max_expansion_bytes,
                ));
            }
            let source = format!("{command} compgen '{}' ''", word.replace('\'', "'\\''"));
            for (name, value) in [
                ("COMP_LINE", ""),
                ("COMP_POINT", "0"),
                ("COMP_KEY", "0"),
                ("COMP_TYPE", "0"),
            ] {
                self.assign_variable(name, value, false)?;
                self.env.remove(&format!("\0unexported__{name}"));
            }
            let output = self.run_command_substitution_raw(&source);
            for name in [
                "COMP_LINE",
                "COMP_POINT",
                "COMP_KEY",
                "COMP_TYPE",
                "COMP_WORDS",
                "COMP_CWORD",
            ] {
                self.builtin_unset(&[name.into()]);
            }
            let output = output?;
            let mut line = String::new();
            let mut escaped = false;
            for ch in output.trim_end_matches('\n').chars() {
                if ch == '\n' && !escaped {
                    if !line.is_empty() {
                        candidates.push(std::mem::take(&mut line));
                    }
                } else {
                    line.push(ch);
                }
                escaped = ch == '\\' && !escaped;
            }
            if !line.is_empty() {
                candidates.push(line);
            }
        }
        self.check_completions(&candidates)?;
        if let Some(filter) = arguments.get(&'X') {
            let (negate, pattern) = filter
                .strip_prefix('!')
                .map_or((false, *filter), |pattern| (true, pattern));
            let mut expanded = String::new();
            let mut chars = pattern.chars();
            while let Some(ch) = chars.next() {
                self.budget.check_cancelled().map_err(EvalError::Budget)?;
                let escaped = if ch == '\\' { chars.next() } else { None };
                let bytes = if let Some(next) = escaped {
                    usize::from(next != '&') + next.len_utf8()
                } else if ch == '&' {
                    word.len()
                } else {
                    ch.len_utf8()
                };
                if bytes
                    > self
                        .budget
                        .limits
                        .max_expansion_bytes
                        .saturating_sub(expanded.len())
                {
                    return Err(brace_limit_err(
                        "maxExpansionBytes",
                        self.budget.limits.max_expansion_bytes,
                    ));
                }
                if let Some(next) = escaped {
                    if next != '&' {
                        expanded.push('\\');
                    }
                    expanded.push(next);
                } else if ch == '&' {
                    expanded.push_str(word);
                } else {
                    expanded.push(ch);
                }
            }
            candidates.retain(|candidate| {
                self.budget.check_cancelled().is_ok()
                    && glob_match_full(
                        &expanded,
                        candidate,
                        self.get_shopt_enabled("nocasematch", false),
                        self.get_shopt_enabled("extglob", false),
                    ) == negate
            });
        }
        let prefix = arguments.get(&'P').copied().unwrap_or("");
        let suffix = arguments.get(&'S').copied().unwrap_or("");
        self.check_completions(&candidates)?;
        if !prefix.is_empty() || !suffix.is_empty() {
            let bytes = candidates
                .iter()
                .map(|candidate| candidate.len() + 1)
                .sum::<usize>();
            let extra = prefix
                .len()
                .saturating_add(suffix.len())
                .saturating_mul(candidates.len());
            if extra > self.budget.limits.max_expansion_bytes.saturating_sub(bytes) {
                return Err(brace_limit_err(
                    "maxExpansionBytes",
                    self.budget.limits.max_expansion_bytes,
                ));
            }
            for candidate in &mut candidates {
                *candidate = format!("{prefix}{candidate}{suffix}");
            }
        }
        if !retry
            && (options.contains("plusdirs")
                || candidates.is_empty() && options.contains("dirnames"))
        {
            candidates.extend(self.completion_files(word, true, false, true)?);
        }
        if !retry && candidates.is_empty() && options.contains("bashdefault") {
            if let Some(name) = word.strip_prefix("${") {
                candidates.extend(
                    self.completion_action("variable", name)?
                        .into_iter()
                        .map(|name| format!("${{{name}}}")),
                );
            } else if let Some(name) = word.strip_prefix('$') {
                candidates.extend(
                    self.completion_action("variable", name)?
                        .into_iter()
                        .map(|name| format!("${name}")),
                );
            } else if let Some(name) = word.strip_prefix('~') {
                candidates.extend(
                    self.completion_action("user", name)?
                        .into_iter()
                        .map(|name| format!("~{name}")),
                );
            } else if let Some(name) = word.strip_prefix('@') {
                candidates.extend(
                    self.completion_action("hostname", name)?
                        .into_iter()
                        .map(|name| format!("@{name}")),
                );
            }
        }
        if !retry && candidates.is_empty() && options.contains("default") {
            candidates.extend(self.completion_files(word, false, false, true)?);
        }
        self.check_completions(&candidates)?;
        out.exit_code = i32::from(candidates.is_empty());
        if let Some(name) = array {
            let resolved = resolve_nameref_base(name, self.env).to_owned();
            if !is_valid_shell_ident(&resolved) {
                out.stderr
                    .push_str(&format!("compgen: `{resolved}': not a valid identifier\n"));
                out.exit_code = 1;
                return Ok(out);
            }
            let (_, associative, _, _, attributes) = get_var_meta_info(&resolved, self.env);
            if associative || attributes.contains('r') {
                out.stderr.push_str(&if attributes.contains('r') {
                    format!("{resolved}: readonly variable\n")
                } else {
                    format!("compgen: {resolved}: not an indexed array\n")
                });
                out.exit_code = 1;
                return Ok(out);
            }
            if resolved == name && attributes.contains('n') {
                self.env.remove(&format!("\0nameref__{name}"));
                self.env
                    .insert(format!("\0attr__{name}"), attributes.replace('n', ""));
                out.stderr
                    .push_str(&format!("warning: {name}: removing nameref attribute\n"));
            }
            let values = candidates
                .iter()
                .map(|value| format!("'{}'", value.replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ");
            self.assign_variable(name, &format!("\0__ARRAY_LITERAL__({values})"), false)?;
        } else {
            for candidate in candidates {
                out.stdout.push_str(&candidate);
                out.stdout.push('\n');
            }
        }
        Ok(out)
    }

    fn check_completions(&self, candidates: &[String]) -> Result<(), EvalError> {
        self.budget.check_cancelled().map_err(EvalError::Budget)?;
        self.budget.check_exceeded().map_err(EvalError::Budget)?;
        let limits = &self.budget.limits;
        if candidates.len() > limits.max_expansion_fields {
            return Err(brace_limit_err(
                "maxExpansionFields",
                limits.max_expansion_fields,
            ));
        }
        if candidates
            .iter()
            .map(|name| name.len().saturating_add(1))
            .sum::<usize>()
            > limits.max_expansion_bytes
        {
            return Err(brace_limit_err(
                "maxExpansionBytes",
                limits.max_expansion_bytes,
            ));
        }
        Ok(())
    }

    fn completion_action(&mut self, action: &str, word: &str) -> Result<Vec<String>, EvalError> {
        let mut names = Vec::new();
        match action {
            "alias" => names.extend(
                self.env
                    .keys()
                    .filter_map(|key| key.strip_prefix("\0alias__").map(str::to_owned)),
            ),
            "function" => names.extend(self.functions.keys().cloned()),
            "builtin" | "enabled" | "disabled" | "helptopic" => {
                names.extend(SHELL_BUILTINS.iter().filter(|name| match action {
                    "enabled" => !self.is_builtin_disabled(name),
                    "disabled" => self.is_builtin_disabled(name),
                    _ => true,
                }).map(|name| (*name).into()));
                names.sort();
            }
            "keyword" => names.extend(SHELL_KEYWORDS.iter().map(|name| (*name).into())),
            "setopt" => names.extend(SET_OPTIONS.iter().map(|name| (*name).into())),
            "shopt" => names.extend(SHOPT_OPTIONS.iter().map(|name| (*name).into())),
            "signal" => {
                names.push("EXIT".into());
                names.extend(
                    Self::trap_signal_catalog()
                        .iter()
                        .map(|(_, name)| (*name).into()),
                );
                names.extend([
                    "SIGJUNK(32)".into(),
                    "SIGJUNK(33)".into(),
                    "SIGRTMIN".into(),
                ]);
                names.extend((1..=15).map(|offset| format!("SIGRTMIN+{offset}")));
                names.extend((1..=14).rev().map(|offset| format!("SIGRTMAX-{offset}")));
                names.extend([
                    "SIGRTMAX".into(),
                    "DEBUG".into(),
                    "ERR".into(),
                    "RETURN".into(),
                ]);
            }
            "variable" | "arrayvar" | "export" => {
                let mut variables = BTreeSet::new();
                for key in self.env.keys() {
                    if is_valid_shell_ident(key) {
                        variables.insert(key.as_str());
                    }
                    for metadata in [
                        "\0attr__",
                        "\0declared__",
                        "\0keys__",
                        "\0assoc__",
                        "\0nameref__",
                    ] {
                        if let Some(name) = key.strip_prefix(metadata) {
                            variables.insert(name);
                        }
                    }
                }
                for (name, disabled) in [
                    ("RANDOM", "\0random_disabled"),
                    ("SECONDS", "\0seconds_disabled"),
                ] {
                    if self.env.get(disabled).is_none_or(|value| value != "1") {
                        variables.insert(name);
                    }
                }
                for name in variables {
                    let (_, _, array, _, attributes) = get_var_meta_info(name, self.env);
                    let dynamic = match name {
                        "RANDOM" => self
                            .env
                            .get("\0random_disabled")
                            .is_none_or(|value| value != "1"),
                        "SECONDS" => self
                            .env
                            .get("\0seconds_disabled")
                            .is_none_or(|value| value != "1"),
                        _ => false,
                    };
                    let assigned = dynamic
                        || self.env.contains_key(name)
                        || self.env.contains_key(&format!("\0keys__{name}"))
                        || self
                            .env
                            .get(&format!("\0nameref__{name}"))
                            .is_some_and(|target| !target.is_empty());
                    if assigned
                        && (action == "variable"
                            || action == "arrayvar" && array
                            || action == "export"
                                && (attributes.contains('x')
                                    || self.env.contains_key(name)
                                        && super::super::is_exported_scalar(self.env, name)))
                    {
                        names.push(name.into());
                    }
                }
            }
            "file" | "directory" => {
                return self.completion_files(word, action == "directory", false, true);
            }
            "command" => {
                if word.contains('/') {
                    return self.completion_files(word, false, true, true);
                }
                for category in ["alias", "keyword", "function", "enabled"] {
                    names.extend(self.completion_action(category, word)?);
                }
                names.extend(
                    KNOWN_COMMAND_NAMES
                        .iter()
                        .filter(|name| is_external_command(name) && !self.is_builtin_disabled(name))
                        .map(|name| (*name).into()),
                );
                names.extend(self.custom_commands.keys().filter(|name| !self.is_builtin_disabled(name)).cloned());
                names.extend(["bash".into(), "sh".into(), "zsh".into()]);
                if let Some(path) = effective_path_env(self.env).map(str::to_owned) {
                    for directory in path.split(':') {
                        let directory = if directory.is_empty() { "." } else { directory };
                        for name in self.completion_files(
                            &format!("{directory}/{word}"),
                            false,
                            true,
                            false,
                        )? {
                            if shell_stat(
                                self.fs.as_ref(),
                                self.budget,
                                &absolute_operand(self.cwd, &name),
                                true,
                            )
                            .is_ok_and(|stat| stat.kind == VfsEntryKind::File)
                            {
                                names.push(name.rsplit('/').next().unwrap_or(&name).into());
                            }
                        }
                    }
                }
            }
            "job" | "running" | "stopped" => {
                for (_, pid, command) in self.active_job_entries() {
                    let stopped = self.env.contains_key(&format!("\0job_stopped__{pid}"));
                    if action == "job" || (action == "stopped") == stopped {
                        if let Some(name) = completion_words(&command, " \t\n").first() {
                            names.push(name.clone());
                        }
                    }
                }
            }
            "user" | "group" | "hostname" | "service" => {
                let file = match action {
                    "user" => "/etc/passwd",
                    "group" => "/etc/group",
                    "service" => "/etc/services",
                    _ => self
                        .env
                        .get("HOSTFILE")
                        .map(String::as_str)
                        .unwrap_or("/etc/hosts"),
                };
                let mut remaining = self.budget.limits.max_expansion_bytes;
                names.extend(self.completion_database(
                    action,
                    file,
                    &mut BTreeSet::new(),
                    &mut remaining,
                )?);
            }
            // Readline bindings do not exist in this runtime.
            "binding" => {}
            _ => unreachable!(),
        }
        names.retain(|name| name.starts_with(word));
        self.check_completions(&names)?;
        Ok(names)
    }

    fn completion_database(
        &self,
        action: &str,
        file: &str,
        ancestors: &mut BTreeSet<String>,
        remaining: &mut usize,
    ) -> Result<Vec<String>, EvalError> {
        let path = absolute_operand(self.cwd, file);
        if !ancestors.insert(path.clone()) {
            return Ok(Vec::new());
        }
        self.budget.enter_recursion().map_err(EvalError::Budget)?;
        let result = (|| {
            let bytes = match run_fuse_future(read_fuse_file(
                self.fs.as_ref(),
                path.as_bytes(),
                &FuseReadOptions {
                    resolution: self
                        .budget
                        .fuse_path_options(&path)
                        .map_err(EvalError::Budget)?,
                    max_bytes: Some(*remaining),
                    ..Default::default()
                },
            )) {
                Ok(bytes) => bytes,
                Err(error)
                    if ["ENOENT", "ENOTDIR", "EACCES"]
                        .iter()
                        .any(|code| error.starts_with(code)) =>
                {
                    Vec::new()
                }
                Err(error) => return Err(EvalError::Budget(error)),
            };
            *remaining = remaining.saturating_sub(bytes.len());
            let mut names = Vec::new();
            for line in bytes_to_stream_string(&bytes).lines() {
                let line = line.split('#').next().unwrap_or("");
                match action {
                    "user" | "group" => {
                        if let Some((name, _)) = line.split_once(':') {
                            names.push(name.into());
                        }
                    }
                    "hostname" => {
                        let mut fields = line.split_whitespace();
                        if fields.next() == Some("$include") {
                            if let Some(path) = fields.next() {
                                names.extend(
                                    self.completion_database(action, path, ancestors, remaining)?,
                                );
                            }
                        } else {
                            names.extend(fields.map(str::to_owned));
                        }
                    }
                    _ => {
                        let mut fields = line.split_whitespace();
                        if let Some(name) = fields.next() {
                            names.push(name.into());
                        }
                        fields.next();
                        names.extend(fields.map(str::to_owned));
                    }
                }
                if names.len() > self.budget.limits.max_expansion_fields {
                    return Err(brace_limit_err(
                        "maxExpansionFields",
                        self.budget.limits.max_expansion_fields,
                    ));
                }
            }
            Ok(names)
        })();
        self.budget.leave_recursion();
        ancestors.remove(&path);
        result
    }

    fn completion_files(
        &mut self,
        word: &str,
        directories: bool,
        executable: bool,
        expand_directory: bool,
    ) -> Result<Vec<String>, EvalError> {
        let (prefix, filename) = word
            .rsplit_once('/')
            .map_or(("", word), |(prefix, filename)| {
                (&word[..prefix.len() + 1], filename)
            });
        let raw = if prefix.is_empty() { "." } else { prefix };
        let lookup = if expand_directory {
            let mut raw = self.expand_tilde_in_word(raw, false);
            if let Some((user, rest)) = raw
                .strip_prefix('~')
                .and_then(|value| value.split_once('/'))
                && !user.is_empty()
                && user != "+"
                && user != "-"
            {
                let bytes = match run_fuse_future(read_fuse_file(
                    self.fs.as_ref(),
                    b"/etc/passwd",
                    &FuseReadOptions {
                        resolution: self
                            .budget
                            .fuse_path_options("/etc/passwd")
                            .map_err(EvalError::Budget)?,
                        max_bytes: Some(self.budget.limits.max_expansion_bytes),
                        ..Default::default()
                    },
                )) {
                    Ok(bytes) => bytes,
                    Err(error)
                        if ["ENOENT", "ENOTDIR", "EACCES"]
                            .iter()
                            .any(|code| error.starts_with(code)) =>
                    {
                        Vec::new()
                    }
                    Err(error) => return Err(EvalError::Budget(error)),
                };
                if let Some(home) = bytes_to_stream_string(&bytes).lines().find_map(|line| {
                    let mut fields = line.split(':');
                    (fields.next() == Some(user))
                        .then(|| fields.nth(4))
                        .flatten()
                }) {
                    raw = format!("'{}'/{rest}", home.replace('\'', "'\\''"));
                }
            }
            // Bash preserves direct substitutions here, while parameter operands
            // and arithmetic use ordinary shell expansion.
            self.expand_word_to_string(&protect_completion_substitutions(&raw, self.budget)?)?
        } else {
            raw.to_owned()
        };
        let directory = absolute_operand(self.cwd, &lookup);
        let mut names = Vec::new();
        let entries = read_fuse_directory(
            self.fs.as_ref(),
            &stream_string_to_bytes(&directory),
            &FuseReadDirectoryOptions {
                resolution: self
                    .budget
                    .fuse_path_options(&directory)
                    .map_err(EvalError::Budget)?,
                max_entries: Some(self.budget.limits.max_expansion_fields),
                max_bytes: Some(self.budget.limits.max_expansion_bytes),
            },
        );
        let readable = entries.is_ok();
        let entries = match entries {
            Ok(entries) => entries,
            Err(error)
                if ["ENOENT", "ENOTDIR", "EACCES"]
                    .iter()
                    .any(|code| error.starts_with(code)) =>
            {
                Vec::new()
            }
            Err(error) => return Err(EvalError::Budget(error)),
        };
        if readable && filename.starts_with('.') {
            for name in [".", ".."]
                .into_iter()
                .filter(|name| name.starts_with(filename))
            {
                names.push(format!("{prefix}{name}"));
            }
        }
        for entry in entries {
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            let name = bytes_to_stream_string(&entry.name);
            if name == "." || name == ".." || !name.starts_with(filename) {
                continue;
            }
            let path = format!("{prefix}{name}");
            if directories || executable {
                let Ok(stat) = shell_stat(
                    self.fs.as_ref(),
                    self.budget,
                    &absolute_operand(&directory, &name),
                    true,
                ) else {
                    continue;
                };
                if directories && stat.kind != VfsEntryKind::Directory {
                    continue;
                }
                if executable
                    && stat.kind != VfsEntryKind::Directory
                    && (stat.kind != VfsEntryKind::File || stat.mode & 0o111 == 0)
                {
                    continue;
                }
            }
            names.push(path);
        }
        if !directories {
            for name in KNOWN_COMMAND_NAMES
                .iter()
                .copied()
                .chain(["bash", "sh", "zsh"])
                .chain(self.custom_commands.keys().map(String::as_str))
            {
                if name.starts_with(filename)
                    && self
                        .virtual_executable_name(&absolute_operand(&directory, name))
                        .is_some()
                {
                    let path = format!("{prefix}{name}");
                    if !names.contains(&path) {
                        names.push(path);
                    }
                }
            }
        }
        names.sort();
        self.check_completions(&names)?;
        Ok(names)
    }
}

fn completion_words(source: &str, ifs: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    for part in tokenize_brace_word(source) {
        match part {
            BracePart::Text { raw, .. } => {
                for ch in raw.chars() {
                    if ifs.contains(ch) {
                        if !word.is_empty() {
                            words.push(std::mem::take(&mut word));
                        }
                    } else {
                        word.push(ch);
                    }
                }
            }
            BracePart::Quoted { raw, .. }
            | BracePart::AnsiQuote { raw, .. }
            | BracePart::Atom { raw, .. } => word.push_str(&raw),
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

// The filename completer expands directory parameters but leaves direct command
// substitutions as path text. Quoting those tokens lets the normal evaluator
// retain the distinct nested-parameter/arithmetic behavior without running them.
fn protect_completion_substitutions(
    source: &str,
    budget: &ExecutionBudget,
) -> Result<String, EvalError> {
    let chars: Vec<char> = source.chars().collect();
    let mut out = String::new();
    let mut quote = None;
    let mut index = 0;
    while index < chars.len() {
        budget.check_cancelled().map_err(EvalError::Budget)?;
        let start = index;
        let ch = chars[index];
        index += 1;
        if ch == '\\' && quote != Some('\'') {
            index = (index + 1).min(chars.len());
        } else if quote == Some('\'') {
            if ch == '\'' {
                quote = None;
            }
        } else if ch == '$' && chars.get(index) == Some(&'{') {
            scan_nested_brace_sub(&chars, &mut index)?;
        } else if ch == '$' && chars.get(index) == Some(&'(') && chars.get(index + 1) == Some(&'(')
        {
            if let Some((_, end)) =
                crate::shell::lexer::find_arithmetic_end(&chars, index + 2, true)
                    .map_err(EvalError::Syntax)?
            {
                index = end;
            }
        } else if ch == '`' || matches!(ch, '$' | '<' | '>') && chars.get(index) == Some(&'(') {
            if ch != '`' {
                scan_nested_command_sub(&chars, &mut index)?;
            } else {
                while index < chars.len() {
                    let next = chars[index];
                    index += 1;
                    if next == '`' {
                        break;
                    }
                    if next == '\\' {
                        index = (index + 1).min(chars.len());
                    }
                }
            }
            if quote.is_none() {
                out.push('\'');
            }
            for &character in &chars[start..index] {
                if quote == Some('"') && matches!(character, '$' | '`' | '"' | '\\') {
                    out.push('\\');
                }
                if quote.is_none() && character == '\'' {
                    out.push_str("'\\''");
                } else {
                    out.push(character);
                }
            }
            if quote.is_none() {
                out.push('\'');
            }
            if out.len() > budget.limits.max_expansion_bytes {
                return Err(brace_limit_err(
                    "maxExpansionBytes",
                    budget.limits.max_expansion_bytes,
                ));
            }
            continue;
        } else if ch == '"' {
            quote = if quote == Some('"') { None } else { Some('"') };
        } else if ch == '\'' && quote.is_none() {
            quote = Some('\'');
        }
        out.extend(&chars[start..index]);
        if out.len() > budget.limits.max_expansion_bytes {
            return Err(brace_limit_err(
                "maxExpansionBytes",
                budget.limits.max_expansion_bytes,
            ));
        }
    }
    Ok(out)
}
