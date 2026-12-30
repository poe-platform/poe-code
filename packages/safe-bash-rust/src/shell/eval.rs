mod compgen;
mod enable;

const SHELL_KEYWORDS: &[&str] = &[
    "if", "then", "else", "elif", "fi", "case", "esac", "for", "select", "while", "until",
    "do", "done", "in", "function", "time", "{", "}", "!", "[[", "]]", "coproc",
];

const SHELL_BUILTINS: &[&str] = &[
    ":",
    "true",
    "false",
    "cd",
    "pwd",
    "pushd",
    "popd",
    "dirs",
    "echo",
    "printf",
    "test",
    "[",
    "read",
    "mapfile",
    "readarray",
    "getopts",
    "set",
    "shopt",
    "shift",
    "export",
    "local",
    "readonly",
    "declare",
    "typeset",
    "unset",
    "trap",
    "eval",
    "source",
    ".",
    "exec",
    "command",
    "builtin",
    "type",
    "hash",
    "umask",
    "ulimit",
    "let",
    "exit",
    "return",
    "break",
    "continue",
    "wait",
    "kill",
    "jobs",
    "disown",
    "alias",
    "unalias",
    "caller",
    "print",
    "functions",
    "setopt",
    "unsetopt",
    "compgen",
    "enable",
];

use crate::commands::integrations::IntegrationStates;
pub use super::file::ShellFile;
use crate::vfs::fuse::{FuseAccess, FuseCreateFlag, FuseEntry, FuseFileSystem, FuseInode, FuseMutationOptions, FuseOpenOptions, FuseOptions, FuseWriteOperation};
use crate::vfs::path::absolute_operand;
use crate::vfs::fuse_runtime::{FuseMkdirPathOptions, combine_cleanup, mkdir_fuse_path, write_fuse_file, OpenFuseOutputOptions, open_fuse_file, open_fuse_output, open_fuse_output_checked, open_resolved, resolve_fuse_path, run_fuse_future};
use crate::backend::{
    BackendMode, CommandContext, CommandFailure, CommandResult, HybridBackend, RustCommand,
};
use crate::budget::ExecutionBudget;
use safe_bash_byte_codec_engine::escapes::ShellMode;
use safe_bash_command_printf::QuoteStyle;
use crate::commands::{
    ChildIo, CommandInput, FileCommandInput, FileInputPosition, try_run_command_with_input,
};
use crate::shell::builtins::{
    BuiltinOutcome, cached_command_path, clear_command_hashes, effective_path_env, eval_ere_match,
    eval_test_unary_predicate, hash_order_insert, hash_order_remove, path_search_checks_cwd,
    path_targets, same_file, shell_stat, try_run_builtin,
};
use crate::shell::expand::{
    apply_var_attributes, bash_case_mode, bash_quote_value_mode, decimal_index, decode_ansi_c_escapes,
    decode_shell_escapes, effective_ifs, eval_arith, eval_arith_formatted, eval_integer_assignment,
    expand_double_quoted_at_expr, expand_globs_in_word_with_projection, expand_parameter_expr,
    expand_tilde_prefix, find_var_name_end, get_var_meta_info, glob_match_full,
    has_glob_meta_ext, indexed_array_index, is_c_locale, is_param_operand_active, resolve_nameref_base,
    set_shopt_option, sync_array_metadata, sync_getopts_env, try_resolve_unquoted_alternate_operand,
    write_dynamic_variable,
};
use crate::shell::lexer::{DupOrigin, UNSUPPORTED_DOLLAR};
use crate::shell::parser::{
    AndOrList, CaseTerminator, CommandNode, ListOp, Pipeline, Redirect, RedirectKind, Script,
    SimpleCommand, is_incomplete_shell_unit_with_extglob, parse_script,
    parse_script_with_aliases_extglob_and_depth, parse_script_with_extglob_and_depth,
    validate_basic_syntax,
};
use crate::vfs::{
    bytes_to_stream_string, resolve_posix_path, stream_byte_len, stream_string_to_bytes,
};
use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Bound::{Included, Unbounded};
use std::rc::Rc;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

#[derive(Debug, Clone)]
pub enum EvalError {
    Syntax(String),
    Budget(String),
    OutputClose(String),
    UnportedCommand(String),
}

const SET_OPTIONS: &[&str] = &[
    "allexport",
    "braceexpand",
    "hashall",
    "errexit",
    "noclobber",
    "noexec",
    "noglob",
    "nounset",
    "pipefail",
    "physical",
    "errtrace",
    "functrace",
    "posix",
];

const SHOPT_OPTIONS: &[&str] = &[
    "cdable_vars",
    "checkhash",
    "dotglob",
    "expand_aliases",
    "extglob",
    "failglob",
    "globskipdots",
    "globstar",
    "inherit_errexit",
    "lastpipe",
    "localvar_inherit",
    "nocaseglob",
    "nocasematch",
    "nullglob",
    "patsub_replacement",
    "shift_verbose",
    "sourcepath",
    "varredir_close",
    "xpg_echo",
    "extdebug",
];

const INDEX_OUT_OF_RANGE: &str = "indexed array: index outside 0..2147483647";
const STDIN_STREAM_FD: u32 = u32::MAX;
type InputCursor = Rc<RefCell<String>>;
type SavedFds = (Vec<(u32, Option<FdTarget>, bool)>, Vec<(u32, Option<u32>)>);

#[derive(Clone, Copy, PartialEq, Eq)]
enum DispatchMode {
    Shell,
    External,
    BypassFunctions,
    Builtin,
    EnvShebang,
}

pub(crate) trait CommandCaller {
    fn state(&self) -> &EvalState<'_>;
    fn take_flow(&mut self, status: i32, previous: Option<i32>) -> Option<MiddlewareFlow>;
    fn restore_flow(&mut self, flow: &MiddlewareFlow);
    fn proceed(
        &mut self,
        stdin: &mut String,
        words: Option<&[String]>,
        cwd: Option<&str>,
        env: Vec<(String, Option<String>)>,
        host_terminal: Option<(&str, &mut bool)>,
        fs: Option<Arc<dyn FuseFileSystem>>,
    ) -> Result<BuiltinOutcome, String>;
}

pub(crate) enum MiddlewareFlow {
    Exit {
        status: i32,
        explicit: bool,
        discard: bool,
        previous: Option<i32>,
    },
    Return {
        status: i32,
        previous: Option<i32>,
    },
    Break {
        levels: usize,
        status: i32,
    },
    Continue {
        levels: usize,
        status: i32,
    },
}

struct DispatchFrame<'a, 'b> {
    state: &'a mut EvalState<'b>,
    words: &'a [String],
    next: Option<DispatchMode>,
}

impl CommandCaller for DispatchFrame<'_, '_> {
    fn state(&self) -> &EvalState<'_> {
        self.state
    }
    fn take_flow(&mut self, status: i32, previous: Option<i32>) -> Option<MiddlewareFlow> {
        let state = &mut self.state;
        if let Some(status) = state.exit_requested.take() {
            Some(MiddlewareFlow::Exit {
                status,
                explicit: std::mem::take(&mut state.explicit_exit),
                discard: std::mem::take(&mut state.discard_requested),
                previous,
            })
        } else if let Some(status) = state.return_requested.take() {
            Some(MiddlewareFlow::Return { status, previous })
        } else if state.break_count != 0 {
            Some(MiddlewareFlow::Break {
                levels: std::mem::take(&mut state.break_count),
                status,
            })
        } else if state.continue_count != 0 {
            Some(MiddlewareFlow::Continue {
                levels: std::mem::take(&mut state.continue_count),
                status,
            })
        } else {
            None
        }
    }
    fn restore_flow(&mut self, flow: &MiddlewareFlow) {
        match *flow {
            MiddlewareFlow::Exit {
                status,
                explicit,
                discard,
                ..
            } => {
                self.state.exit_requested = Some(status);
                self.state.explicit_exit = explicit;
                self.state.discard_requested = discard;
            }
            MiddlewareFlow::Return { status, .. } => self.state.return_requested = Some(status),
            MiddlewareFlow::Break { levels, .. } => self.state.break_count = levels,
            MiddlewareFlow::Continue { levels, .. } => self.state.continue_count = levels,
        }
    }
    fn proceed(
        &mut self,
        stdin: &mut String,
        words: Option<&[String]>,
        cwd: Option<&str>,
        env: Vec<(String, Option<String>)>,
        host_terminal: Option<(&str, &mut bool)>,
        fs: Option<Arc<dyn FuseFileSystem>>,
    ) -> Result<BuiltinOutcome, String> {
        let mode = self
            .next
            .take()
            .ok_or("next() may only be called once per middleware")?;
        let state = &mut self.state;
        let prior = state.forwarded_output.take();
        let words = words.unwrap_or(self.words);
        let indexed = |k: &str| {
            state.env.contains_key(&format!("\0keys__{k}"))
                || state.env.contains_key(&format!("\0assoc__{k}"))
        };
        if env.iter().any(|(k, _)| indexed(k))
            && env.iter().any(|(k, _)| {
                state
                    .env
                    .get(&format!("\0attr__{k}"))
                    .is_some_and(|a| a.contains('r'))
            })
        {
            return Err("indexed array: readonly environment collision".into());
        }
        let saved_cwd = cwd.map(|directory| {
            (
                std::mem::replace(state.cwd, resolve_posix_path("/", directory)),
                state
                    .env
                    .insert(super::builtins::WATCH_STACK_CWD.into(), String::new()),
            )
        });
        let mut saved_env = Vec::new();
        for (key, value) in env {
            let indexed = state.env.contains_key(&format!("\0keys__{key}"))
                || state.env.contains_key(&format!("\0assoc__{key}"));
            let binding = PrefixBinding::save(state.env, key.clone(), indexed);
            for slot in binding.values.keys() {
                state.env.remove(slot);
            }
            if let Some(v) = &value {
                state.env.insert(key, v.clone());
            }
            saved_env.push((binding, value));
        }
        let saved_fs = fs.map(|fs| (
            std::mem::replace(&mut state.fs, fs),
            std::mem::replace(&mut state.provided_devices, true),
            state.zip_checker.take(),
        ));
        let result = state.dispatch_terminal(words, stdin, mode, host_terminal);
        if let Some((fs, devices, checker)) = saved_fs {
            state.fs = fs;
            state.provided_devices = devices;
            state.zip_checker = checker;
        }
        for (mut binding, value) in saved_env {
            if state.env.get(&binding.name) == value.as_ref()
                && !state.env.contains_key(&format!("\0keys__{}", binding.name))
                && !state
                    .env
                    .contains_key(&format!("\0assoc__{}", binding.name))
            {
                binding.exchange(state.env);
            }
        }
        if let Some((saved, outer)) = saved_cwd {
            let marker = state
                .env
                .remove(super::builtins::WATCH_STACK_CWD)
                .unwrap_or_default();
            if marker.is_empty() && words[0] != "cd" && Some(state.cwd.as_str()) == cwd {
                *state.cwd = saved;
            }
            if let Some(prior) = outer {
                state.env.insert(
                    super::builtins::WATCH_STACK_CWD.into(),
                    if marker.is_empty() { prior } else { marker },
                );
            }
        }
        let credit = state.forwarded_output.replace(prior);
        result
            .and_then(|mut out| {
                for (fd, paid) in [(1, credit.0), (2, credit.1)] {
                    if let Some(target) =
                        state.fd_table.get(&fd).filter(|t| t.is_redirected_output())
                    {
                        let data = std::mem::take(if fd == 1 {
                            &mut out.stdout
                        } else {
                            &mut out.stderr
                        });
                        state.fd_writer().write(
                            target,
                            &data,
                            paid.min(stream_byte_len(&data)),
                            &mut out,
                        );
                    }
                }
                state
                    .budget
                    .add_output_bytes(
                        stream_byte_len(&out.stdout).saturating_sub(credit.0)
                            + stream_byte_len(&out.stderr).saturating_sub(credit.1),
                    )
                    .map_err(EvalError::Budget)?;
                Ok(out)
            })
            .map_err(|e| match e {
                EvalError::Budget(m)
                | EvalError::Syntax(m)
                | EvalError::OutputClose(m)
                | EvalError::UnportedCommand(m) => m,
            })
    }
}

impl CommandContext<'_> {
    /// The live execution budget shared with native filesystem and output operations.
    pub fn budget(&self) -> &ExecutionBudget {
        self.budget
    }

    /// Limits for the current shell execution, including host overrides.
    pub fn limits(&self) -> &crate::ShellLimits {
        &self.budget.limits
    }

    /// Continue the intercepted command in its original shell, at most once.
    pub fn proceed(&mut self, stdin: &mut String) -> Result<BuiltinOutcome, String> {
        let current = self.caller.state();
        let cwd = (self.cwd != current.cwd).then_some(self.cwd.as_str());
        let env = self
            .env
            .iter()
            .filter(|(k, v)| !k.contains('\0') && current.env.get(*k) != Some(v))
            .map(|(k, v)| (k.clone(), Some(v.clone())))
            .chain(
                current
                    .env
                    .keys()
                    .filter(|k| !k.contains('\0') && !self.env.contains_key(*k))
                    .map(|k| (k.clone(), None)),
            )
            .collect();
        let out = self.caller.proceed(stdin, None, cwd, env, None, None)?;
        self.forwarded = (stream_byte_len(&out.stdout), stream_byte_len(&out.stderr));
        self.unread_stdin = Some(stdin.clone());
        Ok(out)
    }

    pub(crate) fn read_middleware_input(&self, input: &mut String) -> Result<Vec<u8>, String> {
        let state = self.caller.state();
        if !state.is_fd_readable(0) {
            return Err("Bad file descriptor".into());
        }
        if let Some(source) = state
            .fd_table
            .get(&0)
            .and_then(|fd| fd.file_input(state.budget))
        {
            source.admit_bounded_read()?;
            let mut bytes = Vec::new();
            source.read(input, 65536, |chunk, _| {
                bytes.extend_from_slice(chunk);
                Ok((false, chunk.len()))
            })?;
            source.unread.borrow_mut().clone_from(input);
            Ok(bytes)
        } else {
            Ok(stream_string_to_bytes(&std::mem::take(input)))
        }
    }

    pub(crate) fn write_middleware_output(
        &self,
        fd: u32,
        data: &str,
        paid: usize,
    ) -> Result<(), String> {
        let state = self.caller.state();
        let target = state
            .fd_table
            .get(&fd)
            .filter(|t| t.is_redirected_output())
            .ok_or("Bad output descriptor")?;
        let mut out = BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
        state.fd_writer().write(target, data, paid, &mut out);
        state.budget.check_exceeded()?;
        if out.exit_code == 0 {
            Ok(())
        } else {
            Err(out.stderr)
        }
    }

    /// Invoke literal words in an isolated child, capturing both streams for the plugin.
    pub fn invoke(
        &self,
        name: &str,
        args: &[String],
        options: crate::InvokeOptions<'_>,
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, String> {
        self.invoke_with_fs(name, args, options, stdin, None, None)
    }

    /// Own every borrowed evaluator field before a task can suspend its parent.
    pub(crate) fn background(
        &self,
        budget: ExecutionBudget,
        run: impl FnOnce(&CommandContext<'_>) + 'static,
    ) -> Result<crate::background::Task, String> {
        let parent = self.caller.state();
        let mut cwd = Box::new(self.cwd.clone());
        let mut env = Box::new(self.env.clone());
        let budget = Box::new(budget);
        let commands = Box::new(parent.custom_commands.clone());
        let middleware = Box::new(parent.middleware.cloned());
        // The task owns these stable heap addresses until its evaluator is dropped.
        let mut state = parent.make_child(unsafe { &mut *std::ptr::from_mut(cwd.as_mut()) },
            unsafe { &mut *std::ptr::from_mut(env.as_mut()) });
        state.budget = unsafe { &*std::ptr::from_ref(budget.as_ref()) };
        state.custom_commands = unsafe { &*std::ptr::from_ref(commands.as_ref()) };
        state.middleware = unsafe { &*std::ptr::from_ref(middleware.as_ref()) }.as_ref();
        let state: EvalState<'static> = unsafe { std::mem::transmute(state) };
        let command = self.command.to_owned();
        let args = self.args.to_vec();
        let stdin = self.stdin.to_owned();
        let mut context_cwd = self.cwd.clone();
        let mut context_env = self.env.clone();
        let stdin_is_default = self.stdin_is_default;
        crate::background::Task::new(move || {
            let _storage = (cwd, env, budget, commands, middleware);
            let mut state = state;
            let fs = state.fs.clone();
            let budget = state.budget;
            let context = CommandContext {
                caller: &mut DispatchFrame { state: &mut state, words: &[], next: None },
                command: &command, argv0: None, args: &args, stdin: &stdin, stdin_is_default,
                shared_output: false, forwarded: (0, 0), stream_access: 7,
                failure: None, unread_stdin: None, budget,
                cwd: &mut context_cwd, env: &mut context_env, fs: fs.as_ref(),
            };
            run(&context);
        })
    }

    pub(crate) fn invoke_with_fs(
        &self,
        name: &str,
        args: &[String],
        options: crate::InvokeOptions<'_>,
        stdin: &mut String,
        fs: Option<Arc<dyn FuseFileSystem>>,
        streams: Option<(&ExecutionBudget, [FdTarget; 3])>,
    ) -> Result<BuiltinOutcome, String> {
        let budget = streams.as_ref().map_or(self.budget, |(budget, _)| *budget);
        if name.contains('\0')
            || args.iter().any(|s| s.contains('\0'))
            || options.argv0.is_some_and(|s| s.contains('\0'))
        {
            return Err("invoke requires literal arguments without NUL".into());
        }
        if options
            .env
            .iter()
            .any(|(k, v)| k.contains(['\0', '=']) || v.contains('\0'))
        {
            return Err("Invalid invoke environment entry".into());
        }
        if args.len() >= self.budget.limits.max_expansion_fields {
            return Err(self
                .budget
                .record_exceeded(crate::budget::ShellLimits::limit_error(
                    "maxExpansionFields",
                    self.budget.limits.max_expansion_fields,
                )));
        }
        self.budget.tick_command()?;
        self.budget.enter_substitution()?;
        let result = (|| {
            let mut cwd = resolve_posix_path(self.cwd, options.cwd.unwrap_or("."));
            let source = if options.replace_env {
                &*self.caller.state().env
            } else {
                &*self.env
            };
            let mut env = source.clone();
            if options.replace_env {
                env.retain(|k, _| !super::is_exported_scalar(source, k));
            }
            let external = options.external_invocation;
            let exported_functions = self
                .caller
                .state()
                .exported_functions
                .iter()
                .filter(|name| {
                    let key = format!("BASH_FUNC_{name}%%");
                    if let Some(value) = options.env.get(&key) {
                        self.caller
                            .state()
                            .functions
                            .get(*name)
                            .is_some_and(|body| {
                                let text = format_function_display(name, body);
                                value == text[name.len() + 1..].trim_end()
                            })
                    } else {
                        !options.replace_env
                    }
                })
                .cloned()
                .collect();
            for (k, v) in options.env {
                env.remove(&format!("\0unexported__{k}"));
                env.insert(k, v);
            }
            if !options.replace_env {
                env.insert("PWD".into(), cwd.clone());
            }
            if let Some(arg0) = options.argv0 {
                env.insert("\0argv0".into(), arg0.into());
            }
            let mut child = self.caller.state().make_child(&mut cwd, &mut env);
            child.budget = budget;
            if let Some(fs) = &fs {
                child.fs = fs.clone();
                child.provided_devices = true;
                // The external device provider now owns the admitted cursor.
                child.zip_checker = None;
            }
            child.exported_functions = exported_functions;
            if external {
                child
                    .functions
                    .retain(|k, _| child.exported_functions.contains(k));
            }
            child.allow_unported_fallback = false;
            child.source_depth = 0;
            child.func_stack.clear();
            child.forwarded_output = Rc::default();
            // Standard streams belong to the invocation. Other inherited descriptors still refer to the parent's files.
            for fd in u32::from(options.inherit_stdin)..=2 {
                child.fd_table.remove(&fd);
                child.in_fd_aliases.remove(&fd);
                child.in_fds.remove(&fd);
            }
            child.fd_table.insert(1, FdTarget::Stdout);
            child.fd_table.insert(
                2,
                if options.merge_stderr {
                    FdTarget::Stdout
                } else {
                    FdTarget::Stderr
                },
            );
            if options.stdin_is_default {
                child.default_input_fds.insert(0);
            } else {
                child.default_input_fds.remove(&0);
            }
            if let Some((_, streams)) = &streams {
                for (fd, target) in streams.iter().enumerate() {
                    child.fd_table.insert(fd as u32, target.clone());
                }
            }
            let words = std::iter::once(name.to_string())
                .chain(args.iter().cloned())
                .collect::<Vec<_>>();
            let mut out = child.dispatch_words(
                &words,
                stdin,
                if external {
                    DispatchMode::External
                } else {
                    DispatchMode::Shell
                },
            )?;
            child.close_child_outputs(&mut out, stdin);
            child.account_forwarded_output(
                &out.stdout,
                &out.stderr,
                child.forwarded_output.get(),
            )?;
            Ok(out)
        })();
        self.budget.leave_substitution();
        result.map_err(|e| match e {
            EvalError::Budget(m) => if budget.cancel_token.is_cancelled() {m} else {budget.record_exceeded(m)},
            EvalError::Syntax(m) | EvalError::OutputClose(m) | EvalError::UnportedCommand(m) => m,
        })
    }
}

struct PrefixBinding {
    name: String,
    values: BTreeMap<String, Option<String>>,
    array: bool,
}

impl PrefixBinding {
    fn save(env: &BTreeMap<String, String>, name: String, array: bool) -> Self {
        let mut values = BTreeMap::new();
        for key in [name.clone(), format!("\0unexported__{name}")] {
            values.insert(key.clone(), env.get(&key).cloned());
        }
        if array {
            for key in [format!("\0keys__{name}"), format!("\0assoc__{name}")] {
                values.insert(key.clone(), env.get(&key).cloned());
            }
            let prefix = format!("{name}[");
            for (key, value) in env
                .range(prefix.clone()..)
                .take_while(|(k, _)| k.starts_with(&prefix))
            {
                values.insert(key.clone(), Some(value.clone()));
            }
        }
        Self {
            name,
            values,
            array,
        }
    }

    fn exchange(&mut self, env: &mut BTreeMap<String, String>) {
        if self.name == "PATH" {
            clear_command_hashes(env);
        }
        if self.array {
            let prefix = format!("{}[", self.name);
            for (key, _) in env
                .range(prefix.clone()..)
                .take_while(|(k, _)| k.starts_with(&prefix))
            {
                self.values.entry(key.clone()).or_default();
            }
        }
        for (key, value) in &mut self.values {
            *value = match value.take() {
                Some(saved) => {
                    if matches!(key.as_str(), "BASH_ARGV0" | "GLOBIGNORE") { write_dynamic_variable(key, &saved, env); }
                    env.insert(key.clone(), saved)
                },
                None => {
                    if key == "GLOBIGNORE" { set_shopt_option("dotglob", false, env); }
                    env.remove(key)
                },
            };
        }
    }
}

#[derive(Clone)]
pub struct StdinStream(Rc<RefCell<crate::commands::StdinChunks>>);

impl std::fmt::Debug for StdinStream {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("StdinStream")
    }
}
impl PartialEq for StdinStream {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
impl Eq for StdinStream {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FdTarget {
    Stdout,
    PipeStdout {
        peer_retired: bool,
    },
    SavedStdout {
        data: Rc<RefCell<String>>,
        pipe_peer_retired: Option<bool>,
    },
    Stderr,
    SavedStderr(Rc<RefCell<String>>),
    File {
        path: String,
        file: Option<Rc<ShellFile>>,
        offset: Option<Rc<Cell<u64>>>,
    },
    InputFile {
        writable: bool,
        path: String,
        unread: InputCursor,
        file: Option<Rc<ShellFile>>,
        position: Rc<RefCell<FileInputPosition>>,
    },
    InputStream {
        endless: bool,
        reader: StdinStream,
        unread: InputCursor,
        position: Rc<RefCell<FileInputPosition>>,
    },
    Closed,
}

impl FdTarget {
    pub(crate) fn is_seekable_output(&self) -> bool {
        match self {
            Self::File { file, offset, .. } => {
                offset.is_some() && file.as_ref().is_none_or(|f| f.regular && f.info.seekable)
            }
            Self::InputFile { writable: true, file, .. } => {
                file.as_ref().is_some_and(|f| f.regular && f.info.seekable)
            }
            _ => false,
        }
    }

    pub(crate) fn seek_forward(&self, count: u64) -> Result<(), String> {
        match self {
            Self::File { file: Some(file), offset: Some(offset), .. } if file.info.seekable => {
                offset.set(offset.get().checked_add(count).ok_or("EFBIG: output offset overflow")?);
                Ok(())
            }
            Self::InputFile { writable: true, file: Some(file), position, unread, .. }
                if file.info.seekable => {
                let mut pos = position.borrow().clone();
                pos.consume(stream_byte_len(&unread.borrow()))?;
                pos.offset = pos.offset.checked_add(count).ok_or("EFBIG: output offset overflow")?;
                pos.replace_tail(&mut unread.borrow_mut(), &[]);
                pos.revision = None;
                position.replace(pos);
                Ok(())
            }
            Self::Closed | Self::InputFile { writable: false, .. } | Self::InputStream { .. } => {
                Err("EBADF: Bad file descriptor".into())
            }
            _ => Err("ESPIPE: Illegal seek".into()),
        }
    }

    fn is_redirected_output(&self) -> bool {
        matches!(
            self,
            Self::File { .. }
                | Self::SavedStdout { .. }
                | Self::SavedStderr(_)
                | Self::InputFile { writable: true, .. }
        )
    }

    fn shares_output(&self, other: &Self) -> bool {
        use FdTarget::*;
        match (self, other) {
            (Stdout | PipeStdout { .. }, Stdout | PipeStdout { .. }) | (Stderr, Stderr) => true,
            (SavedStdout { data: a, .. }, SavedStdout { data: b, .. })
            | (SavedStderr(a), SavedStderr(b)) => Rc::ptr_eq(a, b),
            (
                File {
                    offset: Some(a), ..
                },
                File {
                    offset: Some(b), ..
                },
            ) => Rc::ptr_eq(a, b),
            (File { file: Some(a), .. }, File { file: Some(b), .. }) => Rc::ptr_eq(a, b),
            (
                File {
                    path: a,
                    file: None,
                    offset: None,
                    ..
                },
                File {
                    path: b,
                    file: None,
                    offset: None,
                    ..
                },
            ) => a == b,
            (
                InputFile {
                    position: a,
                    writable: true,
                    ..
                },
                InputFile {
                    position: b,
                    writable: true,
                    ..
                },
            ) => Rc::ptr_eq(a, b),
            _ => false,
        }
    }

    pub(crate) fn input_stream(
        endless: bool,
        next: impl FnMut(&ExecutionBudget) -> Option<Result<Vec<u8>, String>> + 'static,
    ) -> Self {
        Self::InputStream {
            endless,
            reader: StdinStream(Rc::new(RefCell::new(next))),
            unread: Rc::default(),
            position: Rc::default(),
        }
    }

    fn cursor(&self) -> Option<&InputCursor> {
        match self {
            Self::InputFile { unread, .. } | Self::InputStream { unread, .. } => Some(unread),
            _ => None,
        }
    }

    fn file_input<'a>(&'a self, budget: &'a ExecutionBudget) -> Option<FileCommandInput<'a>> {
        match self {
            Self::InputFile {
                position,
                unread,
                path,
                file: Some(handle),
                ..
            } => Some(FileCommandInput {
                position,
                unread,
                source: crate::commands::InputSource::File(handle.as_ref(), path),
                budget,
            }),
            Self::InputStream {
                position,
                unread,
                reader,
                ..
            } => Some(FileCommandInput {
                position,
                unread,
                source: crate::commands::InputSource::Chunks(reader.0.as_ref()),
                budget,
            }),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct CallerFrame {
    pub line: usize,
    pub name: Option<String>,
    pub file: String,
    pub routine: String,
}

struct FdWriter<'a> {
    budget: &'a ExecutionBudget,
    provided_devices: bool,
}

impl FdWriter<'_> {
    fn write(&self, target: &FdTarget, data: &str, charged: usize, out: &mut BuiltinOutcome) {
        if data.is_empty() {
            return;
        }
        match target {
            FdTarget::Stdout | FdTarget::PipeStdout { .. } => out.stdout.push_str(data),
            FdTarget::Stderr => out.stderr.push_str(data),
            FdTarget::SavedStdout { data: saved, .. } | FdTarget::SavedStderr(saved) => {
                if self
                    .budget
                    .add_output_bytes(stream_byte_len(data) - charged)
                    .is_ok()
                {
                    saved.borrow_mut().push_str(data);
                }
            }
            FdTarget::InputFile {
                path,
                writable: true,
                ..
            } if !self.provided_devices && path == "/dev/null" => {
                let _ = self
                    .budget
                    .add_output_bytes(stream_byte_len(data) - charged);
            }
            FdTarget::File {
                path,
                file,
                offset,
            } => {
                let null = !self.provided_devices && path == "/dev/null";
                let bytes = (!null).then(|| stream_string_to_bytes(data));
                let len = bytes
                    .as_ref()
                    .map_or_else(|| stream_byte_len(data), Vec::len);
                // The filesystem output sink writes at most 64 KiB at a time. Each
                // successful write remains visible if the next one exceeds a quota.
                for start in (0..len).step_by(64 * 1024) {
                    let end = (start + 64 * 1024).min(len);
                    let size = end - start;
                    let credit = charged.saturating_sub(start).min(size);
                    let charge = || {
                        self.budget
                            .tick_fs_op()
                            .and_then(|_| self.budget.add_output_bytes(size - credit))
                    };
                    let result = charge().and_then(|_| {
                        let (Some(bytes), Some(file)) = (&bytes, file) else { return Ok(()); };
                        let mut pos = offset.as_ref().map(|p| p.get());
                        let result = file.write(&bytes[start..end], pos.as_mut(), &FuseMutationOptions {
                            operation: FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() },
                            ..Default::default()
                        });
                        if let (Some(p), Some(pos)) = (offset, pos) { p.set(pos); }
                        result
                    });
                    if let Err(e) = result {
                        out.stderr.push_str(&format!("{path}: {e}\n"));
                        out.exit_code = 1;
                        break;
                    }
                }
            }
            FdTarget::InputFile {
                writable: false, ..
            }
            | FdTarget::InputStream { .. } => {
                out.stderr.push_str("Bad file descriptor\n");
                out.exit_code = 1;
            }
            FdTarget::InputFile {
                path,
                unread,
                file,
                position,
                writable: true,
            } => {
                let mut pos = position.borrow().clone();
                if let Err(error) = pos.consume(stream_byte_len(&unread.borrow())) {
                    out.stderr.push_str(&format!("{path}: {error}\n"));
                    out.exit_code = 1;
                    return;
                }
                let cur_off = pos.offset;
                let write_bytes = stream_string_to_bytes(data);
                let mut next = cur_off;
                let result = self.budget.tick_fs_op()
                    .and_then(|_| self.budget.add_output_bytes(write_bytes.len() - charged))
                    .and_then(|_| match file {
                        Some(file) => file.write(&write_bytes, Some(&mut next), &FuseMutationOptions {
                            operation: FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() },
                            ..Default::default()
                        }),
                        None => Ok(()),
                    });
                if let Err(e) = result {
                    out.stderr.push_str(&format!("{path}: {e}\n"));
                    out.exit_code = 1;
                }
                pos.replace_tail(&mut unread.borrow_mut(), &[]);
                pos.offset = next;
                pos.revision = None;
                position.replace(pos);
            }
            FdTarget::Closed => {}
        }
    }
}

#[derive(Clone, Copy)]
enum InputMode {
    CommandString,
    Script,
    ParsedString,
}

#[derive(Default)]
struct BackgroundTerm {
    trapped: Cell<bool>,
    pending: Cell<bool>,
}

struct BackgroundJob {
    task: crate::background::Task,
    cancel: crate::CancellationToken,
    term: Rc<BackgroundTerm>,
    output: Rc<RefCell<Option<Result<BuiltinOutcome, EvalError>>>>,
}
impl Drop for BackgroundJob {
    fn drop(&mut self) { self.cancel.cancel(); }
}

pub struct EvalState<'a> {
    background_jobs: BTreeMap<u32, BackgroundJob>,
    background_term: Option<Rc<BackgroundTerm>>,
    pending_chld: usize,
    background_stdout: Option<Rc<RefCell<String>>>,
    background_stderr: Option<Rc<RefCell<String>>>,
    background_inputs: Vec<InputCursor>,
    pub(crate) integration_states: Arc<IntegrationStates>,
    pub(crate) gh_state_owner: u32,
    pub cwd: &'a mut String,
    pub env: &'a mut BTreeMap<String, String>,
    pub fs: Arc<dyn FuseFileSystem>,
    pub budget: &'a ExecutionBudget,
    pub custom_commands: &'a BTreeMap<String, RustCommand>,
    pub(crate) middleware: Option<&'a RustCommand>,
    pub functions: BTreeMap<String, CommandNode>,
    pub exported_functions: BTreeSet<String>,
    pub func_stack: Vec<String>,
    pub caller_frames: Vec<CallerFrame>,
    pub caller_top_level: bool,
    pub script_name: Option<String>,
    pub current_line: usize,
    pub local_scopes: Vec<BTreeMap<String, Option<String>>>,
    pub fd_table: BTreeMap<u32, FdTarget>,
    pub(crate) default_input_fds: BTreeSet<u32>,
    exec_replaced_stdin: bool,
    // Failure to launch this command, distinct from an executed child's status.
    launch_failed: bool,
    // An output remains private while its command runs or a descriptor still refers to it.
    output_files: Vec<(usize, Rc<ShellFile>)>,
    stage_depth: usize,
    // Only a direct producer stage can hand its stdout reader to the next stage.
    pipeline_reader: Option<Option<FdTarget>>,
    pub in_fds: BTreeMap<u32, InputCursor>,
    pub in_fd_aliases: BTreeMap<u32, u32>,
    pub mapfile_callback_depth: usize,
    pub callback_line_offset: usize,
    pub traps: BTreeMap<String, String>,
    pub inactive_traps: BTreeMap<String, String>,
    pub trap_versions: BTreeMap<String, u64>,
    pub next_trap_version: u64,
    pub func_trap_snapshots: Vec<BTreeMap<String, u64>>,
    pub source_debug_snapshots: Vec<(Option<String>, Option<u64>)>,
    pub source_depth: usize,
    pub exit_trap_status: Option<i32>,
    pub exit_trap_ran: bool,
    pub explicit_exit: bool,
    pub sub_exit: Option<i32>,
    pub pos_args: Vec<String>,
    pub pos_args_version: u64,
    pub syntax_contexts: Vec<(String, usize, bool)>,
    pub last_exit: i32,
    pub errexit: bool,
    pub nounset: bool,
    pub pipefail: bool,
    pub noclobber: bool,
    pub noexec: bool,
    pub xtrace: bool,
    pub in_condition: bool,
    pub in_trap: bool,
    pub in_pipeline_producer: bool,
    pub in_cmdsub_file_shortcut: bool,
    pub isolated_inline_input: bool,
    pub async_default_stdin: bool,
    pub procsub_seq: usize,
    pub cmdsub_seq: usize,
    pub in_prefix_assignment: bool,
    pub retained_prefix_vars: Vec<String>,
    pending_out_procsubs: Vec<(ShellFile, String)>,
    // Bytes from completed nested stages that are forwarded to the current output.
    // A pipe consumer and a command substitution each capture a separate stream.
    forwarded_output: Rc<Cell<(usize, usize)>>,
    pending_forwarded: (usize, usize),
    pub pending_stdout: String,
    pub pending_stderr: String,
    pub exit_requested: Option<i32>,
    // Unwind the current parsed input unit, then resume at its reader.
    pub discard_requested: bool,
    subshell_environment: bool,
    input_mode: InputMode,
    pub return_requested: Option<i32>,
    pub break_count: usize,
    pub continue_count: usize,
    pub loop_depth: usize,
    pub active_aliases: BTreeSet<String>,
    pub allow_unported_fallback: bool,
    pub used_typescript_bridge: Arc<AtomicBool>,
    pub(crate) provided_devices: bool,
    pub(crate) zip_checker: Option<Arc<super::zip_checker::ZipCheckerDescriptor>>,
}

pub(crate) fn initialize_shell_variables(env: &mut BTreeMap<String, String>) {
    if env.contains_key("\0shell_variables_initialized") {
        return;
    }
    if env.contains_key("GLOBIGNORE") {
        env.insert("\0globignore_inherited".into(), "1".into());
    }
    for (name, value) in [
        ("PS4", "+ "),
        ("UID", "1000"),
        ("OSTYPE", "linux-gnu"),
        ("HOSTTYPE", "x86_64"),
        ("MACHTYPE", "x86_64-pc-linux-gnu"),
        ("HOSTNAME", "sandbox"),
    ] {
        if !env.contains_key(name) {
            env.insert(name.into(), value.into());
            env.insert(format!("\0unexported__{name}"), "1".into());
        }
    }
    if !env.contains_key("EUID") {
        env.insert("EUID".into(), env["UID"].clone());
        env.insert("\0unexported__EUID".into(), "1".into());
    }
    if !env.contains_key("PPID") {
        env.insert("\0unexported__PPID".into(), "1".into());
    }
    let parent = env.remove("\0parent_pid").unwrap_or_else(|| "0".into());
    env.insert("PPID".into(), parent);
    for name in ["UID", "EUID", "PPID"] {
        env.entry(format!("\0attr__{name}")).or_default().push_str("ir");
    }
    let level = env.get("SHLVL")
        .and_then(|value| value.trim().parse::<i64>().ok())
        .filter(|value| (-9_007_199_254_740_991..=9_007_199_254_740_991).contains(value))
        .unwrap_or(0);
    env.insert("SHLVL".into(), (level + 1).max(0).to_string());
    env.remove("\0unexported__SHLVL");
    let flags = env.entry("\0attr__SHLVL".into()).or_default();
    if !flags.contains('x') {
        flags.push('x');
    }
    env.insert("\0shell_variables_initialized".into(), "1".into());
}

impl<'a> EvalState<'a> {
    pub fn new(
        cwd: &'a mut String,
        env: &'a mut BTreeMap<String, String>,
        fs: &'a Arc<dyn FuseFileSystem>,
        budget: &'a ExecutionBudget,
        custom_commands: &'a BTreeMap<String, RustCommand>,
        allow_unported_fallback: bool,
    ) -> Self {
        initialize_shell_variables(env);
        if !env.contains_key("\0bash_argv0_initialized") {
            if !env.contains_key("BASH_ARGV0") { env.insert("\0unexported__BASH_ARGV0".into(), "1".into()); }
            env.insert("BASH_ARGV0".into(), env.get("0").cloned().unwrap_or_else(|| "virtual-bash".into()));
            env.insert("\0bash_argv0_initialized".into(), "1".into());
        }
        let mut fd_table = BTreeMap::new();
        fd_table.insert(1, FdTarget::Stdout);
        fd_table.insert(2, FdTarget::Stderr);
        if !env.contains_key("PWD") && !env.contains_key("\0pwd_unset__") {
            env.insert("PWD".to_string(), cwd.clone());
        }
        if !env.contains_key("\0getopts_int") {
            let exported = env.contains_key("OPTIND") && !env.contains_key("\0unexported__OPTIND");
            env.insert("OPTIND".to_string(), "1".to_string());
            env.insert("\0attr__OPTIND".into(), if exported { "ix" } else { "i" }.into());
            if !exported { env.insert("\0unexported__OPTIND".to_string(), "1".to_string()); }
            env.insert("\0getopts_int".into(), "1".into());
        }
        if !env.contains_key("OPTERR") && !env.contains_key("\0opterr_unset__") {
            env.insert("OPTERR".to_string(), "1".to_string());
            env.insert("\0unexported__OPTERR".to_string(), "1".to_string());
        }
        let shift_verbose = if env.contains_key("POSIXLY_CORRECT") { "1" } else { "0" };
        env.entry("\0shopt_shift_verbose".into()).or_insert_with(|| shift_verbose.into());
        let errexit = env.get("\0set_errexit").map(|v| v == "1").unwrap_or(false);
        let nounset = env.get("\0set_nounset").map(|v| v == "1").unwrap_or(false);
        let pipefail = env.get("\0set_pipefail").map(|v| v == "1").unwrap_or(false);
        let noclobber = env
            .get("\0set_noclobber")
            .map(|v| v == "1")
            .unwrap_or(false);
        let noexec = env.get("\0set_noexec").is_some_and(|v| v == "1");
        let last_exit = env
            .get("\0last_exit")
            .and_then(|v| v.parse::<i32>().ok())
            .unwrap_or(0);
        let mut traps = BTreeMap::new();
        for (k, v) in env.iter() {
            if let Some(sig) = k.strip_prefix("\0trap_inherited_ignored__")
                && v == "1"
            {
                traps.insert(sig.to_string(), String::new());
            }
        }
        let mut state = Self {
            cwd,
            env,
            fs: fs.clone(),
            budget,
            custom_commands,
            middleware: None,
            functions: BTreeMap::new(),
            exported_functions: BTreeSet::new(),
            func_stack: Vec::new(),
            caller_frames: Vec::new(),
            caller_top_level: false,
            script_name: None,
            current_line: 1,
            local_scopes: Vec::new(),
            fd_table,
            default_input_fds: BTreeSet::new(),
            exec_replaced_stdin: false,
            launch_failed: false,
            output_files: Vec::new(),
            stage_depth: 0,
            pipeline_reader: None,
            in_fds: BTreeMap::new(),
            in_fd_aliases: BTreeMap::new(),
            mapfile_callback_depth: 0,
            callback_line_offset: 0,
            traps,
            inactive_traps: BTreeMap::new(),
            trap_versions: BTreeMap::new(),
            next_trap_version: 1,
            func_trap_snapshots: Vec::new(),
            source_debug_snapshots: Vec::new(),
            source_depth: 0,
            exit_trap_status: None,
            exit_trap_ran: false,
            explicit_exit: false,
            sub_exit: None,
            pos_args: Vec::new(),
            pos_args_version: 0,
            syntax_contexts: Vec::new(),
            last_exit,
            errexit,
            nounset,
            pipefail,
            noclobber,
            noexec,
            xtrace: false,
            in_condition: false,
            in_trap: false,
            in_pipeline_producer: false,
            in_cmdsub_file_shortcut: false,
            isolated_inline_input: false,
            async_default_stdin: false,
            procsub_seq: 0,
            cmdsub_seq: 0,
            in_prefix_assignment: false,
            retained_prefix_vars: Vec::new(),
            pending_out_procsubs: Vec::new(),
            forwarded_output: Rc::default(),
            pending_forwarded: (0, 0),
            background_jobs: BTreeMap::new(),
            background_term: None,
            pending_chld: 0,
            background_stdout: None,
            background_stderr: None,
            background_inputs: Vec::new(),
            pending_stdout: String::new(),
            pending_stderr: String::new(),
            exit_requested: None,
            discard_requested: false,
            subshell_environment: false,
            input_mode: InputMode::CommandString,
            return_requested: None,
            break_count: 0,
            continue_count: 0,
            loop_depth: 0,
            active_aliases: BTreeSet::new(),
            allow_unported_fallback,
            used_typescript_bridge: Arc::new(AtomicBool::new(false)),
            integration_states: Default::default(),
            gh_state_owner: 0,
            provided_devices: false,
            zip_checker: None,
        };
        state.sync_option_variables();
        state
    }

    fn make_child<'b>(
        &self,
        cwd: &'b mut String,
        env: &'b mut BTreeMap<String, String>,
    ) -> EvalState<'b>
    where
        'a: 'b,
    {
        let errtrace = self
            .env
            .get("\0set_errtrace")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0shopt_extdebug")
                .map(|v| v == "1")
                .unwrap_or(false);
        let functrace = self
            .env
            .get("\0set_functrace")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0shopt_extdebug")
                .map(|v| v == "1")
                .unwrap_or(false);
        let mut child_traps = BTreeMap::new();
        let mut child_inactive = self.inactive_traps.clone();
        for (k, v) in &self.traps {
            child_inactive.insert(k.clone(), v.clone());
            let keep_active = v.is_empty()
                || (k == "ERR" && errtrace)
                || ((k == "DEBUG" || k == "RETURN") && functrace);
            if keep_active {
                child_traps.insert(k.clone(), v.clone());
            }
        }
        let cur_subshell = env
            .get("BASH_SUBSHELL")
            .and_then(|v| v.parse::<u32>().ok())
            .unwrap_or(0);
        env.insert("BASH_SUBSHELL".to_string(), (cur_subshell + 1).to_string());
        env.insert("\0unexported__BASH_SUBSHELL".to_string(), "1".to_string());
        let old_parent_keys: Vec<String> = env
            .keys()
            .filter(|k| k.starts_with("\0parent_job_"))
            .cloned()
            .collect();
        for k in old_parent_keys {
            env.remove(&k);
        }
        let listed_pids: Vec<String> = self
            .env
            .keys()
            .filter_map(|k| k.strip_prefix("\0job_active__").map(|s| s.to_string()))
            .collect();
        for pid in listed_pids {
            if let Some(jid) = self.env.get(&format!("\0job_id__{pid}")) {
                env.insert(format!("\0parent_job_id__{pid}"), jid.clone());
            }
            if let Some(cmd) = self.env.get(&format!("\0job_cmd__{pid}")) {
                env.insert(format!("\0parent_job_cmd__{pid}"), cmd.clone());
            }
            if let Some(signal) = self.env.get(&format!("\0job_stopped__{pid}")) {
                env.insert(format!("\0parent_job_stopped__{pid}"), signal.clone());
            }
        }
        let own_job_keys: Vec<String> = env
            .keys()
            .filter(|k| {
                k.starts_with("\0job_status__")
                    || k.starts_with("\0job_active__")
                    || k.starts_with("\0job_notified__")
                    || k.starts_with("\0job_saved__")
                    || k.starts_with("\0job_settled__")
                    || k.starts_with("\0job_stopped__")
                    || k.starts_with("\0job_id__")
                    || k.starts_with("\0job_cmd__")
                    || *k == "\0job_next_id"
            })
            .cloned()
            .collect();
        for k in own_job_keys {
            env.remove(&k);
        }
        EvalState {
            cwd,
            env,
            fs: self.fs.clone(),
            budget: self.budget,
            custom_commands: self.custom_commands,
            middleware: self.middleware,
            functions: self.functions.clone(),
            exported_functions: self.exported_functions.clone(),
            func_stack: self.func_stack.clone(),
            caller_frames: self.caller_frames.clone(),
            caller_top_level: self.caller_top_level,
            script_name: self.script_name.clone(),
            current_line: self.current_line,
            local_scopes: self.local_scopes.clone(),
            fd_table: self.fd_table.clone(),
            default_input_fds: self.default_input_fds.clone(),
            exec_replaced_stdin: false,
            launch_failed: false,
            output_files: Vec::new(),
            stage_depth: 0,
            pipeline_reader: None,
            in_fds: self.in_fds.clone(),
            in_fd_aliases: self.in_fd_aliases.clone(),
            mapfile_callback_depth: 0,
            callback_line_offset: self.callback_line_offset,
            traps: child_traps,
            inactive_traps: child_inactive,
            trap_versions: self.trap_versions.clone(),
            next_trap_version: self.next_trap_version,
            func_trap_snapshots: self.func_trap_snapshots.clone(),
            source_debug_snapshots: self.source_debug_snapshots.clone(),
            source_depth: self.source_depth,
            exit_trap_status: None,
            exit_trap_ran: false,
            explicit_exit: false,
            sub_exit: None,
            pos_args: self.pos_args.clone(),
            pos_args_version: self.pos_args_version,
            syntax_contexts: self.syntax_contexts.clone(),
            last_exit: self.last_exit,
            errexit: self.errexit,
            nounset: self.nounset,
            pipefail: self.pipefail,
            noclobber: self.noclobber,
            noexec: self.noexec,
            xtrace: self.xtrace,
            in_condition: self.in_condition,
            in_trap: self.in_trap,
            in_pipeline_producer: self.in_pipeline_producer,
            in_cmdsub_file_shortcut: false,
            isolated_inline_input: false,
            async_default_stdin: false,
            procsub_seq: self.procsub_seq,
            cmdsub_seq: self.cmdsub_seq,
            in_prefix_assignment: false,
            retained_prefix_vars: Vec::new(),
            pending_out_procsubs: Vec::new(),
            forwarded_output: self.forwarded_output.clone(),
            pending_forwarded: (0, 0),
            background_jobs: BTreeMap::new(),
            background_term: None,
            pending_chld: 0,
            background_stdout: None,
            background_stderr: None,
            background_inputs: Vec::new(),
            pending_stdout: String::new(),
            pending_stderr: String::new(),
            exit_requested: None,
            discard_requested: false,
            subshell_environment: true,
            input_mode: self.input_mode,
            return_requested: None,
            break_count: 0,
            continue_count: 0,
            loop_depth: 0,
            active_aliases: self.active_aliases.clone(),
            allow_unported_fallback: self.allow_unported_fallback,
            used_typescript_bridge: self.used_typescript_bridge.clone(),
            integration_states: self.integration_states.clone(),
            gh_state_owner: self.gh_state_owner,
            provided_devices: self.provided_devices,
            zip_checker: self.zip_checker.clone(),
        }
    }

    fn resolve_in_fd(&self, mut fd: u32) -> u32 {
        for _ in 0..16 {
            if let Some(&target) = self.in_fd_aliases.get(&fd) {
                if target == fd {
                    break;
                }
                fd = target;
            } else {
                break;
            }
        }
        if fd == 0 { STDIN_STREAM_FD } else { fd }
    }

    fn is_fd_open(&self, fd: u32) -> bool {
        if matches!(self.fd_table.get(&fd), Some(FdTarget::Closed)) {
            return false;
        }
        if self.in_fds.contains_key(&fd)
            || self.in_fd_aliases.contains_key(&fd)
            || self.fd_table.contains_key(&fd)
        {
            return true;
        }
        fd == 0
    }

    fn is_fd_readable(&self, fd: u32) -> bool {
        if matches!(self.fd_table.get(&fd), Some(FdTarget::Closed)) {
            return false;
        }
        if self.fd_table.get(&fd).and_then(FdTarget::cursor).is_some() {
            return true;
        }
        if self.in_fds.contains_key(&fd) {
            return true;
        }
        if self.in_fd_aliases.contains_key(&fd) {
            let canon = self.resolve_in_fd(fd);
            return canon == STDIN_STREAM_FD || self.in_fds.contains_key(&canon);
        }
        if fd == 0 {
            return !self.fd_table.contains_key(&0);
        }
        false
    }

    fn is_fd_writable(&self, fd: u32) -> bool {
        matches!(
            self.fd_table.get(&fd),
            Some(
                FdTarget::Stdout
                    | FdTarget::PipeStdout { .. }
                    | FdTarget::SavedStdout { .. }
                    | FdTarget::Stderr
                    | FdTarget::SavedStderr(_)
                    | FdTarget::File { .. }
                    | FdTarget::InputFile { writable: true, .. }
            )
        )
    }

    // Redirecting fd 1 creates a new stdout for returned command results. Other
    // descriptors still pointing at the old stdout must bypass that capture.
    fn redirect_child_stdout(&mut self, target: FdTarget, saved: &mut Option<Rc<RefCell<String>>>) {
        for (&fd, dest) in &mut self.fd_table {
            if fd == 1 {
                continue;
            }
            let pipe_peer_retired = match dest {
                FdTarget::Stdout => None,
                FdTarget::PipeStdout { peer_retired } => Some(*peer_retired),
                _ => continue,
            };
            *dest = FdTarget::SavedStdout {
                data: saved.get_or_insert_with(Rc::default).clone(),
                pipe_peer_retired,
            };
        }
        self.fd_table.insert(1, target);
    }

    fn evacuate_in_fd_owner(&mut self, fd: u32, saved_aliases: &mut Vec<(u32, Option<u32>)>) {
        let new_owner = self
            .in_fd_aliases
            .iter()
            .find_map(|(&k, &v)| if k != fd && v == fd { Some(k) } else { None });
        if let Some(owner) = new_owner {
            if !saved_aliases.iter().any(|(f, _)| *f == fd) {
                saved_aliases.push((fd, Some(owner)));
            }
            if let Some(buf) = self.in_fds.remove(&fd) {
                self.in_fds.insert(owner, buf);
            }
            self.in_fd_aliases.remove(&owner);
            for v in self.in_fd_aliases.values_mut() {
                if *v == fd {
                    *v = owner;
                }
            }
        }
    }

    fn materialize_stdin_aliases(
        &mut self,
        default_stdin: &str,
        saved_in: &mut Vec<(u32, Option<InputCursor>)>,
    ) {
        let new_owner = self.in_fd_aliases.iter().find_map(|(&k, &v)| {
            if k != 0 && (v == STDIN_STREAM_FD || v == 0) {
                Some(k)
            } else {
                None
            }
        });
        if let Some(owner) = new_owner {
            if !saved_in.iter().any(|(f, _)| *f == owner) {
                saved_in.push((owner, self.in_fds.get(&owner).cloned()));
            }
            let buf = self
                .in_fds
                .get(&STDIN_STREAM_FD)
                .cloned()
                .unwrap_or_else(|| Rc::new(default_stdin.to_string().into()));
            self.in_fds.insert(owner, buf);
            self.in_fd_aliases.remove(&owner);
            for v in self.in_fd_aliases.values_mut() {
                if *v == STDIN_STREAM_FD || *v == 0 {
                    *v = owner;
                }
            }
        }
    }

    /// Run a script with a forward-only source on fd 0. Descriptor copies share its cursor.
    pub fn eval_script_with_stream(
        &mut self,
        script: &str,
        mut chunks: impl Iterator<Item = Result<Vec<u8>, String>> + 'static,
    ) -> Result<CommandResult, EvalError> {
        let saved = self
            .fd_table
            .insert(0, FdTarget::input_stream(false, move |_| chunks.next()));
        let alias = self.in_fd_aliases.remove(&0);
        let cursor = self.in_fds.remove(&0);
        let default_input = self.default_input_fds.remove(&0);
        let result = self.eval_script_str(script, "");
        self.restore_redirects(
            (vec![(0, saved, default_input)], vec![(0, alias)]),
            vec![(0, cursor)],
        );
        result
    }

    pub fn eval_script_str(
        &mut self,
        script: &str,
        stdin: &str,
    ) -> Result<CommandResult, EvalError> {
        let result = self.eval_script_timed(script, stdin).0;
        self.budget.check_exceeded().map_err(EvalError::Budget)?;
        result
    }

    pub(crate) fn eval_script_timed(
        &mut self,
        script: &str,
        stdin: &str,
    ) -> (Result<CommandResult, EvalError>, u32) {
        crate::commands::with_execution_clock(|| {
            self.budget
                .add_source_bytes(script.len())
                .map_err(EvalError::Budget)?;
            let mut stdin_buf = stdin.to_string();
            let mut out =
                self.eval_script_units(&crate::vfs::shell_text(script), &mut stdin_buf)?;
            out.exit_code = self.exit_requested.unwrap_or(out.exit_code);
            self.last_exit = out.exit_code;
            self.run_exit_trap_if_needed(&mut out);
            self.drain_background(&mut out, &mut stdin_buf)?;
            self.close_shell_outputs(&mut out)?;
            let final_code = out.exit_code;
            Ok(CommandResult {
                stdout: out.stdout,
                stderr: out.stderr,
                exit_code: self.exit_requested.unwrap_or(final_code),
                cwd: self.cwd.clone(),
                env: self.env.clone(),
            })
        })
    }

    fn active_alias_map(&self) -> BTreeMap<String, String> {
        let mut map = BTreeMap::new();
        if !self
            .env
            .get("\0shopt_expand_aliases")
            .map(|v| v == "1")
            .unwrap_or(false)
        {
            return map;
        }
        for (k, v) in self.env.iter() {
            if let Some(name) = k.strip_prefix("\0alias__") {
                map.insert(name.to_string(), v.clone());
            }
        }
        map
    }

    fn extglob_enabled(&self) -> bool {
        self.env
            .get("\0shopt_extglob")
            .map(|v| v == "1")
            .unwrap_or(false)
    }

    fn parse_with_current_aliases(&self, text: &str, line_offset: usize) -> Result<Script, String> {
        let aliases = self.active_alias_map();
        parse_script_with_aliases_extglob_and_depth(
            text,
            &aliases,
            line_offset,
            self.extglob_enabled(),
            self.budget.limits.max_syntax_depth,
        )
    }

    fn eval_script_units(
        &mut self,
        script_text: &str,
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let needs_unit_loop = script_text.contains('\n')
            || !self.active_alias_map().is_empty()
            || script_text.contains("alias")
            || script_text.contains("shopt")
            || (script_text.contains("$'")
                && (script_text.contains("LC_") || script_text.contains("LANG")));
        if !needs_unit_loop {
            let extglob = self.extglob_enabled();
            match parse_script_with_extglob_and_depth(
                script_text,
                extglob,
                self.budget.limits.max_syntax_depth,
            ) {
                Ok(ast) => {
                    let parse_units: usize = ast.lists.iter().map(|l| 1 + l.rest.len()).sum();
                    if parse_units > self.budget.limits.max_parse_units {
                        return Err(EvalError::Budget(format!(
                            "Execution aborted: Shell limit exceeded: maxParseUnits ({})",
                            self.budget.limits.max_parse_units
                        )));
                    }
                    if ast.lists.is_empty() {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 0,
                        });
                    }
                    let out = self.eval_script(&ast, stdin)?;
                    if std::mem::take(&mut self.discard_requested) {
                        self.exit_requested = None;
                    }
                    return Ok(out);
                }
                Err(syn_err) if !script_text.contains('\n') => {
                    return Err(EvalError::Syntax(syn_err));
                }
                Err(_) => {}
            }
        }

        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut last_code = 0;
        let mut executed = false;
        let lines: Vec<&str> = script_text.split_inclusive('\n').collect();
        if lines.is_empty() {
            return Ok(BuiltinOutcome {
                stdout,
                stderr,
                exit_code: last_code,
            });
        }
        let mut unit_buf = String::new();
        let mut unit_start_line = 0usize;
        let mut total_parse_units = 0usize;
        for (idx, line) in lines.iter().enumerate() {
            if unit_buf.is_empty() {
                unit_start_line = idx;
            }
            unit_buf.push_str(line);
            let is_last = idx + 1 == lines.len();
            let aliases = self.active_alias_map();
            if !is_last
                && is_incomplete_shell_unit_with_extglob(
                    &unit_buf,
                    &aliases,
                    self.extglob_enabled(),
                )
            {
                continue;
            }
            let ast = match self.parse_with_current_aliases(&unit_buf, unit_start_line) {
                Ok(a) => a,
                Err(mut syn_err) => {
                    if unit_start_line > 0
                        && let Some((reason, offset)) = syn_err.rsplit_once(" at offset ")
                        && let Ok(offset) = offset.parse::<usize>()
                    {
                        let prefix: usize = lines[..unit_start_line]
                            .iter()
                            .map(|s| crate::vfs::host_text(s).encode_utf16().count())
                            .sum();
                        syn_err = format!("{reason} at offset {}", prefix + offset);
                    }
                    if !executed && self.mapfile_callback_depth == 0 {
                        return Err(EvalError::Syntax(syn_err));
                    }
                    let code = if syn_err.starts_with("__exit127__")
                        && (self.syntax_contexts.is_empty()
                            || self
                                .syntax_contexts
                                .last()
                                .is_some_and(|(n, _, _)| n.ends_with(": -c")))
                    {
                        127
                    } else {
                        2
                    };
                    stderr.push_str(&self.format_active_syntax_diagnostic(script_text, &syn_err));
                    self.last_exit = code;
                    if self.syntax_contexts.is_empty() && self.mapfile_callback_depth == 0 {
                        self.exit_requested = Some(code);
                    }
                    return Ok(BuiltinOutcome {
                        stdout,
                        stderr,
                        exit_code: code,
                    });
                }
            };
            unit_buf.clear();
            let parse_units: usize = ast.lists.iter().map(|l| 1 + l.rest.len()).sum();
            total_parse_units += parse_units;
            if total_parse_units > self.budget.limits.max_parse_units {
                return Err(EvalError::Budget(format!(
                    "Execution aborted: Shell limit exceeded: maxParseUnits ({})",
                    self.budget.limits.max_parse_units
                )));
            }
            if !ast.lists.is_empty() {
                let unit_out = self.eval_script(&ast, stdin)?;
                stdout.push_str(&unit_out.stdout);
                stderr.push_str(&unit_out.stderr);
                last_code = unit_out.exit_code;
                executed = true;
            }
            if std::mem::take(&mut self.discard_requested) {
                self.exit_requested = None;
                continue;
            }
            if self.exit_requested.is_some()
                || self.return_requested.is_some()
                || self.break_count > 0
                || self.continue_count > 0
                || crate::commands::is_timeout_expired()
                || (self.errexit && !self.in_condition && last_code != 0)
            {
                break;
            }
        }
        if !unit_buf.trim().is_empty() {
            let ast = match self.parse_with_current_aliases(&unit_buf, unit_start_line) {
                Ok(a) => a,
                Err(syn_err) => {
                    if !executed && self.mapfile_callback_depth == 0 {
                        return Err(EvalError::Syntax(syn_err));
                    }
                    let code = if syn_err.starts_with("__exit127__")
                        && (self.syntax_contexts.is_empty()
                            || self
                                .syntax_contexts
                                .last()
                                .is_some_and(|(n, _, _)| n.ends_with(": -c")))
                    {
                        127
                    } else {
                        2
                    };
                    stderr.push_str(&self.format_active_syntax_diagnostic(script_text, &syn_err));
                    self.last_exit = code;
                    if self.syntax_contexts.is_empty() && self.mapfile_callback_depth == 0 {
                        self.exit_requested = Some(code);
                    }
                    return Ok(BuiltinOutcome {
                        stdout,
                        stderr,
                        exit_code: code,
                    });
                }
            };
            if !ast.lists.is_empty() {
                let unit_out = self.eval_script(&ast, stdin)?;
                stdout.push_str(&unit_out.stdout);
                stderr.push_str(&unit_out.stderr);
                last_code = unit_out.exit_code;
            }
        }
        Ok(BuiltinOutcome {
            stdout,
            stderr,
            exit_code: last_code,
        })
    }

    pub(crate) fn format_active_syntax_diagnostic(
        &self,
        script_text: &str,
        syn_err: &str,
    ) -> String {
        let syn_err = syn_err.strip_prefix("__exit127__").unwrap_or(syn_err);
        if self.mapfile_callback_depth > 0 {
            let outer_script = self
                .script_name
                .clone()
                .unwrap_or_else(|| "shell".to_string());
            return format_syntax_diagnostic(
                &format!("{outer_script}: stdin"),
                self.callback_line_offset,
                script_text,
                syn_err,
                false,
            );
        }
        if let Some((name, offset, include_ctx)) = self.syntax_contexts.last() {
            return format_syntax_diagnostic(name, *offset, script_text, syn_err, *include_ctx);
        }
        let name = self.script_name.as_deref().unwrap_or("shell: -c");
        format_syntax_diagnostic(name, 0, script_text, syn_err, true)
    }

    fn fire_term_trap(&mut self, out: &mut BuiltinOutcome) -> Result<(), EvalError> {
        if self.in_trap || !self.background_term.as_ref().is_some_and(|term| term.pending.replace(false)) {
            return Ok(());
        }
        let Some(handler) = self.traps.get("SIGTERM").filter(|handler| !handler.is_empty()).cloned() else {
            return Ok(());
        };
        let saved_exit = self.last_exit;
        self.last_exit = out.exit_code;
        self.in_trap = true;
        let result = self.eval_script_units(&handler, &mut String::new());
        self.in_trap = false;
        self.last_exit = saved_exit;
        let trap_out = result?;
        out.stdout.push_str(&trap_out.stdout);
        out.stderr.push_str(&trap_out.stderr);
        if let Some(code) = self.exit_requested {
            out.exit_code = code;
        }
        Ok(())
    }

    fn run_exit_trap_if_needed(&mut self, out: &mut BuiltinOutcome) {
        if self.exit_trap_ran || self.in_trap {
            return;
        }
        self.exit_trap_ran = true;
        if let Some(exit_handler) = self.traps.get("EXIT").cloned() {
            self.traps.remove("EXIT");
            self.inactive_traps.remove("EXIT");
            if exit_handler.is_empty() {
                return;
            }
            let orig_status = self.exit_requested.unwrap_or(out.exit_code);
            out.exit_code = orig_status;
            self.last_exit = orig_status;
            self.exit_trap_status = Some(orig_status);
            let prev_explicit = self.explicit_exit;
            self.exit_requested = None;
            self.in_trap = true;
            let mut empty_in = String::new();
            if let Ok(trap_out) = self.eval_script_units(&exit_handler, &mut empty_in) {
                out.stdout.push_str(&trap_out.stdout);
                out.stderr.push_str(&trap_out.stderr);
            }
            self.in_trap = false;
            self.exit_trap_status = None;
            if let Some(override_code) = self.exit_requested {
                out.exit_code = override_code;
            }
            self.last_exit = out.exit_code;
            self.exit_requested = Some(out.exit_code);
            self.explicit_exit = prev_explicit;
        }
    }

    fn fire_debug_trap(&mut self, bash_command: &str) -> (BuiltinOutcome, bool) {
        let mut debug_out = BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
        if self.in_trap {
            return (debug_out, false);
        }
        self.env
            .insert("BASH_COMMAND".to_string(), bash_command.to_string());
        let Some(dbg_handler) = self.traps.get("DEBUG").cloned() else {
            return (debug_out, false);
        };
        if dbg_handler.is_empty() {
            return (debug_out, false);
        }
        let functrace = self
            .env
            .get("\0set_functrace")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0shopt_extdebug")
                .map(|v| v == "1")
                .unwrap_or(false);
        let cur_ver = self.trap_versions.get("DEBUG").copied();
        if self.source_depth > 0
            && !functrace
            && self.source_debug_snapshots.last().and_then(|(_, v)| *v) == cur_ver
        {
            return (debug_out, false);
        }
        if !self.func_stack.is_empty()
            && !functrace
            && self
                .func_trap_snapshots
                .last()
                .and_then(|m| m.get("DEBUG").copied())
                == cur_ver
        {
            return (debug_out, false);
        }
        let saved_exit = self.last_exit;
        self.in_trap = true;
        let mut empty_in = String::new();
        if let Ok(t_out) = self.eval_script_units(&dbg_handler, &mut empty_in) {
            debug_out.stdout.push_str(&t_out.stdout);
            debug_out.stderr.push_str(&t_out.stderr);
            debug_out.exit_code = t_out.exit_code;
        }
        self.in_trap = false;
        self.last_exit = saved_exit;
        let extdebug = self
            .env
            .get("\0shopt_extdebug")
            .map(|v| v == "1")
            .unwrap_or(false);
        if extdebug && debug_out.exit_code != 0 {
            if debug_out.exit_code == 2 && (!self.func_stack.is_empty() || self.source_depth > 0) {
                self.return_requested = Some(2);
                debug_out.exit_code = 2;
                self.last_exit = 2;
            } else {
                debug_out.exit_code = self.last_exit;
            }
            return (debug_out, true);
        }
        (debug_out, false)
    }

    fn fire_err_trap(&mut self, out: &mut BuiltinOutcome) {
        if self.in_trap {
            return;
        }
        let Some(err_handler) = self.traps.get("ERR").cloned() else {
            return;
        };
        if err_handler.is_empty() {
            return;
        }
        let errtrace = self
            .env
            .get("\0set_errtrace")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0shopt_extdebug")
                .map(|v| v == "1")
                .unwrap_or(false);
        let cur_ver = self.trap_versions.get("ERR").copied();
        if !self.func_stack.is_empty()
            && !errtrace
            && self
                .func_trap_snapshots
                .last()
                .and_then(|m| m.get("ERR").copied())
                == cur_ver
        {
            return;
        }
        let saved_exit = out.exit_code;
        self.last_exit = saved_exit;
        self.in_trap = true;
        let mut empty_in = String::new();
        if let Ok(trap_out) = self.eval_script_units(&err_handler, &mut empty_in) {
            out.stdout.push_str(&trap_out.stdout);
            out.stderr.push_str(&trap_out.stderr);
        }
        self.in_trap = false;
        if let Some(code) = self.exit_requested {
            out.exit_code = code;
            self.last_exit = code;
        } else {
            self.last_exit = saved_exit;
        }
    }

    fn fatal_expansion_error(&mut self, msg: &str, stderr: &mut String) -> i32 {
        if msg.starts_with(UNSUPPORTED_DOLLAR) {
            stderr.push_str(&format!("shell: {msg}\n"));
            self.last_exit = 2;
            self.exit_requested = Some(2);
            return 2;
        }
        let arithmetic_expansion = msg.starts_with("__arith_expansion__");
        let msg = msg.strip_prefix("__arith_expansion__").unwrap_or(msg);
        let is_param_err = msg.starts_with("__param_err__");
        let is_nounset = msg.starts_with("__nounset__");
        let readonly_parameter = msg.starts_with("__param_ro__");
        let clean_msg = msg
            .strip_prefix("__param_err__")
            .or_else(|| msg.strip_prefix("__param_ro__"))
            .or_else(|| msg.strip_prefix("__nounset__"))
            .unwrap_or(msg);
        let pfx = self.diag_prefix();
        if clean_msg.starts_with(&pfx) || clean_msg.starts_with("bash:") {
            stderr.push_str(&format!("{clean_msg}\n"));
        } else {
            stderr.push_str(&format!("{pfx}{clean_msg}\n"));
        }
        let posix = self.env.get("\0set_posix").is_some_and(|value| value == "1");
        let code = if is_nounset && matches!(self.input_mode, InputMode::CommandString) && !self.subshell_environment { 127 }
        else if (readonly_parameter || is_param_err) && self.errexit { 1 }
        else if is_param_err || readonly_parameter && posix {
            if matches!(self.input_mode, InputMode::CommandString) { 127 } else { 1 }
        } else if readonly_parameter && matches!(self.input_mode, InputMode::Script) { 2 }
        else { 1 };
        self.last_exit = code;
        if (readonly_parameter || is_param_err) && self.isolated_inline_input { return code; }
        self.exit_requested = Some(code);
        self.discard_requested = (arithmetic_expansion || readonly_parameter && !self.errexit && !posix)
            && !self.subshell_environment;
        code
    }

    fn eval_script(
        &mut self,
        script: &Script,
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut last_code = self.last_exit;
        let prev_unit_locale = self.env.insert(
            "\0unit_byte_locale".to_string(),
            if self.is_current_byte_locale() {
                "1"
            } else {
                "0"
            }
            .to_string(),
        );

        for list in &script.lists {
            for pid in self.background_jobs.keys().copied().collect::<Vec<_>>() {
                self.collect_background(pid, false)?;
            }
            self.fire_chld_traps()?;
            let (pending_out, pending_err) = self.take_pending_output()?;
            stdout.push_str(&pending_out);
            stderr.push_str(&pending_err);
            if self.noexec || crate::commands::is_timeout_expired() {
                break;
            }
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            if list.background {
                if !self.budget.background_enabled {
                    return Err(EvalError::Budget("Background execution requires asynchronous WebAssembly Promise Integration".into()));
                }
                let background_slot = self.budget.reserve_background_job().map_err(EvalError::Budget)?;
                self.retire_notified_jobs();
                let next_pid = self
                    .env
                    .get("\0job_next_pid")
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(1001);
                self.env
                    .insert("\0job_next_pid".to_string(), (next_pid + 1).to_string());
                let max_occupied_job_id = self
                    .env
                    .keys()
                    .filter_map(|k| k.strip_prefix("\0job_active__"))
                    .filter_map(|pid| {
                        self.env
                            .get(&format!("\0job_id__{pid}"))
                            .and_then(|s| s.parse::<u32>().ok())
                    })
                    .max()
                    .unwrap_or(0);
                let next_job_id = max_occupied_job_id + 1;
                let pid_str = next_pid.to_string();
                self.env.insert("!".to_string(), pid_str.clone());

                let alias_owner = self.in_fd_aliases.iter().find_map(|(&k, &v)| {
                    if k != 0 && (v == STDIN_STREAM_FD || v == 0) {
                        Some(k)
                    } else {
                        None
                    }
                });
                if let Some(owner) = alias_owner {
                    let mut dummy_saved = Vec::new();
                    self.materialize_stdin_aliases(stdin, &mut dummy_saved);
                    if !self.fd_table.contains_key(&0) && !self.in_fd_aliases.contains_key(&0) {
                        self.in_fd_aliases.insert(0, owner);
                    }
                }

                // Promote the plain input buffer to a shared descriptor before
                // children can duplicate fd 0. Default asynchronous stdin is
                // still replaced with /dev/null by eval_command_node.
                if !self.fd_table.contains_key(&0) && !self.in_fd_aliases.contains_key(&0) {
                    let input = FdTarget::input_stream(false, |_| None);
                    if let FdTarget::InputStream { unread, position, .. } = &input {
                        unread.borrow_mut().clone_from(stdin);
                        let len = stream_byte_len(stdin);
                        position.borrow_mut().remaining = len;
                        position.borrow_mut().buffered = len;
                        self.background_inputs.push(unread.clone());
                    }
                    self.fd_table.insert(0, input);
                }

                // Give foreground and background commands the same live output sinks.
                // Captured pipelines and redirects already own their own destinations.
                self.fd_table.entry(1).or_insert(FdTarget::Stdout);
                self.fd_table.entry(2).or_insert(FdTarget::Stderr);
                for target in self.fd_table.values_mut() {
                    let pipe_peer_retired = match target {
                        FdTarget::Stdout => None,
                        FdTarget::PipeStdout { peer_retired } => Some(*peer_retired),
                        FdTarget::Stderr => {
                            *target = FdTarget::SavedStderr(self.background_stderr.get_or_insert_with(Rc::default).clone());
                            continue;
                        }
                        _ => continue,
                    };
                    *target = FdTarget::SavedStdout { data: self.background_stdout.get_or_insert_with(Rc::default).clone(), pipe_peer_retired };
                }
                let mut child_cwd = Box::new(self.cwd.clone());
                let mut child_env = Box::new(self.env.clone());
                let child_commands = Box::new(self.custom_commands.clone());
                let child_middleware = self.middleware.cloned();
                let mut child_budget = Box::new(self.budget.clone());
                child_budget.cancel_token = crate::CancellationToken::linked([&self.budget.cancel_token]);
                let cancel = child_budget.cancel_token.clone();
                let allocation = self.budget.alloc_guard.scope();
                allocation.reserve(crate::background::STACK_BYTES).map_err(EvalError::Budget)?;
                // These boxes move into the task, and outlive the child evaluator.
                // All borrowed fields are rebound to owned storage before extending the lifetime.
                let mut sub = self.make_child(unsafe { &mut *std::ptr::from_mut(child_cwd.as_mut()) },
                    unsafe { &mut *std::ptr::from_mut(child_env.as_mut()) });
                sub.budget = unsafe { &*std::ptr::from_ref(child_budget.as_ref()) };
                sub.custom_commands = unsafe { &*std::ptr::from_ref(child_commands.as_ref()) };
                // Box the optional middleware too; moving an inline Arc would invalidate its reference.
                let child_middleware = Box::new(child_middleware);
                sub.middleware = unsafe { &*std::ptr::from_ref(child_middleware.as_ref()) }.as_ref();
                let mut sub: EvalState<'static> = unsafe { std::mem::transmute(sub) };
                sub.errexit = self.errexit;
                sub.async_default_stdin = true;
                sub.forwarded_output = Rc::default();
                let term = Rc::new(BackgroundTerm::default());
                term.trapped.set(sub.traps.contains_key("SIGTERM"));
                sub.background_term = Some(term.clone());
                let mut fg_list = list.clone();
                fg_list.background = false;
                if !fg_list.rest.is_empty() || fg_list.first.commands.len() == 1
                    && !matches!(fg_list.first.commands[0], CommandNode::Simple(_)) {
                    sub.input_mode = InputMode::Script;
                }
                let cmd_display = format!(
                    "{} &",
                    format_script_node(
                        &Script {
                            lists: vec![fg_list.clone()],
                        },
                        "",
                        false
                    )
                );
                if fg_list.rest.is_empty() && fg_list.first.negated {
                    sub.in_condition = true;
                    fg_list.first.negated = false;
                }
                let output = Rc::new(RefCell::new(None));
                let completed = output.clone();
                let mut child_stdin = stdin.clone();
                let task = crate::background::Task::new(move || {
                    let _storage = (child_cwd, child_env, child_budget, child_commands, child_middleware, allocation, background_slot);
                    let mut sub = sub;
                    let result = (|| {
                        let mut out = match sub.eval_and_or_list(&fg_list, &mut child_stdin) {
                            Ok(out) => out,
                            Err(EvalError::Syntax(message)) => {
                                let mut stderr = String::new();
                                let exit_code = sub.fatal_expansion_error(&message, &mut stderr);
                                BuiltinOutcome { stdout: String::new(), stderr, exit_code }
                            }
                            Err(error) => return Err(error),
                        };
                        if let Some(code) = sub.exit_requested { out.exit_code = code; }
                        sub.run_exit_trap_if_needed(&mut out);
                        sub.drain_background(&mut out, &mut child_stdin)?;
                        sub.close_child_outputs(&mut out, &mut child_stdin);
                        Ok(out)
                    })();
                    *completed.borrow_mut() = Some(result);
                }).map_err(EvalError::Budget)?;
                self.background_jobs.insert(next_pid, BackgroundJob { task, cancel, term, output });
                self.env
                    .insert(format!("\0job_active__{pid_str}"), "1".to_string());
                self.env.remove(&format!("\0job_notified__{pid_str}"));
                self.env.remove(&format!("\0job_saved__{pid_str}"));
                self.env.remove(&format!("\0job_settled__{pid_str}"));
                self.env
                    .insert(format!("\0job_id__{pid_str}"), next_job_id.to_string());
                self.env
                    .insert(format!("\0job_cmd__{pid_str}"), cmd_display);
                last_code = 0;
                self.last_exit = 0;
                continue;
            }
            let out = match self.eval_and_or_list(list, stdin) {
                Ok(o) => o,
                Err(EvalError::Syntax(msg)) => {
                    last_code = self.fatal_expansion_error(&msg, &mut stderr);
                    break;
                }
                Err(e) => return Err(e),
            };
            if !self.pending_stdout.is_empty() || !self.pending_stderr.is_empty() {
                let (pending_out, pending_err) = self.take_pending_output()?;
                stdout.push_str(&pending_out);
                stderr.push_str(&pending_err);
            }
            stdout.push_str(&out.stdout);
            stderr.push_str(&out.stderr);
            last_code = out.exit_code;
            self.last_exit = last_code;

            if self.exit_requested.is_some()
                || self.return_requested.is_some()
                || self.break_count > 0
                || self.continue_count > 0
                || crate::commands::is_timeout_expired()
            {
                break;
            }
        }
        match prev_unit_locale {
            Some(v) => {
                self.env.insert("\0unit_byte_locale".to_string(), v);
            }
            None => {
                self.env.remove("\0unit_byte_locale");
            }
        }

        Ok(BuiltinOutcome {
            stdout,
            stderr,
            exit_code: last_code,
        })
    }

    fn is_current_byte_locale(&self) -> bool {
        let eff = self
            .env
            .get("LC_ALL")
            .filter(|v| !v.is_empty())
            .or_else(|| self.env.get("LC_CTYPE").filter(|v| !v.is_empty()))
            .or_else(|| self.env.get("LANG").filter(|v| !v.is_empty()))
            .map(String::as_str)
            .unwrap_or("");
        matches!(eff, "C" | "POSIX")
    }

    fn is_unit_byte_locale(&self) -> bool {
        if let Some(v) = self.env.get("\0unit_byte_locale") {
            v == "1"
        } else {
            self.is_current_byte_locale()
        }
    }

    fn eval_and_or_list(
        &mut self,
        list: &AndOrList,
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let has_rest = !list.rest.is_empty();
        let prev_cond = self.in_condition;
        if has_rest {
            self.in_condition = true;
        }
        let mut first_out = self.eval_pipeline(&list.first, stdin)?;
        self.in_condition = prev_cond;
        self.last_exit = first_out.exit_code;
        let mut ran_final = list.rest.is_empty();
        let mut last_negated = list.first.negated;
        let mut final_publishes_err = list.first.commands.len() > 1
            || list.first.commands.first().is_some_and(|c| {
                matches!(
                    c,
                    CommandNode::Simple(_)
                        | CommandNode::Subshell { .. }
                        | CommandNode::ArithCommand { .. }
                )
            });

        for (idx, (op, pipe)) in list.rest.iter().enumerate() {
            if self.exit_requested.is_some()
                || self.return_requested.is_some()
                || self.break_count > 0
                || self.continue_count > 0
                || crate::commands::is_timeout_expired()
            {
                break;
            }
            let should_run = match op {
                ListOp::And => first_out.exit_code == 0,
                ListOp::Or => first_out.exit_code != 0,
            };
            if should_run {
                let is_last = idx + 1 == list.rest.len();
                ran_final = is_last;
                last_negated = pipe.negated;
                final_publishes_err = pipe.commands.len() > 1
                    || pipe.commands.first().is_some_and(|c| {
                        matches!(
                            c,
                            CommandNode::Simple(_)
                                | CommandNode::Subshell { .. }
                                | CommandNode::ArithCommand { .. }
                        )
                    });
                let prev_c = self.in_condition;
                if !is_last {
                    self.in_condition = true;
                }
                let next_out = self.eval_pipeline(pipe, stdin)?;
                self.in_condition = prev_c;
                first_out.stdout.push_str(&next_out.stdout);
                first_out.stderr.push_str(&next_out.stderr);
                first_out.exit_code = next_out.exit_code;
                self.last_exit = next_out.exit_code;
            }
        }

        if first_out.exit_code != 0
            && ran_final
            && final_publishes_err
            && !self.in_condition
            && !last_negated
            && !self.in_trap
            && self.exit_requested.is_none()
            && self.return_requested.is_none()
        {
            self.fire_err_trap(&mut first_out);
            if self.errexit {
                self.exit_requested = Some(first_out.exit_code);
            }
        }

        Ok(first_out)
    }

    fn set_pipestatus(&mut self, codes: &[i32]) {
        let pipestatus_attr = self
            .env
            .get("\0attr__PIPESTATUS")
            .map(|s| s.as_str())
            .unwrap_or("");
        let is_indexed = pipestatus_attr.contains('a')
            || self.env.contains_key("\0keys__PIPESTATUS")
            || self
                .env
                .range::<str, _>((Included("PIPESTATUS["), Unbounded))
                .next()
                .is_some_and(|(k, _)| k.starts_with("PIPESTATUS["));
        let is_readonly = pipestatus_attr.contains('r');
        let is_exported = pipestatus_attr.contains('x');
        let in_local_scope = self
            .local_scopes
            .iter()
            .any(|f| f.contains_key("PIPESTATUS"));
        if !is_indexed
            && (self.env.contains_key("PIPESTATUS") || is_readonly || is_exported || in_local_scope)
        {
            return;
        }
        let old_keys: Vec<String> = self
            .env
            .range::<str, _>((Included("PIPESTATUS["), Unbounded))
            .take_while(|(k, _)| k.starts_with("PIPESTATUS["))
            .map(|(k, _)| k.clone())
            .collect();
        for k in old_keys {
            self.env.remove(&k);
        }
        for (i, c) in codes.iter().enumerate() {
            self.env.insert(format!("PIPESTATUS[{i}]"), c.to_string());
        }
        sync_array_metadata("PIPESTATUS", self.env);
    }

    fn sync_funcname(&mut self) {
        let old_keys: Vec<String> = self
            .env
            .keys()
            .filter(|k| k.starts_with("FUNCNAME["))
            .cloned()
            .collect();
        for k in old_keys {
            self.env.remove(&k);
        }
        if self.func_stack.is_empty() {
            self.env.remove("FUNCNAME");
            self.env.remove("\0keys__FUNCNAME");
        } else {
            for (i, f) in self.func_stack.iter().enumerate() {
                self.env.insert(format!("FUNCNAME[{i}]"), f.clone());
            }
            sync_array_metadata("FUNCNAME", self.env);
        }
    }

    fn eval_pipeline(
        &mut self,
        pipe: &Pipeline,
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        if pipe.commands.is_empty() {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            });
        }

        if pipe.commands.len() > self.budget.limits.max_pipeline_stages {
            return Err(EvalError::Budget(format!(
                "Execution aborted: Shell limit exceeded: maxPipelineStages ({})",
                self.budget.limits.max_pipeline_stages
            )));
        }

        let prev_cond = self.in_condition;
        if pipe.negated {
            self.in_condition = true;
        }

        if pipe.commands.len() == 1 {
            let res = self.eval_pipeline_stage(&pipe.commands[0], stdin, Some(pipe.negated));
            self.in_condition = prev_cond;
            let mut out = res?;
            let raw_code = out.exit_code;
            let publishes = matches!(
                pipe.commands[0],
                CommandNode::Simple(_)
                    | CommandNode::Subshell { .. }
                    | CommandNode::ArithCommand { .. }
            );
            if publishes {
                let is_cond_or_arith = match &pipe.commands[0] {
                    CommandNode::ArithCommand { .. } => true,
                    CommandNode::Simple(s) => s.words.first().is_some_and(|w| w == "[["),
                    _ => false,
                };
                let reported = if pipe.negated && is_cond_or_arith {
                    if raw_code == 0 { 1 } else { 0 }
                } else {
                    raw_code
                };
                self.set_pipestatus(&[reported]);
            }
            let flow_active = self.exit_requested.is_some()
                || self.return_requested.is_some()
                || self.break_count > 0
                || self.continue_count > 0;
            if pipe.negated && !flow_active {
                out.exit_code = if out.exit_code == 0 { 1 } else { 0 };
            }
            self.last_exit = out.exit_code;
            return Ok(out);
        }

        self.retire_notified_jobs();
        let mut cur_stdin = String::new();
        let mut combined_stderr = String::new();
        let mut saved_stdout = None;
        let mut pipeline_reader = None;
        let mut stage_codes = Vec::with_capacity(pipe.commands.len());

        if !self.in_trap {
            for cmd_node in &pipe.commands {
                match cmd_node {
                    CommandNode::Simple(s) => {
                        let mut parts = Vec::new();
                        for (k, v, app) in &s.assignments {
                            parts.push(format!("{k}{}{v}", if *app { "+=" } else { "=" }));
                        }
                        parts.extend(s.words.iter().cloned());
                        self.env.insert("BASH_COMMAND".to_string(), parts.join(" "));
                    }
                    CommandNode::ArithCommand { expr, .. } => {
                        self.env
                            .insert("BASH_COMMAND".to_string(), format!("(({expr}))"));
                    }
                    _ => {}
                }
            }
        }

        for (idx, cmd_node) in pipe.commands.iter().enumerate() {
            let is_last = idx + 1 == pipe.commands.len();
            let use_lastpipe =
                is_last && self.env.get("\0shopt_lastpipe").is_some_and(|v| v == "1");
            if use_lastpipe {
                let prev_pipe0 = self.env.insert("\0pipe_fd__0".to_string(), "1".to_string());
                let outer_input = self.fd_table.remove(&0);
                if let Some(reader) = pipeline_reader.take() {
                    self.fd_table.insert(0, reader);
                }
                let outer_default = self.default_input_fds.remove(&0);
                let previously_replaced = std::mem::take(&mut self.exec_replaced_stdin);
                let stage_res = self.eval_pipeline_stage(cmd_node, &mut cur_stdin, None);
                if self.exec_replaced_stdin {
                    *stdin = std::mem::take(&mut cur_stdin);
                } else {
                    self.fd_table.remove(&0);
                    if outer_default {
                        self.default_input_fds.insert(0);
                    }
                    if let Some(target) = outer_input {
                        self.fd_table.insert(0, target);
                    }
                }
                self.exec_replaced_stdin |= previously_replaced;
                if let Some(p0) = prev_pipe0 {
                    self.env.insert("\0pipe_fd__0".to_string(), p0);
                } else {
                    self.env.remove("\0pipe_fd__0");
                }
                let mut stage_out = match stage_res {
                    Ok(o) => o,
                    Err(e) => {
                        self.in_condition = prev_cond;
                        return Err(e);
                    }
                };
                if let Some(code) = self.exit_requested {
                    stage_out.exit_code = code;
                }
                combined_stderr.push_str(&stage_out.stderr);
                stage_codes.push(stage_out.exit_code);
                cur_stdin = stage_out.stdout;
                continue;
            }
            let mut sub_cwd = self.cwd.clone();
            let mut sub_env = self.env.clone();
            let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
            if !matches!(cmd_node, CommandNode::Simple(_)) { sub.input_mode = InputMode::Script; }
            if idx == 0 {
                sub.async_default_stdin = self.async_default_stdin;
            } else {
                sub.fd_table.remove(&0);
                if let Some(reader) = pipeline_reader.take() {
                    sub.fd_table.insert(0, reader);
                }
                sub.default_input_fds.remove(&0);
                sub.env.insert("\0pipe_fd__0".to_string(), "1".to_string());
            }
            if !is_last {
                let peer_retired = pipe.commands.get(idx + 1).is_some_and(|next| {
                    matches!(
                        next,
                        CommandNode::Simple(sc)
                            if sc
                                .words
                                .first()
                                .is_some_and(|w| matches!(w.as_str(), "true" | "false" | ":"))
                    )
                });
                sub.redirect_child_stdout(FdTarget::PipeStdout { peer_retired }, &mut saved_stdout);
                sub.env.insert("\0pipe_fd__1".to_string(), "1".to_string());
                sub.in_pipeline_producer = true;
                if matches!(cmd_node, CommandNode::Simple(_)) {
                    sub.pipeline_reader = Some(None);
                }
            }
            let stage_res = if idx == 0 {
                sub.eval_pipeline_stage(cmd_node, stdin, None)
            } else {
                sub.eval_pipeline_stage(cmd_node, &mut cur_stdin, None)
            };
            let mut stage_out = match stage_res {
                Ok(o) => o,
                Err(e) => {
                    self.in_condition = prev_cond;
                    return Err(e);
                }
            };
            if let Some(code) = sub.exit_requested {
                stage_out.exit_code = code;
            }
            pipeline_reader = sub.pipeline_reader.take().flatten();
            sub.run_exit_trap_if_needed(&mut stage_out);
            sub.close_child_outputs(&mut stage_out, if idx == 0 { stdin } else { &mut cur_stdin });
            if !is_last {
                // Admit buffered bytes before the next stage can consume them.
                // Lazy pipeline readers charge each chunk when it is produced.
                if let Err(error) = self.budget.add_pipeline_bytes(stream_byte_len(&stage_out.stdout)) {
                    self.in_condition = prev_cond;
                    return Err(EvalError::Budget(error));
                }
                // The next stage consumes stdout. Only stderr flows out of the pipeline.
                let (stdout, stderr) = self.forwarded_output.get();
                self.forwarded_output
                    .set((stdout - stream_byte_len(&stage_out.stdout), stderr));
            }
            combined_stderr.push_str(&stage_out.stderr);
            stage_codes.push(stage_out.exit_code);
            cur_stdin = stage_out.stdout;
        }
        self.in_condition = prev_cond;

        if let Some(saved) = saved_stdout {
            let mut data = saved.take();
            let (out, err) = self.forwarded_output.get();
            self.forwarded_output
                .set((out + stream_byte_len(&data), err));
            data.push_str(&cur_stdin);
            cur_stdin = data;
        }
        self.set_pipestatus(&stage_codes);

        let mut final_code = if self.pipefail {
            stage_codes
                .iter()
                .rev()
                .copied()
                .find(|&c| c != 0)
                .unwrap_or(0)
        } else {
            *stage_codes.last().unwrap_or(&0)
        };

        let flow_active = self.exit_requested.is_some()
            || self.return_requested.is_some()
            || self.break_count > 0
            || self.continue_count > 0;
        if pipe.negated && !flow_active {
            final_code = if final_code == 0 { 1 } else { 0 };
        }
        self.last_exit = final_code;

        Ok(BuiltinOutcome {
            stdout: cur_stdin,
            stderr: combined_stderr,
            exit_code: final_code,
        })
    }

    fn account_forwarded_output(
        &self,
        stdout: &str,
        stderr: &str,
        charged: (usize, usize),
    ) -> Result<(), EvalError> {
        let (out, err) = (stream_byte_len(stdout), stream_byte_len(stderr));
        self.budget
            .add_output_bytes(out.saturating_sub(charged.0) + err.saturating_sub(charged.1))
            .map_err(EvalError::Budget)?;
        let (prior_out, prior_err) = self.forwarded_output.get();
        self.forwarded_output
            .set((prior_out + out, prior_err + err));
        Ok(())
    }

    fn queue_pending_stderr(&mut self, message: &str, charged: usize) {
        let fd = self.fd_table.get(&2).cloned().unwrap_or(FdTarget::Stderr);
        let mut out = BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
        self.fd_writer().write(&fd, message, charged, &mut out);
        self.pending_forwarded.0 += charged.min(stream_byte_len(&out.stdout));
        self.pending_forwarded.1 += charged.min(stream_byte_len(&out.stderr));
        self.pending_stdout.push_str(&out.stdout);
        self.pending_stderr.push_str(&out.stderr);
    }

    fn take_pending_output(&mut self) -> Result<(String, String), EvalError> {
        let stdout = std::mem::take(&mut self.pending_stdout);
        let stderr = std::mem::take(&mut self.pending_stderr);
        let charged = std::mem::take(&mut self.pending_forwarded);
        self.account_forwarded_output(&stdout, &stderr, charged)?;
        Ok((stdout, stderr))
    }

    fn finish_output_files(&mut self, out: &mut BuiltinOutcome) -> Result<(), EvalError> {
        if self.output_files.is_empty() {
            return Ok(());
        }
        let mut failure = None;
        let prefix = self.diag_prefix();
        let cancelled = self.budget.check_cancelled().is_err();
        self.output_files.retain_mut(|(depth, output)| {
            if *depth != 0 && *depth < self.stage_depth {
                return true;
            }
            let persistent = *depth == 0;
            if Rc::strong_count(output) > 1 {
                *depth = 0;
                return true;
            }
            if let Err(e) = output.finish(&FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() }, cancelled) {
                if persistent {
                    failure.get_or_insert(EvalError::OutputClose(e));
                } else if out.exit_code == 0 {
                    out.stderr.push_str(&format!("{prefix}{e}\n"));
                    out.exit_code = 1;
                }
            }
            false
        });
        failure.map_or(Ok(()), Err)
    }

    fn close_shell_outputs(&mut self, out: &mut BuiltinOutcome) -> Result<(), EvalError> {
        if !self.output_files.is_empty() {
            self.fd_table
                .retain(|_, fd| !matches!(fd, FdTarget::File { .. } | FdTarget::InputFile { writable: true, .. }));
            return self.finish_output_files(out);
        }
        Ok(())
    }

    fn close_child_outputs(&mut self, out: &mut BuiltinOutcome, stdin: &mut String) {
        if let Err(error) = self.drain_background(out, stdin) {
            let message = match error { EvalError::Budget(message) | EvalError::Syntax(message) | EvalError::OutputClose(message) | EvalError::UnportedCommand(message) => message };
            self.budget.record_exceeded(message);
            out.exit_code = 1;
        }
        if let Err(EvalError::OutputClose(e)) = self.close_shell_outputs(out) {
            out.stderr.push_str(&format!("{}{e}\n", self.diag_prefix()));
            out.exit_code = 1;
            if self.exit_requested.is_some() {
                self.exit_requested = Some(1);
            }
        }
    }

    fn eval_pipeline_stage(
        &mut self,
        node: &CommandNode,
        stdin: &mut String,
        standalone: Option<bool>,
    ) -> Result<BuiltinOutcome, EvalError> {
        let outer = self.forwarded_output.take();
        let mut stdout = None;
        let mut stderr = None;
        // Descriptor duplication copies a destination. Give the body distinct
        // sinks before applying its redirects, so nested commands can write to
        // the same stream in execution order (and saved fds retain their sink).
        if matches!(self.fd_table.get(&1), Some(FdTarget::Stderr))
            || matches!(
                self.fd_table.get(&2),
                Some(FdTarget::Stdout | FdTarget::PipeStdout { .. })
            )
            || command_redirects(node).iter().any(|r| {
                matches!(
                    r.kind,
                    RedirectKind::DupOut { .. } | RedirectKind::DupIn { .. }
                )
            })
        {
            for dest in self.fd_table.values_mut() {
                let pipe_peer_retired = match dest {
                    FdTarget::Stdout => None,
                    FdTarget::PipeStdout { peer_retired } => Some(*peer_retired),
                    FdTarget::Stderr => {
                        *dest = FdTarget::SavedStderr(Rc::clone(
                            stderr.get_or_insert_with(Rc::default),
                        ));
                        continue;
                    }
                    _ => continue,
                };
                *dest = FdTarget::SavedStdout {
                    data: Rc::clone(stdout.get_or_insert_with(Rc::default)),
                    pipe_peer_retired,
                };
            }
        }
        self.stage_depth += 1;
        let mut res = self.eval_command_node(node, stdin, standalone);
        if let Err(EvalError::Syntax(msg)) = &res
            && (msg.starts_with("__param_ro__") || msg.starts_with("__param_err__"))
        {
            res = self.take_pending_output().map(|(stdout, mut stderr)| {
                let exit_code = self.fatal_expansion_error(msg, &mut stderr);
                let mut out = BuiltinOutcome { stdout, stderr, exit_code };
                self.route_outcome(&mut out);
                out
            });
        }
        if let Ok(out) = &mut res
            && let Err(e) = self.fire_term_trap(out)
        {
            res = Err(e);
        }
        if let Ok(out) = &mut res
            && let Err(e) = self.finish_output_files(out)
        {
            res = Err(e);
        }
        self.stage_depth -= 1;
        if stdout.is_some() || stderr.is_some() {
            for dest in self.fd_table.values_mut() {
                match dest {
                    FdTarget::SavedStdout {
                        data,
                        pipe_peer_retired,
                    } if stdout.as_ref().is_some_and(|s| Rc::ptr_eq(data, s)) => {
                        *dest = pipe_peer_retired.map_or(FdTarget::Stdout, |peer_retired| {
                            FdTarget::PipeStdout { peer_retired }
                        })
                    }
                    FdTarget::SavedStderr(data)
                        if stderr.as_ref().is_some_and(|s| Rc::ptr_eq(data, s)) =>
                    {
                        *dest = FdTarget::Stderr
                    }
                    _ => {}
                }
            }
        }
        let mut forwarded = self.forwarded_output.replace(outer);
        let mut out = res?;
        for (sink, stream, credit) in [
            (stdout, &mut out.stdout, &mut forwarded.0),
            (stderr, &mut out.stderr, &mut forwarded.1),
        ] {
            if let Some(sink) = sink {
                let mut data = sink.take();
                *credit += stream_byte_len(&data);
                data.push_str(stream);
                *stream = data;
            }
        }
        self.account_forwarded_output(&out.stdout, &out.stderr, forwarded)?;
        Ok(out)
    }

    fn eval_command_node(
        &mut self,
        node: &CommandNode,
        stdin: &mut String,
        standalone: Option<bool>,
    ) -> Result<BuiltinOutcome, EvalError> {
        if self.async_default_stdin {
            let prev_async = std::mem::replace(&mut self.async_default_stdin, false);
            let redirects = command_redirects(node);
            let redirects_fd0 = redirects.iter().any(|r| {
                r.variable.is_none() && matches!(
                    r.kind,
                    RedirectKind::In(0)
                        | RedirectKind::ReadWrite(0)
                        | RedirectKind::HereString(0)
                        | RedirectKind::HereDoc { fd: 0, .. }
                        | RedirectKind::DupIn { fd: 0, .. }
                        | RedirectKind::Out(0)
                        | RedirectKind::Append(0)
                        | RedirectKind::Clobber(0)
                        | RedirectKind::DupOut { fd: 0, .. }
                )
            });
            if !matches!(self.fd_table.get(&0), Some(FdTarget::Closed)) && !redirects_fd0 {
                let stream = if matches!(self.fd_table.get(&0), Some(FdTarget::InputStream { .. }))
                {
                    self.fd_table.remove(&0)
                } else {
                    None
                };
                let saved_alias0 = if !self.fd_table.contains_key(&0) {
                    self.in_fd_aliases.remove(&0)
                } else {
                    None
                };
                let saved_stream = self.in_fds.remove(&STDIN_STREAM_FD);
                let mut empty_stdin = String::new();
                let was_default = self.default_input_fds.replace(0).is_some();
                let res = self.eval_command_node(node, &mut empty_stdin, standalone);
                if !was_default {
                    self.default_input_fds.remove(&0);
                }
                if let Some(stream) = stream {
                    self.fd_table.insert(0, stream);
                }
                if let Some(a0) = saved_alias0 {
                    self.in_fd_aliases.insert(0, a0);
                }
                if let Some(st) = saved_stream {
                    self.in_fds.insert(STDIN_STREAM_FD, st);
                }
                self.async_default_stdin = prev_async;
                return res;
            } else {
                let res = self.eval_command_node(node, stdin, standalone);
                self.async_default_stdin = prev_async;
                return res;
            }
        }
        self.budget.check_cancelled().map_err(EvalError::Budget)?;
        self.budget.tick_command().map_err(EvalError::Budget)?;
        // tick_command may resume the parent, which can signal this job.
        if self.background_term.as_ref().is_some_and(|term| term.pending.get()) {
            let mut signal_out = BuiltinOutcome {
                stdout: String::new(), stderr: String::new(), exit_code: self.last_exit,
            };
            self.fire_term_trap(&mut signal_out)?;
            if self.exit_requested.is_some() {
                return Ok(signal_out);
            }
            self.pending_forwarded.0 += stream_byte_len(&signal_out.stdout);
            self.pending_forwarded.1 += stream_byte_len(&signal_out.stderr);
            self.pending_stdout.push_str(&signal_out.stdout);
            self.pending_stderr.push_str(&signal_out.stderr);
        }
        // A background task may have consumed an inherited descriptor while
        // this command yielded. Its shared cursor owns the current position.
        self.sync_shared_stdin(self.resolve_in_fd(0), stdin, false);
        if let Some(cursor) = self.fd_table.get(&0).and_then(FdTarget::cursor) {
            stdin.clone_from(&cursor.borrow());
        }
        match node {
            CommandNode::Simple(simple) => self.eval_simple_command(simple, stdin, standalone),
            CommandNode::Subshell { body, redirects } => {
                self.budget.enter_recursion().map_err(EvalError::Budget)?;
                let prev_iso = std::mem::replace(&mut self.isolated_inline_input, true);
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    match self.setup_redirects(redirects, stdin) {
                        Ok(r) => {
                            self.isolated_inline_input = prev_iso;
                            r
                        }
                        Err(e) => {
                            self.isolated_inline_input = prev_iso;
                            return Err(e);
                        }
                    };
                if let Some(err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    self.budget.leave_recursion();
                    return Ok(err_out);
                }
                self.retire_notified_jobs();
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut sub_cwd = self.cwd.clone();
                let mut sub_env = self.env.clone();
                let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
                sub.input_mode = InputMode::Script;
                let res = sub.eval_script(body, eff_stdin);
                self.budget.leave_recursion();
                let mut out = match res {
                    Ok(o) => o,
                    Err(EvalError::Syntax(msg)) => {
                        let is_syn = msg.starts_with("Syntax error:");
                        let clean = msg
                            .strip_prefix("__param_err__")
                            .or_else(|| msg.strip_prefix("__nounset__"))
                            .unwrap_or(&msg);
                        let pfx = sub.diag_prefix();
                        let formatted = if clean.starts_with(&pfx) || clean.starts_with("bash:") {
                            format!("{clean}\n")
                        } else {
                            format!("{pfx}{clean}\n")
                        };
                        BuiltinOutcome {
                            stdout: String::new(),
                            stderr: formatted,
                            exit_code: if is_syn { 2 } else { 1 },
                        }
                    }
                    Err(e) => return Err(e),
                };
                if let Some(code) = sub.exit_requested {
                    out.exit_code = code;
                }
                sub.run_exit_trap_if_needed(&mut out);
                sub.close_child_outputs(&mut out, eff_stdin);
                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::Group { body, redirects } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut out = self.eval_script(body, eff_stdin)?;
                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::If {
                branches,
                else_branch,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut executed = false;
                let mut code = 0;

                for (cond, body) in branches {
                    let prev_cond = self.in_condition;
                    self.in_condition = true;
                    let cond_out = self.eval_script(cond, eff_stdin)?;
                    self.in_condition = prev_cond;
                    stdout.push_str(&cond_out.stdout);
                    stderr.push_str(&cond_out.stderr);
                    if let Some(status) = self.exit_requested {
                        code = status;
                        executed = true;
                        break;
                    }
                    if cond_out.exit_code == 0 {
                        let body_out = self.eval_script(body, eff_stdin)?;
                        stdout.push_str(&body_out.stdout);
                        stderr.push_str(&body_out.stderr);
                        code = body_out.exit_code;
                        executed = true;
                        break;
                    }
                }

                if !executed && let Some(eb) = else_branch {
                    let eb_out = self.eval_script(eb, eff_stdin)?;
                    stdout.push_str(&eb_out.stdout);
                    stderr.push_str(&eb_out.stderr);
                    code = eb_out.exit_code;
                }

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::ForIn {
                var,
                items,
                body,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut expanded_items = Vec::new();
                for raw in items {
                    match self.expand_word_to_fields(raw) {
                        Ok(fields) => {
                            expanded_items.extend(fields);
                            if expanded_items.len() > self.budget.limits.max_expansion_fields {
                                self.restore_redirects(saved_fds, saved_in);
                                return Err(EvalError::Budget(format!(
                                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                    self.budget.limits.max_expansion_fields
                                )));
                            }
                        }
                        Err(EvalError::Syntax(msg)) if msg.starts_with("bash: no match:") => {
                            let mut out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{msg}\n"),
                                exit_code: 1,
                            };
                            self.route_outcome(&mut out);
                            self.restore_redirects(saved_fds, saved_in);
                            return Ok(out);
                        }
                        Err(e) => return Err(e),
                    }
                }
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut code = 0;

                self.loop_depth += 1;
                let for_desc = format!("for {var} in {}", items.join(" "));
                for val in expanded_items {
                    crate::commands::tick_virtual_loop(self.env);
                    if crate::commands::is_timeout_expired() {
                        break;
                    }
                    self.budget.tick_iteration().map_err(EvalError::Budget)?;
                    let mut reference = var.clone();
                    for _ in 0..8 {
                        let Some(target) = self.env.get(&format!("\0nameref__{reference}")) else { break; };
                        if !self.env.contains_key(&format!("\0nameref__{target}")) { break; }
                        reference = target.clone();
                    }
                    let nameref = format!("\0nameref__{reference}");
                    let assigned = if self.env.contains_key(&nameref) {
                        if self.env.get(&format!("\0attr__{reference}")).is_some_and(|attr| attr.contains('r')) {
                            Err(EvalError::Syntax(format!("{reference}: readonly variable")))
                        } else {
                            apply_var_attributes(&reference, &val, self.env).map_err(EvalError::Syntax).and_then(|target| {
                                if target == reference {
                                    Err(EvalError::Syntax(format!("{reference}: nameref variable self references not allowed")))
                                } else if !is_valid_shell_ident(target.split_once('[').map_or(target.as_str(), |(base, _)| base))
                                    || (target.contains('[') && (!target.ends_with(']') || target.ends_with("[]"))) {
                                    Err(EvalError::Syntax(format!("`{target}': not a valid identifier")))
                                } else {
                                    self.env.insert(nameref, target);
                                    Ok(())
                                }
                            })
                        }
                    } else { self.assign_variable(var, &val, false) };
                    if let Err(e) = assigned {
                        match e {
                            EvalError::Syntax(msg) if msg.contains("readonly variable") || msg.contains("not a valid identifier") || msg.contains("self references not allowed") => {
                                stderr.push_str(&format!("{}{msg}\n", self.diag_prefix()));
                                code = 1;
                                break;
                            }
                            other => {
                                self.loop_depth -= 1;
                                return Err(other);
                            }
                        }
                    }
                    let (dbg_out, skip_iter) = self.fire_debug_trap(&for_desc);
                    stdout.push_str(&dbg_out.stdout);
                    stderr.push_str(&dbg_out.stderr);
                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        code = dbg_out.exit_code;
                        break;
                    }
                    if skip_iter {
                        continue;
                    }
                    let step = self.eval_script(body, eff_stdin)?;
                    stdout.push_str(&step.stdout);
                    stderr.push_str(&step.stderr);
                    code = step.exit_code;
                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        break;
                    }
                    self.retire_notified_jobs();
                    if self.break_count > 0 {
                        self.break_count -= 1;
                        break;
                    }
                    if self.continue_count > 0 {
                        self.continue_count -= 1;
                        if self.continue_count > 0 {
                            break;
                        }
                    }
                }
                self.loop_depth -= 1;

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::Select {
                var,
                items,
                body,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut expanded_items = Vec::new();
                for raw in items {
                    match self.expand_word_to_fields(raw) {
                        Ok(fields) => {
                            expanded_items.extend(fields);
                            if expanded_items.len() > self.budget.limits.max_expansion_fields {
                                self.restore_redirects(saved_fds, saved_in);
                                return Err(EvalError::Budget(format!(
                                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                    self.budget.limits.max_expansion_fields
                                )));
                            }
                        }
                        Err(EvalError::Syntax(msg)) if msg.starts_with("bash: no match:") => {
                            let mut out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{msg}\n"),
                                exit_code: 1,
                            };
                            self.route_outcome(&mut out);
                            self.restore_redirects(saved_fds, saved_in);
                            return Ok(out);
                        }
                        Err(e) => {
                            self.restore_redirects(saved_fds, saved_in);
                            return Err(e);
                        }
                    }
                }
                if expanded_items.is_empty() {
                    if let Some(dfd) = dup_fd {
                        self.in_fds.entry(dfd).or_default().replace(local_stdin);
                    }
                    self.restore_redirects(saved_fds, saved_in);
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut code = 0;
                let mut show_menu = true;

                self.loop_depth += 1;
                loop {
                    crate::commands::tick_virtual_loop(self.env);
                    if crate::commands::is_timeout_expired() {
                        break;
                    }
                    self.budget.tick_iteration().map_err(EvalError::Budget)?;
                    let mut prompt = if show_menu {
                        format_select_menu(&expanded_items, self.env)
                    } else {
                        String::new()
                    };
                    prompt.push_str(self.env.get("PS3").map_or("#? ", String::as_str));
                    let fd2 = self.fd_table.get(&2).cloned().unwrap_or(FdTarget::Stderr);
                    let mut emitted = BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    };
                    self.fd_writer().write(&fd2, &prompt, 0, &mut emitted);
                    self.budget.check_exceeded().map_err(EvalError::Budget)?;
                    stdout.push_str(&emitted.stdout);
                    stderr.push_str(&emitted.stderr);
                    if stream_byte_len(&stderr) + stream_byte_len(&stdout)
                        > self.budget.limits.max_output_bytes
                    {
                        self.loop_depth -= 1;
                        self.restore_redirects(saved_fds, saved_in);
                        return Err(EvalError::Budget(format!(
                            "Execution aborted: Shell limit exceeded: maxOutputBytes ({})",
                            self.budget.limits.max_output_bytes
                        )));
                    }

                    let mut line_bytes = Vec::new();
                    let mut escaped = false;
                    let mut terminated = false;
                    let budget = self.budget;
                    if let Err(error) = self.read_fd_chunks(0, eff_stdin, &mut |chunk, _| {
                        for (i, &byte) in chunk.iter().enumerate() {
                            if byte == 0 {
                                continue;
                            }
                            if std::mem::take(&mut escaped) {
                                if byte == b'\n' {
                                    continue;
                                }
                            } else if byte == b'\\' {
                                escaped = true;
                                continue;
                            } else if byte == b'\n' {
                                terminated = true;
                                return Ok((false, i + 1));
                            }
                            if line_bytes.len() >= budget.limits.max_output_bytes {
                                return Err(budget.record_exceeded(format!(
                                    "Execution aborted: Shell limit exceeded: maxOutputBytes ({})",
                                    budget.limits.max_output_bytes
                                )));
                            }
                            line_bytes.push(byte);
                        }
                        Ok((true, chunk.len()))
                    }) {
                        budget.check_exceeded().map_err(EvalError::Budget)?;
                        stderr.push_str(&format!("{}{error}\n", self.diag_prefix()));
                        code = 1;
                        break;
                    }
                    let line_str = bytes_to_stream_string(&line_bytes);
                    if let Err(e) = self.assign_variable("REPLY", &line_str, false) {
                        match e {
                            EvalError::Syntax(msg) if msg.contains("readonly variable") => {
                                stderr.push_str(&format!("{msg}\n"));
                                stdout.push('\n');
                                code = 1;
                                break;
                            }
                            other => {
                                self.loop_depth -= 1;
                                self.restore_redirects(saved_fds, saved_in);
                                return Err(other);
                            }
                        }
                    }
                    if !terminated {
                        stdout.push('\n');
                        code = 1;
                        break;
                    }
                    if line_bytes.is_empty() {
                        show_menu = true;
                        continue;
                    }

                    let selected = match parse_select_choice(&line_bytes) {
                        Some(choice) if choice >= 1 && choice <= expanded_items.len() => {
                            expanded_items[choice - 1].clone()
                        }
                        _ => String::new(),
                    };
                    if let Err(e) = self.assign_variable(var, &selected, false) {
                        match e {
                            EvalError::Syntax(msg) if msg.contains("readonly variable") => {
                                stderr.push_str(&format!("{msg}\n"));
                                code = 1;
                                break;
                            }
                            other => {
                                self.loop_depth -= 1;
                                self.restore_redirects(saved_fds, saved_in);
                                return Err(other);
                            }
                        }
                    }

                    let step = self.eval_script(body, eff_stdin)?;
                    stdout.push_str(&step.stdout);
                    stderr.push_str(&step.stderr);
                    code = step.exit_code;

                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        break;
                    }
                    self.retire_notified_jobs();
                    if self.break_count > 0 {
                        self.break_count -= 1;
                        break;
                    }
                    if self.continue_count > 0 {
                        self.continue_count -= 1;
                        if self.continue_count > 0 {
                            break;
                        }
                        show_menu = self
                            .env
                            .get("REPLY")
                            .map(|v| stream_string_to_bytes(v).is_empty())
                            .unwrap_or(true);
                        continue;
                    }
                    show_menu = self
                        .env
                        .get("REPLY")
                        .map(|v| stream_string_to_bytes(v).is_empty())
                        .unwrap_or(true);
                }
                self.loop_depth -= 1;

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::ForArith {
                init,
                cond,
                step,
                body,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut code = 0;

                if !init.trim().is_empty() {
                    let exp_init = self.expand_arith_text(init)?;
                    if let Err(e) = eval_arith_formatted(&exp_init, self.env) {
                        if let Some(nu) = e.strip_prefix("__nounset__") {
                            self.restore_redirects(saved_fds, saved_in);
                            return Err(EvalError::Syntax(nu.to_string()));
                        }
                        let context = if e.ends_with(": readonly variable") {
                            ""
                        } else {
                            "((: "
                        };
                        stderr.push_str(&format!("{}{context}{e}\n", self.diag_prefix()));
                        let mut out = BuiltinOutcome {
                            stdout,
                            stderr,
                            exit_code: 1,
                        };
                        self.route_outcome(&mut out);
                        self.restore_redirects(saved_fds, saved_in);
                        return Ok(out);
                    }
                }

                self.loop_depth += 1;
                loop {
                    crate::commands::tick_virtual_loop(self.env);
                    if crate::commands::is_timeout_expired() {
                        break;
                    }
                    if !cond.trim().is_empty() {
                        let exp_cond = self.expand_arith_text(cond)?;
                        match eval_arith_formatted(&exp_cond, self.env) {
                            Ok(cval) => {
                                if cval == 0 {
                                    break;
                                }
                            }
                            Err(e) => {
                                if let Some(nu) = e.strip_prefix("__nounset__") {
                                    self.loop_depth -= 1;
                                    self.restore_redirects(saved_fds, saved_in);
                                    return Err(EvalError::Syntax(nu.to_string()));
                                }
                                let context = if e.ends_with(": readonly variable") {
                                    ""
                                } else {
                                    "((: "
                                };
                                stderr.push_str(&format!("{}{context}{e}\n", self.diag_prefix()));
                                code = 1;
                                break;
                            }
                        }
                    }
                    self.budget.tick_iteration().map_err(EvalError::Budget)?;
                    let body_out = self.eval_script(body, eff_stdin)?;
                    stdout.push_str(&body_out.stdout);
                    stderr.push_str(&body_out.stderr);
                    code = body_out.exit_code;

                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        break;
                    }
                    self.retire_notified_jobs();
                    if self.break_count > 0 {
                        self.break_count -= 1;
                        break;
                    }
                    if self.continue_count > 0 {
                        self.continue_count -= 1;
                        if self.continue_count > 0 {
                            break;
                        }
                    }
                    if !step.trim().is_empty() {
                        let exp_step = self.expand_arith_text(step)?;
                        if let Err(e) = eval_arith_formatted(&exp_step, self.env) {
                            if let Some(nu) = e.strip_prefix("__nounset__") {
                                self.loop_depth -= 1;
                                self.restore_redirects(saved_fds, saved_in);
                                return Err(EvalError::Syntax(nu.to_string()));
                            }
                            let context = if e.ends_with(": readonly variable") {
                                ""
                            } else {
                                "((: "
                            };
                            stderr.push_str(&format!("{}{context}{e}\n", self.diag_prefix()));
                            code = 1;
                            break;
                        }
                    }
                }
                self.loop_depth -= 1;

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::While {
                until,
                cond,
                body,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let mut stdout = String::new();
                let mut stderr = String::new();
                let mut code = 0;
                let mut iter_count = 0usize;

                self.loop_depth += 1;
                loop {
                    crate::commands::tick_virtual_loop(self.env);
                    if crate::commands::is_timeout_expired() {
                        break;
                    }
                    iter_count += 1;
                    if self.in_pipeline_producer && iter_count > 1024 {
                        break;
                    }
                    let prev_cond = self.in_condition;
                    self.in_condition = true;
                    self.env.remove("\0arith_diag");
                    let cond_out = self.eval_script(cond, eff_stdin)?;
                    let arith_diag = self.env.remove("\0arith_diag").is_some();
                    self.in_condition = prev_cond;
                    stdout.push_str(&cond_out.stdout);
                    stderr.push_str(&cond_out.stderr);
                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        code = cond_out.exit_code;
                        break;
                    }
                    if self.break_count > 0 {
                        self.break_count -= 1;
                        break;
                    }
                    if self.continue_count > 0 {
                        self.continue_count -= 1;
                        if self.continue_count > 0 {
                            break;
                        }
                        continue;
                    }
                    if arith_diag {
                        break;
                    }

                    let cond_ok = if *until {
                        cond_out.exit_code != 0
                    } else {
                        cond_out.exit_code == 0
                    };
                    if !cond_ok {
                        break;
                    }
                    self.budget.tick_iteration().map_err(EvalError::Budget)?;

                    let body_out = self.eval_script(body, eff_stdin)?;
                    stdout.push_str(&body_out.stdout);
                    stderr.push_str(&body_out.stderr);
                    code = body_out.exit_code;

                    if self.exit_requested.is_some() || self.return_requested.is_some() {
                        break;
                    }
                    self.retire_notified_jobs();
                    if self.break_count > 0 {
                        self.break_count -= 1;
                        break;
                    }
                    if self.continue_count > 0 {
                        self.continue_count -= 1;
                        if self.continue_count > 0 {
                            break;
                        }
                    }
                }
                self.loop_depth -= 1;

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::Case {
                word,
                arms,
                redirects,
            } => {
                let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(mut err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    if !self.in_condition && !self.in_trap {
                        self.fire_err_trap(&mut err_out);
                        if self.errexit {
                            self.exit_requested = Some(err_out.exit_code);
                        }
                    }
                    return Ok(err_out);
                }
                let eff_stdin = if use_local { &mut local_stdin } else { stdin };
                let case_desc = format!("case {word} in ");
                let (dbg_out, skip_case) = self.fire_debug_trap(&case_desc);
                let mut stdout = dbg_out.stdout;
                let mut stderr = dbg_out.stderr;
                let mut code = if skip_case { dbg_out.exit_code } else { 0 };
                if !skip_case {
                    let target = self.expand_word_to_string(word)?;
                    let nocase = self
                        .env
                        .get("\0shopt_nocasematch")
                        .map(|v| v == "1")
                        .unwrap_or(false);
                    let extglob = self
                        .env
                        .get("\0shopt_extglob")
                        .map(|v| v == "1")
                        .unwrap_or(false);
                    let mut force_exec = false;

                    for (pats, body, term) in arms {
                        let mut matched = force_exec;
                        force_exec = false;
                        if !matched {
                            for p in pats {
                                let exp_p = self.expand_word_for_pattern(p)?;
                                if glob_match_full(&exp_p, &target, nocase, extglob) {
                                    matched = true;
                                    break;
                                }
                            }
                        }
                        if matched {
                            if body.lists.is_empty() {
                                code = 0;
                                self.last_exit = 0;
                            } else {
                                let arm_out = self.eval_script(body, eff_stdin)?;
                                stdout.push_str(&arm_out.stdout);
                                stderr.push_str(&arm_out.stderr);
                                code = arm_out.exit_code;
                            }
                            match term {
                                CaseTerminator::Break => break,
                                CaseTerminator::Fallthrough => {
                                    force_exec = true;
                                }
                                CaseTerminator::ContinueTesting => {}
                            }
                        }
                    }
                }

                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                let mut out = BuiltinOutcome {
                    stdout,
                    stderr,
                    exit_code: code,
                };
                self.route_outcome(&mut out);
                self.restore_redirects(saved_fds, saved_in);
                Ok(out)
            }
            CommandNode::ArithCommand {
                expr,
                redirects,
                line,
            } => {
                if *line > 0 {
                    self.current_line = *line;
                }
                let (saved_fds, saved_in, local_stdin, _use_local, dup_fd, redir_err) =
                    self.setup_redirects(redirects, stdin)?;
                if let Some(err_out) = redir_err {
                    self.restore_redirects(saved_fds, saved_in);
                    return Ok(err_out);
                }
                let arith_desc = format!("(({expr}))");
                let (dbg_out, skip_cmd) = self.fire_debug_trap(&arith_desc);
                if skip_cmd {
                    let mut out = dbg_out;
                    if let Some(dfd) = dup_fd {
                        self.in_fds.entry(dfd).or_default().replace(local_stdin);
                    }
                    self.route_outcome(&mut out);
                    self.restore_redirects(saved_fds, saved_in);
                    return Ok(out);
                }
                let exp = match self.expand_arith_text(expr) {
                    Ok(v) => v,
                    Err(e) => {
                        self.restore_redirects(saved_fds, saved_in);
                        return Err(e);
                    }
                };
                let mut out = BuiltinOutcome {
                    stdout: dbg_out.stdout,
                    stderr: dbg_out.stderr,
                    exit_code: 0,
                };
                if let Some(dfd) = dup_fd {
                    self.in_fds.entry(dfd).or_default().replace(local_stdin);
                }
                self.route_outcome(&mut out);
                match eval_arith_formatted(&exp, self.env) {
                    Ok(val) => {
                        self.restore_redirects(saved_fds, saved_in);
                        out.exit_code = if val != 0 { 0 } else { 1 };
                        Ok(out)
                    }
                    Err(e) => {
                        if let Some(nu) = e.strip_prefix("__nounset__") {
                            self.restore_redirects(saved_fds, saved_in);
                            return Err(EvalError::Syntax(nu.to_string()));
                        }
                        self.env.insert("\0arith_diag".to_string(), "1".to_string());
                        let context = if e.ends_with(": readonly variable") {
                            ""
                        } else {
                            "((: "
                        };
                        let mut diag_out = BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("{}{context}{e}\n", self.diag_prefix()),
                            exit_code: 1,
                        };
                        self.route_outcome(&mut diag_out);
                        self.restore_redirects(saved_fds, saved_in);
                        out.stdout.push_str(&diag_out.stdout);
                        out.stderr.push_str(&diag_out.stderr);
                        out.exit_code = 1;
                        Ok(out)
                    }
                }
            }
            CommandNode::FuncDef { name, body } => {
                let is_posix = self
                    .env
                    .get("\0set_posix")
                    .map(|v| v == "1")
                    .unwrap_or(false);
                if is_posix
                    && matches!(
                        name.as_str(),
                        ":" | "."
                            | "break"
                            | "continue"
                            | "eval"
                            | "exec"
                            | "exit"
                            | "export"
                            | "readonly"
                            | "return"
                            | "set"
                            | "shift"
                            | "times"
                            | "trap"
                            | "unset"
                    )
                {
                    let prefix = self.diag_prefix();
                    let mut err_out = BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}`{name}': is a special builtin\n"),
                        exit_code: 2,
                    };
                    self.last_exit = 2;
                    self.exit_requested = Some(2);
                    self.route_outcome(&mut err_out);
                    return Ok(err_out);
                }
                if self
                    .env
                    .get(&format!("\0readonly_fn__{name}"))
                    .is_some_and(|v| v == "1")
                {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{name}: readonly function\n"),
                        exit_code: 1,
                    });
                }
                self.functions.insert(name.clone(), (**body).clone());
                if let Some(ref src) = self.script_name {
                    self.env.insert(format!("\0func_src__{name}"), src.clone());
                } else {
                    self.env.remove(&format!("\0func_src__{name}"));
                }
                Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                })
            }
        }
    }

    fn with_expansion_input<T>(
        &mut self,
        input: &mut String,
        expand: impl FnOnce(&mut Self) -> T,
    ) -> T {
        if input.is_empty() || self.in_fds.contains_key(&0) {
            return expand(self);
        }
        self.in_fds.insert(0, Rc::new(std::mem::take(input).into()));
        let result = expand(self);
        *input = self.in_fds.remove(&0).unwrap_or_default().take();
        result
    }

    // An invalid index fails this command. Errors expanding its words can stop the shell.
    fn assign_shell_word(
        &mut self,
        lhs: &str,
        word: &str,
        append: bool,
    ) -> Result<Option<String>, EvalError> {
        if word.starts_with('(') && word.ends_with(')') {
            return self.assign_value(lhs, &format!("\x00__ARRAY_LITERAL__{word}"), append);
        }
        if let Some((base, sub)) = lhs.split_once('[')
            && let Some(sub) = sub.strip_suffix(']')
        {
            return self.assign_element(base, sub, append, |s| {
                s.expand_assignment_rhs(word).map(Cow::Owned)
            });
        }
        let value = self.expand_assignment_rhs(word)?;
        self.assign_value(lhs, &value, append)
    }

    fn associative_write_key(&mut self, word: &str) -> Result<String, EvalError> {
        let key = self.expand_word_to_string(word)?;
        if key.is_empty() {
            return Err(EvalError::Syntax(
                "associative array: bad array subscript".into(),
            ));
        }
        Ok(key)
    }

    fn indexed_write_subscript(
        &mut self,
        base: &str,
        raw: &str,
    ) -> Result<Result<i64, String>, EvalError> {
        if raw.is_empty() {
            return Ok(Err("indexed array: bad array subscript".into()));
        }
        let expanded = self.expand_word_to_string(raw)?;
        let word = expanded.trim_matches('"').trim_matches('\'');
        match eval_arith_formatted(word, self.env)
            .and_then(|i| indexed_array_index(base, i, self.env))
        {
            Err(msg) if msg.starts_with("__nounset__") => Err(EvalError::Syntax(msg)),
            result => Ok(result),
        }
    }

    fn assign_element<'v>(
        &mut self,
        base: &str,
        raw_sub: &str,
        append: bool,
        value: impl FnOnce(&mut Self) -> Result<Cow<'v, str>, EvalError>,
    ) -> Result<Option<String>, EvalError> {
        let resolved_base = resolve_nameref_base(base, self.env).to_string();
        if self
            .env
            .get(&format!("\0attr__{resolved_base}"))
            .is_some_and(|a| a.contains('r'))
        {
            return Err(EvalError::Syntax(format!(
                "{resolved_base}: readonly variable"
            )));
        }
        let is_assoc = self
            .env
            .get(&format!("\0assoc__{resolved_base}"))
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get(&format!("\0attr__{resolved_base}"))
                .is_some_and(|a| a.contains('A'));
        let (final_sub, raw_val) = if is_assoc {
            let value = value(self)?;
            (self.associative_write_key(raw_sub)?, value)
        } else {
            let index = match self.indexed_write_subscript(&resolved_base, raw_sub)? {
                Ok(i) => i,
                Err(msg) => return Ok(Some(msg)),
            };
            (index.to_string(), value(self)?)
        };
        if !is_assoc {
            let prefix = format!("{resolved_base}[");
            let has_arr_elems = self.env.keys().any(|k| k.starts_with(&prefix));
            if !has_arr_elems && let Some(scalar_v) = self.env.get(&resolved_base).cloned() {
                self.env.insert(format!("{resolved_base}[0]"), scalar_v);
                sync_array_metadata(&resolved_base, self.env);
            }
        }

        let key = format!("{resolved_base}[{final_sub}]");
        let attr = self
            .env
            .get(&format!("\0attr__{resolved_base}"))
            .cloned()
            .unwrap_or_default();
        let val = if attr.contains('i') {
            let previous = append.then(|| self.env.get(&key).cloned().unwrap_or_default());
            eval_integer_assignment(&raw_val, previous.as_deref(), self.env)
                .map_err(EvalError::Syntax)?.to_string()
        } else {
            let mut s = if append {
                let cur = self.env.get(&key).cloned().unwrap_or_default();
                format!("{cur}{raw_val}")
            } else {
                raw_val.into_owned()
            };
            if attr.contains('l') || attr.contains('u') {
                s = bash_case_mode(!attr.contains('l'), &s, None, true, is_c_locale(self.env), false);
            }
            s
        };
        if is_assoc {
            let keys_k = format!("\0keys__{resolved_base}");
            let mut order: Vec<String> = self
                .env
                .get(&keys_k)
                .filter(|s| !s.is_empty())
                .map(|s| s.split('\x1f').map(|p| p.to_string()).collect())
                .unwrap_or_default();
            if !order.contains(&final_sub) {
                order.push(final_sub.clone());
                self.env.insert(keys_k, order.join("\x1f"));
            }
        }
        self.env.insert(key, val);
        sync_array_metadata(&resolved_base, self.env);
        Ok(None)
    }

    pub fn assign_variable(
        &mut self,
        lhs: &str,
        raw_val: &str,
        append: bool,
    ) -> Result<(), EvalError> {
        match self.assign_value(lhs, raw_val, append)? {
            Some(msg) => Err(EvalError::Syntax(msg)),
            None => Ok(()),
        }
    }

    fn assign_value(
        &mut self,
        lhs: &str,
        raw_val: &str,
        append: bool,
    ) -> Result<Option<String>, EvalError> {
        let resolved = resolve_nameref_base(lhs, self.env).to_string();
        if let Some((base, sub_rest)) = resolved.split_once('[')
            && let Some(raw_sub) = sub_rest.strip_suffix(']')
        {
            if raw_val.starts_with("\0__ARRAY_LITERAL__") {
                return Err(EvalError::Syntax(format!("`{resolved}': not a valid identifier")));
            }
            return self.assign_element(base, raw_sub, append, |_| Ok(Cow::Borrowed(raw_val)));
        }

        if self
            .env
            .get(&format!("\0attr__{resolved}"))
            .is_some_and(|a| a.contains('r'))
        {
            return Err(EvalError::Syntax(format!("{resolved}: readonly variable")));
        }

        if let Some(arr_lit) = raw_val.strip_prefix("\x00__ARRAY_LITERAL__")
            && arr_lit.starts_with('(')
            && arr_lit.ends_with(')')
        {
            let is_assoc = self
                .env
                .get(&format!("\0assoc__{resolved}"))
                .map(|v| v == "1")
                .unwrap_or(false)
                || self
                    .env
                    .get(&format!("\0attr__{resolved}"))
                    .is_some_and(|a| a.contains('A'));
            let inner = &arr_lit[1..arr_lit.len() - 1];
            let entries = scan_array_literal_entries(inner)?;
            if is_assoc && entries.iter().any(|(_, _, selector)| selector.is_none()) {
                return Ok(Some(
                    "indexed array: associative compound entry requires a subscript".into(),
                ));
            }
            let append_cursor = |env: &BTreeMap<String, String>| -> i64 {
                if !append || is_assoc {
                    return 0;
                }
                let prefix = format!("{resolved}[");
                env.keys()
                    .filter_map(|k| {
                        k.strip_prefix(&prefix)?
                            .strip_suffix(']')?
                            .parse::<i32>()
                            .ok()
                    })
                    .max()
                    .map_or_else(
                        || i64::from(env.contains_key(&resolved)),
                        |n| i64::from(n) + 1,
                    )
            };
            let max_index = i64::from(i32::MAX);
            if !is_assoc {
                let mut cursor = Some(append_cursor(self.env));
                for (i, &(start, end, selector)) in entries.iter().enumerate() {
                    if let Some(close) = selector {
                        cursor = literal_compound_index(&inner[start + 1..close]).map(|n| n + 1);
                    } else if let Some(n) = cursor {
                        if n + (entries.len() - i) as i64 <= max_index {
                            // No run of single fields left here could reach the limit.
                            cursor = None;
                            continue;
                        }
                        let (required, single) = compound_field_count(&inner[start..end]);
                        if required && n > max_index {
                            return Ok(Some(INDEX_OUT_OF_RANGE.into()));
                        }
                        cursor = single.then_some(n + 1);
                    }
                }
            }
            let mut items = self.expand_array_literal_items(inner, is_assoc, entries)?;
            let mut next_idx = append_cursor(self.env);
            let integer = self
                .env
                .get(&format!("\0attr__{resolved}"))
                .is_some_and(|a| a.contains('i'));
            // Literal indices publish together. A computed index or integer attribute
            // instead observes the writes already made in this assignment.
            if !is_assoc
                && !integer
                && items.iter().all(|(sub, _, _)| {
                    sub.as_deref()
                        .is_none_or(|s| literal_compound_index(s).is_some())
                })
            {
                let mut cursor = next_idx;
                for (sub, _, _) in &items {
                    if let Some(n) = sub.as_deref().and_then(literal_compound_index) {
                        cursor = n + 1;
                    } else {
                        if cursor > max_index {
                            return Ok(Some(INDEX_OUT_OF_RANGE.into()));
                        }
                        cursor += 1;
                    }
                }
            }
            // Ordinary associative keys see the old binding. Integer attributes
            // and indexed subscripts instead see each preceding element write.
            let keys_before_writes = is_assoc && !integer;
            if keys_before_writes {
                for (key, _, _) in &mut items {
                    if let Some(key) = key {
                        *key = self.associative_write_key(key)?;
                    }
                }
            }
            if !append {
                let prefix = format!("{resolved}[");
                let old_keys: Vec<String> = self
                    .env
                    .keys()
                    .filter(|k| k.starts_with(&prefix))
                    .cloned()
                    .collect();
                for k in old_keys {
                    self.env.remove(&k);
                }
                self.env.remove(&format!("\0keys__{resolved}"));
                self.env.remove(&resolved);
            } else if !is_assoc {
                let prefix = format!("{resolved}[");
                let has_arr_elems = self.env.keys().any(|k| k.starts_with(&prefix));
                if !has_arr_elems && let Some(scalar_v) = self.env.get(&resolved).cloned() {
                    self.env.insert(format!("{resolved}[0]"), scalar_v);
                    sync_array_metadata(&resolved, self.env);
                }
            }
            for (explicit_sub, item_val, item_append) in items {
                if let Some(sub_k) = explicit_sub {
                    let final_k = if keys_before_writes {
                        sub_k
                    } else if is_assoc {
                        self.associative_write_key(&sub_k)?
                    } else {
                        let idx = match self.indexed_write_subscript(&resolved, &sub_k)? {
                            Ok(i) => i,
                            Err(msg) => {
                                sync_array_metadata(&resolved, self.env);
                                return Ok(Some(msg));
                            }
                        };
                        next_idx = idx + 1;
                        idx.to_string()
                    };
                    let elem_key = format!("{resolved}[{final_k}]");
                    let attr = self
                        .env
                        .get(&format!("\0attr__{resolved}"))
                        .cloned()
                        .unwrap_or_default();
                    let final_item_val = if item_append {
                        if attr.contains('i') {
                            let prev_str = self.env.get(&elem_key).cloned().unwrap_or_default();
                            eval_integer_assignment(&item_val, Some(&prev_str), self.env)
                                .map_err(EvalError::Syntax)?.to_string()
                        } else {
                            let cur = self.env.get(&elem_key).cloned().unwrap_or_default();
                            apply_var_attributes(&resolved, &format!("{cur}{item_val}"), self.env)
                                .map_err(EvalError::Syntax)?
                        }
                    } else {
                        apply_var_attributes(&resolved, &item_val, self.env)
                            .map_err(EvalError::Syntax)?
                    };
                    if is_assoc {
                        let keys_k = format!("\0keys__{resolved}");
                        let mut order: Vec<String> = self
                            .env
                            .get(&keys_k)
                            .filter(|s| !s.is_empty())
                            .map(|s| s.split('\x1f').map(|p| p.to_string()).collect())
                            .unwrap_or_default();
                        if !order.contains(&final_k) {
                            order.push(final_k.clone());
                            self.env.insert(keys_k, order.join("\x1f"));
                        }
                    }
                    self.env.insert(elem_key, final_item_val);
                    sync_array_metadata(&resolved, self.env);
                } else {
                    if next_idx > max_index {
                        return Ok(Some(INDEX_OUT_OF_RANGE.into()));
                    }
                    let final_item_val = apply_var_attributes(&resolved, &item_val, self.env)
                        .map_err(EvalError::Syntax)?;
                    self.env
                        .insert(format!("{resolved}[{next_idx}]"), final_item_val);
                    next_idx += 1;
                    sync_array_metadata(&resolved, self.env);
                }
            }
            sync_array_metadata(&resolved, self.env);
            if let Some(first) = self.env.get(&format!("{resolved}[0]")).cloned() {
                self.env.insert(resolved, first);
            }
            return Ok(None);
        }

        let arr_prefix = format!("{resolved}[");
        let attr = self
            .env
            .get(&format!("\0attr__{resolved}"))
            .cloned()
            .unwrap_or_default();
        let is_existing_array = attr.contains(['a', 'A'])
            || self.env.contains_key(&format!("\0keys__{resolved}"))
            || self.env.contains_key(&format!("\0assoc__{resolved}"))
            || self.env.keys().any(|k| k.starts_with(&arr_prefix));
        let final_val = if attr.contains('i') {
            let previous = append.then(|| {
                if is_existing_array {
                    self.env
                        .get(&format!("{resolved}[0]"))
                        .or_else(|| self.env.get(&resolved))
                } else {
                    self.env.get(&resolved)
                }
                .cloned()
                .unwrap_or_default()
            });
            eval_integer_assignment(raw_val, previous.as_deref(), self.env)
                .map_err(EvalError::Syntax)?.to_string()
        } else {
            let mut s = if append {
                let cur = if is_existing_array {
                    self.env
                        .get(&format!("{resolved}[0]"))
                        .or_else(|| self.env.get(&resolved))
                        .cloned()
                        .unwrap_or_default()
                } else {
                    self.env.get(&resolved).cloned().unwrap_or_default()
                };
                format!("{cur}{raw_val}")
            } else {
                raw_val.to_string()
            };
            if attr.contains('l') || attr.contains('u') {
                s = bash_case_mode(!attr.contains('l'), &s, None, true, is_c_locale(self.env), false);
            }
            s
        };

        let allexport = self
            .env
            .get("\0set_allexport")
            .map(|v| v == "1")
            .unwrap_or(false);
        let already_existed = self.env.contains_key(&resolved);
        let was_unexported = self.env.contains_key(&format!("\0unexported__{resolved}"));
        if allexport || self.in_prefix_assignment || attr.contains('x') {
            self.env.remove(&format!("\0unexported__{resolved}"));
            if allexport && !attr.contains('x') {
                let mut new_attr = attr.clone();
                new_attr.push('x');
                self.env.insert(format!("\0attr__{resolved}"), new_attr);
            }
        } else if !already_existed || was_unexported {
            self.env
                .insert(format!("\0unexported__{resolved}"), "1".to_string());
        }
        if write_dynamic_variable(&resolved, &final_val, self.env) {
            return Ok(None);
        }
        if is_existing_array {
            self.env.insert(format!("{resolved}[0]"), final_val.clone());
            sync_array_metadata(&resolved, self.env);
        }
        let is_optind = resolved == "OPTIND";
        if resolved == "OPTERR" {
            self.env.remove("\0opterr_unset__");
        }
        if resolved == "PWD" {
            self.env.remove("\0pwd_unset__");
        }
        if resolved == "PATH" {
            self.env.remove("\0path_unset__");
        }
        self.env.insert(resolved, final_val);
        if is_optind {
            sync_getopts_env(self.env);
        }
        Ok(None)
    }

    fn expand_array_literal_items(
        &mut self,
        inner: &str,
        is_assoc: bool,
        entries: Vec<(usize, usize, Option<usize>)>,
    ) -> Result<Vec<(Option<String>, String, bool)>, EvalError> {
        let mut out = Vec::new();
        for (start, end, selector) in entries {
            let tok = &inner[start..end];
            if let Some(close) = selector {
                let sub_k = &inner[start + 1..close];
                let rest = &inner[close + 1..end];
                let sub_append = rest.starts_with('+');
                let sub_v = &rest[if sub_append { 2 } else { 1 }..];
                if !is_assoc && self.is_braceexpand_enabled() {
                    let (brace_words, changed) = expand_braces_with_limits(
                        tok,
                        self.budget.limits.max_expansion_fields,
                        self.budget.limits.max_expansion_bytes,
                    )?;
                    if changed {
                        for bw in brace_words {
                            let tilded = self.expand_tilde_in_word(&bw, false);
                            let fields = self.expand_word_internal(&tilded, true, false)?;
                            for f in fields {
                                out.push((None, f, false));
                            }
                            if out.len() > self.budget.limits.max_expansion_fields {
                                return Err(EvalError::Budget(format!(
                                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                    self.budget.limits.max_expansion_fields
                                )));
                            }
                        }
                        continue;
                    }
                }
                let value = self.expand_assignment_rhs(sub_v)?;
                out.push((Some(sub_k.to_string()), value, sub_append));
            } else {
                let fields = self.expand_word_to_fields(tok)?;
                for f in fields {
                    out.push((None, f, false));
                }
                if out.len() > self.budget.limits.max_expansion_fields {
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                        self.budget.limits.max_expansion_fields
                    )));
                }
            }
        }
        Ok(out)
    }
    fn direct_builtin_words<'s>(&self, simple: &'s SimpleCommand) -> Option<&'s [String]> {
        if self.middleware.is_some()
            || !simple.assignments.is_empty()
            || self.budget.limits.max_expansion_bytes < 65536
            || self.budget.limits.max_commands < 1000
            || self
                .env
                .get("\0attr__PIPESTATUS")
                .is_some_and(|a| a.contains('r'))
        {
            return None;
        }
        let mut words = simple.words.as_slice();
        if let [prefix, rest @ ..] = words
            && matches!(prefix.as_str(), "builtin" | "command")
        {
            if self.functions.contains_key(prefix) || self.is_builtin_disabled(prefix) {
                return None;
            }
            words = if rest.first().is_some_and(|s| s == "--") {
                &rest[1..]
            } else {
                rest
            };
        }
        if self.functions.contains_key(words.first()?) || self.is_builtin_disabled(words.first()?) {
            return None;
        }
        Some(words)
    }

    fn try_mapfile_here_string(&mut self, simple: &SimpleCommand) -> Result<bool, EvalError> {
        let [redirect] = simple.redirects.as_slice() else {
            return Ok(false);
        };
        if redirect.variable.is_some() || !matches!(redirect.kind, RedirectKind::HereString(0))
            || self.env.get("\0set_allexport").is_some_and(|v| v == "1")
        {
            return Ok(false);
        }
        let Some(words) = self.direct_builtin_words(simple) else {
            return Ok(false);
        };
        if !matches!(words.len(), 2 | 3)
            || words[1] != "-t"
            || !matches!(words[0].as_str(), "mapfile" | "readarray")
        {
            return Ok(false);
        }
        // Production uses the plain array name or MAPFILE, even for a quoted target.
        let name = words
            .get(2)
            .filter(|s| !s.contains(['\'', '"', '\\', '$', '`', '<', '>']))
            .map(String::as_str)
            .unwrap_or("MAPFILE");
        if !is_valid_shell_ident(name)
            || self.local_scopes.iter().any(|f| f.contains_key(name))
            || self
                .env
                .get(&format!("\0attr__{name}"))
                .is_some_and(|a| !a.is_empty() && a != "a")
            || self.env.contains_key(&format!("\0assoc__{name}"))
            || self.env.contains_key(&format!("\0nameref__{name}"))
            || (self.env.contains_key(name) && super::is_exported_scalar(self.env, name))
            || matches!(
                name,
                "PATH"
                    | "PWD"
                    | "OLDPWD"
                    | "HOME"
                    | "CDPATH"
                    | "IFS"
                    | "OPTIND"
                    | "OPTERR"
                    | "OPTARG"
                    | "REPLY"
                    | "LANG"
                    | "LC_ALL"
                    | "LC_CTYPE"
                    | "RANDOM"
                    | "SECONDS"
                    | "LINENO"
            )
        {
            return Ok(false);
        }
        // Only try words whose expansion can be repeated without effects if the
        // direct operation declines the input. Substitutions use descriptor setup.
        let word = redirect.target.as_str();
        let unquoted = word
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .unwrap_or(word);
        let variable = unquoted
            .strip_prefix('$')
            .map(|v| {
                v.strip_prefix('{')
                    .and_then(|s| s.strip_suffix('}'))
                    .unwrap_or(v)
            })
            .filter(|v| is_valid_shell_ident(v));
        if word.contains(['`', '<', '>'])
            || (word.contains('$')
                && !word
                    .strip_prefix("$'")
                    .and_then(|v| v.strip_suffix('\''))
                    .is_some_and(|v| !v.contains('\''))
                && !variable.is_some_and(|v| !matches!(v, "RANDOM" | "SRANDOM" | "SECONDS")))
        {
            return Ok(false);
        }
        let value = self.expand_word_to_string(word)?;
        let units = value.encode_utf16().count() + 1;
        let fields = value.split('\n').count();
        if units > self.budget.limits.max_input_bytes
            || units >= self.budget.limits.max_expansion_bytes
            || value.contains('\0')
            || stream_byte_len(&value) != value.len()
            || fields > self.budget.limits.max_expansion_fields.min(4096)
        {
            return Ok(false);
        }
        let prefix = format!("{name}[");
        self.env.retain(|k, _| !k.starts_with(&prefix));
        for (i, line) in value.split('\n').enumerate() {
            self.env.insert(format!("{name}[{i}]"), line.to_string());
        }
        self.env
            .insert(format!("\0declared__{name}"), "1".to_string());
        sync_array_metadata(name, self.env);
        self.env.remove("_");
        self.env.insert(
            "\0last_arg".into(),
            if words.len() == 2 { "-t" } else { name }.to_string(),
        );
        Ok(true)
    }

    fn eval_simple_command(
        &mut self,
        simple: &SimpleCommand,
        stdin: &mut String,
        standalone: Option<bool>,
    ) -> Result<BuiltinOutcome, EvalError> {
        if let Some(unread) = self.fd_table.get(&0).and_then(FdTarget::cursor) {
            stdin.clone_from(&unread.borrow());
        }
        if simple.line > 0 {
            let effective_line = simple.line + self.callback_line_offset;
            self.current_line = effective_line;
            self.env
                .insert("\0lineno".to_string(), effective_line.to_string());
        }
        let mut cmd_parts = Vec::new();
        for (k, v, app) in &simple.assignments {
            if *app {
                cmd_parts.push(format!("{k}+={v}"));
            } else {
                cmd_parts.push(format!("{k}={v}"));
            }
        }
        cmd_parts.extend(simple.words.iter().cloned());
        let (mut debug_out, skip_cmd) = self.fire_debug_trap(&cmd_parts.join(" "));
        if skip_cmd {
            return Ok(debug_out);
        }

        if standalone == Some(false) && self.try_mapfile_here_string(simple)? {
            return Ok(debug_out);
        }

        let is_double_bracket = simple.words.first().map(|s| s.as_str()) == Some("[[");
        let synced_fd0 = if !stdin.is_empty() && !self.in_fds.contains_key(&0) {
            self.in_fds.insert(0, Rc::new(std::mem::take(stdin).into()));
            true
        } else {
            false
        };
        let mut print_index = if standalone.is_some()
            && matches!(
                simple.redirects.as_slice(),
                [Redirect {
                    kind: RedirectKind::HereString(_),
                    variable: None,
                    ..
                }]
            )
            && matches!(self.fd_table.get(&1), None | Some(FdTarget::Stdout))
        {
            self.direct_builtin_words(simple)
                .filter(|words| words.len() >= 2 && matches!(words[0].as_str(), "echo" | "printf"))
                .map(|words| simple.words.len() - words.len())
        } else {
            None
        };
        let mut expanded_words = Vec::new();
        if is_double_bracket {
            let (saved_fds, saved_in, local_stdin, _use_local, dup_fd, redir_err) =
                match self.setup_redirects(&simple.redirects, stdin) {
                    Ok(r) => r,
                    Err(e) => {
                        if synced_fd0 {
                            *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                        }
                        return Err(e);
                    }
                };
            if let Some(err_out) = redir_err {
                if synced_fd0 {
                    *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                }
                self.restore_redirects(saved_fds, saved_in);
                return Ok(err_out);
            }
            let cmd_fd1 = self
                .fd_table
                .insert(1, FdTarget::Stdout)
                .unwrap_or(FdTarget::Stdout);
            let cmd_fd2 = self
                .fd_table
                .insert(2, FdTarget::Stderr)
                .unwrap_or(FdTarget::Stderr);
            let db_res = self.eval_double_bracket_words(&simple.words);
            self.fd_table.insert(1, cmd_fd1);
            self.fd_table.insert(2, cmd_fd2);
            if synced_fd0 {
                *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
            }
            let mut out = match db_res {
                Ok((exit_code, db_stderr)) => {
                    let (mut sub_out, mut sub_err) = self.take_pending_output()?;
                    sub_err.push_str(&db_stderr);
                    if !debug_out.stdout.is_empty() {
                        sub_out = format!("{}{sub_out}", debug_out.stdout);
                    }
                    if !debug_out.stderr.is_empty() {
                        sub_err = format!("{}{sub_err}", debug_out.stderr);
                    }
                    BuiltinOutcome {
                        stdout: sub_out,
                        stderr: sub_err,
                        exit_code,
                    }
                }
                Err(EvalError::Syntax(msg))
                    if msg.starts_with("__param_ro__") || msg.starts_with("__param_err__") => {
                    let out = self.take_pending_output().map(|(stdout, stderr)| {
                        debug_out.stdout.push_str(&stdout);
                        debug_out.stderr.push_str(&stderr);
                        debug_out.exit_code = self.fatal_expansion_error(&msg, &mut debug_out.stderr);
                        self.route_outcome(&mut debug_out);
                        debug_out
                    });
                    self.restore_redirects(saved_fds, saved_in);
                    return out;
                }
                Err(e) => {
                    self.restore_redirects(saved_fds, saved_in);
                    return Err(e);
                }
            };
            if let Some(dfd) = dup_fd {
                self.in_fds.entry(dfd).or_default().replace(local_stdin);
            }
            self.route_outcome(&mut out);
            self.restore_redirects(saved_fds, saved_in);
            return Ok(out);
        } else {
            let decl_idx = {
                let mut i = 0usize;
                while i < simple.words.len() {
                    let sw = simple.words[i].as_str();
                    if sw == "command" || sw == "builtin" {
                        i += 1;
                        if simple.words.get(i).map(|s| s.as_str()) == Some("--") {
                            i += 1;
                        }
                        continue;
                    }
                    break;
                }
                simple.words.get(i).and_then(|sw| {
                    if matches!(
                        sw.as_str(),
                        "declare" | "typeset" | "local" | "export" | "readonly"
                    ) {
                        Some(i)
                    } else {
                        None
                    }
                })
            };
            for (idx, w) in simple.words.iter().enumerate() {
                if decl_idx.is_some_and(|di| idx > di)
                    && let Some((lhs, rhs, append)) = parse_assignment_lhs_rhs(w)
                    && rhs.starts_with('(')
                    && rhs.ends_with(')')
                {
                    expanded_words.push(format!(
                        "{lhs}{}\x00__ARRAY_LITERAL__{rhs}",
                        if append { "+=" } else { "=" }
                    ));
                } else if decl_idx.is_some_and(|di| idx > di)
                    && (w.contains("=(") || parse_assignment_lhs_rhs(w).is_some())
                {
                    let brace_words = if self.is_braceexpand_enabled() {
                        match expand_braces_with_limits(
                            w,
                            self.budget.limits.max_expansion_fields,
                            self.budget.limits.max_expansion_bytes,
                        ) {
                            Ok((bw, _)) => bw,
                            Err(e) => {
                                if synced_fd0 {
                                    *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                                }
                                return Err(e);
                            }
                        }
                    } else {
                        vec![w.clone()]
                    };
                    for bw in brace_words {
                        if let Some((lhs, rhs, append)) = parse_assignment_lhs_rhs(&bw) {
                            if rhs.starts_with('(') && rhs.ends_with(')') {
                                expanded_words.push(format!(
                                    "{lhs}{}\x00__ARRAY_LITERAL__{rhs}",
                                    if append { "+=" } else { "=" }
                                ));
                            } else {
                                let exp_rhs = match self.expand_assignment_rhs(rhs) {
                                    Ok(v) => v,
                                    Err(e) => {
                                        if synced_fd0 {
                                            *stdin =
                                                self.in_fds.remove(&0).unwrap_or_default().take();
                                        }
                                        return Err(e);
                                    }
                                };
                                expanded_words.push(format!(
                                    "{lhs}{}{exp_rhs}",
                                    if append { "+=" } else { "=" }
                                ));
                            }
                        } else {
                            let exp_w = match self.expand_word_to_string(&bw) {
                                Ok(v) => v,
                                Err(e) => {
                                    if synced_fd0 {
                                        *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                                    }
                                    return Err(e);
                                }
                            };
                            expanded_words.push(exp_w);
                        }
                        if expanded_words.len() > self.budget.limits.max_expansion_fields {
                            if synced_fd0 {
                                *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                            }
                            return Err(EvalError::Budget(format!(
                                "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                self.budget.limits.max_expansion_fields
                            )));
                        }
                    }
                } else {
                    match self.expand_word_to_fields(w) {
                        Ok(fields) => {
                            if let Some(index) = print_index
                                && idx > index
                            {
                                let members = (simple.words[index] == "echo" || idx > index + 1)
                                    && w.strip_prefix("\"${")
                                        .and_then(|w| w.strip_suffix("[@]}\""))
                                        .is_some_and(is_valid_shell_ident);
                                let direct = if members {
                                    fields
                                        .iter()
                                        .all(|s| !s.contains('\0') && stream_byte_len(s) == s.len())
                                } else {
                                    fields.len() == 1
                                        && direct_print_word(
                                            w,
                                            &fields[0],
                                            self.env.get("\0set_noglob").is_some_and(|s| s == "1"),
                                        )
                                };
                                if !direct {
                                    print_index = None;
                                }
                            }
                            expanded_words.extend(fields);
                            if expanded_words.len() > self.budget.limits.max_expansion_fields {
                                if synced_fd0 {
                                    *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                                }
                                return Err(EvalError::Budget(format!(
                                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                    self.budget.limits.max_expansion_fields
                                )));
                            }
                        }
                        Err(EvalError::Syntax(msg))
                            if msg.starts_with("bash: no match:")
                                || msg.starts_with("__param_ro__") =>
                        {
                            if synced_fd0 {
                                *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                            }
                            let exit_code = if msg.starts_with("__param_ro__") {
                                self.fatal_expansion_error(&msg, &mut debug_out.stderr)
                            } else {
                                debug_out.stderr.push_str(&format!("{msg}\n"));
                                if self.errexit && !self.in_condition { self.exit_requested = Some(1); }
                                1
                            };
                            let mut out = BuiltinOutcome {
                                stdout: debug_out.stdout,
                                stderr: debug_out.stderr,
                                exit_code,
                            };
                            self.route_outcome(&mut out);
                            return Ok(out);
                        }
                        Err(e) => {
                            if synced_fd0 {
                                *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
                            }
                            return Err(e);
                        }
                    }
                }
            }
        }
        if synced_fd0 {
            *stdin = self.in_fds.remove(&0).unwrap_or_default().take();
        }

        if let Some(index) = print_index {
            let args = &expanded_words[index + 1..];
            let available = self.budget.remaining_output_bytes();
            let output = match expanded_words[index].as_str() {
                "echo"
                    if args.first().is_none_or(|a| !a.starts_with('-'))
                        && self.env.get("\0shopt_xpg_echo").is_none_or(|s| s != "1")
                        && args.iter().map(|s| s.len() + 1).sum::<usize>().max(1) <= available =>
                {
                    Some(args.join(" ") + "\n")
                }
                "printf" => {
                    let formats = if args.first().is_some_and(|s| s == "--") {
                        &args[1..]
                    } else if args.first().is_some_and(|s| s.starts_with('-')) {
                        &[]
                    } else {
                        args
                    };
                    formats
                        .split_first()
                        .and_then(|(fmt, vals)| {
                            super::builtins::format_printf(fmt, vals, self.env, Some(available))
                        })
                        .filter(|out| out.exit_code == 0)
                        .map(|out| out.stdout)
                }
                _ => None,
            };
            if let Some(stdout) = output {
                self.env.remove("_");
                self.env
                    .insert("\0last_arg".into(), expanded_words.last().unwrap().clone());
                let mut out = debug_out;
                out.stdout.push_str(&stdout);
                self.route_outcome(&mut out);
                return Ok(out);
            }
        }

        // Handle permanent FD changes via `exec` with no command words
        if expanded_words.len() == 1 && expanded_words[0] == "exec" {
            let (saved_fds, saved_in, local_stdin, use_local, _dup_fd, redir_err) =
                self.setup_redirects(&simple.redirects, stdin)?;
            if let Some(err_out) = redir_err {
                self.restore_redirects(saved_fds, saved_in);
                return Ok(err_out);
            }
            if saved_fds.0.iter().any(|(fd, _, _)| *fd == 0) {
                self.exec_replaced_stdin = true;
                self.default_input_fds.remove(&0);
            }
            if use_local {
                let mut exec_saved_in = Vec::new();
                self.materialize_stdin_aliases(stdin, &mut exec_saved_in);
                *stdin = local_stdin;
            }
            if self.middleware.is_some() {
                let mut out = self.dispatch_words(&expanded_words, stdin, DispatchMode::Shell)?;
                self.route_outcome(&mut out);
                out.stdout.insert_str(0, &debug_out.stdout);
                out.stderr.insert_str(0, &debug_out.stderr);
                return Ok(out);
            }
            return Ok(BuiltinOutcome {
                stdout: debug_out.stdout,
                stderr: debug_out.stderr,
                exit_code: 0,
            });
        }

        let has_inline_input = simple.redirects.iter().any(|r| {
            matches!(
                r.kind,
                RedirectKind::HereString(_) | RedirectKind::HereDoc { .. }
            )
        });
        let is_external_inline = has_inline_input
            && !expanded_words.is_empty()
            && !self.functions.contains_key(&expanded_words[0])
            && (!Self::is_shell_builtin_name(&expanded_words[0])
                || self.is_builtin_disabled(&expanded_words[0]));
        let mut outer_env = None;
        let cache_name = is_external_inline.then(|| expanded_words[0].clone());
        let path_prefix = simple
            .assignments
            .iter()
            .any(|(name, _, _)| resolve_nameref_base(name, self.env) == "PATH");
        let result = self.run_expanded_simple(
            simple,
            expanded_words,
            stdin,
            debug_out,
            has_inline_input,
            is_external_inline.then_some(&mut outer_env),
        );
        if let Some(mut env) = outer_env {
            if path_prefix {
                clear_command_hashes(&mut env);
            } else if effective_path_env(&env).is_some_and(|path| !path.is_empty())
                && let Some(name) = cache_name
            {
                // Redirect expansion is isolated, but command lookup belongs
                // to the invoking shell, just as it does without a redirect.
                if let Some(path) = self.env.get(&format!("\0hash__{name}")).cloned() {
                    let check_dot = self
                        .env
                        .get(&format!("\0hash_dot__{name}"))
                        .is_some_and(|v| v == "1");
                    hash_order_insert(&mut env, &name, path, check_dot);
                    let hits_key = format!("\0hash_hits__{name}");
                    if let Some(hits) = self.env.get(&hits_key) {
                        env.insert(hits_key, hits.clone());
                    }
                } else {
                    hash_order_remove(&mut env, &name);
                }
            }
            *self.env = env;
        }
        result
    }

    fn run_expanded_simple(
        &mut self,
        simple: &SimpleCommand,
        expanded_words: Vec<String>,
        stdin: &mut String,
        mut debug_out: BuiltinOutcome,
        has_inline_input: bool,
        saved_inline_env: Option<&mut Option<BTreeMap<String, String>>>,
    ) -> Result<BuiltinOutcome, EvalError> {
        let is_external_inline = saved_inline_env.is_some();
        let is_posix = self
            .env
            .get("\0set_posix")
            .map(|v| v == "1")
            .unwrap_or(false);
        let is_special_head = is_posix
            && expanded_words.first().is_some_and(|w| {
                !self.functions.contains_key(w)
                    && matches!(
                        w.as_str(),
                        ":" | "."
                            | "break"
                            | "continue"
                            | "eval"
                            | "exec"
                            | "exit"
                            | "export"
                            | "readonly"
                            | "return"
                            | "set"
                            | "shift"
                            | "times"
                            | "trap"
                            | "unset"
                    )
            });
        let has_readonly_assign = simple.assignments.iter().any(|(k, _, _)| {
            let base_k = k.split('[').next().unwrap_or(k);
            let resolved = resolve_nameref_base(base_k, self.env);
            self.env
                .get(&format!("\0attr__{resolved}"))
                .is_some_and(|a| a.contains('r'))
        });
        if !has_inline_input && expanded_words.is_empty() && has_readonly_assign {
            self.sub_exit = None;
            for (k, v, append) in &simple.assignments {
                match self.with_expansion_input(stdin, |s| s.assign_shell_word(k, v, *append)) {
                    Ok(None) => {}
                    Ok(Some(msg)) => {
                        let mut out = BuiltinOutcome {
                            stdout: debug_out.stdout,
                            stderr: format!("{}{}{msg}\n", debug_out.stderr, self.diag_prefix()),
                            exit_code: 1,
                        };
                        self.route_outcome(&mut out);
                        return Ok(out);
                    }
                    Err(EvalError::Syntax(msg))
                        if !msg.starts_with("__arith_expansion__")
                            && !msg.starts_with("__param_ro__")
                            && !msg.starts_with("__param_err__")
                            && msg.contains("readonly variable") =>
                    {
                        let code = if is_posix && (is_special_head || expanded_words.is_empty()) {
                            127
                        } else {
                            1
                        };
                        let prefix = self.diag_prefix();
                        let mut err_out = BuiltinOutcome {
                            stdout: debug_out.stdout,
                            stderr: format!("{}{prefix}{msg}\n", debug_out.stderr),
                            exit_code: code,
                        };
                        self.last_exit = code;
                        self.exit_requested = Some(code);
                        self.route_outcome(&mut err_out);
                        return Ok(err_out);
                    }
                    Err(other) => return Err(other),
                }
            }
        }

        let mut temp_saved = Vec::new();
        let readonly_exit = is_posix.then_some(if is_special_head { 127 } else { 1 });
        if !expanded_words.is_empty() && !simple.assignments.is_empty() {
            if !self.bind_command_prefix(
                simple,
                stdin,
                &mut temp_saved,
                &mut debug_out,
                readonly_exit,
            )? {
                self.route_outcome(&mut debug_out);
                return Ok(debug_out);
            }
            for binding in temp_saved.iter_mut().rev() {
                binding.exchange(self.env);
            }
        }

        // Prefix arithmetic belongs to the invoking shell; only redirect
        // expansion is isolated for external commands.
        if let Some(saved_env) = saved_inline_env {
            *saved_env = Some(self.env.clone());
        }
        let prev_iso = std::mem::replace(&mut self.isolated_inline_input, is_external_inline);
        let (saved_fds, saved_in, mut local_stdin, use_local, dup_fd, redir_err) =
            match self.setup_redirects(&simple.redirects, stdin) {
                Ok(res) => {
                    self.isolated_inline_input = prev_iso;
                    res
                }
                Err(e) => {
                    self.isolated_inline_input = prev_iso;
                    return Err(e);
                }
            };
        if let Some(err_out) = redir_err {
            self.restore_redirects(saved_fds, saved_in);
            self.last_exit = err_out.exit_code;
            if is_special_head || (self.errexit && !self.in_condition) {
                self.exit_requested = Some(err_out.exit_code);
            }
            return Ok(err_out);
        }
        if expanded_words.is_empty() {
            self.sub_exit = None;
            for (k, v, append) in &simple.assignments {
                let input = if use_local && !has_inline_input {
                    &mut local_stdin
                } else {
                    &mut *stdin
                };
                match self.with_expansion_input(input, |s| s.assign_shell_word(k, v, *append)) {
                    Ok(None) => {}
                    Ok(Some(msg)) => {
                        debug_out
                            .stderr
                            .push_str(&format!("{}{msg}\n", self.diag_prefix()));
                        self.sub_exit = Some(1);
                        break;
                    }
                    Err(EvalError::Syntax(msg)) => {
                        let code = if !msg.starts_with("__arith_expansion__")
                            && !msg.starts_with("__param_ro__")
                            && !msg.starts_with("__param_err__")
                            && msg.contains("readonly variable")
                        {
                            let code = if is_posix { 127 } else { 1 };
                            debug_out
                                .stderr
                                .push_str(&format!("{}{msg}\n", self.diag_prefix()));
                            self.last_exit = code;
                            self.exit_requested = Some(code);
                            code
                        } else {
                            self.fatal_expansion_error(&msg, &mut debug_out.stderr)
                        };
                        debug_out.exit_code = code;
                        self.route_outcome(&mut debug_out);
                        self.restore_redirects(saved_fds, saved_in);
                        return Ok(debug_out);
                    }
                    Err(other) => {
                        self.restore_redirects(saved_fds, saved_in);
                        return Err(other);
                    }
                }
            }
            self.last_exit = self.sub_exit.take().unwrap_or(0);
            if !simple.assignments.iter().any(|(k, _, _)| k == "_") {
                self.env.remove("_");
            }
            self.env.insert("\0last_arg".to_string(), String::new());
            let mut shortcut_out = debug_out.stdout;
            if self.in_cmdsub_file_shortcut && use_local {
                self.refresh_file_input(0, &mut local_stdin)?;
                shortcut_out.push_str(&local_stdin);
                local_stdin.clear();
            }
            if let Some(dfd) = dup_fd {
                self.in_fds.entry(dfd).or_default().replace(local_stdin);
            }
            let mut out = BuiltinOutcome {
                stdout: shortcut_out,
                stderr: debug_out.stderr,
                exit_code: self.last_exit,
            };
            self.route_outcome(&mut out);
            self.restore_redirects(saved_fds, saved_in);
            return Ok(out);
        }

        for binding in &mut temp_saved {
            binding.exchange(self.env);
        }

        if !simple.assignments.iter().any(|(k, _, _)| k == "_") {
            self.env.remove("_");
        }
        if !self.functions.contains_key(&expanded_words[0])
            && !matches!(expanded_words[0].as_str(), "eval" | "." | "source")
        {
            self.env.insert(
                "\0last_arg".to_string(),
                expanded_words.last().cloned().unwrap_or_default(),
            );
        }

        let stashed_outer_stdin = if use_local
            && !self.in_fds.contains_key(&STDIN_STREAM_FD)
            && self.in_fd_aliases.values().any(|&v| v == STDIN_STREAM_FD)
        {
            self.in_fds
                .insert(STDIN_STREAM_FD, Rc::new(std::mem::take(stdin).into()));
            true
        } else {
            false
        };
        let eff_stdin = if use_local {
            &mut local_stdin
        } else {
            &mut *stdin
        };
        self.retained_prefix_vars.clear();
        let input_len = eff_stdin.len();
        let dispatch_res = self.dispatch_words(&expanded_words, eff_stdin, DispatchMode::Shell);
        // A command that consumed no input (notably wait) must not overwrite
        // bytes consumed by a background reader while the command suspended.
        if eff_stdin.len() == input_len {
            self.sync_shared_stdin(self.resolve_in_fd(0), eff_stdin, false);
            if let Some(cursor) = self.fd_table.get(&0).and_then(FdTarget::cursor) {
                eff_stdin.clone_from(&cursor.borrow());
            }
        }
        if stashed_outer_stdin {
            *stdin = self
                .in_fds
                .remove(&STDIN_STREAM_FD)
                .unwrap_or_default()
                .take();
        }
        let mut out = dispatch_res?;
        if !debug_out.stdout.is_empty() || !debug_out.stderr.is_empty() {
            out.stdout = format!("{}{}", debug_out.stdout, out.stdout);
            out.stderr = format!("{}{}", debug_out.stderr, out.stderr);
        }

        if !is_special_head {
            for mut binding in temp_saved.into_iter().rev() {
                if !self.retained_prefix_vars.contains(&binding.name) {
                    binding.exchange(self.env);
                }
            }
        }

        if let Some(unread) = self.fd_table.get(&0).and_then(FdTarget::cursor) {
            unread
                .borrow_mut()
                .clone_from(if use_local { &local_stdin } else { stdin });
        }
        if let Some(dfd) = dup_fd {
            self.in_fds.entry(dfd).or_default().replace(local_stdin);
        }
        self.route_outcome(&mut out);
        self.restore_redirects(saved_fds, saved_in);
        if let Some(unread) = self.fd_table.get(&0).and_then(FdTarget::cursor) {
            stdin.clone_from(&unread.borrow());
        }

        if !self.pending_out_procsubs.is_empty() {
            let pending = std::mem::take(&mut self.pending_out_procsubs);
            for (file, sub_cmd) in pending {
                let read = self.read_shell_bytes(file.ino, file.fh, false);
                let bytes = combine_cleanup(read, file.close_reader()).map_err(EvalError::Syntax)?;
                let mut proc_stdin = bytes_to_stream_string(&bytes);
                let mut sub_cwd = self.cwd.clone();
                let mut sub_env = self.env.clone();
                let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
                sub.input_mode = InputMode::ParsedString;
                sub.fd_table.remove(&0);
                sub.in_fd_aliases.remove(&0);
                sub.default_input_fds.remove(&0);
                if let Ok(ast) = parse_script_with_extglob_and_depth(
                    &sub_cmd,
                    sub.extglob_enabled(),
                    sub.budget.limits.max_syntax_depth,
                )
                    && let Ok(sub_out) = sub.eval_script(&ast, &mut proc_stdin)
                {
                    out.stdout.push_str(&sub_out.stdout);
                    out.stderr.push_str(&sub_out.stderr);
                }
            }
        }
        Ok(out)
    }

    fn bind_command_prefix(
        &mut self,
        simple: &SimpleCommand,
        input: &mut String,
        saved: &mut Vec<PrefixBinding>,
        out: &mut BuiltinOutcome,
        readonly_exit: Option<i32>,
    ) -> Result<bool, EvalError> {
        if simple.assignments.is_empty() {
            return Ok(true);
        }
        let prev = std::mem::replace(&mut self.in_prefix_assignment, true);
        let result = self.with_expansion_input(input, |this| {
            for (k, word, append) in &simple.assignments {
                let base = k.split('[').next().unwrap_or(k);
                let resolved = resolve_nameref_base(base, this.env);
                let name = if resolved.contains('[') { base } else { resolved }.to_string();
                if this.env.get(&format!("\0attr__{name}")).is_some_and(|attr| attr.contains('r')) {
                    this.queue_pending_stderr(&format!("{}{base}: readonly variable\n", this.diag_prefix()), 0);
                    if let Some(code) = readonly_exit {
                        out.exit_code = code;
                        this.last_exit = code;
                        this.exit_requested = Some(code);
                        return Ok(false);
                    }
                    continue;
                }
                let literal = word.starts_with('(') && word.ends_with(')');
                let keys = format!("\0keys__{name}");
                let assoc = format!("\0assoc__{name}");
                let mut value = if literal {
                    format!("\x00__ARRAY_LITERAL__{word}")
                } else {
                    this.expand_assignment_rhs(word)?
                };
                let integer_append = *append && !literal && !k.contains('[')
                    && !this.env.contains_key(&keys) && !this.env.contains_key(&assoc)
                    && !this.env.contains_key(&format!("\0nameref__{name}"))
                    && this.env.get(&format!("\0attr__{name}")).is_some_and(|attr| {
                        attr.contains('i') && !attr.contains(['r', 'a', 'A'])
                    });
                if integer_append {
                    let previous = this.env.get(&name).cloned().unwrap_or_default();
                    value = eval_integer_assignment(&value, Some(&previous), this.env)
                        .map_err(EvalError::Syntax)?.to_string();
                }
                let array = this.env.contains_key(&keys) || this.env.contains_key(&assoc);
                let mut binding = PrefixBinding::save(
                    this.env,
                    name.clone(),
                    literal || array || k.contains('['),
                );
                let nameref = format!("\0nameref__{name}");
                if let Some(target) = this.env.remove(&nameref) {
                    this.env.insert(name.clone(), target.clone());
                    binding.values.insert(nameref, Some(target));
                    let attributes = format!("\0attr__{name}");
                    binding.values.insert(attributes.clone(), this.env.get(&attributes).cloned());
                    if let Some(attributes) = this.env.get_mut(&attributes) {
                        attributes.retain(|flag| flag == 'r');
                    }
                }
                if array && !literal && !k.contains('[') {
                    this.env.remove(&keys);
                    this.env.remove(&assoc);
                    let prefix = format!("{name}[");
                    this.env.retain(|key, _| !key.starts_with(&prefix));
                }
                match this.assign_variable(k, &value, *append && !integer_append) {
                    Ok(()) => saved.push(binding),
                    Err(e) => { binding.exchange(this.env); return Err(e); },
                }
            }
            Ok(true)
        });
        self.in_prefix_assignment = prev;
        if !matches!(result, Ok(true)) {
            for mut binding in saved.drain(..).rev() { binding.exchange(self.env); }
        }
        result
    }

    fn dispatch_host(
        &mut self,
        custom: &RustCommand,
        words: &[String],
        stdin: &mut String,
        argv0: Option<&str>,
        next: Option<DispatchMode>,
    ) -> Result<BuiltinOutcome, EvalError> {
        if next.is_none() {
            self.refresh_file_input(0, stdin)?;
        }
        let mut cwd = self.cwd.clone();
        let mut env = self.env.clone();
        let fs = self.fs.clone();
        let mut ctx = CommandContext {
            command: &words[0],
            forwarded: (0, 0),
            stdin_is_default: self.default_input_fds.contains(&0),
            stream_access: u32::from(self.is_fd_readable(0))
                | u32::from(self.is_fd_writable(1)) << 1
                | u32::from(self.is_fd_writable(2)) << 2
                | u32::from(
                    self.fd_table.get(&1).is_some_and(|target| {
                        matches!(target, FdTarget::SavedStdout { .. } | FdTarget::SavedStderr(_))
                            || next.is_some() && target.is_redirected_output()
                    }),
                ) << 3
                | u32::from(
                    self.fd_table.get(&2).is_some_and(|target| {
                        matches!(target, FdTarget::SavedStdout { .. } | FdTarget::SavedStderr(_))
                            || next.is_some() && target.is_redirected_output()
                    }),
                ) << 4,
            shared_output: self
                .fd_table
                .get(&1)
                .zip(self.fd_table.get(&2))
                .is_some_and(|(a, b)| a.shares_output(b)),
            failure: None,
            unread_stdin: None,
            budget: self.budget,
            argv0,
            args: &words[1..],
            stdin,
            cwd: &mut cwd,
            env: &mut env,
            fs: fs.as_ref(),
            caller: &mut DispatchFrame {
                state: self,
                words,
                next,
            },
        };
        let result = custom(&mut ctx);
        let failure = ctx.failure;
        let forwarded = ctx.forwarded;
        let unread = ctx.unread_stdin;
        let (a, b) = self.forwarded_output.get();
        self.forwarded_output
            .set((a + forwarded.0, b + forwarded.1));
        if let Some(unread) = unread {
            *stdin = unread;
        }
        match result {
            Ok(res) => {
                if next.is_none() {
                    *self.cwd = res.cwd;
                    *self.env = res.env;
                }
                let mut out = BuiltinOutcome {
                    stdout: res.stdout,
                    stderr: res.stderr,
                    exit_code: res.exit_code,
                };
                match failure {
                    Some(CommandFailure::Diagnostic(message)) if self.is_fd_writable(2) => {
                        out.stderr.push_str(&self.diag_prefix());
                        out.stderr.push_str(&message);
                        out.stderr.push('\n');
                    }
                    Some(CommandFailure::Abort(reason)) => {
                        // Redirect bytes accepted before the host stopped, while the budget is still open.
                        self.route_outcome(&mut out);
                        self.budget.record_exceeded(reason);
                        out.stdout.clear();
                        out.stderr.clear();
                    }
                    None | Some(CommandFailure::Diagnostic(_)) => {}
                }
                Ok(out)
            }
            Err(msg) => {
                if next.is_none() {
                    *self.cwd = cwd;
                    *self.env = env;
                }
                Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{msg}\n"),
                    exit_code: 1,
                })
            }
        }
    }

    fn dispatch_words(
        &mut self,
        words: &[String],
        stdin: &mut String,
        mode: DispatchMode,
    ) -> Result<BuiltinOutcome, EvalError> {
        if let Some(handler) = self.middleware
            && !words.is_empty()
        {
            let argv0 = self.env.get("\0argv0").cloned();
            return self.dispatch_host(handler, words, stdin, argv0.as_deref(), Some(mode));
        }
        self.dispatch_terminal(words, stdin, mode, None)
    }

    fn run_shell_builtin(
        &mut self,
        name: &str,
        args: &[String],
        stdin: &mut String,
    ) -> Option<BuiltinOutcome> {
        let mut out = try_run_builtin(name, args, stdin, self.cwd, self.env, self.fs.as_ref(), self.budget)?;
        if (name == "cd" || name == "pwd" && out.exit_code == 2) && !out.stderr.is_empty() {
            out.stderr.insert_str(0, &self.diag_prefix());
        }
        if name == "hash" && !out.stderr.is_empty() {
            let prefix = self.diag_prefix();
            out.stderr = out.stderr.split_inclusive('\n').map(|line| {
                if line.starts_with("hash:") && !line.starts_with("hash: usage:") {
                    format!("{prefix}{line}")
                } else {
                    line.to_string()
                }
            }).collect();
        }
        Some(out)
    }

    fn dispatch_terminal(
        &mut self,
        words: &[String],
        stdin: &mut String,
        mode: DispatchMode,
        host_terminal: Option<(&str, &mut bool)>,
    ) -> Result<BuiltinOutcome, EvalError> {
        self.launch_failed = false;
        let bypass_functions = mode != DispatchMode::Shell;
        let Some(cmd) = words.first() else {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            });
        };
        let args = &words[1..];
        if mode == DispatchMode::Builtin
            && !(matches!(cmd.as_str(), "echo" | "printf" | "test" | "[")
                && self.custom_commands.contains_key(cmd))
            && let Some(out) = self.run_shell_builtin(cmd, args, stdin)
        {
            return Ok(out);
        }

        if !bypass_functions && let Some(func_body) = self.functions.get(cmd).cloned() {
            self.budget.enter_recursion().map_err(EvalError::Budget)?;
            let prev_loop_depth = std::mem::replace(&mut self.loop_depth, 0);
            let prev_args = std::mem::replace(&mut self.pos_args, args.to_vec());
            let prev_pos_ver = self.pos_args_version;
            let caller_frame = self.capture_caller_frame(cmd);
            self.caller_frames.insert(0, caller_frame);
            self.func_stack.insert(0, cmd.to_string());
            self.sync_funcname();
            self.local_scopes.push(BTreeMap::new());
            let func_src = self.env.get(&format!("\0func_src__{cmd}")).cloned();
            let prev_script_name = std::mem::replace(&mut self.script_name, func_src);
            let prev_func_line = self.current_line;
            let prev_cb_offset = std::mem::replace(&mut self.callback_line_offset, 0);
            let mut snap = BTreeMap::new();
            if let Some(&v) = self.trap_versions.get("ERR") {
                snap.insert("ERR".to_string(), v);
            }
            if let Some(&v) = self.trap_versions.get("DEBUG") {
                snap.insert("DEBUG".to_string(), v);
            }
            if let Some(&v) = self.trap_versions.get("RETURN") {
                snap.insert("RETURN".to_string(), v);
            }
            self.func_trap_snapshots.push(snap);
            let cur_cmd = self
                .env
                .get("BASH_COMMAND")
                .cloned()
                .unwrap_or_else(|| cmd.to_string());
            let (fn_dbg_out, skip_fn) = self.fire_debug_trap(&cur_cmd);
            let res = if skip_fn {
                let _ = self.return_requested.take();
                Ok(fn_dbg_out)
            } else {
                let mut r = match &func_body {
                    CommandNode::Group { body, redirects } if redirects.is_empty() => {
                        self.eval_script(body, stdin)
                    }
                    cmd => self.eval_pipeline_stage(cmd, stdin, None),
                };
                if let Ok(ref mut o) = r {
                    if !fn_dbg_out.stdout.is_empty() || !fn_dbg_out.stderr.is_empty() {
                        o.stdout = format!("{}{}", fn_dbg_out.stdout, o.stdout);
                        o.stderr = format!("{}{}", fn_dbg_out.stderr, o.stderr);
                    }
                    self.last_exit = o.exit_code;
                    if self.exit_requested.is_none() {
                        self.fire_return_trap(o);
                        if let Some(ret_code) = self.return_requested.take() {
                            o.exit_code = ret_code;
                        }
                        self.last_exit = o.exit_code;
                    } else if self.explicit_exit {
                        self.run_exit_trap_if_needed(o);
                    }
                }
                r
            };
            let _ = self.func_trap_snapshots.pop();
            let local_frame = self.local_scopes.pop().unwrap_or_default();
            for (k, orig) in &local_frame {
                if k.starts_with('\0') || k.contains('[') {
                    continue;
                }
                if k == "PATH" { clear_command_hashes(self.env); }
                let prefix = format!("{k}[");
                let arr_keys: Vec<String> = self
                    .env
                    .keys()
                    .filter(|ek| ek.starts_with(&prefix))
                    .cloned()
                    .collect();
                for ak in arr_keys {
                    self.env.remove(&ak);
                }
                self.env.remove(&format!("\0attr__{k}"));
                self.env.remove(&format!("\0assoc__{k}"));
                self.env.remove(&format!("\0nameref__{k}"));
                self.env.remove(&format!("\0declared__{k}"));
                self.env.remove(&format!("\0keys__{k}"));
                match orig {
                    Some(v) => {
                        if matches!(k.as_str(), "BASH_ARGV0" | "GLOBIGNORE") { write_dynamic_variable(k, v, self.env); }
                        self.env.insert(k.clone(), v.clone());
                    }
                    None => {
                        if k == "GLOBIGNORE" { set_shopt_option("dotglob", false, self.env); }
                        self.env.remove(k);
                    }
                }
            }
            for (k, orig) in local_frame {
                if !k.starts_with('\0') && !k.contains('[') {
                    continue;
                }
                if let Some(option) = k.strip_prefix("\0set_") {
                    self.apply_set_option(option, orig.as_deref() == Some("1"));
                    continue;
                }
                match orig {
                    Some(v) => {
                        self.env.insert(k, v);
                    }
                    None => {
                        self.env.remove(&k);
                    }
                }
            }
            let mut out = res;
            if let Ok(ref mut o) = out
                && self.exit_requested.is_some()
                && !self.explicit_exit
                && !self.discard_requested
            {
                self.run_exit_trap_if_needed(o);
            }
            self.loop_depth = prev_loop_depth;
            self.pos_args = prev_args;
            self.pos_args_version = prev_pos_ver;
            if !self.caller_frames.is_empty() {
                self.caller_frames.remove(0);
            }
            if !self.func_stack.is_empty() {
                self.func_stack.remove(0);
            }
            self.script_name = prev_script_name;
            self.current_line = prev_func_line;
            self.callback_line_offset = prev_cb_offset;
            self.env
                .insert("\0lineno".to_string(), prev_func_line.to_string());
            self.sync_funcname();
            self.budget.leave_recursion();
            let out = out?;
            self.env
                .insert("\0last_arg".to_string(), args.last().unwrap_or(cmd).clone());
            return Ok(out);
        }

        if self.is_builtin_disabled(cmd) {
            let default_path = self.env.remove("\0command_default_path__").is_some();
            return self.dispatch_path_command(cmd, args, stdin, default_path);
        }

        match cmd.as_str() {
            _ if mode == DispatchMode::External => {}
            "enable" => return self.builtin_enable(args),
            "exit" => {
                let offset = if args.first().map(String::as_str) == Some("--") {
                    1
                } else {
                    0
                };
                if args.len() - offset > 1 {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "exit: too many arguments\n".to_string(),
                        exit_code: 1,
                    });
                }
                let code = if let Some(s) = args.get(offset) {
                    match s.trim().parse::<i64>() {
                        Ok(v) => ((v % 256 + 256) % 256) as i32,
                        Err(_) => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("exit: {s}: numeric argument required\n"),
                                exit_code: 2,
                            });
                        }
                    }
                } else {
                    self.exit_trap_status.unwrap_or(self.last_exit)
                };
                self.explicit_exit = true;
                self.exit_requested = Some(code);
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: code,
                });
            }
            "return" => {
                if self.func_stack.is_empty() && self.caller_frames.is_empty() {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "return: can only `return' from a function or sourced script\n"
                            .to_string(),
                        exit_code: 2,
                    });
                }
                let offset = if args.first().map(String::as_str) == Some("--") {
                    1
                } else {
                    0
                };
                if args.len() - offset > 1 {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "return: too many arguments\n".to_string(),
                        exit_code: 1,
                    });
                }
                let (code, err_msg) = if let Some(s) = args.get(offset) {
                    match s.trim().parse::<i64>() {
                        Ok(v) => (((v % 256 + 256) % 256) as i32, String::new()),
                        Err(_) => (2, format!("return: {s}: numeric argument required\n")),
                    }
                } else {
                    (self.last_exit, String::new())
                };
                let prev_exit = self.last_exit;
                self.return_requested = Some(code);
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: err_msg,
                    exit_code: prev_exit,
                });
            }
            "break" | "continue" => {
                if self.loop_depth == 0 {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{}{cmd}: only meaningful in a `for', `while', or `until' loop\n",
                            self.diag_prefix()
                        ),
                        exit_code: 0,
                    });
                }
                let offset = if args.first().map(String::as_str) == Some("--") {
                    1
                } else {
                    0
                };
                let count = if let Some(s) = args.get(offset) {
                    match s.trim().parse::<i64>() {
                        Ok(v) => v,
                        Err(_) => {
                            self.exit_requested = Some(2);
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{cmd}: {s}: numeric argument required\n"),
                                exit_code: 2,
                            });
                        }
                    }
                } else {
                    1
                };
                if args.len() - offset > 1 {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{cmd}: invalid loop count\n"),
                        exit_code: 1,
                    });
                }
                if count < 1 {
                    self.break_count = self.loop_depth;
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{cmd}: invalid loop count\n"),
                        exit_code: 1,
                    });
                }
                let levels = (count as usize).min(self.loop_depth);
                if cmd == "break" {
                    self.break_count = levels;
                } else {
                    self.continue_count = levels;
                }
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            "shift" => {
                if args.first().map(String::as_str) == Some("--help") {
                    return Ok(BuiltinOutcome {
                        stdout: "shift: shift [n]\n    Shift positional parameters.\n    \n    Rename the positional parameters $N+1,$N+2 ... to $1,$2 ...  If N is\n    not given, it is assumed to be 1.\n    \n    Exit Status:\n    Returns success unless N is negative or greater than $#.\n".into(),
                        stderr: String::new(),
                        exit_code: 2,
                    });
                }
                let offset = if args.first().map(String::as_str) == Some("--") {
                    1
                } else {
                    0
                };
                let n_signed = if let Some(s) = args.get(offset) {
                    match s.trim().parse::<i64>() {
                        Ok(v) => v,
                        Err(_) => {
                            if !bypass_functions && !self.in_condition && (self.env.contains_key("POSIXLY_CORRECT")
                                || self.env.get("\0set_posix").is_some_and(|v| v == "1")) {
                                self.exit_requested = Some(2);
                            }
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{}shift: {s}: numeric argument required\n", self.diag_prefix()),
                                exit_code: 2,
                            });
                        }
                    }
                } else {
                    1
                };
                if args.len() - offset > 1 {
                    self.exit_requested = Some(1);
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{}shift: too many arguments\n", self.diag_prefix()),
                        exit_code: 1,
                    });
                }
                let Some(n) = usize::try_from(n_signed).ok().filter(|&n| n <= self.pos_args.len()) else {
                    let stderr = if n_signed < 0 || self.get_shopt_enabled("shift_verbose", false) {
                        let operand = args.get(offset).map_or(String::new(), |s| format!("{s}: "));
                        format!("{}shift: {operand}shift count out of range\n", self.diag_prefix())
                    } else { String::new() };
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr,
                        exit_code: 1,
                    });
                };
                self.pos_args.drain(0..n);
                return Ok(BuiltinOutcome { stdout: String::new(), stderr: String::new(), exit_code: 0 });
            }
            "set" => {
                return Ok(self.builtin_set(args));
            }
            "shopt" => {
                return Ok(self.builtin_shopt(args));
            }
            "alias" => {
                return Ok(self.builtin_alias(args));
            }
            "unalias" => {
                return Ok(self.builtin_unalias(args));
            }
            "trap" => {
                return Ok(self.builtin_trap(args));
            }
            "export" | "local" | "readonly" | "declare" | "typeset" => {
                let out = self.builtin_declare(cmd, args)?;
                if out.exit_code != 0
                    && !bypass_functions
                    && self.env.get("\0set_posix").is_some_and(|v| v == "1")
                    && matches!(cmd.as_str(), "export" | "readonly")
                {
                    self.exit_requested = Some(out.exit_code);
                }
                return Ok(out);
            }
            "unset" => {
                let out = self.builtin_unset(args);
                if out.exit_code != 0
                    && !bypass_functions
                    && self.env.get("\0set_posix").is_some_and(|v| v == "1")
                {
                    self.exit_requested = Some(out.exit_code);
                }
                return Ok(out);
            }
            "read" => {
                return self.builtin_read(args, stdin);
            }
            "mapfile" | "readarray" => {
                return self.builtin_mapfile(cmd, args, stdin);
            }
            "getopts" => {
                return Ok(self.builtin_getopts(args));
            }
            "let" => {
                if args.first().map(|s| s.as_str()) == Some("--help") {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "let: --help: unsupported option\n".to_string(),
                        exit_code: 2,
                    });
                }
                let offset = if args.first().map(|s| s.as_str()) == Some("--") {
                    1
                } else {
                    0
                };
                if args.len() == offset {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: "let: expression expected\n".to_string(),
                        exit_code: 1,
                    });
                }
                let mut last = 0i64;
                for arg in &args[offset..] {
                    let expr_str = if arg.contains('$') || arg.contains('`') {
                        self.expand_heredoc_text(arg)?
                    } else {
                        arg.clone()
                    };
                    match eval_arith(&expr_str, self.env) {
                        Ok(v) => last = v,
                        Err(e) => {
                            if let Some(nu) = e.strip_prefix("__nounset__") {
                                return Err(EvalError::Syntax(nu.to_string()));
                            }
                            self.env.insert("\0arith_diag".to_string(), "1".to_string());
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("let: {e}\n"),
                                exit_code: 1,
                            });
                        }
                    }
                }
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: if last == 0 { 1 } else { 0 },
                });
            }
            "eval" => {
                let is_special =
                    !bypass_functions && self.env.get("\0set_posix").is_some_and(|v| v == "1");
                let eval_args = if args.first().map(|s| s.as_str()) == Some("--") {
                    &args[1..]
                } else if let Some(first) = args.first()
                    && first.starts_with('-')
                    && first != "-"
                {
                    let flag = first.chars().nth(1).unwrap_or('-');
                    if is_special {
                        self.exit_requested = Some(2);
                    }
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{}eval: -{flag}: invalid option\neval: usage: eval [arg ...]\n",
                            self.diag_prefix()
                        ),
                        exit_code: 2,
                    });
                } else {
                    args
                };
                if eval_args.is_empty() {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                self.budget
                    .enter_substitution()
                    .map_err(EvalError::Budget)?;
                let joined = eval_args.join(" ");
                if let Err(e) = self.budget.add_source_bytes(stream_byte_len(&joined)) {
                    self.budget.leave_substitution();
                    return Err(EvalError::Budget(e));
                }
                if joined.bytes().any(|b| {
                    (b <= 0x08) || b == 0x0b || b == 0x0c || (0x0e..=0x1f).contains(&b) || b == 0x7f
                }) {
                    self.budget.leave_substitution();
                    let code = if is_special {
                        self.exit_requested = Some(1);
                        1
                    } else {
                        126
                    };
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{}eval: cannot execute binary script\n",
                            self.diag_prefix()
                        ),
                        exit_code: code,
                    });
                }
                let eval_syntax_name =
                    format!("{}: eval", self.script_name.as_deref().unwrap_or("shell"));
                let prev_line = self.current_line;
                let eval_diag_offset = prev_line.saturating_sub(1);
                let prev_cb_offset =
                    std::mem::replace(&mut self.callback_line_offset, eval_diag_offset);
                self.syntax_contexts
                    .push((eval_syntax_name.clone(), eval_diag_offset, true));
                let input_mode = self.input_mode;
                if matches!(self.input_mode, InputMode::Script) { self.input_mode = InputMode::ParsedString; }
                let out = self.eval_script_units(&joined, stdin);
                self.input_mode = input_mode;
                self.syntax_contexts.pop();
                self.callback_line_offset = prev_cb_offset;
                self.current_line = prev_line;
                self.env
                    .insert("\0lineno".to_string(), prev_line.to_string());
                self.budget.leave_substitution();
                self.env
                    .insert("\0last_arg".to_string(), args.last().unwrap_or(cmd).clone());
                return match out {
                    Ok(o) => Ok(o),
                    Err(EvalError::Syntax(msg))
                        if !msg.starts_with("__nounset__") && !msg.starts_with("__param_err__") =>
                    {
                        if is_special {
                            self.exit_requested = Some(2);
                        }
                        Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format_syntax_diagnostic(
                                &eval_syntax_name,
                                eval_diag_offset,
                                &joined,
                                &msg,
                                true,
                            ),
                            exit_code: 2,
                        })
                    }
                    Err(e) => Err(e),
                };
            }
            "source" | "." => {
                let is_posix = self.env.get("\0set_posix").is_some_and(|v| v == "1");
                let is_special = !bypass_functions && is_posix && cmd == ".";
                let mut index = 0;
                let mut search_path = None;
                while let Some(option) = args.get(index).filter(|s| s.starts_with('-') && *s != "-") {
                    index += 1;
                    if option == "--" { break; }
                    let message = if let Some(value) = option.strip_prefix("-p") {
                        search_path = if value.is_empty() {
                            let value = args.get(index).map(String::as_str);
                            index += usize::from(value.is_some());
                            value
                        } else { Some(value) };
                        if search_path.is_some() { continue; }
                        "-p: option requires an argument".to_string()
                    } else { format!("{option}: unsupported option") };
                    if is_special {
                        self.exit_requested = Some(2);
                    }
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{}{cmd}: {message}\n{cmd}: usage: {cmd} [-p path] filename [arguments]\n", self.diag_prefix()),
                        exit_code: 2,
                    });
                }
                let src_args = &args[index..];
                let Some(target) = src_args.first() else {
                    if is_special {
                        self.exit_requested = Some(2);
                    }
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{}{cmd}: filename argument required\n{cmd}: usage: {cmd} [-p path] filename [arguments]\n",
                            self.diag_prefix()
                        ),
                        exit_code: 2,
                    });
                };
                self.budget
                    .enter_substitution()
                    .map_err(EvalError::Budget)?;
                {
                    if target.is_empty() {
                        self.budget.leave_substitution();
                        if is_special {
                            self.exit_requested = Some(1);
                        }
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("{}: No such file or directory\n", self.diag_prefix()),
                            exit_code: 1,
                        });
                    }
                    let mut effective_target = target.clone();
                    if !target.contains('/')
                        && let Some(path_env) = search_path.or_else(|| {
                            self.get_shopt_enabled("sourcepath", false).then(|| self.env.get("PATH").map(String::as_str)).flatten()
                        })
                    {
                        let mut found = false;
                        for seg in path_env.split(':') {
                            let dir = if seg.is_empty() { "." } else { seg };
                            let cand = if dir.ends_with('/') {
                                format!("{dir}{target}")
                            } else {
                                format!("{dir}/{target}")
                            };
                            let full_cand = absolute_operand(self.cwd, &cand);
                            if let Ok(meta) = shell_stat(self.fs.as_ref(), self.budget, &full_cand, true)
                                && meta.kind == crate::vfs::VfsEntryKind::File
                                && (meta.mode & 0o444) != 0
                            {
                                effective_target = cand;
                                found = true;
                                break;
                            }
                        }
                        if !found && (is_posix || search_path.is_some()) {
                            self.budget.leave_substitution();
                            if is_special {
                                self.exit_requested = Some(1);
                            }
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!(
                                    "{}{cmd}: {target}: file not found\n",
                                    self.diag_prefix()
                                ),
                                exit_code: 1,
                            });
                        }
                    }
                    let descriptor = match effective_target.as_str() {
                        "/dev/stdin" => Some(0),
                        "/dev/stdout" => Some(1),
                        "/dev/stderr" => Some(2),
                        name => name
                            .strip_prefix("/dev/fd/")
                            .filter(|suffix| {
                                !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit())
                            })
                            .map(|suffix| suffix.parse::<u32>().unwrap_or(STDIN_STREAM_FD)),
                    };
                    let full = absolute_operand(self.cwd, &effective_target);
                    let contents = if let Some(fd) = descriptor {
                        // The internal stdin cursor is not a public descriptor number.
                        if fd != STDIN_STREAM_FD && self.is_fd_readable(fd) {
                            let mut bytes = Vec::new();
                            let budget = self.budget;
                            let result = self.read_fd_chunks(fd, stdin, &mut |chunk, _| {
                                budget.add_source_bytes(chunk.len())?;
                                bytes.extend_from_slice(chunk);
                                Ok((false, chunk.len()))
                            });
                            if let Err(error) = budget.check_exceeded() {
                                self.budget.leave_substitution();
                                return Err(EvalError::Budget(error));
                            }
                            result.map(|()| bytes)
                        } else {
                            Err("No such file or directory".to_string())
                        }
                    } else {
                        self.read_script_file(&full, false, false)
                    };
                    match contents {
                        Ok(bytes) => {
                            if bytes.iter().any(|&b| {
                                b < 9 || (b > 10 && b < 13) || (b > 13 && b < 32) || b == 127
                            }) {
                                self.budget.leave_substitution();
                                let code = if is_special {
                                    self.exit_requested = Some(1);
                                    1
                                } else {
                                    126
                                };
                                return Ok(BuiltinOutcome {
                                    stdout: String::new(),
                                    stderr: format!(
                                        "{}{effective_target}: cannot execute binary script\n",
                                        self.diag_prefix()
                                    ),
                                    exit_code: code,
                                });
                            }
                            let text = String::from_utf8_lossy(&bytes);
                            let script_str = crate::vfs::shell_text(&text);
                            let saved_pos_ver = self.pos_args_version;
                            let saved_args = if src_args.len() > 1 {
                                Some(std::mem::replace(
                                    &mut self.pos_args,
                                    src_args[1..].to_vec(),
                                ))
                            } else {
                                None
                            };
                            let caller_frame = self.capture_caller_frame("source");
                            self.caller_frames.insert(0, caller_frame);
                            let prev_script_name =
                                self.script_name.replace(effective_target.clone());
                            let prev_line = self.current_line;
                            let prev_cb_offset =
                                std::mem::replace(&mut self.callback_line_offset, 0);
                            self.current_line = 1;
                            self.env.insert("\0lineno".to_string(), "1".to_string());
                            self.source_depth += 1;
                            self.source_debug_snapshots.push((
                                self.traps.get("DEBUG").cloned(),
                                self.trap_versions.get("DEBUG").copied(),
                            ));
                            self.syntax_contexts
                                .push((effective_target.clone(), 0, true));
                            let input_mode = self.input_mode;
                            if matches!(self.input_mode, InputMode::Script) { self.input_mode = InputMode::ParsedString; }
                            let eval_res = self.eval_script_units(&script_str, stdin);
                            self.input_mode = input_mode;
                            self.syntax_contexts.pop();
                            if let Some((prev_dbg, prev_ver)) = self.source_debug_snapshots.pop()
                                && let Some(handler) = prev_dbg
                                && !self.traps.contains_key("DEBUG")
                            {
                                self.traps.insert("DEBUG".to_string(), handler);
                                if let Some(v) = prev_ver {
                                    self.trap_versions.insert("DEBUG".to_string(), v);
                                }
                            }
                            self.source_depth = self.source_depth.saturating_sub(1);
                            self.current_line = prev_line;
                            self.callback_line_offset = prev_cb_offset;
                            self.env
                                .insert("\0lineno".to_string(), prev_line.to_string());
                            self.script_name = prev_script_name;
                            if !self.caller_frames.is_empty() {
                                self.caller_frames.remove(0);
                            }
                            self.budget.leave_substitution();
                            let mut out = match eval_res {
                                Ok(o) => o,
                                Err(EvalError::Syntax(msg))
                                    if !msg.starts_with("__nounset__")
                                        && !msg.starts_with("__param_err__") =>
                                {
                                    if let Some(prev) = saved_args
                                        && (!self.func_stack.is_empty()
                                            || self.pos_args_version == saved_pos_ver)
                                    {
                                        self.pos_args = prev;
                                        self.pos_args_version = saved_pos_ver;
                                    }
                                    if is_special {
                                        self.exit_requested = Some(2);
                                    }
                                    self.env.insert(
                                        "\0last_arg".to_string(),
                                        args.last().unwrap_or(cmd).clone(),
                                    );
                                    return Ok(BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format_syntax_diagnostic(
                                            &effective_target,
                                            0,
                                            &script_str,
                                            &msg,
                                            true,
                                        ),
                                        exit_code: 2,
                                    });
                                }
                                Err(e) => {
                                    if let Some(prev) = saved_args
                                        && (!self.func_stack.is_empty()
                                            || self.pos_args_version == saved_pos_ver)
                                    {
                                        self.pos_args = prev;
                                        self.pos_args_version = saved_pos_ver;
                                    }
                                    return Err(e);
                                }
                            };
                            self.last_exit = out.exit_code;
                            if self.exit_requested.is_none() {
                                self.fire_return_trap(&mut out);
                                if let Some(ret_code) = self.return_requested.take() {
                                    out.exit_code = ret_code;
                                }
                                self.last_exit = out.exit_code;
                            }
                            if let Some(prev) = saved_args
                                && (!self.func_stack.is_empty()
                                    || self.pos_args_version == saved_pos_ver)
                            {
                                self.pos_args = prev;
                                self.pos_args_version = saved_pos_ver;
                            }
                            self.env.insert(
                                "\0last_arg".to_string(),
                                args.last().unwrap_or(cmd).clone(),
                            );
                            return Ok(out);
                        }
                        Err(error) => {
                            self.budget.leave_substitution();
                            if is_special {
                                self.exit_requested = Some(1);
                            }
                            self.budget.check_cancelled().map_err(EvalError::Budget)?;
                            let message = if descriptor.is_some() {
                                format!("{effective_target}: {error}")
                            } else if error.starts_with("EISDIR:") {
                                format!("{cmd}: {effective_target}: is a directory")
                            } else if error.starts_with("EACCES:") {
                                format!("{effective_target}: Permission denied")
                            } else if error.starts_with("ENOENT:") {
                                format!("{effective_target}: No such file or directory")
                            } else {
                                format!("{effective_target}: {error}")
                            };
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{}{message}\n", self.diag_prefix()),
                                exit_code: 1,
                            });
                        }
                    }
                }
            }
            "exec" => {
                let mut exec_idx = 0usize;
                let mut clear_env = false;
                let mut login = false;
                let mut argv0: Option<String> = None;
                while exec_idx < args.len() {
                    let f = &args[exec_idx];
                    if f == "--" {
                        exec_idx += 1;
                        break;
                    }
                    if !f.starts_with('-') || f == "-" {
                        break;
                    }
                    exec_idx += 1;
                    let chars: Vec<char> = f.chars().collect();
                    let mut i = 1usize;
                    while i < chars.len() {
                        let flag = chars[i];
                        match flag {
                            'c' => clear_env = true,
                            'l' => login = true,
                            'a' => {
                                let rest: String = chars[i + 1..].iter().collect();
                                let val = if !rest.is_empty() {
                                    Some(rest)
                                } else if exec_idx < args.len() {
                                    let v = args[exec_idx].clone();
                                    exec_idx += 1;
                                    Some(v)
                                } else {
                                    None
                                };
                                let Some(a0) = val else {
                                    return Ok(BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: "exec: -a: option requires an argument\n"
                                            .to_string(),
                                        exit_code: 2,
                                    });
                                };
                                argv0 = Some(a0);
                                break;
                            }
                            _ => {
                                return Ok(BuiltinOutcome {
                                    stdout: String::new(),
                                    stderr: format!("exec: -{flag}: invalid option\n"),
                                    exit_code: 2,
                                });
                            }
                        }
                        i += 1;
                    }
                }
                if exec_idx >= args.len() {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                let parent_pid = if self.subshell_environment {
                    self.env.get("$").cloned().unwrap_or_else(|| "1".into())
                } else {
                    self.env.get("PPID").cloned().unwrap_or_else(|| "0".into())
                };
                if clear_env {
                    let keys: Vec<String> = self
                        .env
                        .keys()
                        .filter(|k| !k.starts_with('\0'))
                        .cloned()
                        .collect();
                    for k in keys {
                        self.env.remove(&k);
                    }
                }
                let exec_cmd = &args[exec_idx];
                if login || argv0.is_some() {
                    let base = argv0.unwrap_or_else(|| exec_cmd.clone());
                    let a0 = if login { format!("-{base}") } else { base };
                    self.env.insert("0".to_string(), a0.clone());
                    self.env.insert("\0argv0".to_string(), a0);
                }
                self.env.insert("\0exec_parent_pid".into(), parent_pid);
                let shell_level = self.env.get("SHLVL").cloned();
                if let Some(level) = shell_level.as_deref().and_then(|level| level.trim().parse::<i64>().ok()) {
                    self.env.insert("SHLVL".into(), level.saturating_sub(1).to_string());
                }
                let out = self.dispatch_words(&args[exec_idx..], stdin, DispatchMode::External);
                self.env.remove("\0exec_parent_pid");
                if let Some(level) = shell_level {
                    self.env.insert("SHLVL".into(), level);
                }
                let out = out?;
                self.exit_requested = Some(out.exit_code);
                return Ok(out);
            }
            "builtin" => {
                let mut idx = 0usize;
                if idx < args.len() && args[idx].starts_with('-') && args[idx] != "-" {
                    if args[idx] == "--" {
                        idx += 1;
                    } else {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("builtin: {}: invalid option\n", args[idx]),
                            exit_code: 2,
                        });
                    }
                }
                if idx >= args.len() {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                let target = &args[idx];
                if !Self::is_shell_builtin_name(target) || self.is_builtin_disabled(target) {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("builtin: {target}: not a shell builtin\n"),
                        exit_code: 1,
                    });
                }
                self.budget.tick_command().map_err(EvalError::Budget)?;
                self.budget
                    .enter_substitution()
                    .map_err(EvalError::Budget)?;
                let res = self.dispatch_words(&args[idx..], stdin, DispatchMode::Builtin);
                self.budget.leave_substitution();
                return res;
            }
            "command" => {
                let mut discover = false;
                let mut mode = "describe";
                let mut default_path = false;
                let mut idx = 0usize;
                while idx < args.len() && args[idx].starts_with('-') && args[idx] != "-" {
                    let a = &args[idx];
                    if a == "--" {
                        idx += 1;
                        break;
                    }
                    for ch in a[1..].chars() {
                        match ch {
                            'v' => {
                                discover = true;
                                mode = "name";
                            }
                            'V' => {
                                discover = true;
                                mode = "describe";
                            }
                            'p' => {
                                default_path = true;
                            }
                            _ => {
                                let prefix = self.diag_prefix();
                                return Ok(BuiltinOutcome {
                                    stdout: String::new(),
                                    stderr: format!(
                                        "{prefix}command: -{ch}: invalid option\ncommand: usage: command [-pVv] command [arg ...]\n"
                                    ),
                                    exit_code: 2,
                                });
                            }
                        }
                    }
                    idx += 1;
                }
                if discover {
                    return Ok(self.run_discovery(
                        "command",
                        &args[idx..],
                        mode,
                        false,
                        false,
                        false,
                        default_path,
                    ));
                }
                if idx >= args.len() {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                if default_path {
                    self.env
                        .insert("\0command_default_path__".to_string(), "1".to_string());
                }
                self.budget.tick_command().map_err(EvalError::Budget)?;
                self.budget
                    .enter_substitution()
                    .map_err(EvalError::Budget)?;
                let res = self.dispatch_words(&args[idx..], stdin, DispatchMode::BypassFunctions);
                self.budget.leave_substitution();
                self.env.remove("\0command_default_path__");
                return res;
            }
            "compgen" => return self.builtin_compgen(args, stdin),
            "caller" => {
                return Ok(self.builtin_caller(args));
            }
            "print" => {
                let mut no_newline = false;
                let mut i = 0usize;
                while i < args.len() && args[i].starts_with('-') && args[i] != "-" {
                    let opt = &args[i];
                    if opt == "--" {
                        i += 1;
                        break;
                    }
                    for ch in opt[1..].chars() {
                        if ch == 'n' {
                            no_newline = true;
                        }
                    }
                    i += 1;
                }
                let mut out = args[i..].join(" ");
                if !no_newline {
                    out.push('\n');
                }
                return Ok(BuiltinOutcome {
                    stdout: out,
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            "functions" => {
                let mut out = String::new();
                for (fn_name, fn_body) in &self.functions {
                    out.push_str(&format_function_display(fn_name, fn_body));
                }
                return Ok(BuiltinOutcome {
                    stdout: out,
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            "setopt" | "unsetopt" => {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            "type" => {
                return Ok(self.builtin_type(args));
            }
            "wait" => {
                return Ok(self.builtin_wait(args));
            }
            "jobs" => {
                return Ok(self.builtin_jobs(args));
            }
            "kill" => {
                return Ok(self.builtin_kill(args));
            }
            "disown" => {
                return Ok(self.builtin_disown(args));
            }
            _ => {}
        }

        let default_path = self.env.remove("\0command_default_path__").is_some();
        let custom_argv0 = self.env.remove("\0argv0");
        let virtual_name = if cmd.contains('/') {
            self.virtual_executable_name(&resolve_posix_path(self.cwd, cmd))
        } else {
            None
        };
        let effective_cmd = virtual_name.as_deref().unwrap_or(cmd.as_str());

        if let Some(custom) = self.custom_commands.get(effective_cmd)
            && (mode == DispatchMode::External
                || virtual_name.is_some()
                || !Self::is_implemented_builtin_name(effective_cmd)
                || matches!(effective_cmd, "true" | "false" | "pwd"))
        {
            // Let the JS host call its selected handler inside the middleware's own
            // context. Functions and forced builtins have already won lookup above.
            if let Some((candidate, selected)) = host_terminal
                && candidate == effective_cmd
            {
                *selected = true;
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            return self.dispatch_host(
                custom,
                words,
                stdin,
                custom_argv0
                    .as_deref()
                    .or(virtual_name.as_ref().map(|_| cmd.as_str())),
                None,
            );
        }

        if effective_cmd == "pwd" && (virtual_name.is_some() || mode == DispatchMode::External) {
            return Ok(super::builtins::pwd(
                args,
                self.cwd,
                self.env,
                self.fs.as_ref(),
                self.budget,
                Some(custom_argv0.as_deref().unwrap_or(cmd)),
            ));
        }

        if virtual_name.is_some() || mode == DispatchMode::External {
            match effective_cmd {
                "true" => {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 0,
                    });
                }
                "false" => {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 1,
                    });
                }
                "kill" => {
                    return Ok(self.builtin_kill(args));
                }
                _ => {}
            }
        }

        if effective_cmd == "which" && !self.custom_commands.is_empty() {
            return Ok(crate::commands::search::cmd_which(
                args,
                self.cwd,
                self.env,
                self.fs.as_ref(),
                self.budget,
                |name| self.custom_commands.contains_key(name),
            ));
        }

        if (mode != DispatchMode::External || matches!(effective_cmd, "echo" | "printf" | "test" | "["))
            && let Some(b_out) = self.run_shell_builtin(effective_cmd, args, stdin)
        {
            return Ok(b_out);
        }

        if matches!(effective_cmd, "bash" | "sh" | "zsh") {
            let argv0_override = custom_argv0.or_else(|| {
                if virtual_name.is_some() {
                    Some(cmd.clone())
                } else {
                    None
                }
            });
            return self.run_sub_shell_command(
                effective_cmd,
                argv0_override.as_deref(),
                args,
                stdin,
            );
        }

        #[cfg(not(target_arch = "wasm32"))]
        if matches!(effective_cmd, "python" | "python3") && !self.allow_unported_fallback {
            return crate::backend::python::execute(
                effective_cmd, args, stdin, self.cwd, self.env, self.fs.as_ref(), self.budget,
            ).map_err(EvalError::Budget);
        }

        #[cfg(not(target_arch = "wasm32"))]
        if effective_cmd == "ruby" {
            return crate::backend::ruby::execute(
                effective_cmd, args, stdin, self.cwd, self.env, self.fs.clone(), self.budget,
            ).map_err(EvalError::Budget);
        }

        // Keep the host bridge at the individual command boundary.
        let bridge_only = matches!(effective_cmd, "python" | "python3");
        if bridge_only
            || self.allow_unported_fallback
                && matches!(
                    effective_cmd,
                    "pandoc"
                        | "soffice"
                        | "libreoffice"
                        | "ffmpeg"
                        | "ffprobe"
                        | "wkhtmltopdf"
                        | "pdfunite"
                        | "pdfseparate"
                        | "qpdf"
                        | "pdftk"
                        | "pdfinfo"
                        | "pdffonts"
                        | "pdfdetach"
                        | "pdftotext"
                        | "pdftohtml"
                        | "pdftoppm"
                        | "pdftocairo"
                        | "pdfimages"
                        | "diffpdf"
                        | "pdfdiff"
                        | "svgo"
                        | "rsvg-convert"
                        | "sox"
                        | "soxi"
                        | "qrencode"
                        | "magick"
                        | "convert"
                        | "mogrify"
                        | "composite"
                        | "montage"
                        | "compare"
                        | "sips"
                        | "exiftool"
                        | "identify"
                )
        {
            if !self.allow_unported_fallback {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "{effective_cmd}: requires the TypeScript safe-bash bridge; native Python is unavailable\n"
                    ),
                    exit_code: 1,
                });
            }
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            let script = std::iter::once(effective_cmd)
                .chain(args.iter().map(String::as_str))
                .map(|word| format!("'{}'", word.replace('\'', "'\\''")))
                .collect::<Vec<_>>()
                .join(" ");
            self.used_typescript_bridge.store(true, Ordering::Relaxed);
            let result = HybridBackend::new(BackendMode::TypeScriptOnly)
                .execute_typescript_bridge(
                    &script,
                    self.cwd,
                    self.env,
                    stdin,
                    self.budget.remaining_timeout_ms(),
                    self.fs.as_ref(),
                    &self.budget.cancel_token,
                )
                .map_err(EvalError::Budget)?;
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            return Ok(BuiltinOutcome {
                stdout: result.stdout,
                stderr: result.stderr,
                exit_code: result.exit_code,
            });
        }

        if effective_cmd == "yes" && !self.is_fd_writable(1) {
            let message = match crate::commands::coreutils::yes_batch(
                args,
                self.env.contains_key("POSIXLY_CORRECT"),
            ) {
                Err(out) if out.exit_code != 0 => return Ok(out),
                Err(_) => "write error",
                Ok(_) => "standard output",
            };
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("yes: {message}: Bad file descriptor\n"),
                exit_code: 1,
            });
        }
        if self.stage_depth == 1
            && let Some(reader) = &mut self.pipeline_reader
            && matches!(
                self.fd_table.get(&1),
                Some(
                    FdTarget::PipeStdout { .. }
                        | FdTarget::SavedStdout {
                            pipe_peer_retired: Some(_),
                            ..
                        }
                )
            )
        {
            if effective_cmd == "cat"
                && let Some(source @ FdTarget::InputStream { endless: true, .. }) =
                    self.fd_table.get(&0)
                && let Ok((files, mut filter)) = crate::commands::coreutils::cat_filter(args)
                && files.iter().all(|file| file == "-")
            {
                let source = source.clone();
                let mut unread = std::mem::take(stdin);
                *reader = Some(FdTarget::input_stream(true, move |budget| {
                    let mut output = Vec::new();
                    let input = source.file_input(budget).unwrap();
                    Some(
                        input
                            .read(&mut unread, 8192, |bytes, eof| {
                                filter(bytes, eof, &mut |part| {
                                    output.extend_from_slice(part);
                                    true
                                });
                                Ok((false, bytes.len()))
                            })
                            .and_then(|()| budget.add_output_bytes(output.len()))
                            .and_then(|()| budget.add_pipeline_bytes(output.len()))
                            .map(|()| output),
                    )
                }));
            } else if effective_cmd == "yes" {
                let batch = match crate::commands::coreutils::yes_batch(
                    args,
                    self.env.contains_key("POSIXLY_CORRECT"),
                ) {
                    Ok(batch) => stream_string_to_bytes(&batch),
                    Err(out) => return Ok(out),
                };
                let mut offset = 0;
                *reader = Some(FdTarget::input_stream(true, move |budget| {
                    let size = (batch.len() - offset)
                        .min(8192)
                        .min(budget.remaining_output_bytes().max(1));
                    Some(
                        budget
                            .check_cancelled()
                            .and_then(|()| budget.add_output_bytes(size))
                            .and_then(|()| budget.add_pipeline_bytes(size))
                            .map(|()| {
                                let bytes = batch[offset..offset + size].to_vec();
                                offset = (offset + size) % batch.len();
                                bytes
                            }),
                    )
                }));
            }
            // This stream never reaches EOF: a finishing reader closes the pipe.
            if reader.is_some() {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 141,
                });
            }
        }

        if effective_cmd == "node" {
            if let Some(source) = self.fd_table.get(&0).and_then(|fd| fd.file_input(self.budget)) {
                source.materialize(stdin).map_err(EvalError::Budget)?;
            }
            let command: RustCommand = Arc::new(crate::commands::node::run);
            return self.dispatch_host(&command, words, stdin, None, None);
        }

        if effective_cmd == "git" {
            if let Some(source) = self.fd_table.get(&0).and_then(|fd| fd.file_input(self.budget)) {
                source.materialize(stdin).map_err(EvalError::Budget)?;
            }
            return Ok(crate::commands::git::run(args, stdin, self.cwd, self.env, self.fs.clone(), self.budget));
        }

        let fs_ref = &self.fs;
        let budget_ref = self.budget;
        let custom_ref = self.custom_commands;
        let funcs_clone = self.functions.clone();
        let exported_clone = self.exported_functions.clone();
        let allow_fallback = self.allow_unported_fallback;
        let used_typescript_bridge = self.used_typescript_bridge.clone();
        let integration_states = self.integration_states.clone();
        let gh_state_owner = self.gh_state_owner;
        let provided_devices = self.provided_devices;
        let mut sub_err: Option<EvalError> = None;

        let jq_prefix = (effective_cmd == "jq").then(|| self.diag_prefix());
        let inherited_stdin = std::ptr::from_ref(&*stdin);
        let inherited_targets = &self.fd_table;
        let inherited_inputs = &self.in_fds;
        let inherited_aliases = &self.in_fd_aliases;
        let writer = self.fd_writer();
        let charged = &self.forwarded_output;
        let sleep = self
            .budget
            .sleep_wait
            .as_ref()
            .filter(|_| effective_cmd == "sleep")
            .map(|wait| (wait, crate::commands::virtual_clock_elapsed_ms()));
        if let Some(c_out) = try_run_command_with_input(
            effective_cmd,
            args,
            CommandInput {
                text: stdin,
                file: self
                    .fd_table
                    .get(&0)
                    .and_then(|fd| fd.file_input(self.budget)),
            },
            self.cwd,
            self.env,
            fs_ref.as_ref(),
            budget_ref,
            &integration_states,
            gh_state_owner,
            inherited_targets.get(&1).unwrap_or(&FdTarget::Stdout),
            &mut |fd, data, out| {
                if budget_ref.check_exceeded().is_err() {
                    out.exit_code = 1;
                    return false;
                }
                if data.is_empty() {
                    return true;
                }
                let target = inherited_targets.get(&fd).unwrap_or(if fd == 1 {
                    &FdTarget::Stdout
                } else {
                    &FdTarget::Stderr
                });
                if matches!(
                    target,
                    FdTarget::Closed
                        | FdTarget::InputFile {
                            writable: false,
                            ..
                        }
                        | FdTarget::InputStream { .. }
                ) {
                    if fd != 2 {
                        if let Some(prefix) = &jq_prefix {
                            out.stderr.push_str(prefix);
                        } else {
                            out.stderr.push_str(effective_cmd);
                            out.stderr.push_str(": ");
                        }
                        out.stderr.push_str("Bad file descriptor\n");
                    }
                    out.exit_code = 1;
                    return false;
                }
                if matches!(
                    target,
                    FdTarget::Stdout | FdTarget::PipeStdout { .. } | FdTarget::Stderr
                ) {
                    let n = stream_byte_len(data);
                    if budget_ref.add_output_bytes(n).is_err() {
                        out.exit_code = 1;
                        return false;
                    }
                    let (a, b) = charged.get();
                    charged.set(if matches!(target, FdTarget::Stderr) {
                        (a, b + n)
                    } else {
                        (a + n, b)
                    });
                }
                let prior = std::mem::take(&mut out.exit_code);
                writer.write(target, data, 0, out);
                if out.exit_code != 0 || budget_ref.check_exceeded().is_err() {
                    out.exit_code = 1;
                    return false;
                }
                out.exit_code = prior;
                true
            },
            |sub_words, sub_stdin, sub_cwd, sub_env, io| {
                let checker = if let ChildIo::ZipChecker { ino, fh, revision } = &io {
                    match super::zip_checker::ZipCheckerDescriptor::mount(fs_ref, *ino, *fh, revision) {
                        Ok(checker) => Some(checker),
                        Err(error) => return Err(BuiltinOutcome { stdout: String::new(), stderr: error, exit_code: 1 }),
                    }
                } else { None };
                let child_fs = checker.as_ref().map_or(fs_ref, |(fs, _)| fs);
                let result = (|| {
                let mut fd_table = inherited_targets.clone();
                // op masks the child's returned output. Saved copies of a public
                // stream must go through that boundary too.
                if effective_cmd == "op" {
                    for dest in fd_table.values_mut() {
                        match dest {
                            FdTarget::SavedStdout { .. } => *dest = FdTarget::Stdout,
                            FdTarget::SavedStderr(_) => *dest = FdTarget::Stderr,
                            _ => {}
                        }
                    }
                }
                if matches!(io, ChildIo::Capture | ChildIo::ZipChecker { .. }) {
                    fd_table.insert(1, FdTarget::Stdout);
                    fd_table.insert(2, FdTarget::Stderr);
                }
                let mut sub_eval = EvalState {
                    cwd: &mut sub_cwd.clone(),
                    env: &mut sub_env.clone(),
                    fs: child_fs.clone(),
                    budget: budget_ref,
                    custom_commands: custom_ref,
                    middleware: self.middleware,
                    functions: funcs_clone.clone(),
                    exported_functions: exported_clone.clone(),
                    func_stack: Vec::new(),
                    caller_frames: Vec::new(),
                    caller_top_level: false,
                    script_name: None,
                    current_line: 1,
                    local_scopes: Vec::new(),
                    fd_table,
                    default_input_fds: self.default_input_fds.clone(),
                    exec_replaced_stdin: false,
                    launch_failed: false,
                    output_files: Vec::new(),
                    stage_depth: 0,
                    pipeline_reader: None,
                    in_fds: inherited_inputs.clone(),
                    in_fd_aliases: inherited_aliases.clone(),
                    mapfile_callback_depth: 0,
                    callback_line_offset: 0,
                    traps: BTreeMap::new(),
                    inactive_traps: BTreeMap::new(),
                    trap_versions: BTreeMap::new(),
                    next_trap_version: 1,
                    func_trap_snapshots: Vec::new(),
                    source_debug_snapshots: Vec::new(),
                    source_depth: 0,
                    exit_trap_status: None,
                    exit_trap_ran: false,
                    explicit_exit: false,
                    sub_exit: None,
                    pos_args: Vec::new(),
                    pos_args_version: 0,
                    syntax_contexts: Vec::new(),
                    last_exit: 0,
                    errexit: false,
                    nounset: false,
                    pipefail: false,
                    noclobber: false,
                    noexec: false,
                    xtrace: false,
                    in_condition: false,
                    in_trap: false,
                    in_pipeline_producer: false,
                    in_cmdsub_file_shortcut: false,
                    async_default_stdin: false,
                    procsub_seq: 0,
                    cmdsub_seq: 0,
                    in_prefix_assignment: false,
                    isolated_inline_input: false,
                    retained_prefix_vars: Vec::new(),
                    pending_out_procsubs: Vec::new(),
                    forwarded_output: self.forwarded_output.clone(),
                    pending_forwarded: (0, 0),
                    background_jobs: BTreeMap::new(),
                    background_term: None,
                    pending_chld: 0,
            background_stdout: None,
            background_stderr: None,
            background_inputs: Vec::new(),
                    pending_stdout: String::new(),
                    pending_stderr: String::new(),
                    exit_requested: None,
                    discard_requested: false,
                    subshell_environment: false,
                    input_mode: InputMode::CommandString,
                    return_requested: None,
                    break_count: 0,
                    continue_count: 0,
                    loop_depth: 0,
                    active_aliases: BTreeSet::new(),
                    allow_unported_fallback: allow_fallback,
                    used_typescript_bridge: used_typescript_bridge.clone(),
                    integration_states: integration_states.clone(),
                    gh_state_owner,
                    provided_devices,
                    zip_checker: checker.as_ref().map(|(_, descriptor)| descriptor.clone()).or_else(|| self.zip_checker.clone()),
                };
                if !std::ptr::eq(inherited_stdin, sub_stdin) {
                    sub_eval.evacuate_in_fd_owner(0, &mut Vec::new());
                    sub_eval.fd_table.remove(&0);
                    sub_eval.default_input_fds.remove(&0);
                    sub_eval.in_fds.remove(&0);
                    sub_eval.in_fd_aliases.remove(&0);
                } else if let Some(target) = sub_eval.fd_table.get_mut(&0) {
                    // Nested commands receive a byte source for stdin, even when its file is writable.
                    if let FdTarget::InputFile { writable, .. } = target {
                        *writable = false;
                    }
                    if let Some(unread) = target.cursor() {
                        unread.borrow_mut().clone_from(sub_stdin);
                    }
                }
                let mut prefix = BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                };
                if let ChildIo::Inherit { stderr_before } = io
                    && !stderr_before.is_empty()
                {
                    let target = sub_eval
                        .fd_table
                        .get(&2)
                        .cloned()
                        .unwrap_or(FdTarget::Stderr);
                    if target == FdTarget::Closed {
                        prefix.exit_code = 1;
                        return Err(prefix);
                    }
                    sub_eval
                        .fd_writer()
                        .write(&target, stderr_before, 0, &mut prefix);
                    if prefix.exit_code != 0 {
                        return Err(prefix);
                    }
                    if let Err(e) =
                        sub_eval.account_forwarded_output(&prefix.stdout, &prefix.stderr, (0, 0))
                    {
                        sub_err = Some(e);
                        return Err(prefix);
                    }
                }
                if let Err(e) = sub_eval.budget.enter_substitution() {
                    sub_err = Some(EvalError::Budget(e));
                    return Err(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 1,
                    });
                }
                if let Err(e) = sub_eval.budget.tick_command() {
                    sub_eval.budget.leave_substitution();
                    sub_err = Some(EvalError::Budget(e));
                    return Err(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: String::new(),
                        exit_code: 1,
                    });
                }
                let outer =
                    matches!(io, ChildIo::Inherit { .. }).then(|| sub_eval.forwarded_output.take());
                let res = if mode == DispatchMode::EnvShebang
                    && let Some(target) = sub_words.first()
                    && !target.contains('/')
                    && !custom_ref.contains_key(target)
                    && !crate::commands::search::is_external_command(target)
                {
                    Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("env: {target}: command not found\n"),
                        exit_code: 127,
                    })
                } else {
                    if mode == DispatchMode::EnvShebang {
                        sub_eval.functions.clear();
                    } else if matches!(effective_cmd, "timeout" | "stdbuf") {
                        sub_eval
                            .functions
                            .retain(|name, _| sub_eval.exported_functions.contains(name));
                    }
                    // env and stdbuf replace their process. Other commands
                    // launch children, which are parented by that process.
                    if !matches!(effective_cmd, "env" | "stdbuf") {
                        sub_eval.env.remove("\0exec_parent_pid");
                    }
                    sub_eval.dispatch_words(sub_words, sub_stdin, DispatchMode::External)
                };
                sub_eval.budget.leave_substitution();
                let mut out = match res {
                    Ok(o) => o,
                    Err(e) => {
                        sub_err = Some(e);
                        return Err(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 1,
                        });
                    }
                };
                if let Some((outer_out, outer_err)) = outer {
                    sub_eval.route_outcome(&mut out);
                    let charged = sub_eval.forwarded_output.take();
                    if let Err(e) =
                        sub_eval.account_forwarded_output(&out.stdout, &out.stderr, charged)
                    {
                        sub_err = Some(e);
                        return Err(out);
                    }
                    let (a, b) = sub_eval.forwarded_output.get();
                    sub_eval
                        .forwarded_output
                        .set((outer_out + a, outer_err + b));
                }
                sub_eval.close_child_outputs(&mut out, sub_stdin);
                out.stdout.insert_str(0, &prefix.stdout);
                out.stderr.insert_str(0, &prefix.stderr);
                if sub_eval.launch_failed { Err(out) } else { Ok(out) }
                })();
                if let Some((fs, _)) = checker
                    && let Err(error) = run_fuse_future(fs.destroy())
                {
                    let mut out = result.unwrap_or_else(std::convert::identity);
                    out.stderr.push_str(&format!("ZIP checker cleanup failed: {error}\n"));
                    out.exit_code = 1;
                    return Err(out);
                }
                result
            },
        )
        .unwrap_or_else(|error| Some(error.diagnose(&self.diag_prefix())))
        {
            if let Some(e) = sub_err {
                return Err(e);
            }
            if let Some((wait, start)) = sleep {
                let elapsed = (crate::commands::virtual_clock_elapsed_ms() - start).ceil() as u64;
                if elapsed != 0 {
                    let _clock = crate::commands::suspend_execution_clock();
                    if !wait(elapsed, &self.budget.cancel_token) {
                        return Err(EvalError::Budget(
                            "Execution aborted: cancelled".into(),
                        ));
                    }
                }
            }
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            return Ok(c_out);
        }

        self.dispatch_path_command(cmd, args, stdin, default_path)
    }

    fn dispatch_path_command(
        &mut self,
        cmd: &str,
        args: &[String],
        stdin: &mut String,
        default_path: bool,
    ) -> Result<BuiltinOutcome, EvalError> {
        if cmd.contains('/')
            || (!default_path
                && !self.env.contains_key("PATH")
                && self.env.contains_key("\0path_unset__"))
        {
            return self.run_vfs_script(
                cmd, args, stdin, true, false, None, true, false, false, false, false, false, false,
                false, cmd, None,
            );
        }

        let mut cached = if default_path {
            None
        } else {
            cached_command_path(cmd, self.cwd, self.env, self.fs.as_ref(), self.budget)
        };
        if let Some(path) = &cached
            && self.get_shopt_enabled("checkhash", false)
            && !self.is_virtual_executable_path(&resolve_posix_path(self.cwd, path))
            && !shell_stat(self.fs.as_ref(), self.budget, &absolute_operand(self.cwd, path), true)
                .is_ok_and(|st| st.kind == crate::vfs::VfsEntryKind::File && st.mode & 0o111 != 0)
        {
            hash_order_remove(self.env, cmd);
            cached = None;
        }
        let target = if let Some(path) = &cached {
            Ok(Some(path.clone()))
        } else {
            self.search_command_path(cmd, default_path)
        };
        match target {
            Err(denied) => {
                self.launch_failed = true;
                return Ok(denied);
            }
            Ok(Some(target)) => {
                if cached.is_none()
                    && !default_path
                    && self.get_shopt_enabled("hashall", true)
                    && effective_path_env(self.env).is_some_and(|path| !path.is_empty())
                {
                    let check_dot = path_search_checks_cwd(cmd, &target, self.cwd, self.env, self.budget);
                    hash_order_insert(self.env, cmd, target.clone(), check_dot);
                }
                if !default_path && self.get_shopt_enabled("hashall", true)
                    && self.env.contains_key(&format!("\0hash__{cmd}"))
                {
                    let key = format!("\0hash_hits__{cmd}");
                    let hits = self.env.get(&key).and_then(|value| value.parse::<u64>().ok()).unwrap_or(0);
                    self.env.insert(key, hits.saturating_add(1).to_string());
                }
                if self.is_virtual_executable_path(&resolve_posix_path(self.cwd, &target)) {
                    let mut words = vec![target];
                    words.extend_from_slice(args);
                    return self.dispatch_terminal(&words, stdin, DispatchMode::External, None);
                }
                return self.run_vfs_script(
                    &target, args, stdin, true, false, None, true, false, false, false, false, false,
                    false, false, cmd, None,
                );
            }
            Ok(None) => {}
        }

        if self.allow_unported_fallback {
            return Err(EvalError::UnportedCommand(cmd.to_string()));
        }

        self.launch_failed = true;
        let displayed = format_diagnostic_command_name(cmd, is_select_byte_locale(self.env));
        Ok(BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{}{displayed}: command not found\n", self.diag_prefix()),
            exit_code: 127,
        })
    }

    fn search_command_path(
        &self,
        name: &str,
        default_path: bool,
    ) -> Result<Option<String>, BuiltinOutcome> {
        if name.is_empty() {
            return Ok(None);
        }
        let path_opt = if default_path {
            Some("/bin:/usr/bin")
        } else {
            effective_path_env(self.env)
        };
        let mut denied: Option<BuiltinOutcome> = None;
        for target in path_targets(path_opt, name, self.budget) {
            let resolved = absolute_operand(self.cwd, &target);
            if self.is_virtual_executable_path(&resolved) {
                return Ok(Some(target));
            }
            if let Ok(st) = shell_stat(self.fs.as_ref(), self.budget, &resolved, true) {
                if st.kind != crate::vfs::VfsEntryKind::File {
                    continue;
                }
                if (st.mode & 0o111) != 0 {
                    return Ok(Some(target));
                }
                if denied.is_none() {
                    denied = Some(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{}{target}: Permission denied\n", self.diag_prefix()),
                        exit_code: 126,
                    });
                }
            }
        }
        if let Some(d) = denied {
            return Err(d);
        }
        Ok(None)
    }

    fn capture_caller_frame(&self, routine: &str) -> CallerFrame {
        let name = self
            .caller_frames
            .first()
            .map(|f| f.routine.clone())
            .or_else(|| {
                if self.caller_top_level {
                    Some("main".to_string())
                } else {
                    None
                }
            });
        let file = if name.is_none() {
            "NULL".to_string()
        } else {
            self.script_name
                .clone()
                .unwrap_or_else(|| "shell".to_string())
        };
        CallerFrame {
            line: self.current_line.max(1),
            name,
            file,
            routine: routine.to_string(),
        }
    }

    fn builtin_caller(&self, args: &[String]) -> BuiltinOutcome {
        if self.caller_frames.is_empty() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 1,
            };
        }
        let terminated = args.first().map(|s| s.as_str()) == Some("--");
        let operand = args.get(if terminated { 1 } else { 0 });
        let invalid = |value: &str, reason: &str| BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("caller: {value}: {reason}\ncaller: usage: caller [expr]\n"),
            exit_code: 2,
        };
        let mut index = 0usize;
        if let Some(op) = operand {
            if !terminated && op.starts_with('-') && op != "-" {
                let prefix: String = op.chars().take(2).collect();
                return invalid(&prefix, "invalid option");
            }
            let text = op.trim();
            let negative = text.starts_with('-');
            let offset = if negative || text.starts_with('+') {
                1
            } else {
                0
            };
            let maximum: u128 = if negative {
                9223372036854775808u128
            } else {
                9223372036854775807u128
            };
            if offset == text.len() {
                return invalid(op, "invalid number");
            }
            let mut value: u128 = 0;
            for b in text[offset..].bytes() {
                if !b.is_ascii_digit() {
                    let reason = if op.starts_with("0x") {
                        "invalid hex number"
                    } else if op.len() > 1
                        && op.as_bytes()[0] == b'0'
                        && op.as_bytes()[1].is_ascii_digit()
                    {
                        "invalid octal number"
                    } else {
                        "invalid number"
                    };
                    return invalid(op, reason);
                }
                value = value.saturating_mul(10).saturating_add((b - b'0') as u128);
                if value > maximum {
                    return invalid(op, "invalid number");
                }
            }
            if (negative && value != 0) || value > 9007199254740991u128 {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 1,
                };
            }
            index = value as usize;
        }
        let Some(frame) = self.caller_frames.get(index) else {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 1,
            };
        };
        if operand.is_some() && frame.name.is_none() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 1,
            };
        }
        let output = if operand.is_none() {
            format!("{} {}\n", frame.line, frame.file)
        } else {
            format!(
                "{} {} {}\n",
                frame.line,
                frame.name.as_deref().unwrap_or(""),
                frame.file
            )
        };
        BuiltinOutcome {
            stdout: output,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn is_shell_builtin_name(target: &str) -> bool {
        SHELL_BUILTINS.contains(&target)
    }

    fn is_shell_keyword(target: &str) -> bool {
        SHELL_KEYWORDS.contains(&target)
    }

    fn is_implemented_builtin_name(target: &str) -> bool {
        Self::is_shell_builtin_name(target) && !matches!(target, "echo" | "printf" | "test" | "[")
    }

    fn is_registered_command_name(&self, target: &str) -> bool {
        matches!(target, "echo" | "printf" | "test" | "[")
            || crate::commands::search::is_external_command(target)
            || self.custom_commands.contains_key(target)
    }

    fn virtual_executable_name(&self, resolved_path: &str) -> Option<String> {
        if resolved_path.ends_with('/')
            || resolved_path.ends_with("/.")
            || resolved_path.ends_with("/..")
        {
            return None;
        }
        let norm = resolve_posix_path("/", resolved_path);
        let Some(slash) = norm.rfind('/') else {
            return None;
        };
        let dir = &norm[..slash];
        let name = &norm[slash + 1..];
        if matches!(name, "zsh" | "bash" | "sh") && matches!(dir, "/bin" | "/usr/bin" | "/tmp") {
            return Some(name.to_string());
        }
        if dir != "/bin" && dir != "/usr/bin" {
            return None;
        }
        if self.is_registered_command_name(name)
            || matches!(
                name,
                "true" | "false" | "pwd" | "kill" | "bash" | "sh" | "zsh"
            )
        {
            Some(name.to_string())
        } else {
            None
        }
    }

    fn is_virtual_executable_path(&self, resolved_path: &str) -> bool {
        self.virtual_executable_name(resolved_path).is_some()
    }

    fn search_discovery_paths(
        &self,
        name: &str,
        show_all: bool,
        default_path: bool,
    ) -> Vec<String> {
        if name.is_empty() {
            return Vec::new();
        }
        let mut matches = Vec::new();
        let mut non_executable = None;
        let path_opt = if default_path {
            Some("/bin:/usr/bin")
        } else {
            effective_path_env(self.env)
        };
        for target in path_targets(path_opt, name, self.budget) {
            let resolved = absolute_operand(self.cwd, &target);
            if self.is_virtual_executable_path(&resolved) {
                matches.push(target);
                if !show_all {
                    break;
                }
                continue;
            }
            if let Ok(st) = shell_stat(self.fs.as_ref(), self.budget, &resolved, true)
                && st.kind == crate::vfs::VfsEntryKind::File
            {
                if (st.mode & 0o111) != 0 {
                    matches.push(target);
                    if !show_all {
                        break;
                    }
                } else if non_executable.is_none() {
                    non_executable = Some(target);
                }
            }
        }
        if matches.is_empty()
            && !show_all
            && !name.contains('/')
            && path_opt.is_some_and(|path| !path.is_empty())
            && !self.get_shopt_enabled("posix", true)
            && let Some(path) = non_executable
        {
            matches.push(path);
        }
        matches
    }

    #[allow(clippy::too_many_arguments)]
    fn run_discovery(
        &self,
        invoked: &str,
        targets: &[String],
        mode: &str,
        show_all: bool,
        skip_functions: bool,
        force_path: bool,
        default_path: bool,
    ) -> BuiltinOutcome {
        let is_command = invoked == "command";
        let mut found = 0usize;
        let mut out = String::new();
        let mut stderr = String::new();

        for name in targets {
            let mut matches: Vec<(&'static str, String)> = Vec::new();
            if !force_path && !(show_all && mode == "path") {
                if Self::is_shell_keyword(name) {
                    matches.push(("keyword", name.clone()));
                }
                if !skip_functions && self.functions.contains_key(name) {
                    matches.push(("function", name.clone()));
                }
                if !self.is_builtin_disabled(name) && Self::is_implemented_builtin_name(name) {
                    matches.push(("builtin", name.clone()));
                } else if !self.is_builtin_disabled(name) && self.is_registered_command_name(name) {
                    matches.push(("command", name.clone()));
                } else if matches!(name.as_str(), "bash" | "sh" | "zsh") {
                    matches.push(("interpreter", name.clone()));
                }
            }
            if !show_all && matches.len() > 1 {
                matches.truncate(1);
            }
            if mode == "path"
                && matches.first().is_some_and(|(k, _)| {
                    (*k == "command" && !Self::is_shell_builtin_name(name)) || *k == "interpreter"
                })
            {
                matches.clear();
            }
            if show_all || matches.is_empty() {
                let is_posix = self
                    .env
                    .get("\0set_posix")
                    .map(|v| v == "1")
                    .unwrap_or(false);
                let absolute = is_command && mode == "describe";
                let cached = (!show_all)
                    .then(|| cached_command_path(name, self.cwd, self.env, self.fs.as_ref(), self.budget))
                    .flatten();
                let paths = if let Some(path) = cached {
                    vec![path]
                } else {
                    self.search_discovery_paths(name, show_all, default_path)
                };
                for mut path in paths {
                    if (absolute || is_posix) && !name.contains('/') && !path.starts_with('/') {
                        let rel = if absolute {
                            path.strip_prefix("./").unwrap_or(&path)
                        } else {
                            path.as_str()
                        };
                        path = if self.cwd == "/" {
                            format!("/{rel}")
                        } else {
                            format!("{}/{rel}", self.cwd)
                        };
                    }
                    matches.push(("file", path));
                }
            }
            if matches.is_empty() {
                if mode == "describe" {
                    stderr.push_str(&format!(
                        "{}{invoked}: {name}: not found\n",
                        self.diag_prefix()
                    ));
                }
                continue;
            }
            found += 1;
            for (kind, m_name) in matches {
                if mode == "path" && kind != "file" {
                    continue;
                }
                if mode == "kind" {
                    let k = if kind == "command" {
                        if Self::is_shell_builtin_name(name) {
                            "builtin"
                        } else {
                            "file"
                        }
                    } else if kind == "interpreter" {
                        "file"
                    } else {
                        kind
                    };
                    out.push_str(&format!("{k}\n"));
                } else if mode == "name" || mode == "path" {
                    out.push_str(&format!("{m_name}\n"));
                } else if kind == "function" {
                    if let Some(body) = self.functions.get(name) {
                        out.push_str(&format!(
                            "{name} is a function\n{}",
                            format_function_display(name, body)
                        ));
                    }
                } else {
                    let desc = match kind {
                        "keyword" => "a shell keyword",
                        "builtin" => "a shell builtin",
                        "command" => "a registered command",
                        "interpreter" => "a virtual shell interpreter",
                        _ => m_name.as_str(),
                    };
                    out.push_str(&format!("{name} is {desc}\n"));
                }
            }
        }

        let ok = if is_command {
            found > 0 || targets.is_empty()
        } else {
            found == targets.len()
        };
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code: if ok { 0 } else { 1 },
        }
    }

    fn builtin_type(&self, args: &[String]) -> BuiltinOutcome {
        let mut mode = "describe";
        let mut show_all = false;
        let mut skip_functions = false;
        let mut force_path = false;
        let mut idx = 0usize;
        while idx < args.len() && args[idx].starts_with('-') && args[idx] != "-" {
            let opt = &args[idx];
            if opt == "--" {
                idx += 1;
                break;
            }
            for ch in opt[1..].chars() {
                match ch {
                    'a' => show_all = true,
                    'f' => skip_functions = true,
                    't' => mode = "kind",
                    'p' => mode = "path",
                    'P' => {
                        mode = "path";
                        force_path = true;
                    }
                    _ => {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("type: {opt}: unsupported option\n"),
                            exit_code: 2,
                        };
                    }
                }
            }
            idx += 1;
        }
        self.run_discovery(
            "type",
            &args[idx..],
            mode,
            show_all,
            skip_functions,
            force_path,
            false,
        )
    }

    fn build_child_process_env(&self, sub_cwd: &str, arg0: &str) -> BTreeMap<String, String> {
        let mut sub_env = BTreeMap::new();
        for (k, v) in self.env.iter() {
            if k == "\0umask"
                || k.starts_with("\0trap_inherited_ignored__")
                || k == "\0epoch_realtime_sec"
            {
                sub_env.insert(k.clone(), v.clone());
            } else if super::is_exported_scalar(self.env, k) {
                sub_env.insert(k.clone(), v.clone());
                sub_env.insert(format!("\0attr__{k}"), "x".to_string());
            }
        }
        for (k, v) in &self.traps {
            if v.is_empty() && !matches!(k.as_str(), "EXIT" | "ERR" | "DEBUG" | "RETURN") {
                sub_env.insert(format!("\0trap_inherited_ignored__{k}"), "1".to_string());
            }
        }
        sub_env.insert("PWD".to_string(), sub_cwd.to_string());
        sub_env.insert("\0attr__PWD".to_string(), "x".to_string());
        let optind_exported = sub_env.contains_key("OPTIND");
        if !optind_exported {
            sub_env.insert("\0unexported__OPTIND".to_string(), "1".to_string());
        }
        sub_env.insert("OPTIND".to_string(), "1".to_string());
        sub_env.insert("\0attr__OPTIND".into(), if optind_exported { "ix" } else { "i" }.into());
        sub_env.insert("\0getopts_int".into(), "1".into());
        sub_env.insert("\0getopts_index".to_string(), "0".to_string());
        sub_env.insert("OPTERR".to_string(), "1".to_string());
        sub_env.insert("\0unexported__OPTERR".to_string(), "1".to_string());
        sub_env.remove("\0attr__OPTERR");
        if !sub_env.contains_key("BASH_ARGV0") { sub_env.insert("\0unexported__BASH_ARGV0".into(), "1".into()); }
        sub_env.insert("BASH_ARGV0".into(), arg0.to_string());
        sub_env.insert("\0bash_argv0_initialized".into(), "1".into());
        sub_env.insert("0".to_string(), arg0.to_string());
        if let Some(parent) = self.env.get("\0exec_parent_pid") {
            sub_env.insert("\0parent_pid".into(), parent.clone());
        } else {
            sub_env.insert("\0parent_pid".into(), self.env.get("BASHPID").or_else(|| self.env.get("$")).cloned().unwrap_or_else(|| "1".into()));
        }
        initialize_shell_variables(&mut sub_env);
        sub_env
    }

    fn run_sub_shell_command(
        &mut self,
        invoked_cmd: &str,
        argv0_override: Option<&str>,
        args: &[String],
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let mut idx = 0usize;
        let mut allexport = false;
        let mut errexit = false;
        let mut noclobber = false;
        let mut physical = false;
        let mut nounset = false;
        let mut pipefail = false;
        let mut noexec = false;
        let mut noglob = false;
        let mut braceexpand: Option<bool> = None;
        let mut hashall = true;
        let mut command_string = false;
        let mut standard_input = false;

        let loaded_source = if let Some(path) = self.env.remove("\0shebang_loaded_path") {
            self.env
                .remove("\0shebang_loaded_source")
                .map(|source| (path, source))
        } else {
            None
        };

        while idx < args.len() {
            let a = &args[idx];
            if !a.starts_with('-') && !a.starts_with('+') {
                break;
            }
            idx += 1;
            if a == "--" || a == "-" {
                break;
            }
            if a == "--version" {
                return Ok(BuiltinOutcome {
                    stdout: "safe-bash (poe-code)\n".to_string(),
                    stderr: String::new(),
                    exit_code: 0,
                });
            }
            if matches!(a.as_str(), "--login" | "--norc" | "--noprofile" | "--posix") {
                continue;
            }
            let on = a.starts_with('-');
            if (a == "-o" || a == "+o")
                && let Some(opt_name) = args.get(idx)
                && matches!(
                    opt_name.as_str(),
                    "allexport"
                        | "braceexpand"
                        | "hashall"
                        | "errexit"
                        | "noclobber"
                        | "noexec"
                        | "noglob"
                        | "nounset"
                        | "pipefail"
                        | "physical"
                )
            {
                match opt_name.as_str() {
                    "allexport" => allexport = on,
                    "braceexpand" => braceexpand = Some(on),
                    "hashall" => hashall = on,
                    "errexit" => errexit = on,
                    "noclobber" => noclobber = on,
                    "noexec" => noexec = on,
                    "noglob" => noglob = on,
                    "nounset" => nounset = on,
                    "pipefail" => pipefail = on,
                    "physical" => physical = on,
                    _ => {}
                }
                idx += 1;
                continue;
            }
            let flags = &a[1..];
            let valid_flags = !flags.is_empty()
                && flags.chars().all(|ch| {
                    matches!(ch, 'a' | 'B' | 'e' | 'C' | 'n' | 'f' | 'h' | 'u' | 'P')
                        || (on && matches!(ch, 'c' | 's' | 'l' | 'i'))
                });
            if !valid_flags {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "{invoked_cmd}: {a}: unsupported option; supported flags are -c, -s, +/-a, +/-e, +/-u, +/-n, +/-B, +/-f, +/-h, +/-C, +/-P and +/-o allexport, braceexpand, errexit, hashall, noclobber, noexec, noglob, nounset, physical, pipefail\n"
                    ),
                    exit_code: 2,
                });
            }
            for ch in flags.chars() {
                match ch {
                    'c' => command_string = true,
                    's' => standard_input = true,
                    'a' => allexport = on,
                    'B' => braceexpand = Some(on),
                    'h' => hashall = on,
                    'e' => errexit = on,
                    'C' => noclobber = on,
                    'P' => physical = on,
                    'n' => noexec = on,
                    'f' => noglob = on,
                    'u' => nounset = on,
                    _ => {}
                }
            }
        }

        if !command_string && !standard_input && idx < args.len() {
            let file_arg = &args[idx];
            let file_args = &args[idx + 1..];
            return self.run_vfs_script(
                file_arg,
                file_args,
                stdin,
                false,
                errexit,
                braceexpand,
                hashall,
                noexec,
                nounset,
                pipefail,
                allexport,
                noclobber,
                noglob,
                physical,
                invoked_cmd,
                loaded_source,
            );
        }

        let script_source = if command_string {
            let Some(cs) = args.get(idx).cloned() else {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{invoked_cmd}: -c: option requires an argument\n"),
                    exit_code: 2,
                });
            };
            idx += 1;
            Some(cs)
        } else {
            None
        };

        let arg0 = if command_string && idx < args.len() {
            let a0 = args[idx].clone();
            idx += 1;
            a0
        } else {
            argv0_override.unwrap_or(invoked_cmd).to_string()
        };

        if noexec && let Some(ref cs) = script_source {
            return match validate_basic_syntax(cs) {
                Ok(()) => Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                }),
                Err(e) => Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format_syntax_diagnostic(&format!("{arg0}: -c"), 0, cs, &e, true),
                    exit_code: 2,
                }),
            };
        }

        let mut sub_cwd = self.cwd.clone();
        let mut sub_env = self.build_child_process_env(&sub_cwd, &arg0);
        if invoked_cmd == "sh" {
            sub_env.insert("\0set_posix".to_string(), "1".to_string());
        }
        self.budget
            .enter_substitution()
            .map_err(EvalError::Budget)?;
        let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
        sub.traps.retain(|k, v| {
            v.is_empty() && !matches!(k.as_str(), "EXIT" | "ERR" | "DEBUG" | "RETURN")
        });
        sub.inactive_traps.clear();
        sub.func_trap_snapshots.clear();
        sub.source_debug_snapshots.clear();
        sub.source_depth = 0;
        sub.func_stack.clear();
        sub.sync_funcname();
        sub.subshell_environment = false;
        sub.input_mode = if command_string { InputMode::CommandString } else { InputMode::Script };
        sub.env.remove("BASH_SUBSHELL");
        sub.env.remove("\0unexported__BASH_SUBSHELL");
        sub.env.remove("!");
        let parent_job_keys: Vec<String> = sub
            .env
            .keys()
            .filter(|k| k.starts_with("\0parent_job_"))
            .cloned()
            .collect();
        for k in parent_job_keys {
            sub.env.remove(&k);
        }
        sub.apply_set_option("allexport", allexport);
        sub.apply_set_option("braceexpand", braceexpand.unwrap_or(true));
        sub.apply_set_option("hashall", hashall);
        sub.apply_set_option("errexit", errexit);
        sub.apply_set_option("noclobber", noclobber);
        sub.apply_set_option("physical", physical);
        sub.apply_set_option("noexec", noexec);
        sub.apply_set_option("noglob", noglob);
        sub.apply_set_option("nounset", nounset);
        sub.apply_set_option("pipefail", pipefail);
        sub.in_condition = false;
        sub.script_name = Some(arg0.clone());
        sub.current_line = 1;
        if command_string {
            sub.syntax_contexts.push((format!("{arg0}: -c"), 0, true));
        }
        sub.pos_args = args[idx..].to_vec();
        sub.functions = self
            .functions
            .iter()
            .filter(|(k, _)| self.exported_functions.contains(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();

        if let Some(cs) = script_source {
            if let Err(e) = sub.budget.add_source_bytes(stream_byte_len(cs.as_str())) {
                self.budget.leave_substitution();
                return Err(EvalError::Budget(e));
            }
            let res = sub.eval_script_units(&cs, stdin);
            self.budget.leave_substitution();
            match res {
                Ok(mut out) => {
                    out.exit_code = sub.exit_requested.unwrap_or(out.exit_code);
                    sub.last_exit = out.exit_code;
                    sub.run_exit_trap_if_needed(&mut out);
                    sub.close_child_outputs(&mut out, stdin);
                    out.exit_code = sub.exit_requested.unwrap_or(out.exit_code);
                    Ok(out)
                }
                Err(EvalError::Syntax(msg)) => {
                    let code = if msg.starts_with("__exit127__") {
                        127
                    } else {
                        2
                    };
                    let mut out = BuiltinOutcome {
                        stdout: String::new(),
                        stderr: sub.format_active_syntax_diagnostic(&cs, &msg),
                        exit_code: code,
                    };
                    sub.last_exit = code;
                    sub.exit_requested = Some(code);
                    sub.run_exit_trap_if_needed(&mut out);
                    sub.close_child_outputs(&mut out, stdin);
                    Ok(out)
                }
                Err(other) => Err(other),
            }
        } else {
            let mut res = sub.eval_stdin_stream(stdin, &arg0, &self.diag_prefix());
            if let Ok(out) = &mut res {
                sub.close_child_outputs(out, stdin);
            }
            self.budget.leave_substitution();
            res
        }
    }

    fn eval_stdin_stream(
        &mut self,
        stdin: &mut String,
        arg0: &str,
        caller: &str,
    ) -> Result<BuiltinOutcome, EvalError> {
        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut last_code = 0;
        let mut unit_buf = String::new();
        let mut unit_start_line = 0usize;
        let mut total_parse_units = 0usize;

        loop {
            let budget = self.budget;
            let line = match self
                .read_delimited_record(0, stdin, b'\n', |n, _| budget.add_source_bytes(n))
            {
                Ok(line) => line,
                Err(error) => {
                    budget.check_exceeded().map_err(EvalError::Budget)?;
                    budget.check_cancelled().map_err(EvalError::Budget)?;
                    stderr.push_str(&format!("{caller}{error}\n"));
                    last_code = 1;
                    break;
                }
            };
            let eof = line.is_none();
            if let Some(line_bytes) = line {
                let decoded = match Self::decode_script_bytes(&line_bytes, arg0) {
                    Ok(s) => s,
                    Err(mut err_out) => {
                        let line_no = unit_start_line + unit_buf.matches('\n').count() + 1;
                        err_out.stdout = stdout;
                        err_out.stderr =
                            format!("{stderr}{arg0}: line {line_no}: {}", err_out.stderr);
                        self.last_exit = err_out.exit_code;
                        self.exit_requested = Some(err_out.exit_code);
                        self.run_exit_trap_if_needed(&mut err_out);
                        return Ok(err_out);
                    }
                };
                unit_buf.push_str(&decoded);
            }

            if !eof
                && is_incomplete_shell_unit_with_extglob(
                    &unit_buf,
                    &self.active_alias_map(),
                    self.extglob_enabled(),
                )
            {
                continue;
            }

            if !unit_buf.is_empty() {
                let ast = match self.parse_with_current_aliases(&unit_buf, unit_start_line) {
                    Ok(a) => a,
                    Err(syn_err) => {
                        stderr.push_str(&format_syntax_diagnostic(
                            arg0,
                            unit_start_line,
                            &unit_buf,
                            &syn_err,
                            true,
                        ));
                        self.last_exit = 2;
                        self.exit_requested = Some(2);
                        let mut out = BuiltinOutcome {
                            stdout,
                            stderr,
                            exit_code: 2,
                        };
                        self.run_exit_trap_if_needed(&mut out);
                        return Ok(out);
                    }
                };
                let parse_units: usize = ast.lists.iter().map(|l| 1 + l.rest.len()).sum();
                total_parse_units += parse_units;
                if total_parse_units > self.budget.limits.max_parse_units {
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxParseUnits ({})",
                        self.budget.limits.max_parse_units
                    )));
                }
                if !self.noexec && !ast.lists.is_empty() {
                    let unit_out = self.eval_script(&ast, stdin)?;
                    stdout.push_str(&unit_out.stdout);
                    stderr.push_str(&unit_out.stderr);
                    last_code = unit_out.exit_code;
                }
                unit_start_line += unit_buf.matches('\n').count();
                unit_buf.clear();

                if std::mem::take(&mut self.discard_requested) {
                    self.exit_requested = None;
                    continue;
                }
                if self.exit_requested.is_some()
                    || self.return_requested.is_some()
                    || self.break_count > 0
                    || self.continue_count > 0
                    || crate::commands::is_timeout_expired()
                    || (self.errexit && !self.in_condition && last_code != 0)
                {
                    break;
                }
            }

            if eof {
                break;
            }
        }

        let mut out = BuiltinOutcome {
            stdout,
            stderr,
            exit_code: self.exit_requested.unwrap_or(last_code),
        };
        self.last_exit = out.exit_code;
        self.run_exit_trap_if_needed(&mut out);
        out.exit_code = self.exit_requested.unwrap_or(out.exit_code);
        Ok(out)
    }

    fn read_script_file(&self, path: &str, regular: bool, executable: bool) -> Result<Vec<u8>, String> {
        let fs = self.fs.as_ref();
        let options = self.budget.fuse_path_options(path)?;
        let controls = &options.operation;
        let mut resolved = resolve_fuse_path(fs, &stream_string_to_bytes(path), &options)?;
        let admit = |st: &crate::vfs::FileStat| {
            if st.kind == crate::vfs::VfsEntryKind::Directory {
                Err("EISDIR: is a directory".to_string())
            } else if regular && st.mode & 0o170000 != 0o100000 {
                Err("ENOEXEC: not a regular file".to_string())
            } else if st.mode & 0o444 == 0 || executable && st.mode & 0o111 == 0 {
                Err("EACCES: Permission denied".to_string())
            } else {
                Ok(())
            }
        };
        if let Err(error) = admit(&resolved.entry.stat.metadata) {
            return combine_cleanup(Err(error), resolved.forget());
        }
        let mut file = run_fuse_future(open_resolved(fs, resolved, &FuseOpenOptions {
            access: FuseAccess::Read, write_operation: None, special: None, synchronization: None,
        }, controls))?;
        if let Err(error) = admit(&file.path.entry.stat.metadata) {
            return combine_cleanup(Err(error), file.release(&Default::default()));
        }
        let reading = self.read_shell_bytes(file.path.entry.ino, file.fh, true);
        combine_cleanup(reading, file.release(&Default::default()))
    }

    fn read_shell_bytes(
        &self,
        ino: crate::vfs::fuse::FuseInode,
        fh: crate::vfs::fuse::FuseFileHandle,
        source: bool,
    ) -> Result<Vec<u8>, String> {
        let controls = FuseOptions { cancel: Some(&self.budget.cancel_token), ..Default::default() };
        let mut bytes = Vec::new();
        loop {
            controls.check()?;
            self.budget.tick_fs_op()?;
            let remaining = self.budget.limits.max_input_bytes.saturating_sub(bytes.len());
            let maximum = remaining.saturating_add(1).min(65536);
            let chunk = self.fs.read(ino, fh, bytes.len() as u64, maximum, &controls)?;
            controls.check()?;
            if chunk.len() > maximum {
                return Err("EIO: script read exceeded requested length".into());
            }
            if chunk.len() > remaining {
                return Err(self.budget.record_exceeded(crate::budget::ShellLimits::limit_error(
                    "maxInputBytes", self.budget.limits.max_input_bytes,
                )));
            }
            if chunk.is_empty() { break; }
            if source { self.budget.add_source_bytes(chunk.len())?; }
            bytes.try_reserve(chunk.len()).map_err(|_| "ENOMEM: reading shell script")?;
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    fn decode_script_bytes(bytes: &[u8], name: &str) -> Result<String, BuiltinOutcome> {
        if bytes
            .iter()
            .any(|&b| b < 9 || (b > 10 && b < 13) || (b > 13 && b < 32) || b == 127)
        {
            return Err(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{name}: cannot execute binary script\n"),
                exit_code: 126,
            });
        }
        let stripped = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
        match std::str::from_utf8(stripped) {
            Ok(s) => Ok(crate::vfs::shell_text(s).into_owned()),
            Err(_) => Err(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{name}: cannot execute binary or non-UTF-8 script\n"),
                exit_code: 126,
            }),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn run_vfs_script(
        &mut self,
        target: &str,
        args: &[String],
        stdin: &mut String,
        direct: bool,
        mut errexit: bool,
        braceexpand: Option<bool>,
        hashall: bool,
        noexec: bool,
        nounset: bool,
        pipefail: bool,
        allexport: bool,
        noclobber: bool,
        noglob: bool,
        physical: bool,
        invoked_cmd: &str,
        loaded_source: Option<(String, String)>,
    ) -> Result<BuiltinOutcome, EvalError> {
        if target.is_empty() {
            self.launch_failed = direct;
            let prefix = if direct {
                self.diag_prefix()
            } else {
                String::new()
            };
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}{invoked_cmd}: : No such file or directory\n"),
                exit_code: 127,
            });
        }
        self.budget
            .enter_substitution()
            .map_err(EvalError::Budget)?;
        self.budget.leave_substitution();
        let path = absolute_operand(self.cwd, target);
        let mut source_bytes: Option<Vec<u8>> = None;
        let first_or_full_source: String;
        let mut interpreter_profile: Option<&'static str> = None;
        let diag_pfx = if direct {
            self.diag_prefix()
        } else {
            String::new()
        };

        if let Some((ref lp, ref ls)) = loaded_source
            && lp == &path
        {
            first_or_full_source = ls.clone();
        } else {
            let bytes = match self.read_script_file(&path, true, direct) {
                Ok(bytes) => bytes,
                Err(error) => {
                    self.budget.check_cancelled().map_err(EvalError::Budget)?;
                    self.launch_failed = direct;
                    let (exit_code, message) = match error.split(':').next() {
                        Some("ENOTDIR") => (126, "Not a directory"),
                        Some("EISDIR") => (126, "Is a directory"),
                        Some("EACCES") => (126, "Permission denied"),
                        Some("ENOEXEC") => (126, "not a regular file"),
                        Some("ENOENT") => (127, "No such file or directory"),
                        _ => (126, error.as_str()),
                    };
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{diag_pfx}{target}: {message}\n"),
                        exit_code,
                    });
                }
            };
            first_or_full_source = if direct && bytes.starts_with(b"#!") {
                let nl = bytes
                    .iter()
                    .position(|&b| b == b'\n')
                    .unwrap_or(bytes.len());
                match Self::decode_script_bytes(&bytes[..nl], target) {
                    Ok(s) => s,
                    Err(mut out) => {
                        self.launch_failed = direct;
                        out.stderr = format!("{diag_pfx}{}", out.stderr);
                        return Ok(out);
                    }
                }
            } else {
                match Self::decode_script_bytes(&bytes, target) {
                    Ok(s) => s,
                    Err(mut out) => {
                        self.launch_failed = direct;
                        out.stderr = format!("{diag_pfx}{}", out.stderr);
                        return Ok(out);
                    }
                }
            };
            source_bytes = Some(bytes);
        }

        if direct && first_or_full_source.starts_with("#!") {
            let first_line = first_or_full_source.lines().next().unwrap_or("");
            let interpreter = first_line[2..].trim_matches(|c| c == ' ' || c == '\t');
            if interpreter == "/usr/bin/env"
                || interpreter.starts_with("/usr/bin/env ")
                || interpreter.starts_with("/usr/bin/env\t")
            {
                let opt_arg = if interpreter.len() > "/usr/bin/env".len() {
                    Some(
                        interpreter["/usr/bin/env".len()..]
                            .trim_start_matches(|c| c == ' ' || c == '\t')
                            .to_string(),
                    )
                } else {
                    None
                };
                let full_src = if let Some(ref b) = source_bytes {
                    match Self::decode_script_bytes(b, target) {
                        Ok(s) => s,
                        Err(mut out) => {
                            self.launch_failed = direct;
                            out.stderr = format!("{diag_pfx}{}", out.stderr);
                            return Ok(out);
                        }
                    }
                } else {
                    first_or_full_source.clone()
                };
                let mut words = vec!["env".to_string()];
                if let Some(a) = opt_arg {
                    words.push(a);
                }
                words.push(target.to_string());
                words.extend(args.iter().cloned());
                self.env
                    .insert("\0shebang_loaded_path".to_string(), path.clone());
                self.env
                    .insert("\0shebang_loaded_source".to_string(), full_src);
                let res = self.dispatch_words(&words, stdin, DispatchMode::EnvShebang);
                self.env.remove("\0shebang_loaded_path");
                self.env.remove("\0shebang_loaded_source");
                return res;
            }

            let shell_match = interpreter
                .strip_prefix("/bin/")
                .or_else(|| interpreter.strip_prefix("/usr/bin/"))
                .and_then(|rest| {
                    for sh_name in ["bash", "sh", "zsh"] {
                        if let Some(after) = rest.strip_prefix(sh_name) {
                            if after.is_empty() {
                                return Some((sh_name, None));
                            }
                            if after.starts_with(' ') || after.starts_with('\t') {
                                let flag_s = after.trim_start_matches(|c| c == ' ' || c == '\t');
                                if (flag_s.starts_with('-') || flag_s.starts_with('+'))
                                    && flag_s.len() > 1
                                    && flag_s[1..].chars().all(|c| c == 'e')
                                {
                                    return Some((sh_name, Some(flag_s.starts_with('-'))));
                                }
                            }
                        }
                    }
                    None
                });

            if let Some((sh_name, err_flag)) = shell_match {
                interpreter_profile = Some(if sh_name == "sh" { "sh" } else { "bash" });
                if let Some(ef) = err_flag {
                    errexit = ef;
                }
            } else {
                let split_idx = interpreter.find([' ', '\t']);
                let executable = match split_idx {
                    Some(i) => &interpreter[..i],
                    None => interpreter,
                };
                let (directory, name) = match executable.rfind('/') {
                    Some(slash) => (&executable[..slash], &executable[slash + 1..]),
                    None => ("", executable),
                };
                if (directory != "/bin" && directory != "/usr/bin")
                    || matches!(name, "sh" | "bash" | "zsh")
                    || !self.is_registered_command_name(name)
                {
                    self.launch_failed = true;
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{diag_pfx}{target}: unsupported interpreter: {interpreter}\n"
                        ),
                        exit_code: 126,
                    });
                }
                let argument = split_idx
                    .map(|i| interpreter[i..].trim_start_matches(|c| c == ' ' || c == '\t'))
                    .filter(|s| !s.is_empty());
                let mut words = vec![name.to_string()];
                if let Some(arg) = argument {
                    words.push(arg.to_string());
                }
                words.push(target.to_string());
                words.extend(args.iter().cloned());
                self.budget
                    .enter_substitution()
                    .map_err(EvalError::Budget)?;
                let res = self.dispatch_words(&words, stdin, DispatchMode::BypassFunctions);
                self.budget.leave_substitution();
                return res;
            }
        }

        let full_source = if let Some(ref b) = source_bytes {
            match Self::decode_script_bytes(b, target) {
                Ok(s) => s,
                Err(mut out) => {
                    self.launch_failed = direct;
                    out.stderr = format!("{diag_pfx}{}", out.stderr);
                    return Ok(out);
                }
            }
        } else {
            first_or_full_source
        };

        if noexec {
            return match validate_basic_syntax(&full_source) {
                Ok(()) => Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                }),
                Err(e) => Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{target}: {e}\n"),
                    exit_code: 2,
                }),
            };
        }

        let mut sub_cwd = self.cwd.clone();
        let use_posix = if direct {
            match interpreter_profile {
                Some("sh") => true,
                Some(_) => false,
                None => self.env.get("\0set_posix").is_some_and(|v| v == "1"),
            }
        } else {
            invoked_cmd == "sh"
        };
        let mut sub_env = self.build_child_process_env(&sub_cwd, target);
        if use_posix {
            sub_env.insert("\0set_posix".to_string(), "1".to_string());
        }

        let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
        sub.traps.retain(|k, v| {
            v.is_empty() && !matches!(k.as_str(), "EXIT" | "ERR" | "DEBUG" | "RETURN")
        });
        sub.inactive_traps.clear();
        sub.func_trap_snapshots.clear();
        sub.source_debug_snapshots.clear();
        sub.source_depth = 0;
        sub.pos_args = args.to_vec();
        sub.caller_frames.clear();
        sub.caller_top_level = true;
        sub.script_name = Some(target.to_string());
        sub.current_line = 1;
        sub.func_stack.clear();
        sub.sync_funcname();
        sub.subshell_environment = false;
        sub.input_mode = InputMode::Script;
        sub.env.remove("BASH_SUBSHELL");
        sub.env.remove("\0unexported__BASH_SUBSHELL");
        sub.env.remove("!");
        let parent_job_keys: Vec<String> = sub
            .env
            .keys()
            .filter(|k| k.starts_with("\0parent_job_"))
            .cloned()
            .collect();
        for k in parent_job_keys {
            sub.env.remove(&k);
        }
        sub.apply_set_option("allexport", allexport);
        sub.apply_set_option("braceexpand", braceexpand.unwrap_or(true));
        sub.apply_set_option("hashall", hashall);
        sub.apply_set_option("errexit", errexit);
        sub.apply_set_option("noclobber", noclobber);
        sub.apply_set_option("physical", physical);
        sub.apply_set_option("noexec", noexec);
        sub.apply_set_option("noglob", noglob);
        sub.apply_set_option("nounset", nounset);
        sub.apply_set_option("pipefail", pipefail);
        sub.in_condition = false;
        sub.functions = self
            .functions
            .iter()
            .filter(|(k, _)| self.exported_functions.contains(*k))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();

        self.budget
            .enter_substitution()
            .map_err(EvalError::Budget)?;
        let res = sub.eval_script_units(&full_source, stdin);
        self.budget.leave_substitution();
        match res {
            Ok(mut out) => {
                out.exit_code = sub.exit_requested.unwrap_or(out.exit_code);
                sub.last_exit = out.exit_code;
                sub.run_exit_trap_if_needed(&mut out);
                sub.close_child_outputs(&mut out, stdin);
                out.exit_code = sub.exit_requested.unwrap_or(out.exit_code);
                Ok(out)
            }
            Err(EvalError::Syntax(msg)) => Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{target}: {msg}\n"),
                exit_code: 2,
            }),
            Err(other) => Err(other),
        }
    }

    fn fire_return_trap(&mut self, out: &mut BuiltinOutcome) {
        if self.in_trap {
            return;
        }
        let Some(ret_handler) = self.traps.get("RETURN").cloned() else {
            return;
        };
        if ret_handler.is_empty() {
            return;
        }
        let functrace = self
            .env
            .get("\0set_functrace")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0shopt_extdebug")
                .map(|v| v == "1")
                .unwrap_or(false);
        let cur_ver = self.trap_versions.get("RETURN").copied();
        if !self.func_stack.is_empty()
            && !functrace
            && self
                .func_trap_snapshots
                .last()
                .and_then(|m| m.get("RETURN").copied())
                == cur_ver
        {
            return;
        }
        let saved_exit = out.exit_code;
        let orig_return = self.return_requested.take();
        self.last_exit = saved_exit;
        self.in_trap = true;
        let mut empty_in = String::new();
        if let Ok(trap_out) = self.eval_script_units(&ret_handler, &mut empty_in) {
            out.stdout.push_str(&trap_out.stdout);
            out.stderr.push_str(&trap_out.stderr);
        }
        self.in_trap = false;
        if let Some(exit_code) = self.exit_requested {
            out.exit_code = exit_code;
            self.last_exit = exit_code;
        } else if self.return_requested.is_some() {
            self.last_exit = saved_exit;
        } else {
            self.return_requested = orig_return;
            out.exit_code = saved_exit;
            self.last_exit = saved_exit;
        }
    }

    fn sync_option_variables(&mut self) {
        for (variable, names, set_mode) in [("SHELLOPTS", SET_OPTIONS, true), ("BASHOPTS", SHOPT_OPTIONS, false)] {
            let mut enabled: Vec<_> = names.iter().copied().filter(|name| self.get_shopt_enabled(name, set_mode)).collect();
            enabled.sort_unstable();
            if !self.env.contains_key(variable) { self.env.insert(format!("\0unexported__{variable}"), "1".into()); }
            self.env.insert(variable.into(), enabled.join(":"));
            let attributes = self.env.entry(format!("\0attr__{variable}")).or_default();
            if !attributes.contains('r') { attributes.push('r'); }
        }
    }

    fn apply_set_option(&mut self, opt: &str, enable: bool) {
        let val = if enable { "1" } else { "0" };
        match opt {
            "errexit" => {
                self.errexit = enable;
                self.env
                    .insert("\0set_errexit".to_string(), val.to_string());
            }
            "nounset" => {
                self.nounset = enable;
                self.env
                    .insert("\0set_nounset".to_string(), val.to_string());
            }
            "pipefail" => {
                self.pipefail = enable;
                self.env
                    .insert("\0set_pipefail".to_string(), val.to_string());
            }
            "noclobber" => {
                self.noclobber = enable;
                self.env
                    .insert("\0set_noclobber".to_string(), val.to_string());
            }
            "noexec" => {
                self.noexec = enable;
                self.env.insert("\0set_noexec".to_string(), val.to_string());
            }
            "xtrace" => {
                self.xtrace = enable;
                self.env.insert("\0set_xtrace".to_string(), val.to_string());
            }
            other => {
                self.env.insert(format!("\0set_{other}"), val.to_string());
            }
        }
        self.sync_option_variables();
    }

    fn builtin_set(&mut self, args: &[String]) -> BuiltinOutcome {
        const UNSUPPORTED_SET_OPTIONS: &[&str] = &[
            "emacs",
            "histexpand",
            "history",
            "ignoreeof",
            "interactive-comments",
            "keyword",
            "monitor",
            "nolog",
            "notify",
            "onecmd",
            "privileged",
            "verbose",
            "vi",
            "xtrace",
        ];
        let mut stdout = String::new();
        if args.is_empty() {
            let mut candidate_names: BTreeSet<String> = BTreeSet::new();
            for k in self.env.keys() {
                if let Some(n) = k.strip_prefix("\0attr__") {
                    if is_valid_shell_ident(n) {
                        candidate_names.insert(n.to_string());
                    }
                } else if let Some(n) = k.strip_prefix("\0declared__") {
                    if is_valid_shell_ident(n) {
                        candidate_names.insert(n.to_string());
                    }
                } else if let Some(n) = k.strip_prefix("\0assoc__") {
                    if is_valid_shell_ident(n) {
                        candidate_names.insert(n.to_string());
                    }
                } else if let Some((b, _)) = k.split_once('[') {
                    if is_valid_shell_ident(b) {
                        candidate_names.insert(b.to_string());
                    }
                } else if is_valid_shell_ident(k) {
                    candidate_names.insert(k.clone());
                }
            }
            for name in candidate_names {
                let (has_var, is_arr_assoc, is_arr, entries, _) =
                    get_var_meta_info(&name, self.env);
                if !has_var {
                    continue;
                }
                if is_arr {
                    let mut pairs = Vec::new();
                    for (k, v) in entries {
                        let qk = if is_arr_assoc {
                            bash_quote_value_mode(&k, QuoteStyle::Key, self.is_current_byte_locale())
                        } else {
                            k
                        };
                        pairs.push(format!("[{qk}]={}", bash_quote_value_mode(&v, QuoteStyle::Double, self.is_current_byte_locale())));
                    }
                    let suffix = if is_arr_assoc && !pairs.is_empty() { " " } else { "" };
                    stdout.push_str(&format!("{name}=({}{suffix})\n", pairs.join(" ")));
                } else if let Some(val) = self.env.get(&name) {
                    if val
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || "_./:@%+=,-".contains(c))
                    {
                        stdout.push_str(&format!("{name}={val}\n"));
                    } else {
                        stdout.push_str(&format!("{name}={}\n", bash_quote_value_mode(val, QuoteStyle::Double, self.is_current_byte_locale())));
                    }
                }
            }
            for (fn_name, fn_body) in &self.functions {
                stdout.push_str(&format_function_display(fn_name, fn_body));
            }
            return BuiltinOutcome {
                stdout,
                stderr: String::new(),
                exit_code: 0,
            };
        }
        let mut i = 0usize;
        while i < args.len() {
            let a = &args[i];
            if a == "--" {
                self.pos_args = args[i + 1..].to_vec();
                self.pos_args_version = self.pos_args_version.wrapping_add(1);
                break;
            } else if a == "-" {
                if i + 1 < args.len() {
                    self.pos_args = args[i + 1..].to_vec();
                    self.pos_args_version = self.pos_args_version.wrapping_add(1);
                }
                break;
            } else if (a.starts_with('-') || a.starts_with('+')) && a.len() > 1 {
                let enable = a.starts_with('-');
                let chars: Vec<char> = a[1..].chars().collect();
                for (pos, &ch) in chars.iter().enumerate() {
                    match ch {
                        'e' => self.apply_set_option("errexit", enable),
                        'u' => self.apply_set_option("nounset", enable),
                        'a' => self.apply_set_option("allexport", enable),
                        'f' => self.apply_set_option("noglob", enable),
                        'h' => self.apply_set_option("hashall", enable),
                        'C' => self.apply_set_option("noclobber", enable),
                        'P' => self.apply_set_option("physical", enable),
                        'n' => self.apply_set_option("noexec", enable),
                        'x' => self.apply_set_option("xtrace", enable),
                        'T' => self.apply_set_option("functrace", enable),
                        'E' => self.apply_set_option("errtrace", enable),
                        'B' => self.apply_set_option("braceexpand", enable),
                        'o' if pos + 1 == chars.len() => {
                            if i + 1 < args.len() {
                                i += 1;
                                let opt_name = args[i].clone();
                                if SET_OPTIONS.contains(&opt_name.as_str()) {
                                    self.apply_set_option(&opt_name, enable);
                                } else if UNSUPPORTED_SET_OPTIONS.contains(&opt_name.as_str()) {
                                    return BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format!(
                                            "{}set: {opt_name}: unsupported shell option\n",
                                            self.diag_prefix()
                                        ),
                                        exit_code: 1,
                                    };
                                } else {
                                    return BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format!(
                                            "{}set: {opt_name}: invalid option name\n",
                                            self.diag_prefix()
                                        ),
                                        exit_code: 2,
                                    };
                                }
                            } else {
                                for &name in SET_OPTIONS {
                                    let active = self.get_shopt_enabled(name, true);
                                    if enable {
                                        stdout.push_str(&format!(
                                            "{name}\t{}\n",
                                            if active { "on" } else { "off" }
                                        ));
                                    } else {
                                        stdout.push_str(&format!(
                                            "set {}o {name}\n",
                                            if active { "-" } else { "+" }
                                        ));
                                    }
                                }
                            }
                        }
                        _ => {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("set: unsupported shell option; supported forms are +/- a/e/h/u/f/n/B/C/P/x/T/E clusters, -- arguments and terminal o with {}\n", SET_OPTIONS.join(", ")),
                                exit_code: 1,
                            };
                        }
                    }
                }
            } else {
                self.pos_args = args[i..].to_vec();
                self.pos_args_version = self.pos_args_version.wrapping_add(1);
                break;
            }
            i += 1;
        }
        BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        }
    }

    fn builtin_alias(&mut self, raw_args: &[String]) -> BuiltinOutcome {
        let mut args: Vec<String> = raw_args.to_vec();
        if args.first().map(|s| s.as_str()) == Some("-L") {
            args[0] = "-p".to_string();
        }
        let mut index = 0usize;
        let mut print = false;
        while index < args.len() {
            let arg = &args[index];
            if arg == "--" {
                index += 1;
                break;
            }
            if !arg.starts_with('-') || arg == "-" {
                break;
            }
            if let Some(flag) = arg[1..].chars().find(|&c| c != 'p') {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "alias: -{flag}: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n"
                    ),
                    exit_code: 2,
                };
            }
            print = true;
            index += 1;
        }

        let mut stdout = String::new();
        let mut stderr = String::new();
        let reusable = print || !self.get_shopt_enabled("posix", true);
        let format_entry = |name: &str, val: &str| -> String {
            let prefix = if !reusable {
                ""
            } else if name.starts_with('-') {
                "alias -- "
            } else {
                "alias "
            };
            format!("{prefix}{name}='{}'\n", val.replace('\'', "'\\''"))
        };

        if print || index == args.len() {
            for (k, v) in self.env.iter() {
                if let Some(name) = k.strip_prefix("\0alias__") {
                    stdout.push_str(&format_entry(name, v));
                }
            }
            return BuiltinOutcome {
                stdout,
                stderr,
                exit_code: 0,
            };
        }

        let mut exit_code = 0;
        for arg in &args[index..] {
            if let Some(eq) = arg.find('=').filter(|&eq| eq > 0) {
                let name = &arg[..eq];
                let val = &arg[eq + 1..];
                if name.chars().any(|c| " /$`=;|&()<>'\"\\\t\n".contains(c)) {
                    stderr.push_str(&format!("alias: `{name}': invalid alias name\n"));
                    exit_code = 1;
                    continue;
                }
                self.env.insert(format!("\0alias__{name}"), val.to_string());
            } else if let Some(val) = self.env.get(&format!("\0alias__{arg}")) {
                stdout.push_str(&format_entry(arg, val));
            } else {
                stderr.push_str(&format!("alias: {arg}: not found\n"));
                exit_code = 1;
            }
        }

        BuiltinOutcome {
            stdout,
            stderr,
            exit_code,
        }
    }

    fn builtin_unalias(&mut self, args: &[String]) -> BuiltinOutcome {
        let mut index = 0usize;
        let mut all = false;
        while index < args.len() {
            let arg = &args[index];
            if arg == "--" {
                index += 1;
                break;
            }
            if !arg.starts_with('-') || arg == "-" {
                break;
            }
            if let Some(flag) = arg[1..].chars().find(|&c| c != 'a') {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "unalias: -{flag}: invalid option\nunalias: usage: unalias [-a] name [name ...]\n"
                    ),
                    exit_code: 2,
                };
            }
            all = true;
            index += 1;
        }

        if all {
            let keys: Vec<String> = self
                .env
                .keys()
                .filter(|k| k.starts_with("\0alias__"))
                .cloned()
                .collect();
            for k in keys {
                self.env.remove(&k);
            }
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            };
        }

        if index == args.len() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "unalias: usage: unalias [-a] name [name ...]\n".to_string(),
                exit_code: 2,
            };
        }

        let mut stderr = String::new();
        let mut exit_code = 0;
        for name in &args[index..] {
            if self.env.remove(&format!("\0alias__{name}")).is_none() {
                stderr.push_str(&format!("unalias: {name}: not found\n"));
                exit_code = 1;
            }
        }

        BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code,
        }
    }

    fn get_shopt_enabled(&self, name: &str, opt_mode: bool) -> bool {
        if opt_mode {
            match name {
                "errexit" => self.errexit,
                "nounset" => self.nounset,
                "pipefail" => self.pipefail,
                "noclobber" => self.noclobber,
                "noexec" => self.noexec,
                "xtrace" => self.xtrace,
                "hashall" => self.env.get("\0set_hashall").is_none_or(|v| v != "0"),
                "braceexpand" => self
                    .env
                    .get("\0set_braceexpand")
                    .map(|v| v != "0")
                    .unwrap_or(true),
                other => self
                    .env
                    .get(&format!("\0set_{other}"))
                    .map(|v| v == "1")
                    .unwrap_or(false),
            }
        } else {
            self.env
                .get(&format!("\0shopt_{name}"))
                .map(|v| v == "1")
                .unwrap_or(matches!(name, "patsub_replacement" | "sourcepath" | "globskipdots"))
        }
    }

    fn builtin_shopt(&mut self, args: &[String]) -> BuiltinOutcome {
        let mut set_flag = false;
        let mut unset_flag = false;
        let mut quiet = false;
        let mut print_flag = false;
        let mut opt_mode = false;
        let mut index = 0usize;

        while index < args.len() {
            let option = &args[index];
            if option == "--" {
                index += 1;
                break;
            }
            if !option.starts_with('-') || option == "-" {
                break;
            }
            for flag in option[1..].chars() {
                match flag {
                    'p' => print_flag = true,
                    'q' => quiet = true,
                    's' => set_flag = true,
                    'u' => unset_flag = true,
                    'o' => opt_mode = true,
                    _ => {
                        let bad = if option.starts_with("--") {
                            option.clone()
                        } else {
                            format!("-{flag}")
                        };
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!(
                                "shopt: {bad}: unsupported option\nshopt: usage: shopt [-opqsu] [--] [option ...]\n"
                            ),
                            exit_code: 2,
                        };
                    }
                }
            }
            index += 1;
        }

        if set_flag && unset_flag {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "shopt: cannot set and unset shell options simultaneously\n".to_string(),
                exit_code: 1,
            };
        }

        let known = if opt_mode { SET_OPTIONS } else { SHOPT_OPTIONS };

        let emit = |out: &mut String, name: &str, enabled: bool| {
            if !quiet {
                if print_flag {
                    if opt_mode {
                        let sign = if enabled { "-" } else { "+" };
                        out.push_str(&format!("set {sign}o {name}\n"));
                    } else {
                        let flag = if enabled { "s" } else { "u" };
                        out.push_str(&format!("shopt -{flag} {name}\n"));
                    }
                } else {
                    let status = if enabled { "on" } else { "off" };
                    out.push_str(&format!("{name:<20}\t{status}\n"));
                }
            }
        };

        let mut out = String::new();
        let mut stderr = String::new();
        if index == args.len() {
            for &name in known {
                let enabled = self.get_shopt_enabled(name, opt_mode);
                if (!set_flag || enabled) && (!unset_flag || !enabled) {
                    emit(&mut out, name, enabled);
                }
            }
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: 0,
            };
        }

        let mut status = 0;
        for name in &args[index..] {
            let valid = known.contains(&name.as_str());
            if !valid {
                stderr.push_str(&format!(
                    "{}shopt: {name}: unsupported shell option name (supported: {})\n",
                    self.diag_prefix(),
                    known.join(", ")
                ));
                status = 1;
            } else if set_flag || unset_flag {
                if opt_mode {
                    self.apply_set_option(name, set_flag);
                } else {
                    set_shopt_option(name, set_flag, self.env);
                    if name == "extdebug" {
                        self.apply_set_option("errtrace", set_flag);
                        self.apply_set_option("functrace", set_flag);
                    }
                }
            } else {
                let enabled = self.get_shopt_enabled(name, opt_mode);
                emit(&mut out, name, enabled);
                if !enabled {
                    status = 1;
                }
            }
        }

        self.sync_option_variables();
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code: status,
        }
    }

    fn trap_signal_catalog() -> &'static [(u32, &'static str)] {
        &[
            (1, "SIGHUP"),
            (2, "SIGINT"),
            (3, "SIGQUIT"),
            (4, "SIGILL"),
            (5, "SIGTRAP"),
            (6, "SIGABRT"),
            (7, "SIGBUS"),
            (8, "SIGFPE"),
            (9, "SIGKILL"),
            (10, "SIGUSR1"),
            (11, "SIGSEGV"),
            (12, "SIGUSR2"),
            (13, "SIGPIPE"),
            (14, "SIGALRM"),
            (15, "SIGTERM"),
            (16, "SIGSTKFLT"),
            (17, "SIGCHLD"),
            (18, "SIGCONT"),
            (19, "SIGSTOP"),
            (20, "SIGTSTP"),
            (21, "SIGTTIN"),
            (22, "SIGTTOU"),
            (23, "SIGURG"),
            (24, "SIGXCPU"),
            (25, "SIGXFSZ"),
            (26, "SIGVTALRM"),
            (27, "SIGPROF"),
            (28, "SIGWINCH"),
            (29, "SIGIO"),
            (30, "SIGPWR"),
            (31, "SIGSYS"),
        ]
    }

    fn resolve_trap_signal(sig: &str) -> Option<(u32, &'static str)> {
        let up = sig.trim().to_uppercase();
        let stripped = up.strip_prefix("SIG").unwrap_or(&up);
        match stripped {
            "0" | "EXIT" => return Some((0, "EXIT")),
            "DEBUG" => return Some((32, "DEBUG")),
            "ERR" => return Some((33, "ERR")),
            "RETURN" => return Some((34, "RETURN")),
            _ => {}
        }
        let digits = up.strip_prefix('+').unwrap_or(&up);
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            let num = digits.parse::<u32>().ok()?;
            if num == 0 {
                return Some((0, "EXIT"));
            }
            return Self::trap_signal_catalog()
                .iter()
                .find(|(n, _)| *n == num)
                .copied();
        }
        Self::trap_signal_catalog()
            .iter()
            .find(|(_, name)| name.strip_prefix("SIG").unwrap_or(name) == stripped)
            .copied()
    }

    fn builtin_trap(&mut self, args: &[String]) -> BuiltinOutcome {
        let mut idx = 0usize;
        let mut print = false;
        let mut list = false;
        while idx < args.len() && args[idx].starts_with('-') && args[idx] != "-" {
            let option = &args[idx];
            idx += 1;
            if option == "--" {
                break;
            }
            for flag in option[1..].chars() {
                if flag == 'p' {
                    print = true;
                } else if flag == 'l' {
                    list = true;
                } else {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "trap: -{flag}: invalid option\ntrap: usage: trap [-lp] [arg signal_spec ...]\n"
                        ),
                        exit_code: 2,
                    };
                }
            }
        }
        if list {
            let mut output = String::new();
            for (index, (number, name)) in Self::trap_signal_catalog().iter().enumerate() {
                let sep = if index % 4 == 3 { '\n' } else { '\t' };
                output.push_str(&format!("{number:>2}) {name}{sep}"));
            }
            if !output.ends_with('\n') {
                output.push('\n');
            }
            return BuiltinOutcome {
                stdout: output,
                stderr: String::new(),
                exit_code: 0,
            };
        }
        let rest = &args[idx..];
        if rest.is_empty() {
            print = true;
        }
        if !print && rest.len() == 1 && rest[0] == "-" {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "trap: usage: trap [-lp] [arg signal_spec ...]\n".to_string(),
                exit_code: 2,
            };
        }
        let numeric_reset = rest
            .first()
            .is_some_and(|f| !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()));
        let (action_opt, targets): (Option<&str>, &[String]) =
            if !print && rest.len() > 1 && !numeric_reset {
                (Some(rest[0].as_str()), &rest[1..])
            } else {
                (None, rest)
            };

        let mut out = String::new();
        let mut stderr = String::new();
        let mut status = 0;
        if print && targets.is_empty() {
            let mut entries: Vec<(u32, String, String)> = self
                .traps
                .iter()
                .chain(
                    self.inactive_traps
                        .iter()
                        .filter(|(k, _)| !self.traps.contains_key(*k)),
                )
                .map(|(k, v)| {
                    let ord = Self::resolve_trap_signal(k).map(|(n, _)| n).unwrap_or(999);
                    (ord, k.clone(), v.clone())
                })
                .collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
            for (_, sig, cmd) in entries {
                out.push_str(&format!("trap -- '{}' {sig}\n", cmd.replace('\'', "'\\''")));
            }
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: 0,
            };
        }
        for target in targets {
            let Some((_, norm_name)) = Self::resolve_trap_signal(target) else {
                stderr.push_str(&format!("trap: {target}: invalid signal specification\n"));
                status = 1;
                continue;
            };
            let norm = norm_name.to_string();
            if print {
                if let Some(cmd) = self
                    .traps
                    .get(&norm)
                    .or_else(|| self.inactive_traps.get(&norm))
                {
                    out.push_str(&format!(
                        "trap -- '{}' {norm}\n",
                        cmd.replace('\'', "'\\''")
                    ));
                }
            } else if action_opt.is_none() || action_opt == Some("-") {
                if self
                    .env
                    .get(&format!("\0trap_inherited_ignored__{norm}"))
                    .is_some_and(|v| v == "1")
                {
                    continue;
                }
                self.env.remove(&format!("\0trap_ignored__{norm}"));
                self.traps.remove(&norm);
                self.inactive_traps.remove(&norm);
                self.trap_versions.remove(&norm);
            } else if let Some(action) = action_opt {
                if self
                    .env
                    .get(&format!("\0trap_inherited_ignored__{norm}"))
                    .is_some_and(|v| v == "1")
                {
                    continue;
                }
                if action.is_empty() {
                    self.env
                        .insert(format!("\0trap_ignored__{norm}"), "1".to_string());
                } else {
                    self.env.remove(&format!("\0trap_ignored__{norm}"));
                }
                let ver = self.next_trap_version;
                self.next_trap_version += 1;
                self.inactive_traps.remove(&norm);
                self.trap_versions.insert(norm.clone(), ver);
                self.traps.insert(norm.clone(), action.to_string());
            }
            if norm == "SIGTERM" && let Some(term) = &self.background_term {
                term.trapped.set(self.traps.contains_key("SIGTERM"));
            }
        }
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code: status,
        }
    }

    fn swap_saved_binding(&mut self, name: &str, frame: usize) {
        let array_prefix = format!("{name}[");
        let metadata = [
            "\0attr__",
            "\0assoc__",
            "\0nameref__",
            "\0declared__",
            "\0keys__",
            "\0unexported__",
        ];
        let frame = &mut self.local_scopes[frame];
        let keys: BTreeSet<String> = frame
            .keys()
            .chain(self.env.keys())
            .filter(|key| {
                key.as_str() == name
                    || key.starts_with(&array_prefix)
                    || metadata
                        .iter()
                        .any(|prefix| key.strip_prefix(prefix) == Some(name))
            })
            .cloned()
            .collect();
        for key in keys {
            let saved = frame.insert(key.clone(), self.env.remove(&key)).flatten();
            if let Some(value) = saved {
                self.env.insert(key, value);
            }
        }
    }

    fn builtin_declare(&mut self, cmd: &str, args: &[String]) -> Result<BuiltinOutcome, EvalError> {
        let mut enabled: BTreeSet<char> = BTreeSet::new();
        let mut disabled: BTreeSet<char> = BTreeSet::new();
        let mut print_attributes = BTreeSet::new();
        if cmd == "readonly" {
            enabled.insert('r');
        }
        if cmd == "export" {
            enabled.insert('x');
        }
        let mut is_global = false;
        let mut func_names_only = false;
        let mut func_mode = false;
        let mut print_mode = false;
        let mut operands = Vec::new();
        let mut end_of_opts = false;

        for arg in args {
            if !end_of_opts && arg == "--" {
                end_of_opts = true;
                continue;
            }
            if !end_of_opts
                && (arg.starts_with('-')
                    || (cmd != "export" && cmd != "readonly" && arg.starts_with('+')))
                && arg.len() > 1
                && !arg.contains('=')
            {
                let is_plus = arg.starts_with('+');
                for ch in arg[1..].chars() {
                    if cmd == "export" {
                        if is_plus || !"fnp".contains(ch) {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!(
                                    "export: -{ch}: invalid option\nexport: usage: export [-fn] [name[=value] ...] or export -p\n"
                                ),
                                exit_code: 2,
                            });
                        }
                    } else if cmd == "readonly" {
                        if is_plus || !"afp".contains(ch) {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("readonly: {arg}: unsupported option\n"),
                                exit_code: 2,
                            });
                        }
                    } else {
                        let allowed = if cmd == "local" {
                            "AailunxrIp"
                        } else {
                            "AailunxrgIfFtp"
                        };
                        if !allowed.contains(ch) {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{cmd}: {arg}: invalid option\n"),
                                exit_code: 2,
                            });
                        }
                    }
                    if !is_plus && cmd != "export" && "aAinrxlu".contains(ch) {
                        print_attributes.insert(ch);
                    }
                    if cmd == "export" && ch == 'n' {
                        enabled.remove(&'x');
                        disabled.insert('x');
                        continue;
                    }
                    match ch {
                        'n' | 'A' | 'a' | 'i' | 'l' | 'u' | 'r' | 'x' | 'I' => {
                            if is_plus {
                                enabled.remove(&ch);
                                disabled.insert(ch);
                            } else {
                                disabled.remove(&ch);
                                if ch == 'l' {
                                    enabled.remove(&'u');
                                    disabled.insert('u');
                                } else if ch == 'u' {
                                    enabled.remove(&'l');
                                    disabled.insert('l');
                                }
                                enabled.insert(ch);
                            }
                        }
                        'g' => is_global = !is_plus,
                        'F' => func_names_only = true,
                        'f' => func_mode = true,
                        'p' => print_mode = true,
                        _ => {}
                    }
                }
            } else {
                operands.push(arg.clone());
            }
        }

        let is_nameref = enabled.contains(&'n');
        let is_assoc = enabled.contains(&'A');
        let is_indexed = enabled.contains(&'a');
        let is_readonly = enabled.contains(&'r');
        let is_export = enabled.contains(&'x');
        let inherit_prev = enabled.contains(&'I') || self.get_shopt_enabled("localvar_inherit", false);
        let is_local = cmd == "local"
            || ((cmd == "declare" || cmd == "typeset")
                && !is_global
                && !self.local_scopes.is_empty());

        if func_names_only {
            let mut out = String::new();
            let mut all_ok = true;
            if operands.is_empty() {
                for name in self.functions.keys() {
                    out.push_str(&format!("{name}\n"));
                }
            } else {
                for name in &operands {
                    if self.functions.contains_key(name) {
                        out.push_str(&format!("{name}\n"));
                    } else {
                        all_ok = false;
                    }
                }
            }
            return Ok(BuiltinOutcome {
                stdout: out,
                stderr: String::new(),
                exit_code: if all_ok { 0 } else { 1 },
            });
        }

        if func_mode && (is_export || disabled.contains(&'x')) {
            let mut out = String::new();
            let mut stderr = String::new();
            let mut status = 0;
            if operands.is_empty() {
                let mut sorted_exported: Vec<String> =
                    self.exported_functions.iter().cloned().collect();
                sorted_exported.sort();
                for name in sorted_exported {
                    if let Some(body) = self.functions.get(&name) {
                        out.push_str(&format_function_display(&name, body));
                        out.push_str(&format!("declare -fx {name}\n"));
                    }
                }
            } else {
                for name in &operands {
                    if !self.functions.contains_key(name) {
                        stderr.push_str(&format!("{cmd}: {name}: not a function\n"));
                        status = 1;
                    } else if disabled.contains(&'x') {
                        self.exported_functions.remove(name);
                    } else {
                        self.exported_functions.insert(name.clone());
                    }
                }
            }
            return Ok(BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: status,
            });
        }
        if func_mode && is_readonly {
            let mut out = String::new();
            let mut stderr = String::new();
            let mut status = 0;
            if operands.is_empty() {
                for (name, body) in &self.functions {
                    if self
                        .env
                        .get(&format!("\0readonly_fn__{name}"))
                        .is_some_and(|v| v == "1")
                    {
                        out.push_str(&format_function_display(name, body));
                        out.push_str(&format!("declare -fr {name}\n"));
                    }
                }
            } else {
                for name in &operands {
                    if !self.functions.contains_key(name) {
                        stderr.push_str(&format!("readonly: {name}: not a function\n"));
                        status = 1;
                    } else {
                        self.env
                            .insert(format!("\0readonly_fn__{name}"), "1".to_string());
                    }
                }
            }
            return Ok(BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: status,
            });
        }

        if func_mode {
            let mut out = String::new();
            let mut status = 0;
            if operands.is_empty() {
                for (name, body) in &self.functions {
                    out.push_str(&format_function_display(name, body));
                }
            } else {
                for name in &operands {
                    if let Some(body) = self.functions.get(name) {
                        out.push_str(&format_function_display(name, body));
                    } else {
                        status = 1;
                    }
                }
            }
            return Ok(BuiltinOutcome {
                stdout: out,
                stderr: String::new(),
                exit_code: status,
            });
        }

        if cmd == "local" && self.local_scopes.is_empty() {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: "local: not in a function\n".to_string(),
                exit_code: 1,
            });
        }

        let listing_attribute = if operands.is_empty() {
            match cmd {
                "readonly" => Some('r'),
                "export" => Some('x'),
                _ => None,
            }
        } else {
            None
        };
        if listing_attribute.is_some() || print_mode && !matches!(cmd, "readonly" | "export") {
            let posix_listing = listing_attribute.is_some() && self.get_shopt_enabled("posix", true);
            let mut out = String::new();
            let mut stderr = String::new();
            let mut status = 0;
            let unnamed = operands.is_empty();
            let filters: Vec<_> = print_attributes.iter().filter(|attr| "inrxlu".contains(**attr)).collect();
            let names: Vec<String> = if !unnamed {
                operands
            } else {
                let mut set = BTreeSet::new();
                for k in self.env.keys() {
                    if let Some(n) = k.strip_prefix("\0attr__") {
                        set.insert(n.to_string());
                    } else if let Some(n) = k.strip_prefix("\0declared__") {
                        set.insert(n.to_string());
                    } else if let Some(n) = k.strip_prefix("\0assoc__") {
                        set.insert(n.to_string());
                    } else if let Some((b, _)) = k.split_once('[') {
                        if !b.starts_with('\0') {
                            set.insert(b.to_string());
                        }
                    } else if !k.starts_with('\0') {
                        set.insert(k.clone());
                    }
                }
                set.into_iter().collect()
            };
            for name in &names {
                let (has_var, is_arr_assoc, is_arr, entries, flags) =
                    get_var_meta_info(name, self.env);
                if listing_attribute.is_some_and(|attr| !flags.contains(attr))
                    || unnamed && (print_attributes.contains(&'a') && (!is_arr || is_arr_assoc)
                        || print_attributes.contains(&'A') && !is_arr_assoc
                        || !filters.is_empty() && !filters.iter().any(|attr| flags.contains(**attr)))
                {
                    continue;
                }
                if !has_var {
                    stderr.push_str(&format!("{}{cmd}: {name}: not found\n", self.diag_prefix()));
                    status = 1;
                    continue;
                }
                let flag_str = if flags.is_empty() {
                    "--".to_string()
                } else {
                    format!("-{flags}")
                };
                let header = if posix_listing {
                    let kind = if is_arr_assoc { " -A" } else if is_arr { " -a" } else { "" };
                    format!("{cmd}{kind} {name}")
                } else {
                    format!("declare {flag_str} {name}")
                };
                if is_arr && self.env.contains_key(&format!("\0keys__{name}")) {
                    let mut pairs = Vec::with_capacity(entries.len());
                    for (k, v) in entries {
                        let qk = if is_arr_assoc {
                            bash_quote_value_mode(&k, QuoteStyle::Key, self.is_current_byte_locale())
                        } else {
                            k
                        };
                        let qv = bash_quote_value_mode(&v, QuoteStyle::Double, self.is_current_byte_locale());
                        pairs.push(format!("[{qk}]={qv}"));
                    }
                    let suffix = if is_arr_assoc && !pairs.is_empty() { " " } else { "" };
                    out.push_str(&format!(
                        "{header}=({}{suffix})\n",
                        pairs.join(" ")
                    ));
                } else if let Some(val) = self.env.get(&format!("\0nameref__{name}")).or_else(|| self.env.get(name)) {
                    out.push_str(&format!(
                        "{header}={}\n",
                        bash_quote_value_mode(val, QuoteStyle::Double, self.is_current_byte_locale())
                    ));
                } else {
                    out.push_str(&format!("{header}\n"));
                }
            }
            return Ok(BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: status,
            });
        }

        let mut global_binding: Option<(String, usize)> = None;
        let result = (|| {
            let mut decl_stderr = String::new();
            let mut decl_status = 0;
            for op in operands {
                if let Some((name, frame)) = global_binding.take() {
                    self.swap_saved_binding(&name, frame);
                }
                if cmd == "local" && op == "-" {
                    // Bash 5.3 restores the first local - snapshot in this function,
                    // including options held in dedicated state fields.
                    for option in SET_OPTIONS.iter().copied().chain(["xtrace"]) {
                        let enabled = self.get_shopt_enabled(option, true);
                        self.local_scopes
                            .last_mut()
                            .unwrap()
                            .entry(format!("\0set_{option}"))
                            .or_insert_with(|| Some(if enabled { "1" } else { "0" }.to_string()));
                    }
                    continue;
                }
                let (base_name, val_opt, append) = match parse_assignment_lhs_rhs(&op) {
                    Some((k, v, app)) => (k.to_string(), Some(v.to_string()), app),
                    None => (op.clone(), None, false),
                };
                if !is_valid_shell_ident(&base_name) {
                    let label = if cmd == "typeset" { "declare" } else { cmd };
                    decl_stderr.push_str(&format!(
                        "{}{label}: `{op}': not a valid identifier\n",
                        self.diag_prefix()
                    ));
                    decl_status = 1;
                    continue;
                }

                if is_global
                    && let Some(frame) = self
                        .local_scopes
                        .iter()
                        .position(|scope| scope.contains_key(&base_name))
                {
                    // The first local frame holds the hidden global, even when
                    // several nested functions have shadowed the same name.
                    self.swap_saved_binding(&base_name, frame);
                    global_binding = Some((base_name.clone(), frame));
                }

                if self
                    .env
                    .get(&format!("\0attr__{base_name}"))
                    .is_some_and(|a| a.contains('r'))
                    && (val_opt.is_some() || is_local)
                {
                    if val_opt
                        .as_deref()
                        .is_some_and(|value| value.starts_with("\0__ARRAY_LITERAL__("))
                    {
                        let context = if self
                            .local_scopes
                            .iter()
                            .any(|scope| scope.contains_key(&base_name))
                        {
                            None
                        } else if self
                            .syntax_contexts
                            .last()
                            .is_some_and(|(name, _, _)| name.ends_with(": eval"))
                        {
                            Some("eval")
                        } else if self.source_depth == 0 {
                            self.func_stack.first().map(String::as_str)
                        } else {
                            None
                        };
                        decl_stderr.push_str(&self.diag_prefix());
                        if let Some(context) = context {
                            decl_stderr.push_str(context);
                            decl_stderr.push_str(": ");
                        }
                        decl_stderr.push_str(&format!("{base_name}: readonly variable\n"));
                        self.exit_requested = Some(1);
                        self.discard_requested = !self.subshell_environment;
                        decl_status = 1;
                        break;
                    }
                    let provenance = if matches!(base_name.as_str(), "SHELLOPTS" | "BASHOPTS")
                        || cmd == "readonly" && !enabled.contains(&'a')
                    {
                        String::new()
                    } else {
                        format!("{cmd}: ")
                    };
                    decl_stderr.push_str(&format!(
                        "{}{provenance}{base_name}: readonly variable\n",
                        self.diag_prefix()
                    ));
                    decl_status = 1;
                    continue;
                }

                if is_local
                    && let Some(frame) = self.local_scopes.last_mut()
                    && !frame.contains_key(&base_name)
                {
                    frame.insert(base_name.clone(), self.env.get(&base_name).cloned());
                    for meta_prefix in [
                        "\0attr__",
                        "\0assoc__",
                        "\0nameref__",
                        "\0declared__",
                        "\0keys__",
                        "\0unexported__",
                    ] {
                        let mk = format!("{meta_prefix}{base_name}");
                        frame.insert(mk.clone(), self.env.get(&mk).cloned());
                    }
                    if base_name == "OPTIND" {
                        for gk in [
                            "\0getopts_index",
                            "\0getopts_active_arg",
                            "\0getopts_active_off",
                            "\0getopts_int",
                        ] {
                            frame.insert(gk.to_string(), self.env.get(gk).cloned());
                        }
                    }
                    let arr_prefix = format!("{base_name}[");
                    let existing_arr_keys: Vec<(String, String)> = self
                        .env
                        .iter()
                        .filter(|(ek, _)| ek.starts_with(&arr_prefix))
                        .map(|(ek, ev)| (ek.clone(), ev.clone()))
                        .collect();
                    for (ak, av) in existing_arr_keys {
                        frame.insert(ak.clone(), Some(av));
                        if !inherit_prev {
                            self.env.remove(&ak);
                        }
                    }
                    if !inherit_prev {
                        let exported = self.env.get(&format!("\0attr__{base_name}")).is_some_and(|a| a.contains('x'))
                            || (self.env.contains_key(&base_name) && super::is_exported_scalar(self.env, &base_name));
                        self.env.remove(&format!("\0attr__{base_name}"));
                        if exported {
                            self.env.insert(format!("\0attr__{base_name}"), "x".into());
                        }
                        self.env.remove(&format!("\0assoc__{base_name}"));
                        self.env.remove(&format!("\0nameref__{base_name}"));
                        self.env.remove(&format!("\0declared__{base_name}"));
                        self.env.remove(&format!("\0keys__{base_name}"));
                        self.env.remove(&base_name);
                    } else if !is_nameref
                        && let Some(target) = self.env.remove(&format!("\0nameref__{base_name}"))
                    {
                        // Inherit a nameref's stored name, but not its reference attribute.
                        self.env.insert(base_name.clone(), target);
                        if let Some(attrs) = self.env.get_mut(&format!("\0attr__{base_name}")) {
                            attrs.retain(|attr| attr != 'n');
                        }
                    }
                    if base_name == "OPTIND" {
                        self.env
                            .insert("\0getopts_int".to_string(), "0".to_string());
                    }
                }

                let new_assoc = is_assoc
                    && !self.env.contains_key(&format!("\0assoc__{base_name}"))
                    && !self
                        .env
                        .get(&format!("\0attr__{base_name}"))
                        .is_some_and(|a| a.contains('A'));
                if is_assoc {
                    let arr_prefix = format!("{base_name}[");
                    let was_indexed = !self.env.contains_key(&format!("\0assoc__{base_name}"))
                        && (self
                            .env
                            .get(&format!("\0attr__{base_name}"))
                            .is_some_and(|a| a.contains('a'))
                            || self.env.contains_key(&format!("\0keys__{base_name}"))
                            || self.env.keys().any(|k| k.starts_with(&arr_prefix)));
                    if was_indexed {
                        decl_stderr.push_str(&format!(
                            "{cmd}: {base_name}: cannot convert indexed to associative array\n"
                        ));
                        decl_status = 1;
                        continue;
                    }
                    self.env
                        .insert(format!("\0assoc__{base_name}"), "1".to_string());
                }
                if is_indexed
                    && (self.env.contains_key(&format!("\0assoc__{base_name}"))
                        || self
                            .env
                            .get(&format!("\0attr__{base_name}"))
                            .is_some_and(|a| a.contains('A')))
                {
                    decl_stderr.push_str(&format!(
                        "{cmd}: {base_name}: cannot convert associative to indexed array\n"
                    ));
                    decl_status = 1;
                    continue;
                }
                if is_export {
                    self.env.remove(&format!("\0unexported__{base_name}"));
                }
                if disabled.contains(&'x') {
                    self.env
                        .insert(format!("\0unexported__{base_name}"), "1".to_string());
                }
                if disabled.contains(&'n') {
                    self.env.remove(&format!("\0nameref__{base_name}"));
                }
                if base_name == "OPTIND" && disabled.contains(&'i') {
                    self.env.insert("\0getopts_int".into(), "0".into());
                }

                let mut cur_attr = self
                    .env
                    .get(&format!("\0attr__{base_name}"))
                    .cloned()
                    .unwrap_or_default();
                for &d in &disabled {
                    cur_attr = cur_attr.chars().filter(|&c| c != d).collect();
                }
                for &e in &enabled {
                    if "aAilnrux".contains(e) && !cur_attr.contains(e) {
                        cur_attr.push(e);
                    }
                }
                if is_nameref {
                    if let Some(target) = val_opt {
                        let target_base = target.split_once('[').map(|(b, _)| b).unwrap_or(&target);
                        if target == base_name || !is_valid_shell_ident(target_base) {
                            decl_stderr.push_str(&format!("{cmd}: {target}: invalid name reference\n"));
                            decl_status = 1;
                            continue;
                        }
                        self.env.insert(format!("\0nameref__{base_name}"), target);
                    }
                    self.env.insert(format!("\0attr__{base_name}"), cur_attr);
                    continue;
                }
                let pre_attr: String = cur_attr.chars().filter(|&c| c != 'r').collect();
                if pre_attr.is_empty() {
                    self.env.remove(&format!("\0attr__{base_name}"));
                } else {
                    self.env.insert(format!("\0attr__{base_name}"), pre_attr);
                }

                if let Some(v) = val_opt {
                    if let Some(msg) = self.assign_value(&base_name, &v, append)? {
                        if new_assoc
                            || (is_indexed && !self.env.contains_key(&format!("\0keys__{base_name}")))
                        {
                            if new_assoc {
                                self.env.remove(&format!("\0assoc__{base_name}"));
                            }
                            let key = format!("\0attr__{base_name}");
                            if let Some(attr) = self.env.get_mut(&key) {
                                attr.retain(|c| c != if new_assoc { 'A' } else { 'a' });
                                if attr.is_empty() {
                                    self.env.remove(&key);
                                }
                            }
                        }
                        self.env
                            .insert(format!("\0declared__{base_name}"), "1".into());
                        decl_stderr.push_str(&format!("{}{msg}\n", self.diag_prefix()));
                        decl_status = 1;
                        break;
                    }
                } else if is_indexed || is_assoc {
                    if is_indexed
                        && !self.env.contains_key(&format!("\0keys__{base_name}"))
                        && let Some(value) = self.env.get(&base_name).cloned()
                    {
                        self.env.insert(format!("{base_name}[0]"), value);
                    }
                    // A bare declaration has no assigned key list until the first write.
                    if self.env.contains_key(&format!("\0keys__{base_name}"))
                        || self.env.contains_key(&base_name)
                    {
                        sync_array_metadata(&base_name, self.env);
                    }
                } else if is_local
                    && base_name == "PIPESTATUS"
                    && !inherit_prev
                    && !self.env.contains_key(&base_name)
                {
                    self.env.insert(base_name.clone(), String::new());
                } else if !self.env.contains_key(&base_name) {
                    self.env
                        .insert(format!("\0declared__{base_name}"), "1".to_string());
                }
                if cmd == "local" && base_name == "OPTIND" {
                    sync_getopts_env(self.env);
                }

                if cur_attr.contains('r') {
                    let mut post_attr = self
                        .env
                        .get(&format!("\0attr__{base_name}"))
                        .cloned()
                        .unwrap_or_default();
                    if !post_attr.contains('r') {
                        post_attr.push('r');
                    }
                    self.env.insert(format!("\0attr__{base_name}"), post_attr);
                }
                self.retained_prefix_vars.push(base_name);
            }

            Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: decl_stderr,
                exit_code: decl_status,
            })
        })();
        if let Some((name, frame)) = global_binding {
            self.swap_saved_binding(&name, frame);
        }
        result
    }

    fn builtin_unset(&mut self, args: &[String]) -> BuiltinOutcome {
        let mut unset_var = false;
        let mut unset_nameref = false;
        let mut unset_func = false;
        let mut idx = 0usize;
        while idx < args.len() && args[idx].starts_with('-') && args[idx] != "-" {
            let opt = &args[idx];
            if opt == "--" {
                idx += 1;
                break;
            }
            for ch in opt[1..].chars() {
                match ch {
                    'v' => unset_var = true,
                    'f' => unset_func = true,
                    'n' => unset_nameref = true,
                    _ => {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("unset: -{ch}: invalid option\n"),
                            exit_code: 2,
                        };
                    }
                }
            }
            idx += 1;
        }
        if unset_var && unset_func {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "unset: cannot simultaneously unset a function and a variable\n"
                    .to_string(),
                exit_code: 1,
            };
        }

        let mut stderr = String::new();
        let mut status = 0;
        for arg in &args[idx..] {
            if unset_func {
                if arg.is_empty() {
                    stderr.push_str(&format!("unset: `{arg}': not a valid identifier\n"));
                    status = 1;
                    continue;
                }
                if self
                    .env
                    .get(&format!("\0readonly_fn__{arg}"))
                    .is_some_and(|v| v == "1")
                {
                    stderr.push_str(&format!("unset: {arg}: cannot unset: readonly function\n"));
                    status = 1;
                    continue;
                }
                self.functions.remove(arg);
                self.exported_functions.remove(arg);
                self.env.remove(&format!("\0func_src__{arg}"));
                continue;
            }
            let base_ident = arg.split_once('[').map(|(b, _)| b).unwrap_or(arg);
            if !is_valid_shell_ident(base_ident) || (arg.contains('[') && !arg.ends_with(']')) {
                stderr.push_str(&format!("unset: `{arg}': not a valid identifier\n"));
                status = 1;
                continue;
            }
            let has_var_binding = self.env.contains_key(arg)
                || self.env.contains_key(&format!("\0attr__{arg}"))
                || self.env.contains_key(&format!("\0declared__{arg}"))
                || self.env.contains_key(&format!("\0assoc__{arg}"))
                || self.env.contains_key(&format!("\0nameref__{arg}"))
                || self.env.keys().any(|k| k.starts_with(&format!("{arg}[")))
                || self.local_scopes.iter().any(|f| f.contains_key(arg));
            let fallback_func = !unset_var
                && !unset_nameref
                && !has_var_binding
                && self.functions.contains_key(arg);
            if fallback_func {
                if self
                    .env
                    .get(&format!("\0readonly_fn__{arg}"))
                    .is_some_and(|v| v == "1")
                {
                    stderr.push_str(&format!("unset: {arg}: cannot unset: readonly function\n"));
                    status = 1;
                    continue;
                }
                self.functions.remove(arg);
                self.exported_functions.remove(arg);
                self.env.remove(&format!("\0func_src__{arg}"));
                continue;
            }
            if unset_nameref {
                if self.env.contains_key(&format!("\0nameref__{arg}"))
                    || self
                        .env
                        .get(&format!("\0attr__{arg}"))
                        .is_some_and(|a| a.contains('n'))
                {
                    if self
                        .env
                        .get(&format!("\0attr__{arg}"))
                        .is_some_and(|a| a.contains('r'))
                    {
                        stderr.push_str(&format!(
                            "{}unset: {arg}: cannot unset: readonly variable\n",
                            self.diag_prefix()
                        ));
                        status = 1;
                        continue;
                    }
                    self.env.remove(&format!("\0nameref__{arg}"));
                    self.env.remove(&format!("\0attr__{arg}"));
                    self.env.remove(&format!("\0declared__{arg}"));
                    self.env.remove(arg);
                }
                continue;
            }
            if let Some((base, sub_rest)) = arg.split_once('[')
                && let Some(raw_sub) = sub_rest.strip_suffix(']')
            {
                let resolved = resolve_nameref_base(base, self.env).to_string();
                if self
                    .env
                    .get(&format!("\0attr__{resolved}"))
                    .is_some_and(|a| a.contains('r'))
                {
                    stderr.push_str(&format!(
                        "{}unset: {resolved}: cannot unset: readonly variable\n",
                        self.diag_prefix()
                    ));
                    status = 1;
                    continue;
                }
                let clean_sub = raw_sub.trim_matches('"').trim_matches('\'');
                let is_assoc = self
                    .env
                    .get(&format!("\0assoc__{resolved}"))
                    .map(|v| v == "1")
                    .unwrap_or(false)
                    || self
                        .env
                        .get(&format!("\0attr__{resolved}"))
                        .is_some_and(|a| a.contains('A'));
                if (clean_sub == "@" || clean_sub == "*") && !is_assoc {
                    let prefix = format!("{resolved}[");
                    let arr_keys: Vec<String> = self
                        .env
                        .keys()
                        .filter(|k| k.starts_with(&prefix))
                        .cloned()
                        .collect();
                    let was_arr = self.env.contains_key(&format!("\0keys__{resolved}"))
                        || !arr_keys.is_empty()
                        || self
                            .env
                            .get(&format!("\0attr__{resolved}"))
                            .is_some_and(|a| a.contains('a'));
                    for k in arr_keys {
                        self.env.remove(&k);
                    }
                    self.env.remove(&resolved);
                    self.env.remove(&format!("\0keys__{resolved}"));
                    if was_arr {
                        self.env
                            .insert(format!("\0keys__{resolved}"), String::new());
                    }
                    continue;
                }
                if is_assoc {
                    let elem_key = format!("{resolved}[{clean_sub}]");
                    self.env.remove(&elem_key);
                    if let Some(order_str) = self.env.get(&format!("\0keys__{resolved}")).cloned() {
                        let filtered: Vec<&str> = order_str
                            .split('\x1f')
                            .filter(|&k| !k.is_empty() && k != clean_sub)
                            .collect();
                        self.env
                            .insert(format!("\0keys__{resolved}"), filtered.join("\x1f"));
                    }
                    sync_array_metadata(&resolved, self.env);
                    continue;
                }
                if clean_sub.trim().is_empty() {
                    stderr.push_str(&format!("unset: {arg}: bad array subscript\n"));
                    status = 1;
                    continue;
                }
                let sub_idx = match eval_arith(clean_sub, self.env) {
                    Ok(v) => v,
                    Err(e) => {
                        stderr.push_str(&format!("unset: {arg}: {e}\n"));
                        status = 1;
                        continue;
                    }
                };
                let final_idx = if sub_idx < 0 {
                    let prefix = format!("{resolved}[");
                    let max_idx = self
                        .env
                        .keys()
                        .filter_map(|k| {
                            k.strip_prefix(&prefix)
                                .and_then(|s| s.strip_suffix(']'))
                                .and_then(|sub| sub.parse::<i64>().ok())
                        })
                        .max()
                        .unwrap_or(-1);
                    max_idx + 1 + sub_idx
                } else {
                    sub_idx
                };
                if final_idx < 0 {
                    stderr.push_str(&format!("unset: {arg}: bad array subscript\n"));
                    status = 1;
                    continue;
                }
                if final_idx == 0 {
                    let prefix = format!("{resolved}[");
                    let has_arr = self.env.keys().any(|k| k.starts_with(&prefix));
                    if !has_arr && self.env.contains_key(&resolved) {
                        self.env.remove(&resolved);
                        self.env.remove(&format!("\0attr__{resolved}"));
                        self.env.remove(&format!("\0declared__{resolved}"));
                        continue;
                    }
                }
                self.env.remove(&format!("{resolved}[{final_idx}]"));
                sync_array_metadata(&resolved, self.env);
                continue;
            }
            let base_arg = arg.split_once('[').map(|(b, _)| b).unwrap_or(arg);
            let resolved = resolve_nameref_base(base_arg, self.env).to_string();
            if self
                .env
                .get(&format!("\0attr__{resolved}"))
                .is_some_and(|a| a.contains('r'))
            {
                stderr.push_str(&format!(
                    "{}unset: {resolved}: cannot unset: readonly variable\n",
                    self.diag_prefix()
                ));
                status = 1;
                continue;
            }
            self.env.remove(&resolved);
            if resolved == "GLOBIGNORE" { set_shopt_option("dotglob", false, self.env); }
            if self.env.get("\0set_posix").is_some_and(|v| v == "1") {
                self.retained_prefix_vars.push(resolved.clone());
            }
            if resolved == "PATH" {
                clear_command_hashes(self.env);
                self.env
                    .insert("\0path_unset__".to_string(), "1".to_string());
            }
            if resolved == "RANDOM" {
                self.env
                    .insert("\0random_disabled".to_string(), "1".to_string());
            }
            if resolved == "SECONDS" {
                self.env
                    .insert("\0seconds_disabled".to_string(), "1".to_string());
            }
            if resolved == "BASH_ARGV0" {
                self.env.insert("\0bash_argv0_disabled".into(), "1".into());
            }
            if resolved == "OPTIND" {
                sync_getopts_env(self.env);
            }
            if resolved == "OPTERR" {
                self.env
                    .insert("\0opterr_unset__".to_string(), "1".to_string());
            }
            if resolved == "PWD" {
                self.env
                    .insert("\0pwd_unset__".to_string(), "1".to_string());
            }
            self.env.remove(&format!("\0attr__{resolved}"));
            self.env.remove(&format!("\0declared__{resolved}"));
            self.env.remove(&format!("\0assoc__{resolved}"));
            self.env.remove(&format!("\0keys__{resolved}"));
            self.env.remove(&format!("\0mapfile_active__{resolved}"));
            let prefix = format!("{resolved}[");
            let arr_keys: Vec<String> = self
                .env
                .keys()
                .filter(|k| k.starts_with(&prefix))
                .cloned()
                .collect();
            for k in arr_keys {
                self.env.remove(&k);
            }
        }
        BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code: status,
        }
    }

    fn diag_prefix(&self) -> String {
        let name = self.script_name.as_deref().unwrap_or("shell");
        let line = self.current_line.max(1);
        format!("{name}: line {line}: ")
    }

    fn refresh_file_input(&self, fd: u32, unread: &mut String) -> Result<(), EvalError> {
        if let Some(source) = self
            .fd_table
            .get(&fd)
            .and_then(|fd| fd.file_input(self.budget))
        {
            source.materialize(unread).map_err(EvalError::Syntax)?;
        }
        Ok(())
    }

    fn read_fd_chunks(
        &mut self,
        fd: u32,
        stdin: &mut String,
        consume: &mut dyn FnMut(&[u8], bool) -> Result<(bool, usize), String>,
    ) -> Result<(), String> {
        let canon = self.resolve_in_fd(fd);
        if let Some(source) = self
            .fd_table
            .get(&fd)
            .and_then(|fd| fd.file_input(self.budget))
        {
            if fd == 0 {
                let result = source.read(stdin, usize::MAX, consume);
                source.unread.borrow_mut().clone_from(stdin);
                return result;
            }
            let result = source.read(&mut source.unread.borrow_mut(), usize::MAX, consume);
            self.sync_shared_stdin(canon, stdin, false);
            return result;
        }
        let direct = (fd == 0 && !self.in_fd_aliases.contains_key(&0))
            || (canon == STDIN_STREAM_FD && !self.in_fds.contains_key(&STDIN_STREAM_FD));
        if !direct && fd == 0 {
            self.sync_shared_stdin(canon, stdin, true);
        }
        let bytes = if direct {
            stream_string_to_bytes(stdin)
        } else {
            self.in_fds
                .get(&canon)
                .map(|buf| stream_string_to_bytes(&buf.borrow()))
                .unwrap_or_default()
        };
        let (_, used) = consume(&bytes, true)?;
        let rest = bytes_to_stream_string(&bytes[used..]);
        if direct {
            *stdin = rest;
        } else {
            self.in_fds.entry(canon).or_default().replace(rest);
            self.sync_shared_stdin(canon, stdin, false);
        }
        Ok(())
    }

    fn read_delimited_record(
        &mut self,
        fd: u32,
        stdin: &mut String,
        delimiter: u8,
        mut charge: impl FnMut(usize, usize) -> Result<(), String>,
    ) -> Result<Option<Vec<u8>>, String> {
        let mut record = Vec::new();
        self.read_fd_chunks(fd, stdin, &mut |chunk, _| {
            let end = chunk.iter().position(|&b| b == delimiter);
            let used = end.map_or(chunk.len(), |i| i + 1);
            charge(used, record.len().saturating_add(used))?;
            record.extend_from_slice(&chunk[..used]);
            Ok((end.is_none(), used))
        })?;
        Ok((!record.is_empty()).then_some(record))
    }

    fn read_record(
        &mut self,
        fd: u32,
        stdin: &mut String,
        raw_mode: bool,
        delimiter: Option<u8>,
        count: Option<usize>,
        byte_count: bool,
    ) -> Result<(Vec<u8>, Vec<usize>, bool), String> {
        if let Some(source) = self
            .fd_table
            .get(&fd)
            .and_then(|fd| fd.file_input(self.budget))
        {
            source.admit_bounded_read()?;
        }
        let budget = self.budget;
        let mut out = Vec::new();
        let mut escaped_offsets = Vec::new();
        let mut escaped = false;
        let mut units = 0usize;
        let mut visible = true;
        let mut input_bytes = 0usize;
        let mut terminated = false;
        let regular_file = matches!(self.fd_table.get(&fd), Some(FdTarget::InputFile { .. }));
        // A UTF-8 unit can straddle two file reads, including an invalid final sequence.
        let mut continuation = None;
        self.read_fd_chunks(fd, stdin, &mut |bytes, eof| {
            let mut pos = 0;
            while !terminated && pos < bytes.len() {
                let byte = bytes[pos];
                if input_bytes == budget.limits.max_input_bytes {
                    return Err(budget.record_exceeded(format!(
                        "Execution aborted: Shell limit exceeded: maxInputBytes ({})",
                        budget.limits.max_input_bytes
                    )));
                }
                pos += 1;
                input_bytes += 1;
                if let Some((first, index)) = continuation {
                    if delimiter == Some(byte) && !is_valid_utf8_continuation(first, index, byte) {
                        if Some(units + 1) == count {
                            terminated = true;
                            if !regular_file {
                                pos -= 1;
                            }
                        } else {
                            // Process the delimiter normally on the next iteration.
                            pos -= 1;
                            input_bytes -= 1;
                        }
                        continuation = None;
                        units += 1;
                        continue;
                    }
                    if byte == 0 {
                        visible = false;
                    }
                    if visible {
                        out.push(byte);
                    }
                    continuation = (is_valid_utf8_continuation(first, index, byte)
                        && index + 1 < utf8_seq_length(first))
                    .then_some((first, index + 1));
                } else {
                    if !raw_mode && !escaped && byte == b'\\' && delimiter != Some(b'\\') {
                        escaped = true;
                        continue;
                    }
                    let quoted = std::mem::take(&mut escaped);
                    if quoted && byte == b'\n' {
                        continue;
                    }
                    if !quoted && delimiter == Some(byte) {
                        terminated = true;
                        break;
                    }
                    if byte == 0 {
                        continue;
                    }
                    if visible {
                        if quoted {
                            escaped_offsets.push(out.len());
                        }
                        out.push(byte);
                    }
                    continuation = (!byte_count && utf8_seq_length(byte) > 1).then_some((byte, 1));
                }
                if out.len() > budget.limits.max_output_bytes {
                    return Err(budget.record_exceeded(format!(
                        "Execution aborted: Shell limit exceeded: maxOutputBytes ({})",
                        budget.limits.max_output_bytes
                    )));
                }
                if continuation.is_none() {
                    units += 1;
                    terminated = Some(units) == count;
                }
            }
            if eof && continuation.is_some() && Some(units + 1) == count {
                terminated = true;
            }
            Ok((!terminated, pos))
        })?;
        // Bash read leaves seekable files at the consumed byte, so duplicated
        // descriptors can write there and subsequent reads see current file data.
        if let Some(source) = self.fd_table.get(&fd).and_then(|fd| fd.file_input(self.budget)) {
            if fd == 0 {
                source.rewind_read_ahead(stdin);
                source.unread.borrow_mut().clone_from(stdin);
            } else {
                source.rewind_read_ahead(&mut source.unread.borrow_mut());
                self.sync_shared_stdin(self.resolve_in_fd(fd), stdin, false);
            }
        }
        Ok((out, escaped_offsets, terminated))
    }

    fn sync_shared_stdin(&mut self, canon: u32, stdin: &mut String, from_stdin: bool) {
        let same_file = matches!(self.fd_table.get(&0).and_then(FdTarget::cursor), Some(unread)
            if self.in_fds.get(&canon).is_some_and(|source| Rc::ptr_eq(unread, source)));
        if canon >= 3 && canon != STDIN_STREAM_FD && (same_file || self.resolve_in_fd(0) == canon) {
            if from_stdin {
                self.in_fds
                    .entry(canon)
                    .or_default()
                    .borrow_mut()
                    .clone_from(stdin);
            } else if let Some(buf) = self.in_fds.get(&canon) {
                *stdin = buf.borrow().clone();
            }
        }
    }

    fn builtin_read(
        &mut self,
        args: &[String],
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        const READ_USAGE: &str = "read: usage: read [-Eers] [-a array] [-d delim] [-i text] [-n nchars] [-N nchars] [-p prompt] [-t timeout] [-u fd] [name ...]\n";
        let prefix = self.diag_prefix();

        let mut raw_mode = false;
        let mut delim_byte: Option<u8> = None;
        let mut nchars: Option<usize> = None;
        let mut exact_chars = false;
        let mut array_name: Option<String> = None;
        let mut fd_num: u32 = 0;
        let mut timeout_secs: Option<f64> = None;
        let mut terminal_flag: Option<char> = None;
        let mut vars: Vec<String> = Vec::new();

        let mut idx = 0usize;
        while idx < args.len() {
            let arg = &args[idx];
            if arg == "--" {
                idx += 1;
                break;
            }
            let raw_arg = stream_string_to_bytes(arg);
            if raw_arg.first() != Some(&b'-') || raw_arg.len() == 1 {
                break;
            }
            idx += 1;
            let mut c_idx = 1usize;
            while c_idx < raw_arg.len() {
                let flag_byte = raw_arg[c_idx];
                let flag = flag_byte as char;
                c_idx += 1;
                match flag_byte {
                    b'r' => {
                        raw_mode = true;
                    }
                    b's' | b'e' | b'E' => {
                        terminal_flag = Some(flag);
                    }
                    b'a' | b'd' | b'i' | b'n' | b'N' | b'p' | b't' | b'u' => {
                        let val = if c_idx < raw_arg.len() {
                            let rest = bytes_to_stream_string(&raw_arg[c_idx..]);
                            c_idx = raw_arg.len();
                            rest
                        } else if idx < args.len() {
                            let v = args[idx].clone();
                            idx += 1;
                            v
                        } else {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!(
                                    "{prefix}read: -{flag}: option requires an argument\n{READ_USAGE}"
                                ),
                                exit_code: 2,
                            });
                        };
                        match flag_byte {
                            b'a' => {
                                array_name = Some(val);
                            }
                            b'd' => {
                                let raw_delim = stream_string_to_bytes(&val);
                                delim_byte = Some(raw_delim.first().copied().unwrap_or(0));
                            }
                            b'p' | b'i' => {
                                terminal_flag = Some(flag);
                            }
                            b't' => match parse_read_timeout(&val) {
                                Some(t) => {
                                    timeout_secs = Some(t);
                                }
                                None => {
                                    return Ok(BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format!(
                                            "{prefix}read: {val}: invalid timeout specification\n"
                                        ),
                                        exit_code: 1,
                                    });
                                }
                            },
                            b'u' => match parse_read_fd(&val) {
                                Some(fd) => {
                                    if !self.is_fd_open(fd) {
                                        return Ok(BuiltinOutcome {
                                            stdout: String::new(),
                                            stderr: format!(
                                                "{prefix}read: {fd}: invalid file descriptor: Bad file descriptor\n"
                                            ),
                                            exit_code: 1,
                                        });
                                    }
                                    fd_num = fd;
                                }
                                None => {
                                    return Ok(BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format!(
                                            "{prefix}read: {val}: invalid file descriptor specification\n"
                                        ),
                                        exit_code: 1,
                                    });
                                }
                            },
                            b'n' | b'N' => {
                                exact_chars |= flag_byte == b'N';
                                match parse_read_count(&val) {
                                    Ok(c) => {
                                        nchars = Some(c);
                                    }
                                    Err(_is_overflow) => {
                                        let is_hex = val.starts_with("0x") || val.starts_with("0X");
                                        let hex_label = if is_hex { "hex " } else { "" };
                                        return Ok(BuiltinOutcome {
                                            stdout: String::new(),
                                            stderr: format!(
                                                "{prefix}read: {val}: invalid {hex_label}number\n"
                                            ),
                                            exit_code: 1,
                                        });
                                    }
                                }
                            }
                            _ => unreachable!(),
                        }
                    }
                    _ => {
                        let flag_str = bytes_to_stream_string(&[flag_byte]);
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!(
                                "{prefix}read: -{flag_str}: invalid option\n{READ_USAGE}"
                            ),
                            exit_code: 2,
                        });
                    }
                }
            }
        }
        while idx < args.len() {
            vars.push(args[idx].clone());
            idx += 1;
        }

        if timeout_secs == Some(0.0) {
            if !self.is_fd_open(fd_num) {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 1,
                });
            }
            if !self.is_fd_readable(fd_num) {
                match self.fd_table.get(&fd_num) {
                    Some(FdTarget::File { path, .. })
                        if !self.is_default_null(path) =>
                    {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 0,
                        });
                    }
                    Some(
                        FdTarget::PipeStdout { peer_retired }
                        | FdTarget::SavedStdout {
                            pipe_peer_retired: Some(peer_retired),
                            ..
                        },
                    ) => {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: if *peer_retired { 0 } else { 1 },
                        });
                    }
                    _ => {}
                }
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!(
                        "{prefix}read: descriptor readiness unavailable through this extension API\n"
                    ),
                    exit_code: 1,
                });
            }
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            });
        }

        if let Some(tflag) = terminal_flag {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!(
                    "{prefix}read: -{tflag}: terminal input capabilities unavailable through this extension API\n"
                ),
                exit_code: 1,
            });
        }

        let valid_destination = |name: &str| match name.split_once('[') {
            Some((base, sub)) => is_valid_shell_ident(base) && sub.ends_with(']'),
            None => is_valid_shell_ident(name),
        };
        if let Some(first_var) = vars.first()
            && !valid_destination(first_var)
        {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}read: `{first_var}': not a valid identifier\n"),
                exit_code: 1,
            });
        }

        let effective_timeout = match timeout_secs {
            Some(t) => Some(t),
            None if nchars != Some(0) => self.env.get("TMOUT").and_then(|v| parse_read_timeout(v)),
            None => None,
        };

        let mut timed_out = false;
        if !self.is_fd_readable(fd_num) && nchars != Some(0) {
            if effective_timeout.is_some_and(|t| t > 0.0) {
                match self.fd_table.get(&fd_num) {
                    Some(FdTarget::File { path, .. })
                        if !self.is_default_null(path) => {}
                    Some(
                        FdTarget::PipeStdout { peer_retired }
                        | FdTarget::SavedStdout {
                            pipe_peer_retired: Some(peer_retired),
                            ..
                        },
                    ) => {
                        timed_out = !*peer_retired;
                    }
                    _ => {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!(
                                "{prefix}read: descriptor timeout observation unavailable through this extension API\n"
                            ),
                            exit_code: 1,
                        });
                    }
                }
            }
            if !timed_out {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}read: {fd_num}: read error: Bad file descriptor\n"),
                    exit_code: 1,
                });
            }
        }

        let byte_locale = is_select_byte_locale(self.env);
        let effective_delim: Option<u8> = if exact_chars {
            None
        } else {
            Some(delim_byte.unwrap_or(b'\n'))
        };

        let (record_bytes, escaped_offsets, terminated) = if timed_out || nchars == Some(0) {
            (
                Vec::new(),
                Vec::new(),
                !timed_out && self.is_fd_readable(fd_num),
            )
        } else {
            match self.read_record(
                fd_num,
                stdin,
                raw_mode,
                effective_delim,
                nchars,
                byte_locale,
            ) {
                Ok(record) => record,
                Err(error) => {
                    self.budget.check_exceeded().map_err(EvalError::Budget)?;
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}{error}\n"),
                        exit_code: 1,
                    });
                }
            }
        };

        let ifs_bytes: Vec<u8> = if exact_chars {
            Vec::new()
        } else {
            stream_string_to_bytes(effective_ifs(self.env))
        };

        let status = if timed_out {
            142
        } else if terminated {
            0
        } else {
            1
        };

        let mut stderr = String::new();
        if let Some(arr) = array_name {
            let resolved = resolve_nameref_base(&arr, self.env).to_string();
            if !is_valid_shell_ident(&resolved) {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}read: `{resolved}': not a valid identifier\n"),
                    exit_code: 1,
                });
            }
            if !self.env.contains_key(&format!("\0nameref__{resolved}"))
                && let Some(attr) = self.env.get_mut(&format!("\0attr__{resolved}"))
                && attr.contains('n')
            {
                attr.retain(|flag| flag != 'n');
                stderr.push_str(&format!("{prefix}warning: {arr}: removing nameref attribute\n"));
            }
            if self
                .env
                .get(&format!("\0attr__{resolved}"))
                .is_some_and(|a| a.contains('r'))
            {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{stderr}{prefix}{arr}: readonly variable\n"),
                    exit_code: 1,
                });
            }
            if self.env.contains_key(&format!("\0assoc__{resolved}"))
                || self.env.get(&format!("\0attr__{resolved}")).is_some_and(|attr| attr.contains('A'))
            {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}read: {arr}: not an indexed array\n"),
                    exit_code: 1,
                });
            }
            let fields = split_read_fields(
                &record_bytes,
                &escaped_offsets,
                &ifs_bytes,
                None,
                byte_locale,
            );
            if fields.len() > self.budget.limits.max_expansion_fields {
                return Ok(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}indexed array: private Map slot limit exceeded\n"),
                    exit_code: 1,
                });
            }
            for f in &fields {
                if f.len() > self.budget.limits.max_expansion_bytes {
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                        self.budget.limits.max_expansion_bytes
                    )));
                }
            }
            let arr_prefix = format!("{resolved}[");
            let old_keys: Vec<String> = self
                .env
                .keys()
                .filter(|k| k.starts_with(&arr_prefix))
                .cloned()
                .collect();
            for k in old_keys {
                self.env.remove(&k);
            }
            self.env.remove(&resolved);
            self.env.remove(&format!("\0nameref__{resolved}"));
            self.env.remove(&format!("\0assoc__{resolved}"));
            self.env
                .insert(format!("\0declared__{resolved}"), "1".to_string());
            let integer = self.env.get(&format!("\0attr__{resolved}")).is_some_and(|attr| attr.contains('i'));
            sync_array_metadata(&resolved, self.env);
            for (i, f) in fields.into_iter().enumerate() {
                let value = match apply_var_attributes(&resolved, &bytes_to_stream_string(&f), self.env) {
                    Ok(value) => value,
                    Err(message) => {
                        let exit_code = self.fatal_expansion_error(&message, &mut stderr);
                        return Ok(BuiltinOutcome { stdout: String::new(), stderr, exit_code });
                    }
                };
                if stream_byte_len(&value) > self.budget.limits.max_expansion_bytes {
                    sync_array_metadata(&resolved, self.env);
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                        self.budget.limits.max_expansion_bytes
                    )));
                }
                let key = format!("{resolved}[{i}]");
                if integer {
                    let stored_elems = self.env.keys().filter(|key| {
                        key.strip_prefix(&arr_prefix).and_then(|sub| sub.strip_suffix(']')).is_some()
                    }).count();
                    if stored_elems + usize::from(!self.env.contains_key(&key)) > self.budget.limits.max_expansion_fields {
                        sync_array_metadata(&resolved, self.env);
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("{stderr}{prefix}indexed array: private Map slot limit exceeded\n"),
                            exit_code: 1,
                        });
                    }
                }
                self.env.insert(key, value);
                if integer { sync_array_metadata(&resolved, self.env); }
            }
            if !integer { sync_array_metadata(&resolved, self.env); }
        } else {
            let default_reply = vars.is_empty();
            let target_names: Vec<String> = if default_reply {
                vec!["REPLY".to_string()]
            } else {
                vars.clone()
            };
            let fields = if default_reply {
                None
            } else {
                Some(split_read_fields(
                    &record_bytes,
                    &escaped_offsets,
                    &ifs_bytes,
                    Some(target_names.len()),
                    byte_locale,
                ))
            };
            for (i, orig_name) in target_names.iter().enumerate() {
                if !valid_destination(orig_name) {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}read: `{orig_name}': not a valid identifier\n"),
                        exit_code: 1,
                    });
                }
                let resolved = resolve_nameref_base(orig_name, self.env).to_string();
                let base = resolved
                    .split_once('[')
                    .map(|(b, _)| b)
                    .unwrap_or(&resolved);
                let base = resolve_nameref_base(base, self.env).to_string();
                if self
                    .env
                    .get(&format!("\0attr__{base}"))
                    .is_some_and(|a| a.contains('r'))
                {
                    // read evaluates an explicit subscript even when assignment is readonly.
                    if let Some((_, sub)) = resolved.split_once('[')
                        && let Some(sub) = sub.strip_suffix(']')
                    {
                        if self
                            .env
                            .get(&format!("\0assoc__{base}"))
                            .is_some_and(|v| v == "1")
                        {
                            self.associative_write_key(sub)?;
                        } else if let Err(message) = self.indexed_write_subscript(&base, sub)? {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{message}\n"),
                                exit_code: 1,
                            });
                        }
                    }
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}{base}: readonly variable\n"),
                        exit_code: if default_reply || i + 1 < target_names.len() {
                            2
                        } else {
                            1
                        },
                    });
                }
                let val_bytes: &[u8] = match &fields {
                    Some(f_list) => f_list.get(i).map(|v| v.as_slice()).unwrap_or(&[]),
                    None => &record_bytes,
                };
                if val_bytes.len() > self.budget.limits.max_expansion_bytes {
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                        self.budget.limits.max_expansion_bytes
                    )));
                }
                let val_str = bytes_to_stream_string(val_bytes);
                self.assign_variable(&resolved, &val_str, false)?;
            }
        }

        Ok(BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code: status,
        })
    }

    fn builtin_mapfile(
        &mut self,
        cmd: &str,
        args: &[String],
        stdin: &mut String,
    ) -> Result<BuiltinOutcome, EvalError> {
        let prefix = self.diag_prefix();
        let usage = format!(
            "{cmd}: usage: {cmd} [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]\n"
        );

        let mut strip_delim = false;
        let mut delim_byte: u8 = b'\n';
        let mut skip_count: u64 = 0;
        let mut max_count: u64 = 0;
        let mut origin: u32 = 0;
        let mut clear = true;
        let mut callback: Option<String> = None;
        let mut quantum: u64 = 5000;
        let mut fd_num: u32 = 0;
        let mut operands: Vec<String> = Vec::new();

        let mut idx = 0usize;
        while idx < args.len() {
            let arg = &args[idx];
            if arg == "--" {
                operands.extend_from_slice(&args[idx + 1..]);
                break;
            }
            if arg == "--help" {
                return Ok(BuiltinOutcome {
                    stdout: mapfile_help_header(cmd),
                    stderr: String::new(),
                    exit_code: 2,
                });
            }
            let raw_arg = stream_string_to_bytes(arg);
            if raw_arg.first() != Some(&b'-') || raw_arg.len() == 1 {
                operands.extend_from_slice(&args[idx..]);
                break;
            }
            idx += 1;
            let mut c_idx = 1usize;
            while c_idx < raw_arg.len() {
                let flag_byte = raw_arg[c_idx];
                let flag = flag_byte as char;
                c_idx += 1;
                if flag_byte == b't' {
                    strip_delim = true;
                    continue;
                }
                if !matches!(flag_byte, b'd' | b'n' | b'O' | b's' | b'u' | b'C' | b'c') {
                    let flag_str = bytes_to_stream_string(&[flag_byte]);
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}{cmd}: -{flag_str}: invalid option\n{usage}"),
                        exit_code: 2,
                    });
                }
                let val = if c_idx < raw_arg.len() {
                    let rest = bytes_to_stream_string(&raw_arg[c_idx..]);
                    c_idx = raw_arg.len();
                    rest
                } else if idx < args.len() {
                    let v = args[idx].clone();
                    idx += 1;
                    v
                } else {
                    return Ok(BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "{prefix}{cmd}: -{flag}: option requires an argument\n{usage}"
                        ),
                        exit_code: 2,
                    });
                };
                match flag_byte {
                    b'd' => {
                        let raw_delim = stream_string_to_bytes(&val);
                        delim_byte = raw_delim.first().copied().unwrap_or(0);
                    }
                    b'C' => {
                        callback = Some(val);
                    }
                    b'u' => match parse_mapfile_decimal(&val, 2_147_483_647) {
                        Some(n) => {
                            let fd = n as u32;
                            if !self.is_fd_open(fd) {
                                return Ok(BuiltinOutcome {
                                    stdout: String::new(),
                                    stderr: format!(
                                        "{prefix}{cmd}: {fd}: invalid file descriptor: Bad file descriptor\n"
                                    ),
                                    exit_code: 1,
                                });
                            }
                            fd_num = fd;
                        }
                        _ => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!(
                                    "{prefix}{cmd}: {val}: invalid file descriptor specification\n"
                                ),
                                exit_code: 1,
                            });
                        }
                    },
                    b'n' => match parse_mapfile_decimal(&val, 4_294_967_295) {
                        Some(n) => {
                            max_count = n;
                        }
                        _ => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{cmd}: {val}: invalid line count\n"),
                                exit_code: 1,
                            });
                        }
                    },
                    b'O' => match parse_mapfile_decimal(&val, 4_294_967_295) {
                        Some(n) => {
                            origin = n as u32;
                            clear = false;
                        }
                        _ => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{cmd}: {val}: invalid array origin\n"),
                                exit_code: 1,
                            });
                        }
                    },
                    b's' => match parse_mapfile_decimal(&val, 4_294_967_295) {
                        Some(n) => {
                            skip_count = n;
                        }
                        _ => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{cmd}: {val}: invalid line count\n"),
                                exit_code: 1,
                            });
                        }
                    },
                    b'c' => match parse_mapfile_decimal(&val, 4_294_967_295) {
                        Some(n) if n >= 1 => {
                            quantum = n;
                        }
                        _ => {
                            return Ok(BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{cmd}: {val}: invalid callback quantum\n"),
                                exit_code: 1,
                            });
                        }
                    },
                    _ => unreachable!(),
                }
            }
        }

        let arr_name = operands
            .first()
            .cloned()
            .unwrap_or_else(|| "MAPFILE".to_string());
        if arr_name.is_empty() {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}{cmd}: empty array variable name\n"),
                exit_code: 2,
            });
        }
        let resolved_arr = resolve_nameref_base(&arr_name, self.env).to_string();
        if !is_valid_shell_ident(&resolved_arr) {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}{cmd}: `{resolved_arr}': not a valid identifier\n"),
                exit_code: 1,
            });
        }

        let mut cb_stderr = String::new();
        if !self.env.contains_key(&format!("\0nameref__{resolved_arr}"))
            && let Some(attr) = self.env.get_mut(&format!("\0attr__{resolved_arr}"))
            && attr.contains('n')
        {
            attr.retain(|flag| flag != 'n');
            cb_stderr.push_str(&format!("{prefix}warning: {arr_name}: removing nameref attribute\n"));
        }
        if self
            .env
            .get(&format!("\0attr__{resolved_arr}"))
            .is_some_and(|a| a.contains('r'))
        {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{cb_stderr}{prefix}{arr_name}: readonly variable\n"),
                exit_code: 1,
            });
        }
        if self.env.contains_key(&format!("\0assoc__{resolved_arr}"))
            || self.env.get(&format!("\0attr__{resolved_arr}")).is_some_and(|attr| attr.contains('A'))
        {
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}{cmd}: {arr_name}: not an indexed array\n"),
                exit_code: 1,
            });
        }

        let active_key = format!("\0mapfile_active__{resolved_arr}");
        let active_token = self
            .env
            .get(&active_key)
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0)
            .wrapping_add(1)
            .to_string();
        self.env.insert(active_key.clone(), active_token.clone());

        let arr_prefix = format!("{resolved_arr}[");
        if clear {
            let old_keys: Vec<String> = self
                .env
                .keys()
                .filter(|k| k.starts_with(&arr_prefix))
                .cloned()
                .collect();
            for k in old_keys {
                self.env.remove(&k);
            }
            self.env.remove(&resolved_arr);
            self.env.remove(&format!("\0nameref__{resolved_arr}"));
            self.env.remove(&format!("\0assoc__{resolved_arr}"));
            self.env
                .insert(format!("\0declared__{resolved_arr}"), "1".to_string());
            sync_array_metadata(&resolved_arr, self.env);
        } else {
            let has_arr_elems = self.env.keys().any(|k| k.starts_with(&arr_prefix));
            if !has_arr_elems {
                if let Some(scalar_val) = self.env.remove(&resolved_arr) {
                    self.env.insert(format!("{resolved_arr}[0]"), scalar_val);
                }
                self.env
                    .insert(format!("\0declared__{resolved_arr}"), "1".to_string());
                sync_array_metadata(&resolved_arr, self.env);
            }
        }

        if !self.is_fd_readable(fd_num) {
            self.env.remove(&active_key);
            return Ok(BuiltinOutcome {
                stdout: String::new(),
                stderr: cb_stderr,
                exit_code: 0,
            });
        }

        let mut cb_stdout = String::new();
        let stream = matches!(
            self.fd_table.get(&fd_num),
            Some(FdTarget::InputStream { .. })
        );
        let mut total_input_bytes = 0usize;

        let mut take_next_record =
            |this: &mut Self, stdin: &mut String| -> Result<Option<Vec<u8>>, EvalError> {
                this.budget.tick_loop().map_err(EvalError::Budget)?;
                let budget = this.budget;
                let result = this.read_delimited_record(fd_num, stdin, delim_byte, |used, len| {
                    total_input_bytes = total_input_bytes.saturating_add(used);
                    if !stream && total_input_bytes > budget.limits.max_input_bytes {
                        return Err(budget.record_exceeded(format!(
                            "Execution aborted: Shell limit exceeded: maxInputBytes ({})",
                            budget.limits.max_input_bytes
                        )));
                    }
                    if len > budget.limits.max_output_bytes {
                        return Err(budget.record_exceeded(format!(
                            "Execution aborted: Shell limit exceeded: maxOutputBytes ({})",
                            budget.limits.max_output_bytes
                        )));
                    }
                    Ok(())
                });
                budget.check_exceeded().map_err(EvalError::Budget)?;
                // mapfile stops at a source error without publishing the incomplete record.
                Ok(result.unwrap_or(None))
            };

        for _ in 0..skip_count {
            match take_next_record(self, stdin)? {
                Some(_) => {}
                None => {
                    self.env.remove(&active_key);
                    return Ok(BuiltinOutcome {
                        stdout: cb_stdout,
                        stderr: cb_stderr,
                        exit_code: 0,
                    });
                }
            }
        }

        let mut index: u32 = origin;
        let mut count: u64 = 1;

        loop {
            if max_count != 0 && count > max_count {
                break;
            }
            let Some(rec_bytes) = take_next_record(self, stdin)? else {
                break;
            };
            let nul_pos = rec_bytes.iter().position(|&b| b == 0);
            let mut length = nul_pos.unwrap_or(rec_bytes.len());
            if strip_delim && length > 0 && rec_bytes[length - 1] == delim_byte {
                length -= 1;
            }
            let line_slice = &rec_bytes[..length];

            if let Some(ref cb) = callback
                && count != 0
                && count % quantum == 0
            {
                let cb_source = format_mapfile_callback_command(cb, index, line_slice);
                if cb_source.len() > self.budget.limits.max_source_bytes {
                    self.env.remove(&active_key);
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxSourceBytes ({})",
                        self.budget.limits.max_source_bytes
                    )));
                }
                let outer_script = self
                    .script_name
                    .clone()
                    .unwrap_or_else(|| "shell".to_string());
                let prev_script = self.script_name.clone();
                let prev_line = self.current_line;
                let diag_offset = prev_line.saturating_sub(1);
                let prev_cb_offset = std::mem::replace(&mut self.callback_line_offset, diag_offset);
                self.mapfile_callback_depth += 1;
                let cb_res = self.eval_script_units(&cb_source, stdin);
                self.mapfile_callback_depth -= 1;
                self.callback_line_offset = prev_cb_offset;
                self.current_line = prev_line;
                self.script_name = prev_script;
                match cb_res {
                    Ok(cb_out) => {
                        cb_stdout.push_str(&cb_out.stdout);
                        cb_stderr.push_str(&cb_out.stderr);
                    }
                    Err(EvalError::Syntax(syn_msg)) => {
                        cb_stderr.push_str(&format_callback_syntax_diagnostic(
                            &format!("{outer_script}: stdin"),
                            diag_offset,
                            &cb_source,
                            &syn_msg,
                        ));
                        self.last_exit = 2;
                    }
                    Err(other) => {
                        self.env.remove(&active_key);
                        return Err(other);
                    }
                }
                if let Some(exit_code) = self.exit_requested {
                    self.env.remove(&active_key);
                    return Ok(BuiltinOutcome {
                        stdout: cb_stdout,
                        stderr: cb_stderr,
                        exit_code,
                    });
                }
                if let Some(ret_code) = self.return_requested {
                    self.env.remove(&active_key);
                    return Ok(BuiltinOutcome {
                        stdout: cb_stdout,
                        stderr: cb_stderr,
                        exit_code: ret_code,
                    });
                }
                if self.break_count > 0 || self.continue_count > 0 {
                    self.env.remove(&active_key);
                    return Ok(BuiltinOutcome {
                        stdout: cb_stdout,
                        stderr: cb_stderr,
                        exit_code: 0,
                    });
                }
            }

            if self.env.get(&active_key) != Some(&active_token) {
                self.env.remove(&active_key);
                return Ok(BuiltinOutcome {
                    stdout: cb_stdout,
                    stderr: format!(
                        "{cb_stderr}{prefix}indexed array: incremental target identity changed\n"
                    ),
                    exit_code: 1,
                });
            }
            if line_slice.len() > self.budget.limits.max_expansion_bytes {
                self.env.remove(&active_key);
                return Err(EvalError::Budget(format!(
                    "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                    self.budget.limits.max_expansion_bytes
                )));
            }
            let elem_key = format!("{resolved_arr}[{index}]");
            let value = match apply_var_attributes(&resolved_arr, &bytes_to_stream_string(line_slice), self.env) {
                Ok(value) => value,
                Err(message) => {
                    self.env.remove(&active_key);
                    let exit_code = self.fatal_expansion_error(&message, &mut cb_stderr);
                    return Ok(BuiltinOutcome { stdout: cb_stdout, stderr: cb_stderr, exit_code });
                }
            };
            if stream_byte_len(&value) > self.budget.limits.max_expansion_bytes {
                self.env.remove(&active_key);
                return Err(EvalError::Budget(format!(
                    "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                    self.budget.limits.max_expansion_bytes
                )));
            }
            let stored_elems = self.env.keys().filter(|key| {
                key.strip_prefix(&arr_prefix).and_then(|sub| sub.strip_suffix(']')).is_some()
            }).count();
            if stored_elems + usize::from(!self.env.contains_key(&elem_key)) > self.budget.limits.max_expansion_fields {
                self.env.remove(&active_key);
                return Ok(BuiltinOutcome {
                    stdout: cb_stdout,
                    stderr: format!("{cb_stderr}{prefix}indexed array: private Map slot limit exceeded\n"),
                    exit_code: 1,
                });
            }
            self.env.insert(elem_key, value);
            sync_array_metadata(&resolved_arr, self.env);

            index = index.wrapping_add(1);
            count = (count.wrapping_add(1)) & 0xffff_ffff;
        }

        self.env.remove(&active_key);

        Ok(BuiltinOutcome {
            stdout: cb_stdout,
            stderr: cb_stderr,
            exit_code: 0,
        })
    }

    fn builtin_getopts(&mut self, args: &[String]) -> BuiltinOutcome {
        if args.iter().any(|a| a.contains('\0')) {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "getopts: arguments must be strings without NUL\n".to_string(),
                exit_code: 2,
            };
        }
        let offset = if args.first().map(|s| s.as_str()) == Some("--") {
            1
        } else {
            0
        };
        if offset == 0
            && let Some(first) = args.first()
            && first.starts_with('-')
            && first != "-"
        {
            let ch = first.chars().nth(1).unwrap_or('-');
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!(
                    "getopts: -{ch}: invalid option\ngetopts: usage: getopts optstring name [arg ...]\n"
                ),
                exit_code: 2,
            };
        }
        if args.len() - offset < 2 {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "getopts: usage: getopts optstring name [arg ...]\n".to_string(),
                exit_code: 2,
            };
        }
        let optstring = args[offset].clone();
        let var_name = args[offset + 1].clone();
        let opt_args: Vec<String> = if args.len() > offset + 2 {
            args[offset + 2..].to_vec()
        } else {
            self.pos_args.clone()
        };
        if opt_args.iter().any(|a| a.contains('\0')) {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "getopts: arguments must be strings without NUL\n".to_string(),
                exit_code: 2,
            };
        }
        if !optstring.is_ascii() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "getopts: Non-ASCII getopts option specifications are unsupported\n"
                    .to_string(),
                exit_code: 2,
            };
        }
        let opt_bytes = optstring.as_bytes();
        let silent = opt_bytes.first() == Some(&b':');
        let mut spec = [-1i8; 128];
        let mut pos = if silent { 1usize } else { 0usize };
        while pos < opt_bytes.len() {
            let code = opt_bytes[pos] as usize;
            if code != b':' as usize && code != b'?' as usize && spec[code] == -1 {
                spec[code] = i8::from(opt_bytes.get(pos + 1) == Some(&b':'));
            }
            pos += 1;
        }

        let report_errors = self
            .env
            .get("OPTERR")
            .map(|v| v.is_empty() || decimal_index(v) != 0)
            .unwrap_or(true);
        let prog_name = self
            .env
            .get("0")
            .cloned()
            .or_else(|| self.script_name.clone())
            .unwrap_or_else(|| "shell".to_string());

        let state_index = self
            .env
            .get("\0getopts_index")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        let mut index = if state_index == 0 {
            1usize
        } else {
            state_index
        };
        let mut active: Option<(usize, usize)> = if state_index == 0 {
            None
        } else {
            self.env
                .get("\0getopts_active_arg")
                .and_then(|a| a.parse::<usize>().ok())
                .zip(
                    self.env
                        .get("\0getopts_active_off")
                        .and_then(|o| o.parse::<usize>().ok()),
                )
        };

        if let Some((arg_i, off_i)) = active
            && opt_args.get(arg_i).is_none_or(|s| off_i >= s.len())
        {
            active = None;
        }

        let apply_result = |this: &mut Self,
                            next_index: usize,
                            next_active: Option<(usize, usize)>,
                            next_optind: usize,
                            opt_val: &str,
                            optarg_val: Option<String>,
                            diag: Option<String>,
                            status: i32|
         -> BuiltinOutcome {
            this.env
                .insert("\0getopts_index".to_string(), next_index.to_string());
            if let Some((aa, ao)) = next_active {
                this.env
                    .insert("\0getopts_active_arg".to_string(), aa.to_string());
                this.env
                    .insert("\0getopts_active_off".to_string(), ao.to_string());
            } else {
                this.env.remove("\0getopts_active_arg");
                this.env.remove("\0getopts_active_off");
            }
            let mut stderr = diag.unwrap_or_default();
            let resolved_optind = resolve_nameref_base("OPTIND", this.env).to_string();
            if this
                .env
                .get(&format!("\0attr__{resolved_optind}"))
                .is_some_and(|a| a.contains('r'))
            {
                stderr.push_str(&format!("{resolved_optind}: readonly variable\n"));
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr,
                    exit_code: 1,
                };
            }
            this.env
                .insert("OPTIND".to_string(), next_optind.to_string());
            if this.env.get("\0set_allexport").is_some_and(|v| v == "1") {
                this.env.remove("\0unexported__OPTIND");
            }

            let resolved_optarg = resolve_nameref_base("OPTARG", this.env).to_string();
            if this
                .env
                .get(&format!("\0attr__{resolved_optarg}"))
                .is_some_and(|a| a.contains('r'))
            {
                stderr.push_str(&format!("{resolved_optarg}: readonly variable\n"));
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr,
                    exit_code: 1,
                };
            }
            if let Some(arg_s) = optarg_val {
                let already_existed = this.env.contains_key(&resolved_optarg);
                let was_unexported = this
                    .env
                    .contains_key(&format!("\0unexported__{resolved_optarg}"));
                let allexport = this.env.get("\0set_allexport").is_some_and(|v| v == "1");
                let attr_x = this
                    .env
                    .get(&format!("\0attr__{resolved_optarg}"))
                    .is_some_and(|a| a.contains('x'));
                if allexport || attr_x {
                    this.env.remove(&format!("\0unexported__{resolved_optarg}"));
                } else if !already_existed || was_unexported {
                    this.env
                        .insert(format!("\0unexported__{resolved_optarg}"), "1".to_string());
                }
                this.env.insert(resolved_optarg, arg_s);
            } else {
                this.env.remove(&resolved_optarg);
                this.env.remove(&format!("\0attr__{resolved_optarg}"));
                this.env.remove(&format!("\0declared__{resolved_optarg}"));
            }

            if !is_valid_shell_ident(&var_name) {
                stderr.push_str(&format!("getopts: `{var_name}': not a valid identifier\n"));
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr,
                    exit_code: 1,
                };
            }
            if let Err(err_msg) = this.assign_variable(&var_name, opt_val, false) {
                let err_msg = match err_msg {
                    EvalError::Syntax(m)
                    | EvalError::Budget(m)
                    | EvalError::OutputClose(m)
                    | EvalError::UnportedCommand(m) => m,
                };
                stderr.push_str(&format!("{err_msg}\n"));
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr,
                    exit_code: 1,
                };
            }
            BuiltinOutcome {
                stdout: String::new(),
                stderr,
                exit_code: status,
            }
        };

        if index > opt_args.len() {
            let end_idx = opt_args.len() + 1;
            return apply_result(self, end_idx, None, end_idx, "?", None, None, 1);
        }
        if active.is_none() {
            let token = &opt_args[index - 1];
            if token.len() < 2 || !token.starts_with('-') {
                return apply_result(self, index, None, index, "?", None, None, 1);
            }
            if token == "--" {
                let next_i = index + 1;
                return apply_result(self, next_i, None, next_i, "?", None, None, 1);
            }
            active = Some((index - 1, 1));
        }

        let (act_arg, act_off) = active.unwrap();
        let token = &opt_args[act_arg];
        let rest_str = &token[act_off..];
        let Some(flag_ch) = rest_str.chars().next() else {
            return apply_result(self, index, None, index, "?", None, None, 1);
        };
        if !flag_ch.is_ascii() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "getopts: Non-ASCII getopts option characters are unsupported\n"
                    .to_string(),
                exit_code: 2,
            };
        }
        let code = flag_ch as usize;
        let next_off = act_off + 1;
        let attached = next_off < token.len();
        let mut next_active = if attached {
            Some((act_arg, next_off))
        } else {
            None
        };
        if !attached {
            index += 1;
        }

        if spec[code] == -1 {
            let diag = if !silent && report_errors {
                Some(format!("{prog_name}: illegal option -- {flag_ch}\n"))
            } else {
                None
            };
            let optarg_v = if silent {
                Some(flag_ch.to_string())
            } else {
                None
            };
            return apply_result(self, index, next_active, index, "?", optarg_v, diag, 0);
        }

        if spec[code] == 1 {
            if attached {
                next_active = None;
                index += 1;
                let val = token[next_off..].to_string();
                return apply_result(
                    self,
                    index,
                    next_active,
                    index,
                    &flag_ch.to_string(),
                    Some(val),
                    None,
                    0,
                );
            }
            if index <= opt_args.len() {
                let val = opt_args[index - 1].clone();
                index += 1;
                return apply_result(
                    self,
                    index,
                    next_active,
                    index,
                    &flag_ch.to_string(),
                    Some(val),
                    None,
                    0,
                );
            }
            let diag = if !silent && report_errors {
                Some(format!(
                    "{prog_name}: option requires an argument -- {flag_ch}\n"
                ))
            } else {
                None
            };
            let opt_out = if silent { ":" } else { "?" };
            let optarg_v = if silent {
                Some(flag_ch.to_string())
            } else {
                None
            };
            return apply_result(self, index, next_active, index, opt_out, optarg_v, diag, 0);
        }

        apply_result(
            self,
            index,
            next_active,
            index,
            &flag_ch.to_string(),
            None,
            None,
            0,
        )
    }

    fn redirect_create_mode(
        &self,
        parent: FuseInode,
        entry: Option<&FuseEntry>,
        controls: &FuseOptions<'_>,
    ) -> Result<Option<u32>, String> {
        if entry.is_some() { return Ok(None); }
        let mode = self.env
            .get("\0umask")
            .and_then(|s| u32::from_str_radix(s, 8).ok())
            .map_or(0o644, |mask| 0o666 & !mask);
        if self.fs.getattr(parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?.permissions {
            Ok(Some(mode))
        } else if mode == 0o644 {
            Ok(None)
        } else {
            Err("ENOTSUP: creation permissions unavailable".into())
        }
    }

    fn open_input_target(
        &self,
        target: &str,
        kind: &RedirectKind,
        outputs: &mut Vec<(usize, Rc<ShellFile>)>,
    ) -> Result<(InputCursor, Option<FdTarget>), BuiltinOutcome> {
        let writable = matches!(kind, RedirectKind::ReadWrite(_));
        let path = crate::vfs::path::absolute_operand(self.cwd, target);
        let error = |e: String| self.redirect_error(target, &e);
        let resolution = self.budget.fuse_path_options(&path).map_err(error)?;
        let unread = InputCursor::default();
        let file = if self.is_default_null(&path) {
            if !writable {
                return Ok((unread, None));
            }
            None
        } else {
            let bytes = stream_string_to_bytes(&path);
            let opening = if writable {
                run_fuse_future(open_fuse_output_checked(self.fs.as_ref(), &bytes, &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::Append,
                    access: FuseAccess::ReadWrite,
                    write_operation: Some(FuseWriteOperation::Write),
                    resolution: resolution.clone(),
                    ..Default::default()
                }, |ino, entry| self.redirect_create_mode(ino, entry, &resolution.operation)))
            } else {
                run_fuse_future(open_fuse_file(self.fs.as_ref(), &bytes, &FuseOpenOptions {
                    access: FuseAccess::Read, write_operation: None, special: None, synchronization: None,
                }, &resolution))
            };
            let mut opened = match opening {
                Err(reason) if self.in_cmdsub_file_shortcut && reason.starts_with("EISDIR:") => return Ok((unread, None)),
                result => result.map_err(error)?,
            };
            if self.in_cmdsub_file_shortcut && opened.path.entry.stat.metadata.kind == crate::vfs::VfsEntryKind::Directory {
                opened.release(&Default::default()).map_err(error)?;
                return Ok((unread, None));
            }
            let file = Rc::new(ShellFile::acquire(&self.fs, opened, &resolution.operation).map_err(error)?);
            if writable {
                outputs.push((self.stage_depth, file.clone()));
            }
            Some(file)
        };
        let description = FdTarget::InputFile {
            writable, path, unread: unread.clone(), file, position: Rc::default(),
        };
        Ok((unread, Some(description)))
    }

    fn open_output_target(
        &self,
        operand: &str,
        kind: &RedirectKind,
        outputs: &mut Vec<(usize, Rc<ShellFile>)>,
    ) -> Result<FdTarget, BuiltinOutcome> {
        let path = crate::vfs::path::absolute_operand(self.cwd, operand);
        let append = matches!(kind, RedirectKind::Append(_) | RedirectKind::BothAppend);
        let exclusive = self.noclobber && !append && !matches!(kind, RedirectKind::Clobber(_));
        let error = |reason: String| {
            if exclusive && reason.starts_with("EEXIST:") {
                self.redirect_error(operand, "cannot overwrite existing file")
            } else {
                self.redirect_error(operand, &reason)
            }
        };
        let resolution = self.budget.fuse_path_options(&path).map_err(error)?;
        let file = if self.is_default_null(&path) {
            None
        } else {
            let bytes = stream_string_to_bytes(&path);
            let write_operation = Some(if append { FuseWriteOperation::Append } else { FuseWriteOperation::Write });
            let device = if exclusive {
                match resolve_fuse_path(self.fs.as_ref(), &bytes, &resolution) {
                    Ok(found) if found.entry.stat.metadata.mode & 0o170000 == 0o020000 => Some(found),
                    Ok(mut found) => { found.forget().map_err(error)?; None }
                    Err(e) if e.starts_with("ENOENT:") || e.starts_with("ELOOP:") => None,
                    Err(e) => return Err(error(e)),
                }
            } else { None };
            let opened = if let Some(device) = device {
                run_fuse_future(open_resolved(self.fs.as_ref(), device, &FuseOpenOptions {
                    access: FuseAccess::Write, write_operation, special: None, synchronization: None,
                }, &resolution.operation))
            } else {
                let flag = if exclusive { FuseCreateFlag::WriteExclusive }
                    else if append { FuseCreateFlag::Append } else { FuseCreateFlag::Write };
                run_fuse_future(open_fuse_output_checked(self.fs.as_ref(), &bytes, &OpenFuseOutputOptions {
                    flag, write_operation,
                    resolution: resolution.clone(), ..Default::default()
                }, |ino, entry| self.redirect_create_mode(ino, entry, &resolution.operation)))
            }.map_err(error)?;
            let file = Rc::new(ShellFile::acquire(&self.fs, opened, &resolution.operation).map_err(error)?);
            outputs.push((self.stage_depth, file.clone()));
            Some(file)
        };
        Ok(FdTarget::File { path, file, offset: (!append).then(|| Rc::new(Cell::new(0))) })
    }

    fn is_default_null(&self, path: &str) -> bool {
        !self.provided_devices && path == "/dev/null"
    }

    fn redirect_error(&self, target: &str, error: &str) -> BuiltinOutcome {
        let detail = match error.split(':').next().unwrap_or(error) {
            "ENOENT" => "No such file or directory",
            "EACCES" => "Permission denied",
            "EPERM" => "Operation not permitted",
            "ENOTDIR" => "Not a directory",
            "EISDIR" => "Is a directory",
            "ELOOP" => "Too many levels of symbolic links",
            "ENOSPC" => "No space left on device",
            "EROFS" => "Read-only file system",
            _ => error,
        };
        BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{}{target}: {detail}\n", self.diag_prefix()),
            exit_code: 1,
        }
    }


    fn setup_redirects(
        &mut self,
        redirects: &[Redirect],
        default_stdin: &str,
    ) -> Result<
        (
            SavedFds,
            Vec<(u32, Option<InputCursor>)>,
            String,
            bool,
            Option<u32>,
            Option<BuiltinOutcome>,
        ),
        EvalError,
    > {
        if redirects.len() > self.budget.limits.max_redirects {
            return Err(EvalError::Budget(format!(
                "Execution aborted: Shell limit exceeded: maxRedirects ({})",
                self.budget.limits.max_redirects
            )));
        }
        for r in redirects {
            if let RedirectKind::HereDoc {
                eof_warning: Some(w),
                ..
            } = &r.kind
            {
                let prog = self.script_name.as_deref().unwrap_or("shell");
                let msg = format!("{prog}: warning: {w}\n");
                let fd2 = self.fd_table.get(&2).cloned().unwrap_or(FdTarget::Stderr);
                let mut dummy = BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                };
                self.fd_writer().write(&fd2, &msg, 0, &mut dummy);
                self.pending_stdout.push_str(&dummy.stdout);
                self.pending_stderr.push_str(&dummy.stderr);
            }
        }
        let mut output_files = Vec::new();
        let mut saved_fd_table = Vec::new();
        let mut saved_aliases: Vec<(u32, Option<u32>)> = Vec::new();
        let mut saved_in: Vec<(u32, Option<InputCursor>)> = Vec::new();
        let mut local_stdin = String::new();
        let mut use_local = false;
        let mut dup_fd: Option<u32> = None;

        let record_saved_fd =
            |this: &mut Self, saved: &mut Vec<(u32, Option<FdTarget>, bool)>, f: u32| {
                let was_default = this.default_input_fds.remove(&f);
                if !saved.iter().any(|(k, _, _)| *k == f) {
                    saved.push((f, this.fd_table.get(&f).cloned(), was_default));
                }
            };
        let record_saved_alias =
            |aliases: &BTreeMap<u32, u32>, saved: &mut Vec<(u32, Option<u32>)>, f: u32| {
                if !saved.iter().any(|(k, _)| *k == f) {
                    saved.push((f, aliases.get(&f).copied()));
                }
            };

        for r in redirects {
            let mut named_fd = r.variable.as_ref()
                .map(|_| (10..=255).find(|fd| !self.is_fd_open(*fd)).unwrap_or(256));
            let mut named_redirect;
            let r = if let Some(number) = named_fd {
                named_redirect = r.clone();
                match &mut named_redirect.kind {
                    RedirectKind::Out(fd) | RedirectKind::Append(fd) | RedirectKind::Clobber(fd)
                    | RedirectKind::In(fd) | RedirectKind::ReadWrite(fd) | RedirectKind::HereString(fd)
                    | RedirectKind::HereDoc { fd, .. } | RedirectKind::DupOut { fd, .. }
                    | RedirectKind::DupIn { fd, .. } => *fd = number,
                    RedirectKind::BothOut | RedirectKind::BothAppend => unreachable!(),
                }
                &named_redirect
            } else { r };
            let expand_redir_target =
                |this: &mut Self, raw: &str| -> Result<Result<String, BuiltinOutcome>, EvalError> {
                    let fields = this.expand_word_to_fields(raw)?;
                    if fields.len() != 1 {
                        let mut err_out = BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("{raw}: ambiguous redirect\n"),
                            exit_code: 1,
                        };
                        this.route_outcome(&mut err_out);
                        return Ok(Err(err_out));
                    }
                    let target = fields.into_iter().next().unwrap();
                    let file_operand = match r.kind {
                        RedirectKind::DupIn { .. } => false,
                        RedirectKind::DupOut { origin, .. } => {
                            origin == DupOrigin::Default
                                && target != "-"
                                && !target
                                    .trim_end_matches('-')
                                    .bytes()
                                    .all(|b| b.is_ascii_digit())
                        }
                        _ => true,
                    };
                    if file_operand {
                        let full = if target.starts_with('/') {
                            Cow::Borrowed(target.as_str())
                        } else {
                            Cow::Owned(format!("{}/{}", this.cwd.trim_end_matches('/'), target))
                        };
                        if let Err(error) = this.budget.limits.check_path(&full) {
                            let mut out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{}{error}\n", this.diag_prefix()),
                                exit_code: 1,
                            };
                            this.route_outcome(&mut out);
                            return Ok(Err(out));
                        }
                    }
                    Ok(Ok(target))
                };
            match &r.kind {
                RedirectKind::In(fd) | RedirectKind::ReadWrite(fd) => {
                    let target = match expand_redir_target(self, &r.target)? {
                        Ok(target) => target,
                        Err(err_out) => {
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                    };
                    let (content, description) = match self.open_input_target(&target, &r.kind, &mut output_files) {
                        Ok(opened) => opened,
                        Err(mut err_out) => {
                            self.route_outcome(&mut err_out);
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                true,
                                None,
                                Some(err_out),
                            ));
                        }
                    };
                    self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                    record_saved_fd(self, &mut saved_fd_table, *fd);
                    record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                    self.in_fd_aliases.remove(fd);
                    match description {
                        Some(file) => self.fd_table.insert(*fd, file),
                        None => self.fd_table.remove(fd),
                    };
                    if *fd == 0 {
                        local_stdin = content.borrow().clone();
                        use_local = true;
                        dup_fd = None;
                    } else {
                        if !saved_in.iter().any(|(f, _)| f == fd) {
                            saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                        }
                        self.in_fds.insert(*fd, content);
                    }
                }
                RedirectKind::HereString(fd) | RedirectKind::HereDoc { fd, .. } => {
                    let expansion = match &r.kind {
                        RedirectKind::HereDoc { quoted: true, .. } => Ok(r.target.clone()),
                        RedirectKind::HereDoc { doc_line, .. } => self.expand_heredoc_body(
                            &r.target,
                            (*doc_line + self.callback_line_offset).max(1),
                        ),
                        _ => self.expand_word_to_string(&r.target).map(|mut value| {
                            value.push('\n');
                            value
                        }),
                    };
                    let content = match expansion {
                        Ok(value) => value,
                        Err(EvalError::Syntax(msg)) => {
                            if let Some(diag) = msg.strip_prefix("__heredoc_diag__") {
                                let (stdout, stderr) = self.take_pending_output()?;
                                let mut err_out = BuiltinOutcome {
                                    stdout,
                                    stderr: format!("{stderr}{diag}"),
                                    exit_code: 1,
                                };
                                self.route_outcome(&mut err_out);
                                self.last_exit = 1;
                                return Ok((
                                    (saved_fd_table, saved_aliases),
                                    saved_in,
                                    local_stdin,
                                    use_local,
                                    dup_fd,
                                    Some(err_out),
                                ));
                            }
                            let is_param_err = msg.starts_with("__param_err__");
                            let is_nounset = msg.starts_with("__nounset__");
                            let readonly_parameter = msg.starts_with("__param_ro__");
                            let clean = msg
                                .strip_prefix("__param_err__")
                                .or_else(|| msg.strip_prefix("__param_ro__"))
                                .or_else(|| msg.strip_prefix("__nounset__"))
                                .or_else(|| msg.strip_prefix("__arith_expansion__"))
                                .unwrap_or(&msg);
                            let prefix = self.diag_prefix();
                            let (stdout, mut stderr) = self.take_pending_output()?;
                            let code = if readonly_parameter || is_param_err || is_nounset {
                                self.fatal_expansion_error(&msg, &mut stderr)
                            } else {
                                stderr.push_str(&format!("{prefix}{clean}\n"));
                                1
                            };
                            let mut err_out = BuiltinOutcome {
                                stdout,
                                stderr,
                                exit_code: code,
                            };
                            self.route_outcome(&mut err_out);
                            self.last_exit = code;
                            if is_nounset
                                || (is_param_err && !self.isolated_inline_input)
                                || (self.errexit && !self.in_condition)
                            {
                                self.exit_requested = Some(code);
                            }
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                        Err(e) => return Err(e),
                    };
                    let size = stream_byte_len(&content);
                    if self.budget.limits.max_expansion_bytes > 0
                        && size > self.budget.limits.max_expansion_bytes
                    {
                        return Err(EvalError::Budget(format!(
                            "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                            self.budget.limits.max_expansion_bytes
                        )));
                    }
                    if size > self.budget.limits.max_input_bytes {
                        let (stdout, stderr) = self.take_pending_output()?;
                        let mut error = BuiltinOutcome {
                            stdout,
                            stderr: format!(
                                "{stderr}{}EFBIG: file too large, read\n",
                                self.diag_prefix()
                            ),
                            exit_code: 1,
                        };
                        self.route_outcome(&mut error);
                        return Ok((
                            (saved_fd_table, saved_aliases),
                            saved_in,
                            local_stdin,
                            use_local,
                            dup_fd,
                            Some(error),
                        ));
                    }
                    self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                    record_saved_fd(self, &mut saved_fd_table, *fd);
                    record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                    self.fd_table.remove(fd);
                    self.in_fd_aliases.remove(fd);
                    if *fd == 0 {
                        local_stdin = content;
                        use_local = true;
                        dup_fd = None;
                    } else {
                        if !saved_in.iter().any(|(f, _)| f == fd) {
                            saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                        }
                        self.in_fds.insert(*fd, Rc::new(content.into()));
                    }
                }
                RedirectKind::DupIn { fd, raw_move }
                | RedirectKind::DupOut { fd, raw_move, .. } => {
                    let output = matches!(r.kind, RedirectKind::DupOut { .. });
                    let target = match expand_redir_target(self, &r.target)? {
                        Ok(t) => t,
                        Err(err_out) => {
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                    };
                    if target == "-" {
                        let number;
                        let fd = if let Some(name) = &r.variable {
                            let value = self.env.get(resolve_nameref_base(name, self.env));
                            number = match value.filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                                .and_then(|s| s.parse::<u32>().ok()).filter(|n| *n <= 255) {
                                Some(number) => number,
                                None => {
                                    let mut error = BuiltinOutcome {
                                        stdout: String::new(),
                                        stderr: format!("{}{name}: ambiguous redirect\n", self.diag_prefix()),
                                        exit_code: 1,
                                    };
                                    self.route_outcome(&mut error);
                                    return Ok(((saved_fd_table, saved_aliases), saved_in, local_stdin, use_local, dup_fd, Some(error)));
                                }
                            };
                            named_fd = None;
                            &number
                        } else { fd };
                        self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                        record_saved_fd(self, &mut saved_fd_table, *fd);
                        record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                        if *fd == 0 {
                            local_stdin.clear();
                            use_local = true;
                            dup_fd = None;
                        } else {
                            if !saved_in.iter().any(|(f, _)| f == fd) {
                                saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                            }
                            self.in_fds.remove(fd);
                        }
                        self.in_fd_aliases.remove(fd);
                        self.fd_table.insert(*fd, FdTarget::Closed);
                    } else {
                        let (src_str, move_fd) = match target.strip_suffix('-') {
                            Some(s) if !s.is_empty() => (s, true),
                            _ => (target.as_str(), false),
                        };
                        let is_digits =
                            !src_str.is_empty() && src_str.chars().all(|c| c.is_ascii_digit());
                        if !is_digits
                            && matches!(
                                r.kind,
                                RedirectKind::DupOut {
                                    origin: DupOrigin::Default,
                                    ..
                                }
                            )
                        {
                            let opened = match self.open_output_target(
                                &target,
                                &r.kind,
                                &mut output_files,
                            ) {
                                Ok(opened) => opened,
                                Err(mut err_out) => {
                                    self.route_outcome(&mut err_out);
                                    return Ok((
                                        (saved_fd_table, saved_aliases),
                                        saved_in,
                                        local_stdin,
                                        use_local,
                                        dup_fd,
                                        Some(err_out),
                                    ));
                                }
                            };
                            record_saved_fd(self, &mut saved_fd_table, 1);
                            record_saved_fd(self, &mut saved_fd_table, 2);
                            self.fd_table.insert(1, opened.clone());
                            self.fd_table.insert(2, opened);
                            continue;
                        }
                        if !is_digits {
                            let prefix = self.diag_prefix();
                            let mut err_out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{target}: Bad file descriptor\n"),
                                exit_code: 1,
                            };
                            self.route_outcome(&mut err_out);
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                        if move_fd && !*raw_move {
                            let prefix = self.diag_prefix();
                            let mut err_out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{target}: ambiguous redirect\n"),
                                exit_code: 1,
                            };
                            self.route_outcome(&mut err_out);
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                        if let Ok(src_fd) = src_str.parse::<u32>() {
                            if !self.is_fd_open(src_fd)
                                || (!move_fd
                                    && !(if output {
                                        self.is_fd_writable(src_fd)
                                    } else {
                                        self.is_fd_readable(src_fd)
                                    }))
                            {
                                let prefix = self.diag_prefix();
                                let mut err_out = BuiltinOutcome {
                                    stdout: String::new(),
                                    stderr: format!("{prefix}{src_fd}: Bad file descriptor\n"),
                                    exit_code: 1,
                                };
                                self.route_outcome(&mut err_out);
                                return Ok((
                                    (saved_fd_table, saved_aliases),
                                    saved_in,
                                    local_stdin,
                                    use_local,
                                    dup_fd,
                                    Some(err_out),
                                ));
                            }
                            if src_fd == *fd {
                                // Keep the descriptor intact but remember that exec explicitly rebound it.
                                let was_default = self.default_input_fds.contains(fd);
                                record_saved_fd(self, &mut saved_fd_table, *fd);
                                if was_default {
                                    self.default_input_fds.insert(*fd);
                                }
                                continue;
                            }
                            if self.is_fd_readable(src_fd) {
                                if move_fd {
                                    self.evacuate_in_fd_owner(src_fd, &mut saved_aliases);
                                }
                                self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                                record_saved_fd(self, &mut saved_fd_table, *fd);
                                record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                                if *fd != 0 && !saved_in.iter().any(|(f, _)| f == fd) {
                                    saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                                }
                                if self.default_input_fds.contains(&src_fd) {
                                    self.default_input_fds.insert(*fd);
                                }
                                if let Some(file) = self.fd_table.get(&src_fd)
                                    && let Some(unread) = file.cursor()
                                {
                                    self.in_fd_aliases.remove(fd);
                                    if *fd == 0 {
                                        local_stdin.clone_from(&unread.borrow());
                                        use_local = true;
                                        dup_fd = None;
                                    } else {
                                        self.in_fds.insert(*fd, unread.clone());
                                    }
                                    self.fd_table.insert(*fd, file.clone());
                                } else {
                                    let canon = if src_fd == 0 && use_local {
                                        dup_fd.unwrap_or(0)
                                    } else {
                                        self.resolve_in_fd(src_fd)
                                    };
                                    if *fd == 0 {
                                        self.fd_table.remove(&0);
                                        self.in_fd_aliases.remove(&0);
                                        if canon == STDIN_STREAM_FD {
                                            local_stdin.clear();
                                            use_local = false;
                                            dup_fd = None;
                                        } else if canon != 0 {
                                            local_stdin = self
                                                .in_fds
                                                .get(&canon)
                                                .map(|s| s.borrow().clone())
                                                .unwrap_or_default();
                                            use_local = true;
                                            if move_fd && canon == src_fd {
                                                dup_fd = None;
                                            } else {
                                                dup_fd = Some(canon);
                                                self.in_fd_aliases.insert(0, canon);
                                            }
                                        }
                                    } else {
                                        self.fd_table.remove(fd);
                                        if src_fd == 0 && use_local && dup_fd.is_none() {
                                            self.in_fds
                                                .insert(*fd, Rc::new(local_stdin.clone().into()));
                                            self.in_fd_aliases.remove(fd);
                                            self.in_fd_aliases.insert(0, *fd);
                                            dup_fd = Some(*fd);
                                        } else if move_fd
                                            && src_fd != *fd
                                            && canon == src_fd
                                            && src_fd != 0
                                        {
                                            if !saved_in.iter().any(|(f, _)| *f == src_fd) {
                                                saved_in.push((
                                                    src_fd,
                                                    self.in_fds.get(&src_fd).cloned(),
                                                ));
                                            }
                                            if let Some(content) = self.in_fds.remove(&src_fd) {
                                                self.in_fds.insert(*fd, content);
                                            }
                                            self.in_fd_aliases.remove(fd);
                                        } else if canon != *fd {
                                            self.in_fds.remove(fd);
                                            self.in_fd_aliases.insert(*fd, canon);
                                        }
                                    }
                                }
                            } else {
                                self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                                record_saved_fd(self, &mut saved_fd_table, *fd);
                                record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                                if !saved_in.iter().any(|(f, _)| f == fd) {
                                    saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                                }
                                self.in_fds.remove(fd);
                                self.in_fd_aliases.remove(fd);
                                if *fd == 0 {
                                    self.materialize_stdin_aliases(default_stdin, &mut saved_in);
                                    local_stdin.clear();
                                    use_local = true;
                                    dup_fd = None;
                                }
                                let inherited = self
                                    .fd_table
                                    .get(&src_fd)
                                    .cloned()
                                    .unwrap_or(FdTarget::Closed);
                                if matches!(
                                    inherited,
                                    FdTarget::PipeStdout { .. }
                                        | FdTarget::SavedStdout {
                                            pipe_peer_retired: Some(_),
                                            ..
                                        }
                                ) {
                                    self.env.insert(format!("\0pipe_fd__{fd}"), "1".to_string());
                                } else {
                                    self.env.remove(&format!("\0pipe_fd__{fd}"));
                                }
                                self.fd_table.insert(*fd, inherited);
                            }
                            if move_fd && src_fd != *fd {
                                record_saved_fd(self, &mut saved_fd_table, src_fd);
                                record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, src_fd);
                                if src_fd == 0 {
                                    self.fd_table.insert(0, FdTarget::Closed);
                                    self.in_fd_aliases.remove(&0);
                                    local_stdin.clear();
                                    use_local = true;
                                    dup_fd = None;
                                } else {
                                    if !saved_in.iter().any(|(f, _)| *f == src_fd) {
                                        saved_in.push((src_fd, self.in_fds.get(&src_fd).cloned()));
                                    }
                                    self.fd_table.insert(src_fd, FdTarget::Closed);
                                    self.in_fds.remove(&src_fd);
                                    self.in_fd_aliases.remove(&src_fd);
                                }
                            }
                        } else {
                            let prefix = self.diag_prefix();
                            let mut err_out = BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!("{prefix}{target}: Bad file descriptor\n"),
                                exit_code: 1,
                            };
                            self.route_outcome(&mut err_out);
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                    }
                }
                RedirectKind::Out(fd) | RedirectKind::Clobber(fd) | RedirectKind::Append(fd) => {
                    let target = match expand_redir_target(self, &r.target)? {
                        Ok(t) => t,
                        Err(err_out) => {
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                    };
                    let opened =
                        match self.open_output_target(&target, &r.kind, &mut output_files) {
                            Ok(opened) => opened,
                            Err(mut err_out) => {
                                self.route_outcome(&mut err_out);
                                return Ok((
                                    (saved_fd_table, saved_aliases),
                                    saved_in,
                                    local_stdin,
                                    use_local,
                                    dup_fd,
                                    Some(err_out),
                                ));
                            }
                        };
                    self.evacuate_in_fd_owner(*fd, &mut saved_aliases);
                    record_saved_fd(self, &mut saved_fd_table, *fd);
                    record_saved_alias(&self.in_fd_aliases, &mut saved_aliases, *fd);
                    if *fd == 0 {
                        self.materialize_stdin_aliases(default_stdin, &mut saved_in);
                        local_stdin.clear();
                        use_local = true;
                        dup_fd = None;
                    } else {
                        if !saved_in.iter().any(|(f, _)| f == fd) {
                            saved_in.push((*fd, self.in_fds.get(fd).cloned()));
                        }
                        self.in_fds.remove(fd);
                    }
                    self.in_fd_aliases.remove(fd);
                    self.fd_table.insert(*fd, opened);
                }
                RedirectKind::BothOut | RedirectKind::BothAppend => {
                    let target = match expand_redir_target(self, &r.target)? {
                        Ok(t) => t,
                        Err(err_out) => {
                            return Ok((
                                (saved_fd_table, saved_aliases),
                                saved_in,
                                local_stdin,
                                use_local,
                                dup_fd,
                                Some(err_out),
                            ));
                        }
                    };
                    let opened =
                        match self.open_output_target(&target, &r.kind, &mut output_files) {
                            Ok(opened) => opened,
                            Err(mut err_out) => {
                                self.route_outcome(&mut err_out);
                                return Ok((
                                    (saved_fd_table, saved_aliases),
                                    saved_in,
                                    local_stdin,
                                    use_local,
                                    dup_fd,
                                    Some(err_out),
                                ));
                            }
                        };
                    record_saved_fd(self, &mut saved_fd_table, 1);
                    record_saved_fd(self, &mut saved_fd_table, 2);
                    self.fd_table.insert(1, opened.clone());
                    self.fd_table.insert(2, opened);
                }
            }
            if let (Some(name), Some(fd)) = (&r.variable, named_fd) {
                let assignment = if fd > 255 {
                    Ok(Some("Too many open file descriptors".to_string()))
                } else {
                    self.assign_value(name, &fd.to_string(), false)
                };
                let message = match assignment {
                    Ok(message) => message,
                    Err(EvalError::Syntax(message)) => Some(message),
                    Err(error) => return Err(error),
                };
                if let Some(message) = message {
                    let mut error = BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{}{message}\n", self.diag_prefix()),
                        exit_code: 1,
                    };
                    self.route_outcome(&mut error);
                    return Ok(((saved_fd_table, saved_aliases), saved_in, local_stdin, use_local, dup_fd, Some(error)));
                }
                if !self.get_shopt_enabled("varredir_close", false) {
                    saved_fd_table.retain(|(saved, _, _)| *saved != fd);
                    saved_aliases.retain(|(saved, _)| *saved != fd);
                    saved_in.retain(|(saved, _)| *saved != fd);
                }
            }
        }

        self.output_files.extend(output_files);
        Ok((
            (saved_fd_table, saved_aliases),
            saved_in,
            local_stdin,
            use_local,
            dup_fd,
            None,
        ))
    }

    fn restore_redirects(
        &mut self,
        saved_fds: SavedFds,
        saved_in: Vec<(u32, Option<InputCursor>)>,
    ) {
        for (fd, prev, was_default) in saved_fds.0.into_iter().rev() {
            if was_default {
                self.default_input_fds.insert(fd);
            } else {
                self.default_input_fds.remove(&fd);
            }
            match prev {
                Some(target) => {
                    self.fd_table.insert(fd, target);
                }
                None => {
                    self.fd_table.remove(&fd);
                }
            }
        }
        for (fd, prev) in saved_fds.1.into_iter().rev() {
            match prev {
                Some(target) => {
                    self.in_fd_aliases.insert(fd, target);
                }
                None => {
                    self.in_fd_aliases.remove(&fd);
                }
            }
        }
        for (fd, prev) in saved_in {
            if let Some(val) = prev {
                self.in_fds.insert(fd, val);
            } else {
                self.in_fds.remove(&fd);
            }
        }
    }

    fn route_outcome(&mut self, out: &mut BuiltinOutcome) {
        let raw_out = std::mem::take(&mut out.stdout);
        let raw_err = std::mem::take(&mut out.stderr);
        let fd1 = self.fd_table.get(&1).cloned().unwrap_or(FdTarget::Stdout);
        let fd2 = self.fd_table.get(&2).cloned().unwrap_or(FdTarget::Stderr);

        let (out_credit, err_credit) = self.forwarded_output.take();
        let mut forwarded = (0, 0);
        for (fd, data, credit) in [(&fd1, &raw_out, out_credit), (&fd2, &raw_err, err_credit)] {
            let credit = if credit == 0 {
                0
            } else {
                credit.min(stream_byte_len(data))
            };
            match fd {
                FdTarget::Stdout | FdTarget::PipeStdout { .. } => forwarded.0 += credit,
                FdTarget::Stderr => forwarded.1 += credit,
                _ => {}
            }
            self.fd_writer().write(fd, data, credit, out);
        }
        self.forwarded_output.set(forwarded);
    }

    fn fd_writer(&self) -> FdWriter<'a> {
        FdWriter {
            budget: self.budget,
            provided_devices: self.provided_devices,
        }
    }

    fn expand_arith_text(&mut self, text: &str) -> Result<String, EvalError> {
        let mut out = String::new();
        let chars: Vec<char> = text.chars().collect();
        let mut idx = 0usize;
        let mut in_dq = false;
        while idx < chars.len() {
            let c = chars[idx];
            if c == '"' {
                in_dq = !in_dq;
                idx += 1;
                continue;
            }
            if c == '\\' && idx + 1 < chars.len() {
                if chars[idx + 1] == '\n' {
                    idx += 2;
                    continue;
                }
                if matches!(chars[idx + 1], '$' | '`' | '\\' | '"') {
                    out.push(chars[idx + 1]);
                    idx += 2;
                    continue;
                }
            }
            if c == '$' {
                if chars.get(idx + 1) == Some(&'$') {
                    return Err(EvalError::Syntax(super::lexer::dollar_error(
                        &chars,
                        idx + 1,
                    )));
                }
                let expanded = self.expand_dollar(&chars, &mut idx)?;
                out.push_str(&expanded);
                continue;
            }
            if c == '`' {
                let expanded = self.expand_backticks(&chars, &mut idx)?;
                out.push_str(&expanded);
                continue;
            }
            out.push(c);
            idx += 1;
        }
        Ok(out)
    }

    fn expand_heredoc_text(&mut self, text: &str) -> Result<String, EvalError> {
        let mut out = String::new();
        let chars: Vec<char> = text.chars().collect();
        let mut idx = 0usize;
        while idx < chars.len() {
            if chars[idx] == '\\' && idx + 1 < chars.len() {
                if chars[idx + 1] == '\n' {
                    idx += 2;
                    continue;
                }
                if matches!(chars[idx + 1], '$' | '`' | '\\') {
                    out.push(chars[idx + 1]);
                    idx += 2;
                    continue;
                }
            }
            if chars[idx] == '$' {
                if chars.get(idx + 1) == Some(&'$') {
                    return Err(EvalError::Syntax(super::lexer::dollar_error(
                        &chars,
                        idx + 1,
                    )));
                }
                let expanded = self.expand_dollar(&chars, &mut idx)?;
                out.push_str(&expanded);
                continue;
            }
            if chars[idx] == '`' {
                let expanded = self.expand_backticks(&chars, &mut idx)?;
                out.push_str(&expanded);
                continue;
            }
            out.push(chars[idx]);
            idx += 1;
        }
        Ok(out)
    }

    fn format_heredoc_cmdsub_syntax_error(
        &self,
        document_line: usize,
        source_after_open: &str,
        cmd_str: &str,
        err_msg: &str,
        backtick: bool,
    ) -> String {
        let prog = self.script_name.as_deref().unwrap_or("shell");
        let clean = err_msg.strip_prefix("__exit127__").unwrap_or(err_msg);
        if backtick
            && (clean == "Syntax error: unexpected end of file"
                || clean.starts_with("Syntax error: unclosed ")
                || clean.starts_with("Syntax error: Unterminated "))
        {
            let line = document_line + cmd_str.split('\n').count();
            return format!(
                "{prog}: command substitution: line {line}: syntax error: unexpected end of file\n"
            );
        }
        let (tok, line_idx) = if clean == "Syntax error: unexpected end of file"
            || clean == "Syntax error: unexpected `)`"
        {
            (")", cmd_str.split('\n').count().saturating_sub(1))
        } else if let Some(rest) = clean.strip_prefix("Syntax error: unexpected `") {
            let t = rest.strip_suffix('`').unwrap_or("newline");
            let li = cmd_str
                .find(t)
                .map(|i| cmd_str[..i].split('\n').count().saturating_sub(1))
                .unwrap_or(0);
            (t, li)
        } else {
            (")", cmd_str.split('\n').count().saturating_sub(1))
        };
        let line = document_line + line_idx + 1;
        let source_line = source_after_open.split('\n').nth(line_idx).unwrap_or("");
        format!(
            "{prog}: command substitution: line {line}: syntax error near unexpected token `{tok}'\n{prog}: command substitution: line {line}: `{source_line}'\n"
        )
    }

    fn expand_heredoc_body(
        &mut self,
        text: &str,
        document_line: usize,
    ) -> Result<String, EvalError> {
        let prog = self.script_name.as_deref().unwrap_or("shell").to_string();
        let mut out = String::new();
        let char_offsets: Vec<(usize, char)> = text.char_indices().collect();
        let chars: Vec<char> = char_offsets.iter().map(|&(_, c)| c).collect();
        let mut idx = 0usize;
        while idx < chars.len() {
            if chars[idx] == '\\' && idx + 1 < chars.len() {
                if chars[idx + 1] == '\n' {
                    idx += 2;
                    continue;
                }
                if matches!(chars[idx + 1], '$' | '`' | '\\') {
                    out.push(chars[idx + 1]);
                    idx += 2;
                    continue;
                }
            }
            if chars[idx] == '`' {
                let bt_byte = char_offsets[idx].0;
                let mut scan_idx = idx + 1;
                let mut cmd_str = String::new();
                while scan_idx < chars.len() && chars[scan_idx] != '`' {
                    if chars[scan_idx] == '\\'
                        && scan_idx + 1 < chars.len()
                        && matches!(chars[scan_idx + 1], '`' | '$' | '\\')
                    {
                        cmd_str.push(chars[scan_idx + 1]);
                        scan_idx += 2;
                        continue;
                    }
                    cmd_str.push(chars[scan_idx]);
                    scan_idx += 1;
                }
                if scan_idx >= chars.len() {
                    return Err(EvalError::Syntax(format!(
                        "__heredoc_diag__{prog}: line {document_line}: bad substitution: no closing \"`\" in {}\n",
                        &text[bt_byte..]
                    )));
                }
                idx = scan_idx + 1;
                match self.parse_with_current_aliases(&cmd_str, 0) {
                    Err(err_msg) => {
                        self.budget
                            .enter_substitution()
                            .map_err(EvalError::Budget)?;
                        self.budget.leave_substitution();
                        let diag = self.format_heredoc_cmdsub_syntax_error(
                            document_line,
                            &cmd_str,
                            &cmd_str,
                            &err_msg,
                            true,
                        );
                        let fd2 = self.fd_table.get(&2).cloned().unwrap_or(FdTarget::Stderr);
                        let mut dummy = BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 0,
                        };
                        self.fd_writer().write(&fd2, &diag, 0, &mut dummy);
                        self.pending_stdout.push_str(&dummy.stdout);
                        self.pending_stderr.push_str(&dummy.stderr);
                        self.last_exit = 2;
                        continue;
                    }
                    Ok(_) => {
                        let expanded = self.run_command_substitution(&cmd_str)?;
                        out.push_str(&expanded);
                        if self.budget.limits.max_expansion_bytes > 0
                            && stream_string_to_bytes(&out).len()
                                > self.budget.limits.max_expansion_bytes
                        {
                            return Err(EvalError::Budget(format!(
                                "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                                self.budget.limits.max_expansion_bytes
                            )));
                        }
                        continue;
                    }
                }
            }
            if chars[idx] == '$' {
                if idx + 1 >= chars.len() {
                    out.push('$');
                    idx += 1;
                    continue;
                }
                if chars[idx + 1] == '$' {
                    let message = super::lexer::dollar_error(&chars, idx + 1);
                    return Err(EvalError::Syntax(format!(
                        "__heredoc_diag__{prog}: line {document_line}: {message}\n"
                    )));
                }
                if chars[idx + 1] == '(' && idx + 2 < chars.len() && chars[idx + 2] == '(' {
                    match crate::shell::lexer::find_arithmetic_end(&chars, idx + 3, true) {
                        Ok(Some((expr_end, resume_idx))) => {
                            let expr: String = chars[idx + 3..expr_end].iter().collect();
                            idx = resume_idx;
                            let expanded_expr = self.expand_arith_text(&expr)?;
                            let val = eval_arith_formatted(&expanded_expr, self.env)
                                .map_err(EvalError::Syntax)?;
                            out.push_str(&val.to_string());
                            continue;
                        }
                        Ok(None) => {}
                        Err(msg) => {
                            if msg.contains("Unterminated arithmetic expression") {
                                return Err(EvalError::Syntax(format!(
                                    "__heredoc_diag__{prog}: line {document_line}: bad substitution: no closing `)' in {text}\n"
                                )));
                            }
                            return Err(EvalError::Syntax(msg));
                        }
                    }
                }
                if chars[idx + 1] == '(' {
                    let start_char_idx = idx + 2;
                    let start_byte = if start_char_idx < char_offsets.len() {
                        char_offsets[start_char_idx].0
                    } else {
                        text.len()
                    };
                    let source_after_open = &text[start_byte..];
                    let mut scan_idx = idx + 1;
                    let cmd_str = match scan_nested_command_sub(&chars, &mut scan_idx) {
                        Ok(s) => s,
                        Err(_) => {
                            let line = document_line + source_after_open.split('\n').count();
                            return Err(EvalError::Syntax(format!(
                                "__heredoc_diag__{prog}: command substitution: line {line}: unexpected EOF while looking for matching `)'\n"
                            )));
                        }
                    };
                    if !is_cmdsub_file_shortcut(&cmd_str)
                        && let Err(err_msg) = self.parse_with_current_aliases(&cmd_str, 0)
                    {
                        let diag = self.format_heredoc_cmdsub_syntax_error(
                            document_line,
                            source_after_open,
                            &cmd_str,
                            &err_msg,
                            false,
                        );
                        return Err(EvalError::Syntax(format!("__heredoc_diag__{diag}")));
                    }
                    idx = scan_idx;
                    self.retire_notified_jobs();
                    let expanded = self.run_command_substitution(&cmd_str)?;
                    out.push_str(&expanded);
                    if self.budget.limits.max_expansion_bytes > 0
                        && stream_string_to_bytes(&out).len()
                            > self.budget.limits.max_expansion_bytes
                    {
                        return Err(EvalError::Budget(format!(
                            "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                            self.budget.limits.max_expansion_bytes
                        )));
                    }
                    continue;
                }
                if chars[idx + 1] == '{' {
                    let mut scan_idx = idx + 1;
                    if scan_nested_brace_sub(&chars, &mut scan_idx).is_err() {
                        return Err(EvalError::Syntax(format!(
                            "__heredoc_diag__{prog}: line {document_line}: {text}: bad substitution\n"
                        )));
                    }
                    match self.expand_dollar(&chars, &mut idx) {
                        Ok(expanded) => {
                            out.push_str(&expanded);
                            if self.budget.limits.max_expansion_bytes > 0
                                && stream_string_to_bytes(&out).len()
                                    > self.budget.limits.max_expansion_bytes
                            {
                                return Err(EvalError::Budget(format!(
                                    "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                                    self.budget.limits.max_expansion_bytes
                                )));
                            }
                            continue;
                        }
                        Err(EvalError::Syntax(msg)) => {
                            if msg.ends_with(": bad substitution")
                                || msg.starts_with("Syntax error:")
                            {
                                return Err(EvalError::Syntax(format!(
                                    "__heredoc_diag__{prog}: line {document_line}: {text}: bad substitution\n"
                                )));
                            }
                            return Err(EvalError::Syntax(msg));
                        }
                        Err(e) => return Err(e),
                    }
                }
                let expanded = self.expand_dollar(&chars, &mut idx)?;
                out.push_str(&expanded);
                if self.budget.limits.max_expansion_bytes > 0
                    && stream_string_to_bytes(&out).len() > self.budget.limits.max_expansion_bytes
                {
                    return Err(EvalError::Budget(format!(
                        "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                        self.budget.limits.max_expansion_bytes
                    )));
                }
                continue;
            }
            out.push(chars[idx]);
            idx += 1;
        }
        Ok(out)
    }

    pub fn expand_assignment_rhs(&mut self, word: &str) -> Result<String, EvalError> {
        let tilded = self.expand_tilde_in_word(word, true);
        let fields = self.expand_word_internal(&tilded, false, false)?;
        Ok(fields.join(" "))
    }

    pub fn expand_word_to_string(&mut self, word: &str) -> Result<String, EvalError> {
        let tilded = self.expand_tilde_in_word(word, false);
        let fields = self.expand_word_internal(&tilded, false, false)?;
        Ok(fields.join(" "))
    }

    pub fn expand_word_for_pattern(&mut self, word: &str) -> Result<String, EvalError> {
        let tilded = self.expand_tilde_in_word(word, false);
        let fields = self.expand_word_internal(&tilded, false, true)?;
        Ok(fields.join(" "))
    }

    fn eval_double_bracket_words(&mut self, words: &[String]) -> Result<(i32, String), EvalError> {
        if words.last().map(|s| s.as_str()) != Some("]]") {
            return Ok((2, "test: missing closing bracket\n".to_string()));
        }
        let args = &words[1..words.len() - 1];
        if args.is_empty() {
            return Ok((2, "[[: syntax error\n".to_string()));
        }
        let mut pos = 0usize;
        let mut stderr = String::new();
        let mut diag_abort: Option<(i32, String)> = None;
        let status = self.eval_db_or(args, &mut pos, true, &mut stderr, &mut diag_abort)?;
        if let Some((code, msg)) = diag_abort {
            stderr.push_str(&msg);
            return Ok((code, stderr));
        }
        Ok((status, stderr))
    }

    fn eval_db_or(
        &mut self,
        args: &[String],
        pos: &mut usize,
        active: bool,
        stderr: &mut String,
        diag_abort: &mut Option<(i32, String)>,
    ) -> Result<i32, EvalError> {
        let mut res = self.eval_db_and(args, pos, active, stderr, diag_abort)?;
        if diag_abort.is_some() {
            return Ok(res);
        }
        while args.get(*pos).map(|s| s.as_str()) == Some("||") {
            *pos += 1;
            let rhs_active = active && res != 0;
            let rhs = self.eval_db_and(args, pos, rhs_active, stderr, diag_abort)?;
            if diag_abort.is_some() {
                return Ok(rhs);
            }
            if rhs_active {
                res = rhs;
            }
        }
        Ok(res)
    }

    fn eval_db_and(
        &mut self,
        args: &[String],
        pos: &mut usize,
        active: bool,
        stderr: &mut String,
        diag_abort: &mut Option<(i32, String)>,
    ) -> Result<i32, EvalError> {
        let mut res = self.eval_db_not(args, pos, active, stderr, diag_abort)?;
        if diag_abort.is_some() {
            return Ok(res);
        }
        while args.get(*pos).map(|s| s.as_str()) == Some("&&") {
            *pos += 1;
            let rhs_active = active && res == 0;
            let rhs = self.eval_db_not(args, pos, rhs_active, stderr, diag_abort)?;
            if diag_abort.is_some() {
                return Ok(rhs);
            }
            if rhs_active {
                res = rhs;
            }
        }
        Ok(res)
    }

    fn eval_db_not(
        &mut self,
        args: &[String],
        pos: &mut usize,
        active: bool,
        stderr: &mut String,
        diag_abort: &mut Option<(i32, String)>,
    ) -> Result<i32, EvalError> {
        if args.get(*pos).map(|s| s.as_str()) == Some("!") {
            *pos += 1;
            let inner = self.eval_db_not(args, pos, active, stderr, diag_abort)?;
            if diag_abort.is_some() {
                return Ok(inner);
            }
            return Ok(if !active {
                inner
            } else if inner == 0 {
                1
            } else {
                0
            });
        }
        if args.get(*pos).map(|s| s.as_str()) == Some("(") {
            *pos += 1;
            let val = self.eval_db_or(args, pos, active, stderr, diag_abort)?;
            if args.get(*pos).map(|s| s.as_str()) == Some(")") {
                *pos += 1;
            }
            return Ok(val);
        }
        self.eval_db_primary(args, pos, active, stderr, diag_abort)
    }

    fn eval_db_primary(
        &mut self,
        args: &[String],
        pos: &mut usize,
        active: bool,
        stderr: &mut String,
        diag_abort: &mut Option<(i32, String)>,
    ) -> Result<i32, EvalError> {
        if *pos >= args.len() {
            return Ok(1);
        }
        if *pos + 2 < args.len()
            && let Some(op) = args.get(*pos + 1).map(|s| s.as_str())
            && crate::shell::parser::is_conditional_binary_op(op)
            && crate::shell::parser::is_conditional_operand(&args[*pos + 2])
        {
            let raw_left = &args[*pos];
            let raw_right = &args[*pos + 2];
            *pos += 3;
            if !active {
                return Ok(1);
            }
            let left = self.expand_word_to_string(raw_left)?;
            if op == "=~" {
                let fragments = self.expand_word_for_ere(raw_right)?;
                return Ok(eval_ere_match(&left, &fragments, self.env, stderr, self.budget));
            }
            let nocase = self
                .env
                .get("\0shopt_nocasematch")
                .is_some_and(|v| v == "1");
            fn get_non_empty<'e>(env: &'e BTreeMap<String, String>, key: &str) -> Option<&'e str> {
                env.get(key).filter(|s| !s.is_empty()).map(|s| s.as_str())
            }
            let collation = get_non_empty(self.env, "LC_ALL")
                .or_else(|| get_non_empty(self.env, "LC_COLLATE"))
                .or_else(|| get_non_empty(self.env, "LANG"))
                .unwrap_or("C")
                .to_string();
            let is_c_loc = |loc: &str| matches!(loc, "C" | "POSIX" | "C.UTF-8" | "C.utf8");
            let is_utf8_loc = |loc: &str| {
                loc.split('.')
                    .nth(1)
                    .and_then(|s| s.split('@').next())
                    .is_some_and(|enc| {
                        enc.eq_ignore_ascii_case("utf-8") || enc.eq_ignore_ascii_case("utf8")
                    })
            };
            if matches!(op, "=" | "==" | "!=") {
                let right = self.expand_word_for_pattern(raw_right)?;
                let locale = super::pattern_locale::PatternLocale::from_env(self.env);
                let matched = super::expand::glob_match_conditional(&right, &left, nocase, &locale);
                let ok = if op == "!=" { !matched } else { matched };
                return Ok(if ok { 0 } else { 1 });
            }
            let right = self.expand_word_to_string(raw_right)?;
            if matches!(op, "<" | ">") {
                // Shell conditional expansion presents bytes as text, replacing
                // invalid UTF-8 before both bytewise and localized comparisons.
                let text = |value: String| {
                    if crate::vfs::stream_byte_len(&value) == value.len() {
                        value
                    } else {
                        String::from_utf8_lossy(&crate::vfs::stream_string_to_bytes(&value))
                            .into_owned()
                    }
                };
                let (left, right) = (text(left), text(right));
                let order = if is_c_loc(&collation) {
                    Some(left.cmp(&right))
                } else if is_utf8_loc(&collation) {
                    let tag = collation.split('.').next().unwrap().replace('_', "-");
                    crate::intl::Collator::open(&tag, false, false)
                        .and_then(|collator| collator.compare(&left, &right).ok())
                } else {
                    None
                };
                let Some(order) = order else {
                    *diag_abort = Some((
                        2,
                        format!(
                            "{}[[ collation locale: unsupported conditional profile\n",
                            self.diag_prefix()
                        ),
                    ));
                    return Ok(2);
                };
                return Ok(i32::from(
                    !(if op == "<" {
                        order.is_lt()
                    } else {
                        order.is_gt()
                    }),
                ));
            }
            if matches!(op, "-eq" | "-ne" | "-lt" | "-le" | "-gt" | "-ge") {
                let l_src = if left.trim().is_empty() {
                    "0".to_string()
                } else {
                    self.expand_arith_text(&left)?
                };
                let r_src = if right.trim().is_empty() {
                    "0".to_string()
                } else {
                    self.expand_arith_text(&right)?
                };
                let eval_db_num = |src: &str,
                                   env: &mut BTreeMap<String, String>,
                                   diag_abort: &mut Option<(i32, String)>|
                 -> Result<Option<i64>, EvalError> {
                    match eval_arith_formatted(src, env) {
                        Ok(v) => Ok(Some(v)),
                        Err(e) => {
                            if e.starts_with("__nounset__")
                                || e.starts_with("__param_err__")
                                || e.contains("readonly variable")
                            {
                                return Err(EvalError::Syntax(e));
                            }
                            let formatted = format!("[[: {e}\n");
                            *diag_abort = Some((1, formatted));
                            Ok(None)
                        }
                    }
                };
                let Some(l) = eval_db_num(&l_src, self.env, diag_abort)? else {
                    return Ok(1);
                };
                let Some(r) = eval_db_num(&r_src, self.env, diag_abort)? else {
                    return Ok(1);
                };
                let ok = match op {
                    "-eq" => l == r,
                    "-ne" => l != r,
                    "-lt" => l < r,
                    "-le" => l <= r,
                    "-gt" => l > r,
                    _ => l >= r,
                };
                return Ok(if ok { 0 } else { 1 });
            }
            let stat_nonempty = |raw: &str| {
                if raw.is_empty() {
                    Err("empty path".to_string())
                } else {
                    shell_stat(self.fs.as_ref(), self.budget, &absolute_operand(self.cwd, raw), true)
                }
            };
            let ok = match op {
                "-nt" => match (stat_nonempty(&left), stat_nonempty(&right)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms > rs.mtime_ms,
                    (Ok(_), Err(_)) => true,
                    _ => false,
                },
                "-ot" => match (stat_nonempty(&left), stat_nonempty(&right)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms < rs.mtime_ms,
                    (Err(_), Ok(_)) => true,
                    _ => false,
                },
                "-ef" => same_file(self.cwd, &left, &right, self.fs.as_ref(), self.budget),
                _ => false,
            };
            return Ok(if ok { 0 } else { 1 });
        }
        if *pos + 1 < args.len()
            && crate::shell::parser::is_conditional_unary_op(args[*pos].as_str())
            && crate::shell::parser::is_conditional_operand(args[*pos + 1].as_str())
        {
            let op = args[*pos].as_str();
            let raw_val = &args[*pos + 1];
            *pos += 2;
            if !active {
                return Ok(1);
            }
            let val = self.expand_word_to_string(raw_val)?;
            if !matches!(op, "-z" | "-n" | "-t" | "-v" | "-R" | "-o") {
                let fd = match val.as_str() {
                    "/dev/stdin" => Some(0),
                    "/dev/stdout" => Some(1),
                    "/dev/stderr" => Some(2),
                    path => path.strip_prefix("/dev/fd/").and_then(|s| s.parse::<u32>().ok()),
                };
                if let Some(fd) = fd {
                    let ok = if !self.is_fd_open(fd) {
                        false
                    } else if matches!(op, "-e" | "-a" | "-L" | "-h") {
                        true
                    } else if let Some(FdTarget::File { path, file, .. } | FdTarget::InputFile { path, file, .. }) = self.fd_table.get(&fd) {
                        if let Some(file) = file {
                            let options = crate::vfs::fuse::FuseGetattrOptions {
                                operation: self.budget.fuse_path_options(path).map_err(EvalError::Budget)?.operation,
                                expected: None,
                            };
                            file.fs.getattr(file.ino, Some(file.fh), &options)
                                .is_ok_and(|stat| super::builtins::eval_test_file_predicate(op, &stat.metadata, self.env))
                        } else {
                            eval_test_unary_predicate(op, path, self.cwd, self.env, self.fs.as_ref(), self.budget)
                        }
                    } else {
                        match op {
                            "-r" => self.is_fd_readable(fd),
                            "-w" => self.is_fd_writable(fd),
                            "-p" => self.env.get(&format!("\0pipe_fd__{fd}")).is_some_and(|v| v == "1")
                                || matches!(self.fd_table.get(&fd), Some(FdTarget::PipeStdout { .. })),
                            _ => false,
                        }
                    };
                    return Ok(i32::from(!ok));
                }
            }
            let ok = eval_test_unary_predicate(op, &val, self.cwd, self.env, self.fs.as_ref(), self.budget);
            return Ok(if ok { 0 } else { 1 });
        }
        let raw_single = &args[*pos];
        *pos += 1;
        if !active {
            return Ok(1);
        }
        let single = self.expand_word_to_string(raw_single)?;
        Ok(if !single.is_empty() { 0 } else { 1 })
    }

    pub fn expand_word_for_ere(&mut self, word: &str) -> Result<Vec<(String, bool)>, EvalError> {
        let chars: Vec<char> = word.chars().collect();
        let mut idx = 0usize;
        let mut fragments: Vec<(String, bool)> = Vec::new();
        if chars.first() == Some(&'~') {
            if chars.get(1).copied() == Some('+')
                && matches!(chars.get(2).copied(), None | Some('/'))
            {
                if let Some(pwd) = self.env.get("PWD").cloned() {
                    fragments.push((pwd, true));
                    idx = 2;
                }
            } else if chars.get(1).copied() == Some('-')
                && matches!(chars.get(2).copied(), None | Some('/'))
            {
                if let Some(old) = self.env.get("OLDPWD").cloned() {
                    fragments.push((old, true));
                    idx = 2;
                }
            } else if matches!(chars.get(1).copied(), None | Some('/')) {
                if let Some(home) = self.env.get("HOME").cloned() {
                    fragments.push((home, true));
                    idx = 1;
                }
            }
        }
        while idx < chars.len() {
            let c = chars[idx];
            if c == '\'' {
                idx += 1;
                let mut lit = String::new();
                while idx < chars.len() && chars[idx] != '\'' {
                    lit.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                fragments.push((lit, true));
                continue;
            }
            if c == '$' && idx + 1 < chars.len() && chars[idx + 1] == '\'' {
                idx += 2;
                let mut raw = String::new();
                while idx < chars.len() && chars[idx] != '\'' {
                    if chars[idx] == '\\' && idx + 1 < chars.len() {
                        raw.push(chars[idx]);
                        raw.push(chars[idx + 1]);
                        idx += 2;
                        continue;
                    }
                    raw.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                fragments.push((
                    decode_shell_escapes(&raw, self.is_unit_byte_locale(), ShellMode::Quote),
                    true,
                ));
                continue;
            }
            if c == '"' {
                idx += 1;
                let mut dq = String::new();
                while idx < chars.len() && chars[idx] != '"' {
                    if chars[idx] == '\\' && idx + 1 < chars.len() {
                        let nc = chars[idx + 1];
                        if matches!(nc, '"' | '\\' | '$' | '`') {
                            dq.push(nc);
                            idx += 2;
                            continue;
                        }
                    }
                    if chars[idx] == '$' {
                        let prev_dq = self.env.insert("\0in_dquote".to_string(), "1".to_string());
                        let exp = self.expand_dollar(&chars, &mut idx)?;
                        match prev_dq {
                            Some(v) => {
                                self.env.insert("\0in_dquote".to_string(), v);
                            }
                            None => {
                                self.env.remove("\0in_dquote");
                            }
                        }
                        dq.push_str(&exp);
                        continue;
                    }
                    if chars[idx] == '`' {
                        let prev_dq = self.env.insert("\0in_dquote".to_string(), "1".to_string());
                        let exp = self.expand_backticks(&chars, &mut idx);
                        match prev_dq {
                            Some(v) => {
                                self.env.insert("\0in_dquote".to_string(), v);
                            }
                            None => {
                                self.env.remove("\0in_dquote");
                            }
                        }
                        let exp = exp?;
                        dq.push_str(&exp);
                        continue;
                    }
                    dq.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                fragments.push((dq, true));
                continue;
            }
            if c == '\\' {
                if idx + 1 < chars.len() {
                    fragments.push((chars[idx + 1].to_string(), true));
                    idx += 2;
                } else {
                    fragments.push(("\\".to_string(), true));
                    idx += 1;
                }
                continue;
            }
            if c == '$' {
                let exp = self.expand_dollar(&chars, &mut idx)?;
                fragments.push((exp, false));
                continue;
            }
            if c == '`' {
                let exp = self.expand_backticks(&chars, &mut idx)?;
                fragments.push((exp, false));
                continue;
            }
            let mut plain = String::new();
            while idx < chars.len() && !matches!(chars[idx], '\'' | '"' | '\\' | '$' | '`') {
                plain.push(chars[idx]);
                idx += 1;
            }
            fragments.push((plain, false));
        }
        let total_exp_bytes: usize = fragments.iter().map(|(s, _)| s.len()).sum();
        if total_exp_bytes > self.budget.limits.max_expansion_bytes {
            return Err(EvalError::Budget(format!(
                "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                self.budget.limits.max_expansion_bytes
            )));
        }
        Ok(fragments)
    }

    pub fn is_braceexpand_enabled(&self) -> bool {
        self.env
            .get("\0set_braceexpand")
            .map(|v| v != "0")
            .unwrap_or(true)
    }

    pub fn expand_word_to_fields(&mut self, word: &str) -> Result<Vec<String>, EvalError> {
        let brace_expanded = if self.is_braceexpand_enabled() {
            expand_braces_with_limits(
                word,
                self.budget.limits.max_expansion_fields,
                self.budget.limits.max_expansion_bytes,
            )?
            .0
        } else {
            vec![word.to_string()]
        };
        let mut final_fields = Vec::new();
        for bw in brace_expanded {
            let tilded = self.expand_tilde_in_word(&bw, false);
            let fields = self.expand_word_internal(&tilded, true, false)?;
            final_fields.extend(fields);
            if final_fields.len() > self.budget.limits.max_expansion_fields {
                return Err(EvalError::Budget(format!(
                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                    self.budget.limits.max_expansion_fields
                )));
            }
        }
        Ok(final_fields)
    }

    fn expand_tilde_in_word(&self, word: &str, allow_after_colon: bool) -> String {
        expand_tilde_prefix(word, self.env, allow_after_colon, false)
    }

    fn collect_word_segments(
        &mut self,
        word: &str,
        escape_quoted_glob: bool,
        split_plain_text: bool,
        split_fields: bool,
        segments: &mut Vec<WordSeg>,
    ) -> Result<(), EvalError> {
        let chars: Vec<char> = word.chars().collect();
        let mut idx = 0usize;
        let mut quoted_breaks = 0usize;
        let mut quoted_bytes = 0usize;

        while idx < chars.len() {
            let c = chars[idx];
            if c == '\'' {
                idx += 1;
                let mut lit = String::new();
                while idx < chars.len() && chars[idx] != '\'' {
                    if escape_quoted_glob
                        && matches!(
                            chars[idx],
                            '\\' | '*'
                                | '?'
                                | '['
                                | ']'
                                | '-'
                                | '^'
                                | '('
                                | ')'
                                | '|'
                                | '+'
                                | '!'
                                | '@'
                                | ':'
                        )
                    {
                        lit.push('\\');
                    }
                    lit.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                segments.push(WordSeg::Quoted(lit));
                continue;
            }
            if c == '$' && idx + 1 < chars.len() && chars[idx + 1] == '\'' {
                idx += 2;
                let mut raw = String::new();
                while idx < chars.len() && chars[idx] != '\'' {
                    if chars[idx] == '\\' && idx + 1 < chars.len() {
                        raw.push(chars[idx]);
                        raw.push(chars[idx + 1]);
                        idx += 2;
                        continue;
                    }
                    raw.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                let decoded = decode_shell_escapes(&raw, self.is_unit_byte_locale(), ShellMode::Quote);
                let seg = if escape_quoted_glob {
                    let mut esc = String::new();
                    for dc in decoded.chars() {
                        if matches!(
                            dc,
                            '\\' | '*'
                                | '?'
                                | '['
                                | ']'
                                | '-'
                                | '^'
                                | '('
                                | ')'
                                | '|'
                                | '+'
                                | '!'
                                | '@'
                                | ':'
                        ) {
                            esc.push('\\');
                        }
                        esc.push(dc);
                    }
                    esc
                } else {
                    decoded
                };
                segments.push(WordSeg::Quoted(seg));
                continue;
            }
            if c == '"' {
                idx += 1;
                let mut dq = String::new();
                let mut keep_empty = chars.get(idx) == Some(&'"');
                while idx < chars.len() && chars[idx] != '"' {
                    if chars[idx] == '\\' && idx + 1 < chars.len() {
                        let nc = chars[idx + 1];
                        if matches!(nc, '"' | '\\' | '$' | '`') {
                            if escape_quoted_glob
                                && matches!(
                                    nc,
                                    '\\' | '*'
                                        | '?'
                                        | '['
                                        | ']'
                                        | '-'
                                        | '^'
                                        | '('
                                        | ')'
                                        | '|'
                                        | '+'
                                        | '!'
                                        | '@'
                                        | ':'
                                )
                            {
                                dq.push('\\');
                            }
                            dq.push(nc);
                            idx += 2;
                            continue;
                        }
                    }
                    if chars[idx] == '$' {
                        if split_fields {
                            let mut end = idx + 1;
                            let items = match chars.get(end) {
                                Some('@') => {
                                    end += 1;
                                    Some(self.pos_args.clone())
                                }
                                Some('{') => {
                                    let expr = scan_nested_brace_sub(&chars, &mut end)?;
                                    expand_double_quoted_at_expr(
                                        &expr,
                                        self.env,
                                        self.last_exit,
                                        &self.pos_args,
                                    )
                                    .map_err(EvalError::Syntax)?
                                }
                                _ => None,
                            };
                            if let Some(items) = items {
                                quoted_breaks =
                                    quoted_breaks.saturating_add(items.len().saturating_sub(1));
                                if !items.is_empty()
                                    && quoted_breaks >= self.budget.limits.max_expansion_fields
                                {
                                    return Err(EvalError::Budget(format!(
                                        "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                                        self.budget.limits.max_expansion_fields
                                    )));
                                }
                                quoted_bytes = items
                                    .iter()
                                    .fold(quoted_bytes, |n, item| n.saturating_add(item.len()));
                                if quoted_bytes > self.budget.limits.max_expansion_bytes {
                                    return Err(EvalError::Budget(format!(
                                        "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                                        self.budget.limits.max_expansion_bytes
                                    )));
                                }
                                if keep_empty || !dq.is_empty() {
                                    segments.push(WordSeg::Quoted(std::mem::take(&mut dq)));
                                }
                                keep_empty = false;
                                for (i, item) in items.into_iter().enumerate() {
                                    if i != 0 {
                                        segments.push(WordSeg::Boundary);
                                    }
                                    segments.push(WordSeg::Quoted(item));
                                }
                                idx = end;
                                continue;
                            }
                        }
                        keep_empty = true;
                        let prev_dq = self.env.insert("\0in_dquote".to_string(), "1".to_string());
                        let exp = self.expand_dollar(&chars, &mut idx);
                        match prev_dq {
                            Some(v) => {
                                self.env.insert("\0in_dquote".to_string(), v);
                            }
                            None => {
                                self.env.remove("\0in_dquote");
                            }
                        }
                        let exp = exp?;
                        if escape_quoted_glob {
                            for ec in exp.chars() {
                                if matches!(
                                    ec,
                                    '\\' | '*'
                                        | '?'
                                        | '['
                                        | ']'
                                        | '-'
                                        | '^'
                                        | '('
                                        | ')'
                                        | '|'
                                        | '+'
                                        | '!'
                                        | '@'
                                        | ':'
                                ) {
                                    dq.push('\\');
                                }
                                dq.push(ec);
                            }
                        } else {
                            dq.push_str(&exp);
                        }
                        continue;
                    }
                    if chars[idx] == '`' {
                        keep_empty = true;
                        let prev_dq = self.env.insert("\0in_dquote".to_string(), "1".to_string());
                        let exp = self.expand_backticks(&chars, &mut idx);
                        match prev_dq {
                            Some(v) => {
                                self.env.insert("\0in_dquote".to_string(), v);
                            }
                            None => {
                                self.env.remove("\0in_dquote");
                            }
                        }
                        let exp = exp?;
                        if escape_quoted_glob {
                            for ec in exp.chars() {
                                if matches!(
                                    ec,
                                    '\\' | '*'
                                        | '?'
                                        | '['
                                        | ']'
                                        | '-'
                                        | '^'
                                        | '('
                                        | ')'
                                        | '|'
                                        | '+'
                                        | '!'
                                        | '@'
                                        | ':'
                                ) {
                                    dq.push('\\');
                                }
                                dq.push(ec);
                            }
                        } else {
                            dq.push_str(&exp);
                        }
                        continue;
                    }
                    if escape_quoted_glob
                        && matches!(
                            chars[idx],
                            '\\' | '*'
                                | '?'
                                | '['
                                | ']'
                                | '-'
                                | '^'
                                | '('
                                | ')'
                                | '|'
                                | '+'
                                | '!'
                                | '@'
                                | ':'
                        )
                    {
                        dq.push('\\');
                    }
                    dq.push(chars[idx]);
                    idx += 1;
                }
                if idx < chars.len() {
                    idx += 1;
                }
                if keep_empty || !dq.is_empty() {
                    segments.push(WordSeg::Quoted(dq));
                }
                continue;
            }
            if (c == '<' || c == '>') && idx + 1 < chars.len() && chars[idx + 1] == '(' {
                let is_out = c == '>';
                idx += 1;
                let sub_cmd = scan_nested_command_sub(&chars, &mut idx)?;
                let input = if is_out {
                    None
                } else {
                    Some(stream_string_to_bytes(&self.run_command_substitution_raw(&sub_cmd)?))
                };
                let fs = self.fs.as_ref();
                let tmp_options = self.budget.fuse_path_options("/tmp").map_err(EvalError::Budget)?;
                run_fuse_future(mkdir_fuse_path(fs, b"/tmp", &FuseMkdirPathOptions {
                    recursive: true, resolution: tmp_options, ..Default::default()
                })).map_err(EvalError::Syntax)?;
                let proc_path = loop {
                    self.procsub_seq = self.procsub_seq.checked_add(1)
                        .ok_or_else(|| EvalError::Syntax("EOVERFLOW: process substitution index".into()))?;
                    let path = format!("/tmp/.procsub_{}", self.procsub_seq);
                    let mut options = OpenFuseOutputOptions {
                        resolution: self.budget.fuse_path_options(&path).map_err(EvalError::Budget)?,
                        flag: FuseCreateFlag::WriteExclusive, mode: Some(0o600),
                        ..Default::default()
                    };
                    let result = if let Some(bytes) = &input {
                        run_fuse_future(write_fuse_file(fs, path.as_bytes(), bytes, &options)).map(|()| None)
                    } else {
                        options.access = FuseAccess::Read;
                        run_fuse_future(open_fuse_output(fs, path.as_bytes(), &options)).map(Some)
                    };
                    match result {
                        Ok(file) => {
                            if let Some(file) = file {
                                let reader = ShellFile::acquire(&self.fs, file, &options.resolution.operation).map_err(EvalError::Syntax)?;
                                self.pending_out_procsubs.push((reader, sub_cmd));
                            }
                            break path;
                        }
                        Err(error) if error.starts_with("EEXIST:") => continue,
                        Err(error) => return Err(EvalError::Syntax(error)),
                    }
                };
                segments.push(WordSeg::Literal(proc_path));
                continue;
            }
            if c == '\\' {
                if idx + 1 < chars.len() {
                    let nc = chars[idx + 1];
                    if escape_quoted_glob
                        && matches!(
                            nc,
                            '\\' | '*'
                                | '?'
                                | '['
                                | ']'
                                | '-'
                                | '^'
                                | '('
                                | ')'
                                | '|'
                                | '+'
                                | '!'
                                | '@'
                                | ':'
                                | '.'
                                | '$'
                                | '{'
                                | '}'
                        )
                    {
                        segments.push(WordSeg::Quoted(format!("\\{nc}")));
                    } else {
                        segments.push(WordSeg::Quoted(nc.to_string()));
                    }
                    idx += 2;
                } else {
                    segments.push(WordSeg::Quoted(String::new()));
                    idx += 1;
                }
                continue;
            }
            if c == '$' {
                // Direct $@ keeps positional boundaries. An unquoted parameter
                // operand (such as ${v:-$@}) retains its scalar expansion rules.
                if split_fields && !split_plain_text {
                    let at_len = match &chars[idx + 1..] {
                        ['@', ..] => 2,
                        ['{', '@', '}', ..] => 4,
                        _ => 0,
                    };
                    if at_len != 0 {
                        let separator = effective_ifs(self.env)
                            .chars()
                            .next()
                            .filter(|c| !matches!(c, ' ' | '\t' | '\n'));
                        for (i, arg) in self.pos_args.iter().enumerate() {
                            self.budget.check_cancelled().map_err(EvalError::Budget)?;
                            if i != 0 {
                                // Non-whitespace IFS also exposes empty members.
                                segments.push(match separator {
                                    Some(c) => WordSeg::Split(c.to_string()),
                                    None => WordSeg::Boundary,
                                });
                            }
                            segments.push(WordSeg::Split(arg.clone()));
                        }
                        idx += at_len;
                        continue;
                    }
                }
                if idx + 1 < chars.len() && chars[idx + 1] == '{' {
                    let mut probe_idx = idx + 1;
                    let expr = scan_nested_brace_sub(&chars, &mut probe_idx)?;
                    let (pre_expr, temp_keys) = self.preprocess_param_expr_cmdsubs(&expr)?;
                    if let Some(alt_raw) = try_resolve_unquoted_alternate_operand(
                        &pre_expr,
                        self.env,
                        self.last_exit,
                        &self.pos_args,
                    ) {
                        let alt_owned = alt_raw.to_string();
                        idx = probe_idx;
                        let tilded_alt = self.expand_tilde_in_word(&alt_owned, false);
                        let seg_res = self.collect_word_segments(
                            &tilded_alt,
                            escape_quoted_glob,
                            true,
                            split_fields,
                            segments,
                        );
                        for tk in temp_keys {
                            self.env.remove(&tk);
                        }
                        seg_res?;
                        continue;
                    }
                    idx = probe_idx;
                    let exp = self.expand_prepared_parameter(&pre_expr, temp_keys)?;
                    segments.push(WordSeg::Split(exp));
                    continue;
                }
                let exp = self.expand_dollar(&chars, &mut idx)?;
                segments.push(WordSeg::Split(exp));
                continue;
            }
            if c == '`' {
                let exp = self.expand_backticks(&chars, &mut idx)?;
                segments.push(WordSeg::Split(exp));
                continue;
            }
            let mut plain = String::new();
            while idx < chars.len()
                && !matches!(chars[idx], '\'' | '"' | '\\' | '$' | '`')
                && !((chars[idx] == '<' || chars[idx] == '>')
                    && idx + 1 < chars.len()
                    && chars[idx + 1] == '(')
            {
                plain.push(chars[idx]);
                idx += 1;
            }
            if split_plain_text {
                segments.push(WordSeg::Split(plain));
            } else {
                segments.push(WordSeg::Literal(plain));
            }
        }
        Ok(())
    }

    fn expand_word_internal(
        &mut self,
        word: &str,
        split_and_glob: bool,
        escape_quoted_glob: bool,
    ) -> Result<Vec<String>, EvalError> {
        let mut segments: Vec<WordSeg> = Vec::new();
        self.collect_word_segments(
            word,
            escape_quoted_glob,
            false,
            split_and_glob,
            &mut segments,
        )?;

        self.expand_word_segments(segments, split_and_glob, true)
    }

    fn expand_word_segments(
        &mut self,
        segments: Vec<WordSeg>,
        split_fields: bool,
        pathname_expansion: bool,
    ) -> Result<Vec<String>, EvalError> {
        let total_exp_bytes: usize = segments
            .iter()
            .map(|seg| match seg {
                WordSeg::Quoted(s) | WordSeg::Literal(s) | WordSeg::Split(s) => s.len(),
                WordSeg::Boundary => 0,
            })
            .sum();
        if total_exp_bytes > self.budget.limits.max_expansion_bytes {
            return Err(EvalError::Budget(format!(
                "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                self.budget.limits.max_expansion_bytes
            )));
        }

        if !split_fields {
            let mut s = String::new();
            for seg in segments {
                match seg {
                    WordSeg::Boundary => unreachable!("only split words have field boundaries"),
                    WordSeg::Quoted(part) | WordSeg::Literal(part) | WordSeg::Split(part) => {
                        s.push_str(&part);
                    }
                }
            }
            return Ok(vec![s]);
        }

        let ifs = effective_ifs(self.env).to_string();
        let is_ifs = |c: char| ifs.contains(c);
        let is_ifs_ws = |c: char| is_ifs(c) && matches!(c, ' ' | '\t' | '\n');

        struct Field {
            fragments: String,
            pattern: String,
            present: bool,
        }
        let mut fields: Vec<Field> = vec![Field {
            fragments: String::new(),
            pattern: String::new(),
            present: false,
        }];
        let mut split_boundary = false;

        let escape_glob_chars = |s: &str| -> String {
            let mut out = String::with_capacity(s.len());
            for ch in s.chars() {
                if matches!(
                    ch,
                    '\\' | '*'
                        | '?'
                        | '['
                        | ']'
                        | '-'
                        | '^'
                        | '('
                        | ')'
                        | '|'
                        | '@'
                        | '+'
                        | '!'
                        | ':'
                ) {
                    out.push('\\');
                }
                out.push(ch);
            }
            out
        };

        let add_field = |fields: &mut Vec<Field>, split_boundary: &mut bool| {
            *split_boundary = false;
            fields.push(Field {
                fragments: String::new(),
                pattern: String::new(),
                present: false,
            });
        };

        let append_piece = |fields: &mut Vec<Field>,
                            split_boundary: &mut bool,
                            text: &str,
                            glob: bool,
                            present: bool| {
            if *split_boundary && present {
                add_field(fields, split_boundary);
            }
            let field = fields.last_mut().unwrap();
            if !text.is_empty() {
                field.fragments.push_str(text);
                if glob {
                    field.pattern.push_str(text);
                } else {
                    field.pattern.push_str(&escape_glob_chars(text));
                }
            }
            field.present |= present;
        };

        for seg in segments {
            match seg {
                WordSeg::Boundary => add_field(&mut fields, &mut split_boundary),
                WordSeg::Quoted(text) => {
                    append_piece(&mut fields, &mut split_boundary, &text, false, true);
                }
                WordSeg::Literal(text) => {
                    if !text.is_empty() {
                        append_piece(&mut fields, &mut split_boundary, &text, true, true);
                    }
                }
                WordSeg::Split(text) => {
                    if text.is_empty() {
                        continue;
                    }
                    if ifs.is_empty() {
                        append_piece(&mut fields, &mut split_boundary, &text, true, true);
                        continue;
                    }
                    let mut start = 0usize;
                    for (idx, ch) in text.char_indices() {
                        if is_ifs(ch) {
                            if start < idx {
                                if split_boundary {
                                    add_field(&mut fields, &mut split_boundary);
                                }
                                split_boundary = false;
                                append_piece(
                                    &mut fields,
                                    &mut split_boundary,
                                    &text[start..idx],
                                    true,
                                    true,
                                );
                            }
                            if !is_ifs_ws(ch) {
                                split_boundary = false;
                                fields.last_mut().unwrap().present = true;
                                add_field(&mut fields, &mut split_boundary);
                            } else if fields.last().unwrap().present {
                                split_boundary = true;
                            }
                            start = idx + ch.len_utf8();
                        }
                    }
                    if start < text.len() {
                        if split_boundary {
                            add_field(&mut fields, &mut split_boundary);
                        }
                        split_boundary = false;
                        append_piece(&mut fields, &mut split_boundary, &text[start..], true, true);
                    }
                }
            }
        }
        fields.retain(|f| f.present);

        if !pathname_expansion || self
            .env
            .get("\0set_noglob")
            .map(|v| v == "1")
            .unwrap_or(false)
        {
            return Ok(fields.into_iter().map(|f| f.fragments).collect());
        }

        let mut globbed = Vec::new();
        let failglob = self
            .env
            .get("\0shopt_failglob")
            .map(|v| v == "1")
            .unwrap_or(false);
        let extglob = self
            .env
            .get("\0shopt_extglob")
            .map(|v| v == "1")
            .unwrap_or(false);
        for field in fields {
            if !has_glob_meta_ext(&field.pattern, extglob) {
                globbed.push(field.fragments);
                continue;
            }
            let expanded = expand_globs_in_word_with_projection(
                &field.pattern,
                &field.fragments,
                self.cwd,
                self.fs.as_ref(),
                self.budget,
                self.env,
            );
            if failglob && expanded.is_empty() {
                return Err(EvalError::Syntax(format!(
                    "bash: no match: {}",
                    field.fragments
                )));
            }
            globbed.extend(expanded);
            if globbed.len() > self.budget.limits.max_expansion_fields {
                return Err(EvalError::Budget(format!(
                    "Execution aborted: Shell limit exceeded: maxExpansionFields ({})",
                    self.budget.limits.max_expansion_fields
                )));
            }
        }
        Ok(globbed)
    }

    fn expand_dollar(&mut self, chars: &[char], idx: &mut usize) -> Result<String, EvalError> {
        *idx += 1; // skip '$'
        if *idx >= chars.len() {
            return Ok("$".to_string());
        }
        if chars[*idx] == '(' && *idx + 1 < chars.len() && chars[*idx + 1] == '(' {
            match crate::shell::lexer::find_arithmetic_end(chars, *idx + 2, true) {
                Ok(Some((expr_end, resume_idx))) => {
                    let expr: String = chars[*idx + 2..expr_end].iter().collect();
                    *idx = resume_idx;
                    let expanded_expr = self.expand_arith_text(&expr)?;
                    let val = eval_arith_formatted(&expanded_expr, self.env).map_err(|msg| {
                        EvalError::Syntax(if msg.starts_with("__nounset__") {
                            msg
                        } else {
                            format!("__arith_expansion__{msg}")
                        })
                    })?;
                    return Ok(val.to_string());
                }
                Ok(None) => {}
                Err(msg) => return Err(EvalError::Syntax(msg)),
            }
        }
        if chars[*idx] == '(' {
            let cmd_str = scan_nested_command_sub(chars, idx)?;
            self.retire_notified_jobs();
            return self.run_command_substitution(&cmd_str);
        }
        if chars[*idx] == '{' {
            let expr = scan_nested_brace_sub(chars, idx)?;
            let (pre_expr, temp_keys) = self.preprocess_param_expr_cmdsubs(&expr)?;
            return self.expand_prepared_parameter(&pre_expr, temp_keys);
        }
        let first = chars[*idx];
        if matches!(first, '?' | '#' | '@' | '*' | '!' | '-') || first.is_ascii_digit() {
            *idx += 1;
            let key = first.to_string();
            return expand_parameter_expr(&key, self.env, self.last_exit, &self.pos_args)
                .map_err(EvalError::Syntax);
        }
        if first.is_ascii_alphabetic() || first == '_' {
            let mut name = String::new();
            while *idx < chars.len() && (chars[*idx].is_ascii_alphanumeric() || chars[*idx] == '_')
            {
                name.push(chars[*idx]);
                *idx += 1;
            }
            return expand_parameter_expr(&name, self.env, self.last_exit, &self.pos_args)
                .map_err(EvalError::Syntax);
        }
        Ok("$".to_string())
    }

    fn expand_prepared_parameter(
        &mut self,
        expr: &str,
        temp_keys: Vec<String>,
    ) -> Result<String, EvalError> {
        let result = (|| {
            let var_end = find_var_name_end(expr);
            if var_end > 0 {
                let var_part = &expr[..var_end];
                let op_rest = &expr[var_end..];
                if let Some(pat_raw) = op_rest
                    .strip_prefix("##")
                    .or_else(|| op_rest.strip_prefix('#'))
                    .or_else(|| op_rest.strip_prefix("%%"))
                    .or_else(|| op_rest.strip_prefix('%'))
                {
                    let val_len = self.env.get(var_part).map(|s| s.len()).unwrap_or(0);
                    if 128 + (val_len + pat_raw.len()) * 4 > self.budget.limits.max_expansion_bytes
                    {
                        return Err(EvalError::Budget(format!(
                            "Execution aborted: Shell limit exceeded: maxExpansionBytes ({})",
                            self.budget.limits.max_expansion_bytes
                        )));
                    }
                }
            }
            expand_parameter_expr(expr, self.env, self.last_exit, &self.pos_args)
                .map_err(EvalError::Syntax)
        })();
        for key in temp_keys {
            self.env.remove(&key);
        }
        result
    }

    fn preprocess_param_expr_cmdsubs(
        &mut self,
        expr: &str,
    ) -> Result<(String, Vec<String>), EvalError> {
        if !expr.contains("$(") && !expr.contains('`') {
            return Ok((expr.to_string(), Vec::new()));
        }
        let var_end = find_var_name_end(expr);
        let var_part = &expr[..var_end];
        let rest = &expr[var_end..];
        let mut temp_keys = Vec::new();

        let expand_cmdsubs_in_str =
            |this: &mut Self, s: &str, keys: &mut Vec<String>| -> Result<String, EvalError> {
                let chars: Vec<char> = s.chars().collect();
                let mut idx = 0usize;
                let mut out = String::new();
                let mut in_sq = false;
                let mut in_dq = false;
                while idx < chars.len() {
                    let c = chars[idx];
                    if in_sq {
                        out.push(c);
                        idx += 1;
                        if c == '\'' {
                            in_sq = false;
                        }
                        continue;
                    }
                    if c == '\\' && idx + 1 < chars.len() {
                        out.push(c);
                        out.push(chars[idx + 1]);
                        idx += 2;
                        continue;
                    }
                    if c == '\'' && !in_dq {
                        in_sq = true;
                        out.push(c);
                        idx += 1;
                        continue;
                    }
                    if c == '"' {
                        in_dq = !in_dq;
                        out.push(c);
                        idx += 1;
                        continue;
                    }
                    if c == '$' && idx + 1 < chars.len() && chars[idx + 1] == '(' {
                        if idx + 2 < chars.len() && chars[idx + 2] == '(' {
                            if let Ok(Some((_e, r_idx))) =
                                crate::shell::lexer::find_arithmetic_end(&chars, idx + 3, true)
                            {
                                let seg: String = chars[idx..r_idx].iter().collect();
                                out.push_str(&seg);
                                idx = r_idx;
                                continue;
                            }
                        }
                        idx += 1;
                        let cmd_str = scan_nested_command_sub(&chars, &mut idx)?;
                        this.retire_notified_jobs();
                        let val = this.run_command_substitution(&cmd_str)?;
                        this.cmdsub_seq += 1;
                        let key = format!("__cmdsub_{}__", this.cmdsub_seq);
                        this.env.insert(key.clone(), val);
                        keys.push(key.clone());
                        out.push_str(&format!("${{{key}}}"));
                        continue;
                    }
                    if c == '`' {
                        let val = this.expand_backticks(&chars, &mut idx)?;
                        this.cmdsub_seq += 1;
                        let key = format!("__cmdsub_{}__", this.cmdsub_seq);
                        this.env.insert(key.clone(), val);
                        keys.push(key.clone());
                        out.push_str(&format!("${{{key}}}"));
                        continue;
                    }
                    out.push(c);
                    idx += 1;
                }
                Ok(out)
            };

        let new_var_part = if var_part.contains("$(") || var_part.contains('`') {
            if let Some(br_open) = var_part.find('[')
                && var_part.ends_with(']')
            {
                let base = &var_part[..br_open];
                let sub = &var_part[br_open + 1..var_part.len() - 1];
                let exp_sub = expand_cmdsubs_in_str(self, sub, &mut temp_keys)?;
                format!("{base}[{exp_sub}]")
            } else {
                var_part.to_string()
            }
        } else {
            var_part.to_string()
        };

        if rest.is_empty() || (!rest.contains("$(") && !rest.contains('`')) {
            return Ok((format!("{new_var_part}{rest}"), temp_keys));
        }

        for op in [":-", "-", ":=", "=", ":?", "?", ":+", "+"] {
            if let Some(operand) = rest.strip_prefix(op) {
                if is_param_operand_active(
                    &new_var_part,
                    op,
                    self.env,
                    self.last_exit,
                    &self.pos_args,
                ) {
                    let exp_op = expand_cmdsubs_in_str(self, operand, &mut temp_keys)?;
                    return Ok((format!("{new_var_part}{op}{exp_op}"), temp_keys));
                } else {
                    return Ok((format!("{new_var_part}{rest}"), temp_keys));
                }
            }
        }

        let exp_rest = expand_cmdsubs_in_str(self, rest, &mut temp_keys)?;
        Ok((format!("{new_var_part}{exp_rest}"), temp_keys))
    }

    fn expand_backticks(&mut self, chars: &[char], idx: &mut usize) -> Result<String, EvalError> {
        *idx += 1;
        let in_dq = self.env.get("\0in_dquote").is_some_and(|v| v == "1");
        let mut cmd_str = String::new();
        while *idx < chars.len() && chars[*idx] != '`' {
            if chars[*idx] == '\\' && *idx + 1 < chars.len() {
                let nc = chars[*idx + 1];
                if matches!(nc, '`' | '$' | '\\') || (in_dq && nc == '"') {
                    cmd_str.push(nc);
                    *idx += 2;
                    continue;
                }
            }
            cmd_str.push(chars[*idx]);
            *idx += 1;
        }
        if *idx >= chars.len() {
            return Err(EvalError::Syntax(
                "Syntax error: Unterminated command substitution".to_string(),
            ));
        }
        *idx += 1;
        self.run_command_substitution(&cmd_str)
    }

    fn run_command_substitution_raw(&mut self, cmd_str: &str) -> Result<String, EvalError> {
        self.budget
            .enter_substitution()
            .map_err(EvalError::Budget)?;
        if let Err(e) = self.budget.enter_recursion() {
            self.budget.leave_substitution();
            return Err(EvalError::Budget(e));
        }
        let mut sub_cwd = self.cwd.clone();
        let mut sub_env = self.env.clone();
        let mut sub_in = self.in_fds.remove(&0).unwrap_or_default().take();
        let mut sub = self.make_child(&mut sub_cwd, &mut sub_env);
        // Bash reads through the closing substitution before executing its body.
        sub.input_mode = InputMode::ParsedString;
        sub.callback_line_offset =
            self.current_line.saturating_sub(1) + cmd_str.matches('\n').count();
        sub.forwarded_output = Rc::default();
        sub.in_cmdsub_file_shortcut = is_cmdsub_file_shortcut(cmd_str);
        let inherit_errexit = self
            .env
            .get("\0shopt_inherit_errexit")
            .map(|v| v == "1")
            .unwrap_or(false)
            || self
                .env
                .get("\0set_posix")
                .map(|v| v == "1")
                .unwrap_or(false);
        sub.errexit = inherit_errexit && self.errexit;
        sub.env.insert(
            "\0set_errexit".to_string(),
            if sub.errexit { "1" } else { "0" }.to_string(),
        );
        sub.sync_option_variables();
        let mut saved_stdout = None;
        sub.redirect_child_stdout(FdTarget::Stdout, &mut saved_stdout);
        let res = sub.eval_script_units(cmd_str, &mut sub_in);
        self.budget.leave_recursion();
        self.budget.leave_substitution();
        let mut out = match res {
            Ok(o) => o,
            Err(EvalError::Syntax(msg)) => BuiltinOutcome {
                stdout: String::new(),
                stderr: {
                    let clean = msg
                        .strip_prefix("__param_err__")
                        .or_else(|| msg.strip_prefix("__nounset__"))
                        .unwrap_or(&msg);
                    let pfx = sub.diag_prefix();
                    if clean.starts_with(&pfx) || clean.starts_with("bash:") {
                        format!("{clean}\n")
                    } else {
                        format!("{pfx}{clean}\n")
                    }
                },
                exit_code: 1,
            },
            Err(e) => return Err(e),
        };
        if let Some(code) = sub.exit_requested {
            out.exit_code = code;
        }
        sub.run_exit_trap_if_needed(&mut out);
        sub.close_child_outputs(&mut out, &mut sub_in);
        if !sub_in.is_empty() {
            self.in_fds.insert(0, Rc::new(sub_in.into()));
        }
        sub.account_forwarded_output(&out.stdout, &out.stderr, sub.forwarded_output.take())?;
        if let Some(saved) = saved_stdout {
            let data = saved.take();
            self.pending_forwarded.0 += stream_byte_len(&data);
            self.pending_stdout.push_str(&data);
        }
        self.queue_pending_stderr(&out.stderr, stream_byte_len(&out.stderr));
        self.sub_exit = Some(out.exit_code);
        self.last_exit = out.exit_code;
        Ok(out.stdout)
    }

    fn run_command_substitution(&mut self, cmd_str: &str) -> Result<String, EvalError> {
        let raw = self.run_command_substitution_raw(cmd_str)?;
        let cleaned = if raw.contains('\0') {
            let msg = format!(
                "{}warning: command substitution: ignored null byte in input\n",
                self.diag_prefix()
            );
            self.queue_pending_stderr(&msg, 0);
            raw.replace('\0', "")
        } else {
            raw
        };
        Ok(cleaned.trim_end_matches('\n').to_string())
    }

    fn active_job_entries(&self) -> Vec<(u32, u32, String)> {
        let mut entries: Vec<(u32, u32, String)> = self
            .env
            .keys()
            .filter_map(|k| {
                k.strip_prefix("\0job_active__")
                    .and_then(|p| p.parse::<u32>().ok())
            })
            .map(|pid| {
                let job_id = self
                    .env
                    .get(&format!("\0job_id__{pid}"))
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(1);
                let cmd = self
                    .env
                    .get(&format!("\0job_cmd__{pid}"))
                    .cloned()
                    .unwrap_or_else(|| pid.to_string());
                (job_id, pid, cmd)
            })
            .collect();
        entries.sort_by_key(|(jid, pid, _)| (*jid, *pid));
        entries
    }

    fn parent_job_entries(&self) -> Vec<(u32, u32, String)> {
        let mut entries: Vec<(u32, u32, String)> = self
            .env
            .keys()
            .filter_map(|k| {
                k.strip_prefix("\0parent_job_id__")
                    .and_then(|p| p.parse::<u32>().ok())
            })
            .map(|pid| {
                let job_id = self
                    .env
                    .get(&format!("\0parent_job_id__{pid}"))
                    .and_then(|s| s.parse::<u32>().ok())
                    .unwrap_or(1);
                let cmd = self
                    .env
                    .get(&format!("\0parent_job_cmd__{pid}"))
                    .cloned()
                    .unwrap_or_else(|| pid.to_string());
                (job_id, pid, cmd)
            })
            .collect();
        entries.sort_by_key(|(jid, pid, _)| (*jid, *pid));
        entries
    }

    fn collect_background(&mut self, pid: u32, wait: bool) -> Result<(), EvalError> {
        let Some(job) = self.background_jobs.get(&pid) else { return Ok(()); };
        if wait { job.task.wait(); }
        if !job.task.done() { return Ok(()); }
        let job = self.background_jobs.remove(&pid).unwrap();
        let result = job.output.borrow_mut().take().expect("completed background output");
        match result {
            Ok(out) => {
                self.env.entry(format!("\0job_status__{pid}")).or_insert_with(|| out.exit_code.to_string());
                self.pending_forwarded.0 += stream_byte_len(&out.stdout);
                self.pending_forwarded.1 += stream_byte_len(&out.stderr);
                self.pending_stdout.push_str(&out.stdout);
                self.pending_stderr.push_str(&out.stderr);
            }
            Err(EvalError::Budget(_)) if job.cancel.is_cancelled() => {
                self.env.entry(format!("\0job_status__{pid}")).or_insert_with(|| "143".into());
            }
            Err(error) => return Err(error),
        }
        self.pending_chld += 1;
        self.fire_chld_traps()
    }

    fn fire_chld_traps(&mut self) -> Result<(), EvalError> {
        if self.in_trap {
            return Ok(());
        }
        while self.pending_chld > 0 {
            self.pending_chld -= 1;
            let Some(handler) = self.traps.get("SIGCHLD").filter(|handler| !handler.is_empty()).cloned() else {
                continue;
            };
            // A handler may collect another child. Queue that notification until
            // this action returns, preserving the interrupted command's status.
            let saved_exit = self.last_exit;
            self.in_trap = true;
            let result = self.eval_script_units(&handler, &mut String::new());
            self.in_trap = false;
            self.last_exit = saved_exit;
            let out = result?;
            self.pending_forwarded.0 += stream_byte_len(&out.stdout);
            self.pending_forwarded.1 += stream_byte_len(&out.stderr);
            self.pending_stdout.push_str(&out.stdout);
            self.pending_stderr.push_str(&out.stderr);
        }
        Ok(())
    }

    fn drain_background(&mut self, out: &mut BuiltinOutcome, stdin: &mut String) -> Result<(), EvalError> {
        for pid in self.background_jobs.keys().copied().collect::<Vec<_>>() {
            self.collect_background(pid, true)?;
        }
        self.fire_chld_traps()?;
        if let Some(cursor) = self.fd_table.get(&0).and_then(FdTarget::cursor)
            && self.background_inputs.iter().any(|input| Rc::ptr_eq(input, cursor)) {
            stdin.clone_from(&cursor.borrow());
            self.fd_table.remove(&0);
        }
        self.background_inputs.clear();
        let (stdout, stderr) = self.take_pending_output()?;
        out.stdout.push_str(&stdout);
        out.stderr.push_str(&stderr);
        if let Some(stdout) = self.background_stdout.take() {
            for target in self.fd_table.values_mut() {
                if let FdTarget::SavedStdout { data, pipe_peer_retired } = target
                    && Rc::ptr_eq(data, &stdout) {
                    *target = pipe_peer_retired.map_or(FdTarget::Stdout, |peer_retired| FdTarget::PipeStdout { peer_retired });
                }
            }
            out.stdout.push_str(&stdout.take());
        }
        if let Some(stderr) = self.background_stderr.take() {
            for target in self.fd_table.values_mut() {
                if matches!(target, FdTarget::SavedStderr(data) if Rc::ptr_eq(data, &stderr)) {
                    *target = FdTarget::Stderr;
                }
            }
            out.stderr.push_str(&stderr.take());
        }
        Ok(())
    }

    fn retire_notified_jobs(&mut self) {
        let notified_pids: Vec<String> = self
            .env
            .range::<str, _>((
                std::ops::Bound::Included("\0job_notified__"),
                std::ops::Bound::Unbounded,
            ))
            .map_while(|(k, _)| k.strip_prefix("\0job_notified__").map(|s| s.to_string()))
            .collect();
        for pid in notified_pids {
            if !self.env.contains_key(&format!("\0job_saved__{pid}")) {
                self.env
                    .insert(format!("\0job_saved__{pid}"), "1".to_string());
                self.env.remove(&format!("\0job_active__{pid}"));
            }
        }
    }

    fn remove_job_from_table(&mut self, pid: u32) {
        self.env.remove(&format!("\0job_active__{pid}"));
        self.env.remove(&format!("\0job_notified__{pid}"));
        self.env.remove(&format!("\0job_stopped__{pid}"));
        self.env.remove(&format!("\0job_id__{pid}"));
        self.env.remove(&format!("\0job_cmd__{pid}"));
    }

    fn forget_job(&mut self, pid: u32) {
        self.remove_job_from_table(pid);
        self.env.remove(&format!("\0job_status__{pid}"));
        self.env.remove(&format!("\0job_saved__{pid}"));
        self.env.remove(&format!("\0job_settled__{pid}"));
    }

    fn disown_job(&mut self, pid: u32) {
        self.remove_job_from_table(pid);
        // Bash keeps a completed child's status and treats a disowned live
        // child as already waited for with status zero. Keep the task owned
        // by background_jobs so output, cancellation, and final draining work.
        self.env.entry(format!("\0job_status__{pid}")).or_insert_with(|| "0".into());
        self.env.insert(format!("\0job_saved__{pid}"), "1".into());
    }

    fn parse_wait_pid(operand: &str, flexible: bool) -> Option<i64> {
        let bytes = stream_string_to_bytes(operand);
        let mut offset = 0usize;
        let mut negative = false;
        let is_c_space = |b: u8| b == b' ' || (9..=13).contains(&b);
        if flexible {
            while offset < bytes.len() && is_c_space(bytes[offset]) {
                offset += 1;
            }
            if offset < bytes.len() && (bytes[offset] == b'+' || bytes[offset] == b'-') {
                negative = bytes[offset] == b'-';
                offset += 1;
            }
        }
        let first_digit = offset;
        let max_val: i64 = 2_147_483_647 + if negative { 1 } else { 0 };
        let mut value: i64 = 0;
        while offset < bytes.len() {
            let b = bytes[offset];
            if !b.is_ascii_digit() {
                break;
            }
            value = value * 10 + (b - b'0') as i64;
            if value > max_val {
                return None;
            }
            offset += 1;
        }
        if offset == first_digit {
            return None;
        }
        while offset < bytes.len() {
            if !is_c_space(bytes[offset]) {
                return None;
            }
            offset += 1;
        }
        Some(if negative { -value } else { value })
    }

    fn resolve_job_operand(&self, operand: &str) -> Option<u32> {
        self.resolve_job_operand_ex(operand, false)
    }

    fn resolve_job_operand_ex(&self, operand: &str, flexible: bool) -> Option<u32> {
        let entries = self.active_job_entries();
        if let Some(spec) = operand.strip_prefix('%') {
            if spec.is_empty() || spec == "%" || spec == "+" {
                return entries.last().map(|(_, pid, _)| *pid);
            }
            if spec == "-" {
                return if entries.len() >= 2 {
                    Some(entries[entries.len() - 2].1)
                } else {
                    None
                };
            }
            if let Some(jid) = Self::parse_wait_pid(spec, false).and_then(|v| u32::try_from(v).ok())
            {
                return entries
                    .iter()
                    .find(|(id, _, _)| *id == jid)
                    .map(|(_, pid, _)| *pid);
            }
            return None;
        }
        let pid_i64 = Self::parse_wait_pid(operand, flexible)?;
        let pid = u32::try_from(pid_i64).ok()?;
        if self.env.contains_key(&format!("\0job_status__{pid}"))
            || self.env.contains_key(&format!("\0job_active__{pid}"))
        {
            Some(pid)
        } else {
            None
        }
    }

    fn builtin_wait(&mut self, args: &[String]) -> BuiltinOutcome {
        let prefix = self.diag_prefix();
        let mut offset = 0usize;
        let mut next_mode = false;
        let mut dest_var: Option<String> = None;
        while offset < args.len() {
            let opt_bytes = stream_string_to_bytes(&args[offset]);
            if opt_bytes.len() < 2 || opt_bytes[0] != b'-' {
                break;
            }
            offset += 1;
            if opt_bytes == b"--" {
                break;
            }
            let mut i = 1usize;
            while i < opt_bytes.len() {
                match opt_bytes[i] {
                    b'f' => {}
                    b'n' => next_mode = true,
                    b'p' => {
                        let v = if i + 1 < opt_bytes.len() {
                            Some(bytes_to_stream_string(&opt_bytes[i + 1..]))
                        } else if offset < args.len() {
                            let val = args[offset].clone();
                            offset += 1;
                            Some(val)
                        } else {
                            None
                        };
                        let Some(var_name) = v else {
                            return BuiltinOutcome {
                                stdout: String::new(),
                                stderr: format!(
                                    "{prefix}wait: -p: option requires an argument\nwait: usage: wait [-fn] [-p var] [id ...]\n"
                                ),
                                exit_code: 2,
                            };
                        };
                        dest_var = Some(var_name);
                        break;
                    }
                    byte => {
                        let bad_opt = bytes_to_stream_string(&[byte]);
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!(
                                "{prefix}wait: -{bad_opt}: invalid option\nwait: usage: wait [-fn] [-p var] [id ...]\n"
                            ),
                            exit_code: 2,
                        };
                    }
                }
                i += 1;
            }
        }

        let mut dest_base_and_sub: Option<(String, Option<String>)> = None;
        if let Some(ref var_name) = dest_var {
            let parsed = if let Some((base, rest)) = var_name.split_once('[') {
                if let Some(sub) = rest.strip_suffix(']') {
                    if is_valid_shell_ident(base)
                        && !sub.is_empty()
                        && !sub.contains('[')
                        && !sub.contains(']')
                    {
                        Some((base.to_string(), Some(sub.to_string())))
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else if is_valid_shell_ident(var_name) {
                Some((var_name.clone(), None))
            } else {
                None
            };
            let Some((base, sub_opt)) = parsed else {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}wait: `{var_name}': not a valid identifier\n"),
                    exit_code: 1,
                };
            };
            if sub_opt.is_none() {
                if self
                    .env
                    .get(&format!("\0attr__{base}"))
                    .is_some_and(|a| a.contains('r'))
                {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("{prefix}wait: {base}: cannot unset: readonly variable\n"),
                        exit_code: 1,
                    };
                }
                self.env.remove(&base);
                self.env.remove(&format!("\0declared__{base}"));
                self.env.remove(&format!("\0assoc__{base}"));
                self.env.remove(&format!("\0keys__{base}"));
                let arr_prefix = format!("{base}[");
                let arr_keys: Vec<String> = self
                    .env
                    .keys()
                    .filter(|k| k.starts_with(&arr_prefix))
                    .cloned()
                    .collect();
                for k in arr_keys {
                    self.env.remove(&k);
                }
            }
            dest_base_and_sub = Some((base, sub_opt));
        }

        let publish_dest = |this: &mut Self,
                            var_name: &Option<String>,
                            base_and_sub: &Option<(String, Option<String>)>,
                            pid: Option<u32>,
                            mut stderr: String,
                            code: i32|
         -> BuiltinOutcome {
            if let (Some(vn), Some((base, _)), Some(p)) = (var_name, base_and_sub, pid) {
                if this
                    .env
                    .get(&format!("\0attr__{base}"))
                    .is_some_and(|a| a.contains('r'))
                {
                    stderr.push_str(&format!("{prefix}wait: {base}: readonly variable\n"));
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr,
                        exit_code: 1,
                    };
                }
                if let Err(EvalError::Syntax(msg)) = this.assign_variable(vn, &p.to_string(), false)
                {
                    stderr.push_str(&format!("{prefix}wait: {msg}\n"));
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr,
                        exit_code: 1,
                    };
                }
            }
            BuiltinOutcome {
                stdout: String::new(),
                stderr,
                exit_code: code,
            }
        };

        let operands = &args[offset..];
        if next_mode {
            for op in operands {
                if let Some(pid) = self.resolve_job_operand_ex(op, true)
                    && self
                        .env
                        .get(&format!("\0job_saved__{pid}"))
                        .is_some_and(|v| v == "1")
                {
                    let saved_code = self
                        .env
                        .get(&format!("\0job_status__{pid}"))
                        .and_then(|s| s.parse::<i32>().ok())
                        .unwrap_or(0);
                    return publish_dest(
                        self,
                        &dest_var,
                        &dest_base_and_sub,
                        Some(pid),
                        String::new(),
                        saved_code,
                    );
                }
            }
        }
        let selected: Vec<u32> = if operands.is_empty() {
            self.env.keys().filter_map(|key| key.strip_prefix("\0job_active__")?.parse().ok()).collect()
        } else { operands.iter().filter_map(|op| self.resolve_job_operand_ex(op, next_mode)).collect() };
        let selected: Vec<u32> = selected.into_iter().filter(|pid| {
            !self.env.contains_key(&format!("\0job_stopped__{pid}"))
                && !self.env.contains_key(&format!("\0job_saved__{pid}"))
                && (!next_mode || !self.env.contains_key(&format!("\0job_notified__{pid}")))
        }).collect();
        if next_mode {
            while selected.iter().any(|pid| self.background_jobs.contains_key(pid))
                && !selected.iter().any(|pid| self.background_jobs.get(pid).is_none_or(|job| job.task.done())) {
                crate::background::yield_now();
            }
        }
        for pid in selected {
            if let Err(error) = self.collect_background(pid, !next_mode) {
                let message = match error { EvalError::Budget(message) | EvalError::Syntax(message) | EvalError::OutputClose(message) | EvalError::UnportedCommand(message) => message };
                self.budget.record_exceeded(message.clone());
                return BuiltinOutcome { stdout: String::new(), stderr: message, exit_code: 1 };
            }
        }
        if next_mode {
            let mut stderr = String::new();
            let mut candidate_pids: Vec<u32> = Vec::new();
            if operands.is_empty() {
                candidate_pids = self
                    .env
                    .keys()
                    .filter_map(|k| {
                        k.strip_prefix("\0job_status__")
                            .and_then(|p| p.parse::<u32>().ok())
                    })
                    .filter(|pid| {
                        !self
                            .env
                            .get(&format!("\0job_saved__{pid}"))
                            .is_some_and(|v| v == "1")
                    })
                    .collect();
            } else {
                for op in operands {
                    let parsed_pid = Self::parse_wait_pid(op, true);
                    let handle_pid = self.resolve_job_operand_ex(op, true);
                    if let Some(pid) = handle_pid
                        && !self
                            .env
                            .get(&format!("\0job_saved__{pid}"))
                            .is_some_and(|v| v == "1")
                    {
                        if !candidate_pids.contains(&pid) {
                            candidate_pids.push(pid);
                        }
                        continue;
                    }
                    if (parsed_pid.is_none() || parsed_pid == Some(-1))
                        && !op.is_empty()
                        && !op.starts_with('%')
                    {
                        stderr.push_str(&format!(
                            "{prefix}wait: warning: {op}: job specification requires leading `%'\n"
                        ));
                    }
                    if op.starts_with('%') {
                        stderr.push_str(&format!("{prefix}wait: `{op}': no such job\n"));
                    } else {
                        stderr.push_str(&format!(
                            "{prefix}wait: `{op}': not a pid or valid job spec\n"
                        ));
                    }
                }
                if candidate_pids.is_empty() {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr,
                        exit_code: 127,
                    };
                }
            }
            let mut eligible: Vec<(u32, u32)> = candidate_pids
                .into_iter()
                .filter(|pid| {
                    !self.background_jobs.contains_key(pid)
                        && !self.env.contains_key(&format!("\0job_stopped__{pid}"))
                        && !self
                        .env
                        .get(&format!("\0job_saved__{pid}"))
                        .is_some_and(|v| v == "1")
                        && !self
                            .env
                            .get(&format!("\0job_notified__{pid}"))
                            .is_some_and(|v| v == "1")
                })
                .map(|pid| {
                    let jid = self
                        .env
                        .get(&format!("\0job_id__{pid}"))
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(1);
                    (jid, pid)
                })
                .collect();
            eligible.sort_by_key(|(jid, pid)| (*jid, *pid));
            if let Some((_, ready_pid)) = eligible.first().copied() {
                self.env
                    .insert(format!("\0job_notified__{ready_pid}"), "1".to_string());
                self.env
                    .insert(format!("\0job_saved__{ready_pid}"), "1".to_string());
                self.env.remove(&format!("\0job_active__{ready_pid}"));
                let code = self
                    .env
                    .get(&format!("\0job_status__{ready_pid}"))
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(0);
                return publish_dest(
                    self,
                    &dest_var,
                    &dest_base_and_sub,
                    Some(ready_pid),
                    stderr,
                    code,
                );
            }
            return BuiltinOutcome {
                stdout: String::new(),
                stderr,
                exit_code: 127,
            };
        }

        if operands.is_empty() {
            let latest_pid = self.env.get("!").and_then(|s| s.parse::<u32>().ok());
            let all_pids: Vec<u32> = self
                .env
                .keys()
                .filter_map(|k| {
                    k.strip_prefix("\0job_status__")
                        .or_else(|| k.strip_prefix("\0job_active__"))
                        .and_then(|p| p.parse::<u32>().ok())
                })
                .collect();
            for p in all_pids {
                if self.env.contains_key(&format!("\0job_stopped__{p}")) {
                    continue;
                }
                if Some(p) == latest_pid
                    && !self
                        .env
                        .get(&format!("\0job_notified__{p}"))
                        .is_some_and(|v| v == "1")
                    && !self
                        .env
                        .get(&format!("\0job_saved__{p}"))
                        .is_some_and(|v| v == "1")
                    && self
                        .env
                        .get(&format!("\0job_settled__{p}"))
                        .is_some_and(|v| v == "1")
                {
                    continue;
                }
                self.forget_job(p);
            }
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            };
        }

        let mut code = 0;
        let mut stderr = String::new();
        let mut last_waited_pid: Option<u32> = None;
        for op in operands {
            let parsed_pid = Self::parse_wait_pid(op, false);
            last_waited_pid = None;
            let handle_pid = self.resolve_job_operand_ex(op, false);
            if let Some(signal) = handle_pid
                .and_then(|pid| self.env.get(&format!("\0job_stopped__{pid}")))
                .and_then(|signal| signal.parse::<i32>().ok())
            {
                code = 128 + signal;
                continue;
            }
            if op.starts_with('%') {
                let Some(pid) = handle_pid else {
                    stderr.push_str(&format!("{prefix}wait: `{op}': no such job\n"));
                    code = 127;
                    continue;
                };
                if !self
                    .env
                    .get(&format!("\0job_saved__{pid}"))
                    .is_some_and(|v| v == "1")
                {
                    self.retire_notified_jobs();
                }
                self.env
                    .insert(format!("\0job_notified__{pid}"), "1".to_string());
                self.env.remove(&format!("\0job_active__{pid}"));
                code = self
                    .env
                    .get(&format!("\0job_status__{pid}"))
                    .and_then(|s| s.parse::<i32>().ok())
                    .unwrap_or(0);
                last_waited_pid = Some(pid);
                continue;
            }
            let Some(pid_i64) = parsed_pid else {
                stderr.push_str(&format!(
                    "{prefix}wait: `{op}': not a pid or valid job spec\n"
                ));
                code = 1;
                if op.as_bytes().first().is_some_and(|b| b.is_ascii_digit()) {
                    last_waited_pid = None;
                    break;
                }
                continue;
            };
            let Some(pid) = handle_pid else {
                stderr.push_str(&format!(
                    "{prefix}wait: pid {pid_i64} is not a child of this shell\n"
                ));
                code = 127;
                last_waited_pid = None;
                continue;
            };
            if !self
                .env
                .get(&format!("\0job_saved__{pid}"))
                .is_some_and(|v| v == "1")
            {
                self.retire_notified_jobs();
            }
            self.env
                .insert(format!("\0job_notified__{pid}"), "1".to_string());
            self.env.remove(&format!("\0job_active__{pid}"));
            if let Some(st) = self.env.get(&format!("\0job_status__{pid}")) {
                code = st.parse::<i32>().unwrap_or(0);
            } else {
                code = 127;
            }
            last_waited_pid = Some(pid);
        }
        publish_dest(
            self,
            &dest_var,
            &dest_base_and_sub,
            last_waited_pid,
            stderr,
            code,
        )
    }

    fn builtin_jobs(&self, args: &[String]) -> BuiltinOutcome {
        let prefix = self.diag_prefix();
        let mut mode = "";
        let mut offset = 0usize;
        while offset < args.len() {
            let opt = &args[offset];
            if opt == "--" {
                offset += 1;
                break;
            }
            if !opt.starts_with('-') {
                break;
            }
            if matches!(opt.as_str(), "-p" | "-l" | "-r" | "-s") {
                mode = opt.as_str();
                offset += 1;
            } else {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}jobs: {opt}: invalid option\n"),
                    exit_code: 2,
                };
            }
        }
        let own_entries = self.active_job_entries();
        let entries = if own_entries.is_empty() {
            self.parent_job_entries()
        } else {
            own_entries
        };
        let mut out = String::new();
        let mut stderr = String::new();
        let mut status = 0;
        let format_entry = |jid: u32, pid: u32, cmd: &str, marker: char| -> String {
            let stopped = self.env.contains_key(&format!("\0job_stopped__{pid}"))
                || self.env.contains_key(&format!("\0parent_job_stopped__{pid}"));
            if (mode == "-s" && !stopped) || (mode == "-r" && stopped) {
                return String::new();
            }
            let state = if stopped { "Stopped" } else { "Running" };
            if mode == "-p" {
                format!("{pid}\n")
            } else if mode == "-l" {
                format!("[{jid}]{marker} {pid} {:<24}{cmd}\n", state)
            } else {
                format!("[{jid}]{marker}  {:<24}{cmd}\n", state)
            }
        };
        if offset == args.len() {
            let len = entries.len();
            for (idx, (jid, pid, cmd)) in entries.iter().enumerate() {
                let marker = if idx + 1 == len {
                    '+'
                } else if idx + 2 == len {
                    '-'
                } else {
                    ' '
                };
                out.push_str(&format_entry(*jid, *pid, cmd, marker));
            }
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: 0,
            };
        }
        let len = entries.len();
        let resolve_from_entries = |spec: &str| -> Option<u32> {
            if let Some(s) = spec.strip_prefix('%') {
                if s.is_empty() || s == "%" || s == "+" {
                    return entries.last().map(|(_, pid, _)| *pid);
                }
                if s == "-" {
                    return if entries.len() >= 2 {
                        Some(entries[entries.len() - 2].1)
                    } else {
                        None
                    };
                }
                if let Some(jid) =
                    Self::parse_wait_pid(s, false).and_then(|v| u32::try_from(v).ok())
                {
                    return entries
                        .iter()
                        .find(|(id, _, _)| *id == jid)
                        .map(|(_, pid, _)| *pid);
                }
                return None;
            }
            None
        };
        for op in &args[offset..] {
            let spec = if op.starts_with('%') {
                op.clone()
            } else {
                format!("%{op}")
            };
            let resolved = resolve_from_entries(&spec)
                .or_else(|| self.resolve_job_operand(&spec))
                .or_else(|| self.resolve_job_operand(op));
            let Some(pid) = resolved else {
                stderr.push_str(&format!("{prefix}jobs: {op}: no such job\n"));
                status = 1;
                continue;
            };
            if let Some((idx, (jid, _, cmd))) =
                entries.iter().enumerate().find(|(_, (_, p, _))| *p == pid)
            {
                let marker = if idx + 1 == len {
                    '+'
                } else if idx + 2 == len {
                    '-'
                } else {
                    ' '
                };
                out.push_str(&format_entry(*jid, pid, cmd, marker));
            }
        }
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code: status,
        }
    }

    fn builtin_disown(&mut self, args: &[String]) -> BuiltinOutcome {
        let prefix = self.diag_prefix();
        let mut all = false;
        let mut running_only = false;
        let mut nohup_only = false;
        let mut offset = 0usize;
        while offset < args.len() {
            let arg = &args[offset];
            if arg == "--" {
                offset += 1;
                break;
            }
            if !arg.starts_with('-') || arg == "-" {
                break;
            }
            for ch in arg[1..].chars() {
                match ch {
                    'a' => all = true,
                    'r' => running_only = true,
                    'h' => nohup_only = true,
                    _ => {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("{prefix}disown: -{ch}: invalid option\n"),
                            exit_code: 2,
                        };
                    }
                }
            }
            offset += 1;
        }
        let entries = self.active_job_entries();
        if offset == args.len() {
            if all || running_only {
                if !nohup_only {
                    for (_, pid, _) in entries {
                        if running_only && self.env.contains_key(&format!("\0job_stopped__{pid}")) {
                            continue;
                        }
                        self.disown_job(pid);
                    }
                }
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                };
            }
            let Some((_, cur_pid, _)) = entries.last() else {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{prefix}disown: current: no such job\n"),
                    exit_code: 1,
                };
            };
            if !nohup_only {
                self.disown_job(*cur_pid);
            }
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        let mut stderr = String::new();
        let mut status = 0;
        for op in &args[offset..] {
            let resolved = self.resolve_job_operand(op).or_else(|| {
                if op.starts_with('%') {
                    None
                } else {
                    self.resolve_job_operand(&format!("%{op}"))
                }
            }).filter(|pid| self.env.contains_key(&format!("\0job_id__{pid}")));
            let Some(pid) = resolved else {
                stderr.push_str(&format!("{prefix}disown: {op}: no such job\n"));
                status = 1;
                continue;
            };
            if !nohup_only {
                self.disown_job(pid);
            }
        }
        BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code: status,
        }
    }

    fn builtin_kill(&mut self, args: &[String]) -> BuiltinOutcome {
        let prefix = self.diag_prefix();
        let catalog = Self::trap_signal_catalog();
        let lookup_sig = |spec: &str| -> Option<u32> {
            if let Some(num) = Self::parse_wait_pid(spec, false).and_then(|v| u32::try_from(v).ok())
            {
                if num == 0 || (1..=31).contains(&num) {
                    return Some(num);
                }
                return None;
            }
            let up = spec.trim().to_uppercase();
            let stripped = up.strip_prefix("SIG").unwrap_or(&up);
            catalog
                .iter()
                .find(|(_, name)| name.strip_prefix("SIG").unwrap_or(name) == stripped)
                .map(|(n, _)| *n)
        };

        if matches!(args.first().map(|s| s.as_str()), Some("-l" | "-L")) {
            if args.len() == 1 {
                let names: Vec<&str> = catalog
                    .iter()
                    .map(|(_, n)| n.strip_prefix("SIG").unwrap_or(n))
                    .collect();
                return BuiltinOutcome {
                    stdout: format!("{}\n", names.join(" ")),
                    stderr: String::new(),
                    exit_code: 0,
                };
            }
            let mut out = String::new();
            let mut stderr = String::new();
            let mut status = 0;
            for op in &args[1..] {
                if let Some(mut num) =
                    Self::parse_wait_pid(op, false).and_then(|v| u32::try_from(v).ok())
                {
                    if num > 128 {
                        num -= 128;
                    }
                    if let Some((_, name)) = catalog.iter().find(|(n, _)| *n == num) {
                        out.push_str(&format!("{}\n", name.strip_prefix("SIG").unwrap_or(name)));
                    } else {
                        stderr.push_str(&format!(
                            "{prefix}kill: {op}: invalid signal specification\n"
                        ));
                        status = 1;
                    }
                } else if let Some(num) = lookup_sig(op).filter(|&n| n > 0) {
                    out.push_str(&format!("{num}\n"));
                } else {
                    stderr.push_str(&format!(
                        "{prefix}kill: {op}: invalid signal specification\n"
                    ));
                    status = 1;
                }
            }
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: status,
            };
        }

        let mut offset = 0usize;
        let mut sig_opt: Option<u32> = Some(15);
        if matches!(args.first().map(|s| s.as_str()), Some("-s" | "-n")) {
            sig_opt = args.get(1).and_then(|s| lookup_sig(s));
            offset = 2;
        } else if let Some(first) = args.first()
            && first.starts_with('-')
            && first != "--"
        {
            sig_opt = lookup_sig(&first[1..]);
            offset = 1;
        }
        if args.get(offset).map(|s| s.as_str()) == Some("--") {
            offset += 1;
        }
        let Some(sig_num) = sig_opt.filter(|&n| n <= 31) else {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{prefix}kill: invalid signal specification\n"),
                exit_code: 1,
            };
        };
        if offset >= args.len() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!(
                    "{prefix}kill: usage: kill [-s signal | -n signal | -signal] pid | %job ...\n"
                ),
                exit_code: 2,
            };
        }

        let mut stderr = String::new();
        let mut status = 0;
        for op in &args[offset..] {
            let Some(pid) = self.resolve_job_operand(op) else {
                let kind = if op.starts_with('%') {
                    "job"
                } else {
                    "process"
                };
                stderr.push_str(&format!("{prefix}kill: {op}: no such {kind}\n"));
                status = 1;
                continue;
            };
            match sig_num {
                0 if self.env.contains_key(&format!("\0job_stopped__{pid}")) => continue,
                // Without job control, asynchronous lists inherit ignored
                // SIGINT/SIGQUIT. Leave the live task and its wait status alone.
                2 | 3 if self.background_jobs.get(&pid).is_some_and(|job| !job.task.done()) => continue,
                19..=22 => {
                    self.env
                        .insert(format!("\0job_stopped__{pid}"), sig_num.to_string());
                    continue;
                }
                18 => {
                    self.env.remove(&format!("\0job_stopped__{pid}"));
                    continue;
                }
                17 | 23 | 28 => continue,
                _ => {}
            }
            if sig_num != 0 {
                self.env.remove(&format!("\0job_stopped__{pid}"));
            }
            if sig_num == 0 && self.background_jobs.get(&pid).is_some_and(|job| !job.task.done()) {
                continue;
            }
            if sig_num == 15 && let Some(job) = self.background_jobs.get(&pid)
                && !job.task.done() && job.term.trapped.get()
            {
                job.term.pending.set(true);
                continue;
            }
            if sig_num != 0 && let Some(job) = self.background_jobs.get(&pid) { job.cancel.cancel(); }
            if sig_num == 0 {
                self.env
                    .insert(format!("\0job_settled__{pid}"), "1".to_string());
                let kind = if op.starts_with('%') {
                    "job"
                } else {
                    "process"
                };
                stderr.push_str(&format!("{prefix}kill: {op}: no such {kind}\n"));
                status = 1;
            } else {
                self.env
                    .insert(format!("\0job_status__{pid}"), (128 + sig_num).to_string());
            }
        }
        BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code: status,
        }
    }
}

fn literal_compound_index(raw: &str) -> Option<i64> {
    let s = ['\'', '"']
        .into_iter()
        .find_map(|q| raw.strip_prefix(q)?.strip_suffix(q))
        .unwrap_or(raw);
    if s != "0"
        && !s
            .as_bytes()
            .first()
            .is_some_and(|c| (b'1'..=b'9').contains(c))
    {
        return None;
    }
    s.parse::<i32>().ok().map(i64::from)
}

// Determine whether expansion requires a field, and whether it always yields exactly one.
fn compound_field_count(word: &str) -> (bool, bool) {
    let mut required = false;
    let mut single = true;
    for part in tokenize_brace_word(word) {
        match part {
            BracePart::Text { raw, .. } => {
                required |= !raw.is_empty();
                single &= !raw.contains(['*', '?', '[']);
            }
            BracePart::AnsiQuote { .. } => required = true,
            BracePart::Quoted { list, .. } => {
                required = true;
                single &= !list;
            }
            BracePart::Atom { raw, .. } if raw.starts_with(['\'', '"', '\\']) => {
                required = true;
            }
            _ => single = false,
        }
    }
    (required, single)
}

fn scan_array_literal_entries(
    inner: &str,
) -> Result<Vec<(usize, usize, Option<usize>)>, EvalError> {
    let mut entries = Vec::new();
    let mut start = 0;
    let mut selector = None;
    let mut brackets = Vec::new();
    let mut quote = None;
    let chars: Vec<char> = inner.chars().collect();
    let mut pos = 0;
    let mut offset = 0;
    while pos < chars.len() {
        let first = pos;
        let i = offset;
        let ch = chars[pos];
        pos += 1;
        if ch == '\\' && quote != Some('\'') {
            pos = (pos + 1).min(chars.len());
        } else if ch == '$' && quote.is_none() && chars.get(pos) == Some(&'\'') {
            pos += 1;
            while pos < chars.len() {
                let c = chars[pos];
                pos += 1;
                if c == '\'' {
                    break;
                }
                if c == '\\' {
                    pos = (pos + 1).min(chars.len());
                }
            }
        } else if ch == '$' && quote != Some('\'') && chars.get(pos) == Some(&'(') {
            if chars.get(pos + 1) == Some(&'(')
                && let Some((_, end)) =
                    crate::shell::lexer::find_arithmetic_end(&chars, pos + 2, true)
                        .map_err(EvalError::Syntax)?
            {
                pos = end;
            } else {
                scan_nested_command_sub(&chars, &mut pos)?;
            }
        } else if ch == '$' && quote != Some('\'') && chars.get(pos) == Some(&'{') {
            scan_nested_brace_sub(&chars, &mut pos)?;
        } else if ch == '`' && quote != Some('\'') {
            while pos < chars.len() {
                let c = chars[pos];
                pos += 1;
                if c == '`' {
                    break;
                }
                if c == '\\' && pos < chars.len() {
                    pos += 1;
                }
            }
        } else if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
        } else {
            match ch {
                '\'' | '"' => quote = Some(ch),
                '[' => brackets.push((i == start).then_some((i, entries.len()))),
                ']' => {
                    if let Some(Some((open, n))) = brackets.pop()
                        && (inner[i + 1..].starts_with('=') || inner[i + 1..].starts_with("+="))
                    {
                        // Spaces in an explicit subscript belong to that entry.
                        entries.truncate(n);
                        start = open;
                        selector = Some(i);
                    }
                }
                _ if ch.is_whitespace() => {
                    if start < i {
                        entries.push((start, i, selector.take()));
                    }
                    start = i + ch.len_utf8();
                }
                _ => {}
            }
        }
        offset += chars[first..pos]
            .iter()
            .map(|c| c.len_utf8())
            .sum::<usize>();
    }

    if start < inner.len() {
        entries.push((start, inner.len(), selector));
    }
    Ok(entries)
}

fn scan_nested_command_sub(chars: &[char], idx: &mut usize) -> Result<String, EvalError> {
    *idx += 1; // skip '('
    let mut out = String::new();
    let mut depth = 1usize;
    let mut in_sq = false;
    let mut in_dq = false;
    let mut pending_heredocs: Vec<(String, bool)> = Vec::new();
    while *idx < chars.len() && depth > 0 {
        let c = chars[*idx];
        if in_sq {
            out.push(c);
            *idx += 1;
            if c == '\'' {
                in_sq = false;
            }
        } else if in_dq {
            if c == '\\' && *idx + 1 < chars.len() {
                out.push(c);
                out.push(chars[*idx + 1]);
                *idx += 2;
            } else if c == '$' && *idx + 1 < chars.len() && chars[*idx + 1] == '(' {
                out.push('$');
                out.push('(');
                *idx += 1;
                let inner = scan_nested_command_sub(chars, idx)?;
                out.push_str(&inner);
                out.push(')');
            } else {
                out.push(c);
                *idx += 1;
                if c == '"' {
                    in_dq = false;
                }
            }
        } else if c == '\\' && *idx + 1 < chars.len() {
            out.push(c);
            out.push(chars[*idx + 1]);
            *idx += 2;
        } else if c == '\'' {
            out.push(c);
            *idx += 1;
            in_sq = true;
        } else if c == '"' {
            out.push(c);
            *idx += 1;
            in_dq = true;
        } else if c == '$' && *idx + 1 < chars.len() && chars[*idx + 1] == '(' {
            out.push('$');
            out.push('(');
            *idx += 1;
            let inner = scan_nested_command_sub(chars, idx)?;
            out.push_str(&inner);
            out.push(')');
        } else if c == '<' && *idx + 1 < chars.len() && chars[*idx + 1] == '<' {
            if *idx + 2 < chars.len() && chars[*idx + 2] == '<' {
                out.push_str("<<<");
                *idx += 3;
            } else {
                let strip_tabs = *idx + 2 < chars.len() && chars[*idx + 2] == '-';
                if strip_tabs {
                    out.push_str("<<-");
                    *idx += 3;
                } else {
                    out.push_str("<<");
                    *idx += 2;
                }
                while *idx < chars.len() && matches!(chars[*idx], ' ' | '\t') {
                    out.push(chars[*idx]);
                    *idx += 1;
                }
                let mut raw_delim = String::new();
                let mut d_sq = false;
                let mut d_dq = false;
                while *idx < chars.len() {
                    let dc = chars[*idx];
                    if d_sq {
                        raw_delim.push(dc);
                        out.push(dc);
                        *idx += 1;
                        if dc == '\'' {
                            d_sq = false;
                        }
                    } else if d_dq {
                        if dc == '\\' && *idx + 1 < chars.len() {
                            raw_delim.push(dc);
                            raw_delim.push(chars[*idx + 1]);
                            out.push(dc);
                            out.push(chars[*idx + 1]);
                            *idx += 2;
                        } else {
                            raw_delim.push(dc);
                            out.push(dc);
                            *idx += 1;
                            if dc == '"' {
                                d_dq = false;
                            }
                        }
                    } else if dc == '\'' {
                        d_sq = true;
                        raw_delim.push(dc);
                        out.push(dc);
                        *idx += 1;
                    } else if dc == '"' {
                        d_dq = true;
                        raw_delim.push(dc);
                        out.push(dc);
                        *idx += 1;
                    } else if dc == '\\' && *idx + 1 < chars.len() {
                        if chars[*idx + 1] == '\n' {
                            out.push('\\');
                            out.push('\n');
                            *idx += 2;
                        } else {
                            raw_delim.push(dc);
                            raw_delim.push(chars[*idx + 1]);
                            out.push(dc);
                            out.push(chars[*idx + 1]);
                            *idx += 2;
                        }
                    } else if matches!(
                        dc,
                        ' ' | '\t' | '\n' | ';' | '&' | '|' | '<' | '>' | '(' | ')'
                    ) {
                        break;
                    } else {
                        raw_delim.push(dc);
                        out.push(dc);
                        *idx += 1;
                    }
                }
                let mut unquoted = String::new();
                let dchars: Vec<char> = raw_delim.chars().collect();
                let mut di = 0usize;
                while di < dchars.len() {
                    let dc = dchars[di];
                    if (dc == '$' && di + 1 < dchars.len() && matches!(dchars[di + 1], '\'' | '"'))
                        && !unquoted.ends_with('\\')
                    {
                        let q = dchars[di + 1];
                        di += 2;
                        while di < dchars.len() && dchars[di] != q {
                            if q == '"'
                                && dchars[di] == '\\'
                                && di + 1 < dchars.len()
                                && matches!(dchars[di + 1], '"' | '\\' | '$' | '`')
                            {
                                unquoted.push(dchars[di + 1]);
                                di += 2;
                            } else {
                                unquoted.push(dchars[di]);
                                di += 1;
                            }
                        }
                        if di < dchars.len() {
                            di += 1;
                        }
                    } else if dc == '\'' || dc == '"' {
                        let q = dc;
                        di += 1;
                        while di < dchars.len() && dchars[di] != q {
                            if q == '"'
                                && dchars[di] == '\\'
                                && di + 1 < dchars.len()
                                && matches!(dchars[di + 1], '"' | '\\' | '$' | '`')
                            {
                                unquoted.push(dchars[di + 1]);
                                di += 2;
                            } else {
                                unquoted.push(dchars[di]);
                                di += 1;
                            }
                        }
                        if di < dchars.len() {
                            di += 1;
                        }
                    } else if dc == '\\' && di + 1 < dchars.len() {
                        unquoted.push(dchars[di + 1]);
                        di += 2;
                    } else {
                        unquoted.push(dc);
                        di += 1;
                    }
                }
                if !unquoted.is_empty() {
                    pending_heredocs.push((unquoted, strip_tabs));
                }
            }
        } else if c == '\n' {
            out.push('\n');
            *idx += 1;
            if !pending_heredocs.is_empty() {
                let docs = std::mem::take(&mut pending_heredocs);
                for (delim, strip_tabs) in docs {
                    loop {
                        if *idx >= chars.len() {
                            break;
                        }
                        let line_start = *idx;
                        while *idx < chars.len() && chars[*idx] != '\n' {
                            *idx += 1;
                        }
                        let has_nl = *idx < chars.len() && chars[*idx] == '\n';
                        let line_str: String = chars[line_start..*idx].iter().collect();
                        if has_nl {
                            *idx += 1;
                        }
                        let trimmed_cr = line_str.strip_suffix('\r').unwrap_or(&line_str);
                        let check_line = if strip_tabs {
                            trimmed_cr.trim_start_matches('\t')
                        } else {
                            trimmed_cr
                        };
                        out.push_str(&line_str);
                        if has_nl {
                            out.push('\n');
                        }
                        if check_line == delim {
                            break;
                        }
                    }
                }
            }
        } else if c == '(' {
            depth += 1;
            out.push(c);
            *idx += 1;
        } else if c == ')' {
            if depth == 1 && !pending_heredocs.is_empty() {
                return Err(EvalError::Syntax(
                    "Syntax error: Here-document requires a newline before closing command substitution"
                        .to_string(),
                ));
            }
            depth -= 1;
            *idx += 1;
            if depth > 0 {
                out.push(c);
            }
        } else {
            out.push(c);
            *idx += 1;
        }
    }
    if depth > 0 {
        return Err(EvalError::Syntax(
            "Syntax error: Unterminated command substitution".to_string(),
        ));
    }
    Ok(out)
}

fn scan_nested_brace_sub(chars: &[char], idx: &mut usize) -> Result<String, EvalError> {
    *idx += 1; // skip '{'
    let mut out = String::new();
    let mut depth = 1usize;
    let mut in_sq = false;
    let mut in_dq = false;
    while *idx < chars.len() && depth > 0 {
        let c = chars[*idx];
        if in_sq {
            out.push(c);
            *idx += 1;
            if c == '\'' {
                in_sq = false;
            }
        } else if in_dq {
            if c == '\\' && *idx + 1 < chars.len() {
                out.push(c);
                out.push(chars[*idx + 1]);
                *idx += 2;
            } else if c == '$' && *idx + 1 < chars.len() && chars[*idx + 1] == '{' {
                out.push('$');
                out.push('{');
                *idx += 1;
                let inner = scan_nested_brace_sub(chars, idx)?;
                out.push_str(&inner);
                out.push('}');
            } else if c == '$' && *idx + 1 < chars.len() && chars[*idx + 1] == '(' {
                out.push('$');
                out.push('(');
                *idx += 1;
                let inner = scan_nested_command_sub(chars, idx)?;
                out.push_str(&inner);
                out.push(')');
            } else {
                out.push(c);
                *idx += 1;
                if c == '"' {
                    in_dq = false;
                }
            }
        } else if c == '\\' && *idx + 1 < chars.len() {
            out.push(c);
            out.push(chars[*idx + 1]);
            *idx += 2;
        } else if c == '\'' {
            out.push(c);
            *idx += 1;
            in_sq = true;
        } else if c == '"' {
            out.push(c);
            *idx += 1;
            in_dq = true;
        } else if c == '$' && *idx + 1 < chars.len() && chars[*idx + 1] == '(' {
            out.push('$');
            out.push('(');
            *idx += 1;
            let inner = scan_nested_command_sub(chars, idx)?;
            out.push_str(&inner);
            out.push(')');
        } else if c == '{' {
            depth += 1;
            out.push(c);
            *idx += 1;
        } else if c == '}' {
            depth -= 1;
            *idx += 1;
            if depth > 0 {
                out.push(c);
            }
        } else {
            out.push(c);
            *idx += 1;
        }
    }
    if depth > 0 {
        return Err(EvalError::Syntax(
            "Syntax error: Unterminated parameter expansion".to_string(),
        ));
    }
    Ok(out)
}

fn is_cmdsub_file_shortcut(cmd_str: &str) -> bool {
    let s = cmd_str.trim();
    if !s.starts_with('<') || s.starts_with("<<") || s.starts_with("<>") || s.starts_with("<&") {
        return false;
    }
    let Ok(ast) = parse_script(s) else {
        return false;
    };
    if ast.lists.len() != 1 || !ast.lists[0].rest.is_empty() || ast.lists[0].background {
        return false;
    }
    let pipe = &ast.lists[0].first;
    if pipe.negated || pipe.commands.len() != 1 {
        return false;
    }
    match &pipe.commands[0] {
        CommandNode::Simple(simple) => {
            simple.words.is_empty()
                && simple.assignments.is_empty()
                && simple.redirects.len() == 1
                && matches!(simple.redirects[0].kind, RedirectKind::In(0))
        }
        _ => false,
    }
}

fn parse_assignment_lhs_rhs(word: &str) -> Option<(&str, &str, bool)> {
    let bytes = word.as_bytes();
    if bytes.is_empty() || !(bytes[0].is_ascii_alphabetic() || bytes[0] == b'_') {
        return None;
    }
    let mut i = 1usize;
    while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
        i += 1;
    }
    if i < bytes.len() && bytes[i] == b'[' {
        i += 1;
        let mut depth = 1usize;
        while i < bytes.len() && depth > 0 {
            if bytes[i] == b'[' {
                depth += 1;
            } else if bytes[i] == b']' {
                depth -= 1;
            }
            i += 1;
        }
    }
    if i >= bytes.len() {
        return None;
    }
    if word[i..].starts_with("+=") {
        Some((&word[..i], &word[i + 2..], true))
    } else if word[i..].starts_with('=') {
        Some((&word[..i], &word[i + 1..], false))
    } else {
        None
    }
}

#[derive(Debug, Clone)]
enum WordSeg {
    Boundary,
    Quoted(String),
    Literal(String),
    Split(String),
}

fn is_select_byte_locale(env: &BTreeMap<String, String>) -> bool {
    let locale = env
        .get("LC_ALL")
        .filter(|s| !s.is_empty())
        .or_else(|| env.get("LC_CTYPE").filter(|s| !s.is_empty()))
        .or_else(|| env.get("LANG").filter(|s| !s.is_empty()))
        .map(|s| s.as_str())
        .unwrap_or("");
    matches!(locale, "C" | "POSIX")
}

fn select_char_width(ch: char) -> usize {
    let point = ch as u32;
    if matches!(
        point,
        0x0300..=0x036F
            | 0x0483..=0x0489
            | 0x0591..=0x05BD
            | 0x05BF
            | 0x05C1..=0x05C2
            | 0x05C4..=0x05C5
            | 0x05C7
            | 0x0600..=0x0605
            | 0x0610..=0x061A
            | 0x064B..=0x065F
            | 0x0670
            | 0x06D6..=0x06DD
            | 0x06DF..=0x06E4
            | 0x06E7..=0x06E8
            | 0x06EA..=0x06ED
            | 0x070F
            | 0x0711
            | 0x0730..=0x074A
            | 0x0E31
            | 0x0E34..=0x0E3A
            | 0x0E47..=0x0E4E
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x200B..=0x200F
            | 0x202A..=0x202E
            | 0x2060..=0x206F
            | 0x20D0..=0x20FF
            | 0xFE00..=0xFE0F
            | 0xFE20..=0xFE2F
            | 0xFEFF
            | 0xFFF9..=0xFFFB
    ) {
        return 0;
    }
    if point >= 0x1100
        && (point <= 0x115f
            || point == 0x2329
            || point == 0x232a
            || (point >= 0x2e80 && point <= 0xa4cf && point != 0x303f)
            || (point >= 0xac00 && point <= 0xd7a3)
            || (point >= 0xf900 && point <= 0xfaff)
            || (point >= 0xfe10 && point <= 0xfe19)
            || (point >= 0xfe30 && point <= 0xfe6f)
            || (point >= 0xff00 && point <= 0xff60)
            || (point >= 0xffe0 && point <= 0xffe6)
            || (point >= 0x1f300 && point <= 0x1faff)
            || (point >= 0x20000 && point <= 0x3fffd))
    {
        2
    } else {
        1
    }
}

fn format_select_menu(values: &[String], env: &BTreeMap<String, String>) -> String {
    let byte_locale = is_select_byte_locale(env);
    let mut items: Vec<(Vec<u8>, usize)> = Vec::with_capacity(values.len());
    let mut maximum = 0usize;
    for val in values {
        let bytes = stream_string_to_bytes(val);
        let mut width = 0usize;
        if let Ok(text) = std::str::from_utf8(&bytes) {
            for ch in text.chars() {
                let point = ch as u32;
                if byte_locale && point >= 128 {
                    width = 0;
                    break;
                }
                if point < 32 || point == 127 {
                    width = bytes.len();
                    break;
                }
                width += select_char_width(ch);
            }
        }
        maximum = maximum.max(if byte_locale { bytes.len() } else { width });
        items.push((bytes, width));
    }

    let mut screen = 0usize;
    if let Some(cols_str) = env.get("COLUMNS") {
        let mut started = false;
        for ch in cols_str.chars() {
            if !started && matches!(ch, ' ' | '\t' | '\r' | '\n' | '\x0b' | '\x0c') {
                continue;
            }
            if !started && ch == '+' {
                started = true;
                continue;
            }
            if !ch.is_ascii_digit() {
                break;
            }
            started = true;
            let digit = (ch as u8 - b'0') as usize;
            screen = (screen.saturating_mul(10).saturating_add(digit)).min(0x7fffffff);
        }
    }
    if screen == 0 {
        screen = 80;
    }

    let digits = values.len().to_string().len();
    let cell = maximum + digits + 4;
    let cols_per_row = (screen / cell).max(1);
    let mut rows = values.len().div_ceil(cols_per_row);
    if rows == 1 {
        rows = values.len();
    }

    let mut out_bytes = Vec::new();
    let rows_digits = rows.to_string().len();
    for row in 0..rows {
        let mut position = 0usize;
        let mut index = row;
        while index < items.len() {
            let (ref item_bytes, item_width) = items[index];
            let index_width = if position > 0 { digits } else { rows_digits };
            let prefix = format!("{:>width$}) ", index + 1, width = index_width);
            out_bytes.extend_from_slice(prefix.as_bytes());
            out_bytes.extend_from_slice(item_bytes);
            if index + rows < items.len() {
                let mut from = position + index_width + 2 + item_width;
                let to = position + cell;
                while from < to {
                    let tab = (to / 8) > (from / 8);
                    if tab {
                        out_bytes.push(b'\t');
                        from += 8 - (from % 8);
                    } else {
                        out_bytes.push(b' ');
                        from += 1;
                    }
                }
                position += cell;
            }
            index += rows;
        }
        out_bytes.push(b'\n');
    }
    bytes_to_stream_string(&out_bytes)
}

fn parse_select_choice(bytes: &[u8]) -> Option<usize> {
    let is_ws = |b: u8| b == b' ' || (9..=13).contains(&b);
    let mut start = 0usize;
    let mut end = bytes.len();
    while start < end && is_ws(bytes[start]) {
        start += 1;
    }
    while end > start && is_ws(bytes[end - 1]) {
        end -= 1;
    }
    let mut sign = 1i64;
    if start < end && (bytes[start] == b'+' || bytes[start] == b'-') {
        if bytes[start] == b'-' {
            sign = -1;
        }
        start += 1;
    }
    if start == end {
        return None;
    }
    let mut value: usize = 0;
    for &b in &bytes[start..end] {
        if !b.is_ascii_digit() {
            return None;
        }
        value = value.saturating_mul(10).saturating_add((b - b'0') as usize);
    }
    if sign < 0 || value == 0 {
        None
    } else {
        Some(value)
    }
}

#[derive(Debug, Clone)]
enum BracePart {
    Quoted {
        raw: String,
        byte_len: usize,
        list: bool,
    },
    Text {
        raw: String,
        byte_len: usize,
    },
    AnsiQuote {
        raw: String,
        decoded: String,
        byte_len: usize,
    },
    Atom {
        raw: String,
        byte_len: usize,
    },
}

#[derive(Debug, Clone)]
enum BraceNodeKind {
    Part(BracePart),
    Product(Vec<BraceNode>),
    Choice(Vec<BraceNode>),
    Range {
        start: i64,
        step: i64,
        width: usize,
        numeric: bool,
    },
}

#[derive(Debug, Clone)]
struct BraceNode {
    count: usize,
    bytes: usize,
    kind: BraceNodeKind,
}

fn brace_limit_err(limit: &str, max_val: usize) -> EvalError {
    EvalError::Budget(format!(
        "Execution aborted: Shell limit exceeded: {limit} ({max_val})"
    ))
}

fn brace_sum(left: usize, right: usize, max_val: usize, limit: &str) -> Result<usize, EvalError> {
    if right > max_val.saturating_sub(left) {
        return Err(brace_limit_err(limit, max_val));
    }
    Ok(left + right)
}

fn brace_mul(left: usize, right: usize, max_val: usize, limit: &str) -> Result<usize, EvalError> {
    if left != 0 && right > max_val / left {
        return Err(brace_limit_err(limit, max_val));
    }
    Ok(left * right)
}

fn parse_brace_int(text: &str) -> Option<i64> {
    let bytes = text.as_bytes();
    let mut offset = if text.starts_with('-') || text.starts_with('+') {
        1
    } else {
        0
    };
    if offset == bytes.len() {
        return None;
    }
    while offset < bytes.len() && bytes[offset] == b'0' {
        offset += 1;
    }
    if bytes.len() - offset > 19 {
        return None;
    }
    for &b in &bytes[offset..] {
        if !b.is_ascii_digit() {
            return None;
        }
    }
    let digits = if offset == bytes.len() {
        "0"
    } else {
        &text[offset..]
    };
    let unsigned: i128 = digits.parse().ok()?;
    let signed = if text.starts_with('-') {
        -unsigned
    } else {
        unsigned
    };
    if signed < (i64::MIN as i128) || signed > (i64::MAX as i128) {
        None
    } else {
        Some(signed as i64)
    }
}

fn scan_brace_atom_sub(chars: &[char], idx: &mut usize, open: char, close: char) {
    let mut depth = 1usize;
    *idx += 1;
    while *idx < chars.len() && depth > 0 {
        let c = chars[*idx];
        if c == '\\' && *idx + 1 < chars.len() {
            *idx += 2;
            continue;
        }
        if c == '\'' {
            *idx += 1;
            while *idx < chars.len() && chars[*idx] != '\'' {
                *idx += 1;
            }
            if *idx < chars.len() {
                *idx += 1;
            }
            continue;
        }
        if c == '"' {
            *idx += 1;
            while *idx < chars.len() && chars[*idx] != '"' {
                if chars[*idx] == '\\' && *idx + 1 < chars.len() {
                    *idx += 2;
                    continue;
                }
                *idx += 1;
            }
            if *idx < chars.len() {
                *idx += 1;
            }
            continue;
        }
        if c == open {
            depth += 1;
        } else if c == close {
            depth -= 1;
        }
        *idx += 1;
    }
}

fn tokenize_brace_word(word: &str) -> Vec<BracePart> {
    let chars: Vec<char> = word.chars().collect();
    let mut parts = Vec::new();
    let mut idx = 0usize;
    while idx < chars.len() {
        let c = chars[idx];
        if c == '\'' {
            let start = idx;
            idx += 1;
            let mut inner = String::new();
            while idx < chars.len() && chars[idx] != '\'' {
                inner.push(chars[idx]);
                idx += 1;
            }
            if idx < chars.len() {
                idx += 1;
            }
            let raw: String = chars[start..idx].iter().collect();
            let byte_len = stream_string_to_bytes(&inner).len();
            parts.push(BracePart::Atom { raw, byte_len });
            continue;
        }
        if c == '$' && idx + 1 < chars.len() && chars[idx + 1] == '\'' {
            let start = idx;
            idx += 2;
            let mut inner = String::new();
            while idx < chars.len() && chars[idx] != '\'' {
                if chars[idx] == '\\' && idx + 1 < chars.len() {
                    inner.push(chars[idx]);
                    inner.push(chars[idx + 1]);
                    idx += 2;
                    continue;
                }
                inner.push(chars[idx]);
                idx += 1;
            }
            if idx < chars.len() {
                idx += 1;
            }
            let raw: String = chars[start..idx].iter().collect();
            let decoded = decode_ansi_c_escapes(&inner);
            let byte_len = stream_string_to_bytes(&decoded).len();
            parts.push(BracePart::AnsiQuote {
                raw,
                decoded,
                byte_len,
            });
            continue;
        }
        if c == '"' {
            let start = idx;
            idx += 1;
            let mut has_subst = false;
            let mut list = false;
            let mut inner = String::new();
            while idx < chars.len() && chars[idx] != '"' {
                if chars[idx] == '\\' && idx + 1 < chars.len() {
                    inner.push(chars[idx + 1]);
                    idx += 2;
                    continue;
                }
                if chars[idx] == '$' && idx + 1 < chars.len() {
                    has_subst = true;
                    list |= chars[idx + 1] == '@';
                    if chars[idx + 1] == '(' {
                        idx += 1;
                        scan_brace_atom_sub(&chars, &mut idx, '(', ')');
                        continue;
                    }
                    if chars[idx + 1] == '{' {
                        idx += 1;
                        let start = idx + 1;
                        scan_brace_atom_sub(&chars, &mut idx, '{', '}');
                        let expr = &chars[start..idx.saturating_sub(1).max(start)];
                        if expr.contains(&'@') {
                            let expr: String = expr.iter().collect();
                            let name = expr.strip_prefix('!').unwrap_or(&expr);
                            list |= expr == "@"
                                || expr.starts_with("@:")
                                || name.split_once("[@]").is_some_and(|(base, op)| {
                                    is_valid_shell_ident(base)
                                        && (op.is_empty() || op.starts_with(':'))
                                });
                        }
                        continue;
                    }
                }
                if chars[idx] == '`' {
                    has_subst = true;
                    idx += 1;
                    while idx < chars.len() && chars[idx] != '`' {
                        if chars[idx] == '\\' && idx + 1 < chars.len() {
                            idx += 2;
                            continue;
                        }
                        idx += 1;
                    }
                    if idx < chars.len() {
                        idx += 1;
                    }
                    continue;
                }
                inner.push(chars[idx]);
                idx += 1;
            }
            if idx < chars.len() {
                idx += 1;
            }
            let raw: String = chars[start..idx].iter().collect();
            let byte_len = if has_subst {
                0
            } else {
                stream_string_to_bytes(&inner).len()
            };
            parts.push(BracePart::Quoted {
                raw,
                byte_len,
                list,
            });
            continue;
        }
        if c == '\\' {
            if idx + 1 < chars.len() {
                let raw: String = chars[idx..idx + 2].iter().collect();
                let byte_len = stream_string_to_bytes(&chars[idx + 1].to_string()).len();
                parts.push(BracePart::Atom { raw, byte_len });
                idx += 2;
            } else {
                parts.push(BracePart::Atom {
                    raw: "\\".to_string(),
                    byte_len: 1,
                });
                idx += 1;
            }
            continue;
        }
        if c == '$' {
            let start = idx;
            idx += 1;
            if idx < chars.len() && chars[idx] == '(' {
                scan_brace_atom_sub(&chars, &mut idx, '(', ')');
                let raw: String = chars[start..idx].iter().collect();
                parts.push(BracePart::Atom { raw, byte_len: 0 });
                continue;
            }
            if idx < chars.len() && chars[idx] == '{' {
                scan_brace_atom_sub(&chars, &mut idx, '{', '}');
                let raw: String = chars[start..idx].iter().collect();
                parts.push(BracePart::Atom { raw, byte_len: 0 });
                continue;
            }
            if idx < chars.len()
                && (matches!(chars[idx], '?' | '#' | '@' | '*' | '$' | '!' | '-')
                    || chars[idx].is_ascii_digit())
            {
                idx += 1;
                let raw: String = chars[start..idx].iter().collect();
                parts.push(BracePart::Atom { raw, byte_len: 0 });
                continue;
            }
            if idx < chars.len() && (chars[idx].is_ascii_alphabetic() || chars[idx] == '_') {
                while idx < chars.len() && (chars[idx].is_ascii_alphanumeric() || chars[idx] == '_')
                {
                    idx += 1;
                }
                let raw: String = chars[start..idx].iter().collect();
                parts.push(BracePart::Atom { raw, byte_len: 0 });
                continue;
            }
            parts.push(BracePart::Text {
                raw: "$".to_string(),
                byte_len: 1,
            });
            continue;
        }
        if c == '`' {
            let start = idx;
            idx += 1;
            while idx < chars.len() && chars[idx] != '`' {
                if chars[idx] == '\\' && idx + 1 < chars.len() {
                    idx += 2;
                    continue;
                }
                idx += 1;
            }
            if idx < chars.len() {
                idx += 1;
            }
            let raw: String = chars[start..idx].iter().collect();
            parts.push(BracePart::Atom { raw, byte_len: 0 });
            continue;
        }
        if (c == '<' || c == '>') && idx + 1 < chars.len() && chars[idx + 1] == '(' {
            let start = idx;
            idx += 1;
            scan_brace_atom_sub(&chars, &mut idx, '(', ')');
            let raw: String = chars[start..idx].iter().collect();
            parts.push(BracePart::Atom { raw, byte_len: 0 });
            continue;
        }
        let start = idx;
        while idx < chars.len()
            && !matches!(chars[idx], '\'' | '"' | '\\' | '$' | '`')
            && !((chars[idx] == '<' || chars[idx] == '>')
                && idx + 1 < chars.len()
                && chars[idx + 1] == '(')
        {
            idx += 1;
        }
        let raw: String = chars[start..idx].iter().collect();
        let byte_len = stream_string_to_bytes(&raw).len();
        parts.push(BracePart::Text { raw, byte_len });
    }
    parts
}

fn expand_braces_with_limits(
    word: &str,
    max_fields: usize,
    max_bytes: usize,
) -> Result<(Vec<String>, bool), EvalError> {
    let parts = tokenize_brace_word(word);
    let part_node = |part: BracePart| -> BraceNode {
        let bytes = match &part {
            BracePart::Text { byte_len, .. }
            | BracePart::AnsiQuote { byte_len, .. }
            | BracePart::Atom { byte_len, .. }
            | BracePart::Quoted { byte_len, .. } => *byte_len,
        };
        BraceNode {
            count: 1,
            bytes,
            kind: BraceNodeKind::Part(part),
        }
    };
    let text_node = |s: &str| -> BraceNode {
        part_node(BracePart::Text {
            raw: s.to_string(),
            byte_len: stream_string_to_bytes(s).len(),
        })
    };
    let product = |children: Vec<BraceNode>| -> Result<BraceNode, EvalError> {
        let mut count = 1usize;
        let mut bytes = 0usize;
        for child in &children {
            let t1 = brace_mul(bytes, child.count, max_bytes, "maxExpansionBytes")?;
            let t2 = brace_mul(child.bytes, count, max_bytes, "maxExpansionBytes")?;
            bytes = brace_sum(t1, t2, max_bytes, "maxExpansionBytes")?;
            count = brace_mul(count, child.count, max_fields, "maxExpansionFields")?;
        }
        Ok(BraceNode {
            count,
            bytes,
            kind: BraceNodeKind::Product(children),
        })
    };
    let sequence = |children: &[BraceNode]| -> Result<Option<BraceNode>, EvalError> {
        if children.len() != 1 {
            return Ok(None);
        }
        let BraceNodeKind::Part(BracePart::Text { ref raw, .. }) = children[0].kind else {
            return Ok(None);
        };
        let mut pieces: Vec<&str> = Vec::new();
        let mut start_offset = 0usize;
        let bytes = raw.as_bytes();
        let mut offset = 0usize;
        while offset + 1 < bytes.len() {
            if bytes[offset] == b'.' && bytes[offset + 1] == b'.' {
                if pieces.len() == 2 {
                    return Ok(None);
                }
                pieces.push(&raw[start_offset..offset]);
                start_offset = offset + 2;
                offset += 2;
                continue;
            }
            offset += 1;
        }
        if pieces.is_empty() {
            return Ok(None);
        }
        pieces.push(&raw[start_offset..]);
        let first = pieces[0];
        let last = pieces[1];
        let mut start = parse_brace_int(first);
        let mut end = parse_brace_int(last);
        let numeric = start.is_some() && end.is_some();
        if !numeric {
            let is_alpha = |s: &str| s.len() == 1 && s.as_bytes()[0].is_ascii_alphabetic();
            if !is_alpha(first) || !is_alpha(last) {
                return Ok(None);
            }
            start = Some(first.as_bytes()[0] as i64);
            end = Some(last.as_bytes()[0] as i64);
        }
        let step_raw = if pieces.len() == 3 {
            parse_brace_int(pieces[2])
        } else {
            Some(1)
        };
        let Some(step_val) = step_raw else {
            return Ok(None);
        };
        let mut step_abs = (step_val as i128).unsigned_abs();
        if step_abs == 0 {
            step_abs = 1;
        }
        let start_val = start.unwrap();
        let end_val = end.unwrap();
        let distance = (end_val as i128) - (start_val as i128);
        let cardinality = (distance.unsigned_abs() / step_abs) + 1;
        if cardinality > (max_fields as u128) {
            return Err(brace_limit_err("maxExpansionFields", max_fields));
        }
        let is_padded =
            |v: &str| (v.len() > 1 && v.starts_with('0')) || (v.len() > 2 && v.starts_with("-0"));
        let width = if numeric && (is_padded(first) || is_padded(last)) {
            first.len().max(last.len())
        } else {
            0
        };
        let count = cardinality as usize;
        let term_bytes = if numeric {
            width
                .max(start_val.to_string().len())
                .max(end_val.to_string().len())
        } else {
            1
        };
        let total_bytes = brace_mul(count, term_bytes, max_bytes, "maxExpansionBytes")?;
        let signed_step = if distance < 0 {
            -(step_abs as i64)
        } else {
            step_abs as i64
        };
        Ok(Some(BraceNode {
            count,
            bytes: total_bytes,
            kind: BraceNodeKind::Range {
                start: start_val,
                step: signed_step,
                width,
                numeric,
            },
        }))
    };

    struct Frame {
        branches: Vec<Vec<BraceNode>>,
    }
    let mut frames: Vec<Frame> = vec![Frame {
        branches: vec![Vec::new()],
    }];
    let mut changed = false;

    let push_node = |frames: &mut Vec<Frame>, node: BraceNode| {
        frames
            .last_mut()
            .unwrap()
            .branches
            .last_mut()
            .unwrap()
            .push(node);
    };

    for part in parts {
        let BracePart::Text { ref raw, .. } = part else {
            push_node(&mut frames, part_node(part));
            continue;
        };
        let mut start = 0usize;
        for (offset, ch) in raw.char_indices() {
            if !matches!(ch, '{' | '}' | ',') {
                continue;
            }
            if start < offset {
                push_node(&mut frames, text_node(&raw[start..offset]));
            }
            start = offset + ch.len_utf8();
            if ch == '{' {
                frames.push(Frame {
                    branches: vec![Vec::new()],
                });
            } else if ch == ',' && frames.len() > 1 {
                frames.last_mut().unwrap().branches.push(Vec::new());
            } else if ch == '}' && frames.len() > 1 {
                let frame = frames.pop().unwrap();
                if frame.branches.len() > 1 {
                    let mut children = Vec::with_capacity(frame.branches.len());
                    for branch in frame.branches {
                        children.push(product(branch)?);
                    }
                    let mut count = 0usize;
                    let mut bytes = 0usize;
                    for child in &children {
                        count = brace_sum(count, child.count, max_fields, "maxExpansionFields")?;
                        bytes = brace_sum(bytes, child.bytes, max_bytes, "maxExpansionBytes")?;
                    }
                    push_node(
                        &mut frames,
                        BraceNode {
                            count,
                            bytes,
                            kind: BraceNodeKind::Choice(children),
                        },
                    );
                    changed = true;
                } else {
                    let children = frame.branches.into_iter().next().unwrap();
                    if let Some(range_node) = sequence(&children)? {
                        push_node(&mut frames, range_node);
                        changed = true;
                    } else {
                        push_node(&mut frames, text_node("{"));
                        push_node(&mut frames, product(children)?);
                        push_node(&mut frames, text_node("}"));
                    }
                }
            } else {
                push_node(&mut frames, text_node(&ch.to_string()));
            }
        }
        if start < raw.len() {
            if start == 0 {
                push_node(&mut frames, part_node(part));
            } else {
                push_node(&mut frames, text_node(&raw[start..]));
            }
        }
    }

    while frames.len() > 1 {
        let frame = frames.pop().unwrap();
        push_node(&mut frames, text_node("{"));
        for (index, branch) in frame.branches.into_iter().enumerate() {
            if index > 0 {
                push_node(&mut frames, text_node(","));
            }
            push_node(&mut frames, product(branch)?);
        }
    }

    if !changed {
        return Ok((vec![word.to_string()], false));
    }

    let root_branch = frames.pop().unwrap().branches.pop().unwrap();
    let root = product(root_branch)?;
    let mut out = Vec::with_capacity(root.count);
    for rank in 0..root.count {
        let mut materialized_parts: Vec<(BracePart, bool)> = Vec::new();
        let mut pending: Vec<(&BraceNode, usize)> = vec![(&root, rank)];
        while let Some((node, cur_rank)) = pending.pop() {
            match &node.kind {
                BraceNodeKind::Product(children) => {
                    let mut divisor = 1usize;
                    for child in children.iter().rev() {
                        let child_rank = (cur_rank / divisor) % child.count;
                        pending.push((child, child_rank));
                        divisor = divisor.saturating_mul(child.count);
                    }
                }
                BraceNodeKind::Choice(children) => {
                    let mut choice = cur_rank;
                    for child in children {
                        if choice < child.count {
                            pending.push((child, choice));
                            break;
                        }
                        choice -= child.count;
                    }
                }
                BraceNodeKind::Part(part) => {
                    materialized_parts.push((part.clone(), false));
                }
                BraceNodeKind::Range {
                    start,
                    step,
                    width,
                    numeric,
                } => {
                    let val = (*start as i128) + (cur_rank as i128) * (*step as i128);
                    let text = if *numeric {
                        let abs_digits = val.unsigned_abs().to_string();
                        if *width > 0 {
                            let pad_len = width.saturating_sub(usize::from(val < 0));
                            if val < 0 {
                                format!("-{:0>width$}", abs_digits, width = pad_len)
                            } else {
                                format!("{:0>width$}", abs_digits, width = pad_len)
                            }
                        } else {
                            val.to_string()
                        }
                    } else {
                        ((val as u8) as char).to_string()
                    };
                    let gen_syn = !*numeric && (text == "\\" || text == "`");
                    materialized_parts.push((
                        BracePart::Text {
                            byte_len: text.len(),
                            raw: text,
                        },
                        gen_syn,
                    ));
                }
            }
        }
        let mut word_out = String::new();
        let mut after_gen_syn = false;
        for (idx, (part, is_gen)) in materialized_parts.iter().enumerate() {
            if *is_gen {
                after_gen_syn = true;
            }
            let at_word_end = materialized_parts[idx + 1..].iter().all(|(p, _)| match p {
                BracePart::Text { raw, .. }
                | BracePart::Atom { raw, .. }
                | BracePart::Quoted { raw, .. }
                | BracePart::AnsiQuote { raw, .. } => raw.is_empty(),
            });
            match part {
                BracePart::Text { raw, .. }
                | BracePart::Atom { raw, .. }
                | BracePart::Quoted { raw, .. } => {
                    if *is_gen && raw == "`" && at_word_end {
                        word_out.push_str("\\`");
                    } else {
                        word_out.push_str(raw);
                    }
                }
                BracePart::AnsiQuote { raw, decoded, .. } => {
                    if after_gen_syn {
                        word_out.push('\'');
                        word_out.push_str(&decoded.replace('\'', "'\\''"));
                        word_out.push('\'');
                    } else {
                        word_out.push_str(raw);
                    }
                }
            }
        }
        out.push(word_out);
    }
    Ok((out, true))
}

fn trim_bash_ascii_ws(raw: &str) -> &str {
    raw.trim_matches(|c: char| matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0b' | '\x0c'))
}

fn parse_read_fd(raw: &str) -> Option<u32> {
    let trimmed = trim_bash_ascii_ws(raw);
    let (negative, digits) = if let Some(rest) = trimmed.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (false, rest)
    } else {
        (false, trimmed)
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if negative {
        return if digits.bytes().all(|b| b == b'0') {
            Some(0)
        } else {
            None
        };
    }
    let stripped = digits.trim_start_matches('0');
    if stripped.is_empty() {
        return Some(0);
    }
    let val = stripped.parse::<u128>().ok()?;
    if val <= 2_147_483_647 {
        Some(val as u32)
    } else {
        None
    }
}

fn parse_read_count(raw: &str) -> Result<usize, bool> {
    let trimmed = trim_bash_ascii_ws(raw);
    let (negative, digits) = if let Some(rest) = trimmed.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (false, rest)
    } else {
        (false, trimmed)
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(false);
    }
    if negative {
        return if digits.bytes().all(|b| b == b'0') {
            Ok(0)
        } else {
            Err(false)
        };
    }
    let stripped = digits.trim_start_matches('0');
    if stripped.is_empty() {
        return Ok(0);
    }
    match stripped.parse::<u128>() {
        Ok(v) if v <= 2_147_483_647 => Ok(v as usize),
        _ => Err(true),
    }
}

fn parse_read_timeout(raw: &str) -> Option<f64> {
    let bytes = raw.as_bytes();
    let negative = bytes.first() == Some(&b'-');
    let mut offset = if matches!(bytes.first(), Some(b'+' | b'-')) {
        1usize
    } else {
        0usize
    };
    let mut seconds: u128 = 0;
    while offset < bytes.len() && bytes[offset] != b'.' {
        let ch = bytes[offset];
        offset += 1;
        if !ch.is_ascii_digit() {
            return None;
        }
        seconds = seconds * 10 + (ch - b'0') as u128;
        if seconds > 9_223_372_036_854_775_807 {
            return None;
        }
    }
    if offset < bytes.len() && bytes[offset] == b'.' {
        offset += 1;
    }
    let mut fraction: u64 = 0;
    let mut digits: u32 = 0;
    while offset < bytes.len() && digits < 6 {
        let ch = bytes[offset];
        offset += 1;
        if !ch.is_ascii_digit() {
            return None;
        }
        fraction = fraction * 10 + (ch - b'0') as u64;
        digits += 1;
    }
    fraction *= 10u64.pow(6 - digits);
    if digits == 6
        && bytes
            .get(offset)
            .is_some_and(|&b| (b'5'..=b'9').contains(&b))
    {
        fraction += 1;
    }
    if negative && (seconds > 0 || fraction > 0) {
        return None;
    }
    let masked_secs = (seconds & 0xffff_ffff) as f64;
    Some(masked_secs * 1000.0 + (fraction as f64) / 1000.0)
}

fn parse_mapfile_decimal(raw: &str, maximum: u64) -> Option<u64> {
    let trimmed = trim_bash_ascii_ws(raw);
    let (negative, digits) = if let Some(rest) = trimmed.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = trimmed.strip_prefix('+') {
        (false, rest)
    } else {
        (false, trimmed)
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if negative {
        return if digits.bytes().all(|b| b == b'0') {
            Some(0)
        } else {
            None
        };
    }
    let stripped = digits.trim_start_matches('0');
    if stripped.is_empty() {
        return Some(0);
    }
    let val = stripped.parse::<u128>().ok()?;
    if val <= maximum as u128 {
        Some(val as u64)
    } else {
        None
    }
}

fn format_callback_syntax_diagnostic(
    syntax_name: &str,
    diag_offset: usize,
    source: &str,
    syn_msg: &str,
) -> String {
    format_syntax_diagnostic(syntax_name, diag_offset, source, syn_msg, false)
}

fn find_incomplete_command(source: &str) -> Option<(&'static str, usize)> {
    let Ok(tokens) = crate::shell::lexer::tokenize_shell(source) else {
        return None;
    };
    let mut cur_line = 1usize;
    let mut at_cmd_start = true;
    let mut for_state = 0u8;
    let mut open_cmds: Vec<(&'static str, usize)> = Vec::new();
    for tok in &tokens {
        match tok {
            crate::shell::lexer::Token::Newline => {
                cur_line += 1;
                if for_state != 2 {
                    for_state = 0;
                    at_cmd_start = true;
                }
            }
            crate::shell::lexer::Token::Semi
            | crate::shell::lexer::Token::DoubleSemi
            | crate::shell::lexer::Token::SemiAnd
            | crate::shell::lexer::Token::DoubleSemiAnd
            | crate::shell::lexer::Token::Background
            | crate::shell::lexer::Token::Pipe
            | crate::shell::lexer::Token::AndIf
            | crate::shell::lexer::Token::OrIf
            | crate::shell::lexer::Token::LParen
            | crate::shell::lexer::Token::RParen => {
                for_state = 0;
                at_cmd_start = true;
            }
            crate::shell::lexer::Token::Word(w) => {
                let word_lines = w.matches('\n').count();
                if for_state == 1 {
                    for_state = 2;
                    at_cmd_start = false;
                } else if for_state == 2 {
                    if w == "in" {
                        for_state = 3;
                        at_cmd_start = false;
                    } else if w == "do" {
                        for_state = 0;
                        at_cmd_start = true;
                    } else {
                        for_state = 0;
                        at_cmd_start = false;
                    }
                } else if for_state == 3 {
                    at_cmd_start = false;
                } else if at_cmd_start {
                    match w.as_str() {
                        "if" => {
                            open_cmds.push(("if", cur_line));
                            at_cmd_start = true;
                        }
                        "then" | "elif" | "else" => {
                            at_cmd_start = true;
                        }
                        "fi" => {
                            if let Some(pos) = open_cmds.iter().rposition(|(n, _)| *n == "if") {
                                open_cmds.remove(pos);
                            }
                            at_cmd_start = false;
                        }
                        "for" => {
                            open_cmds.push(("for", cur_line));
                            for_state = 1;
                            at_cmd_start = false;
                        }
                        "while" => {
                            open_cmds.push(("while", cur_line));
                            at_cmd_start = true;
                        }
                        "until" => {
                            open_cmds.push(("until", cur_line));
                            at_cmd_start = true;
                        }
                        "do" => {
                            at_cmd_start = true;
                        }
                        "done" => {
                            if let Some(pos) = open_cmds
                                .iter()
                                .rposition(|(n, _)| matches!(*n, "for" | "while" | "until"))
                            {
                                open_cmds.remove(pos);
                            }
                            at_cmd_start = false;
                        }
                        "case" => {
                            open_cmds.push(("case", cur_line));
                            at_cmd_start = false;
                        }
                        "esac" => {
                            if let Some(pos) = open_cmds.iter().rposition(|(n, _)| *n == "case") {
                                open_cmds.remove(pos);
                            }
                            at_cmd_start = false;
                        }
                        "{" => {
                            open_cmds.push(("{", cur_line));
                            at_cmd_start = true;
                        }
                        "}" => {
                            if let Some(pos) = open_cmds.iter().rposition(|(n, _)| *n == "{") {
                                open_cmds.remove(pos);
                            }
                            at_cmd_start = false;
                        }
                        "!" => {
                            at_cmd_start = true;
                        }
                        _ => {
                            at_cmd_start = false;
                        }
                    }
                }
                cur_line += word_lines;
            }
            crate::shell::lexer::Token::RedirectHereDoc { body, .. } => {
                cur_line += body.matches('\n').count();
                at_cmd_start = false;
            }
            _ => {
                at_cmd_start = false;
            }
        }
    }
    open_cmds.last().copied()
}

fn format_syntax_diagnostic(
    syntax_name: &str,
    diag_offset: usize,
    source: &str,
    syn_msg: &str,
    include_context: bool,
) -> String {
    let syn_msg = syn_msg.strip_prefix("__exit127__").unwrap_or(syn_msg);
    if let Some(offset) = syn_msg
        .strip_prefix("Unsupported array-key operator at offset ")
        .or_else(|| {
            syn_msg
                .strip_prefix(UNSUPPORTED_DOLLAR)?
                .strip_prefix(" at offset ")
        })
        .or_else(|| syn_msg.strip_prefix("Unsupported parameter expansion at offset "))
        && let Ok(offset) = offset.parse::<usize>()
    {
        if syntax_name == "shell: -c" {
            return format!("shell: {syn_msg}\n");
        }
        let source = crate::vfs::host_text(source);
        let mut units = 0;
        if let Some((pos, _)) = source.char_indices().find(|(_, c)| {
            let here = units == offset;
            units += c.len_utf16();
            here
        }) {
            let line = diag_offset + 1 + source[..pos].bytes().filter(|&c| c == b'\n').count();
            let src_line = source[..pos].rsplit('\n').next().unwrap_or("");
            let rest = source[pos..].split('\n').next().unwrap_or("");
            let token = crate::vfs::shell_text(super::lexer::syntax_token(rest));
            let src_line = crate::vfs::shell_text(src_line);
            let rest = crate::vfs::shell_text(rest);
            return format!(
                "{syntax_name}: line {line}: syntax error near unexpected token `{token}'\n{syntax_name}: line {line}: `{src_line}{rest}'\n"
            );
        }
    }
    if syn_msg.contains("unclosed single quote")
        || syn_msg.contains("unclosed double quote")
        || syn_msg.contains("unclosed backtick")
    {
        let quote_char = if syn_msg.contains("single quote") {
            '\''
        } else if syn_msg.contains("double quote") {
            '"'
        } else {
            '`'
        };
        let mut cur_line = 1usize;
        let mut open_quote: Option<(char, usize)> = None;
        let mut escaped = false;
        for ch in source.chars() {
            if escaped {
                escaped = false;
                if ch == '\n' {
                    cur_line += 1;
                }
                continue;
            }
            if ch == '\\' && open_quote.map(|(q, _)| q) != Some('\'') {
                escaped = true;
                continue;
            }
            if let Some((q, _)) = open_quote {
                if ch == q {
                    open_quote = None;
                }
            } else if matches!(ch, '\'' | '"' | '`') {
                open_quote = Some((ch, cur_line));
            }
            if ch == '\n' {
                cur_line += 1;
            }
        }
        let quote_line = open_quote.map(|(_, l)| l).unwrap_or(1);
        return format!(
            "{syntax_name}: line {}: unexpected EOF while looking for matching `{quote_char}'\n",
            diag_offset + quote_line
        );
    }
    if let Some(rest) = syn_msg.strip_prefix("Syntax error: unexpected `")
        && let Some(tok) = rest.strip_suffix('`')
    {
        let lines: Vec<&str> = source.split('\n').collect();
        let mut line_idx = 0usize;
        for (idx, l) in lines.iter().enumerate() {
            if l.contains(tok) {
                line_idx = idx;
            }
        }
        let err_line = diag_offset + line_idx + 1;
        let line_text = lines.get(line_idx).copied().unwrap_or("");
        return format!(
            "{syntax_name}: line {err_line}: syntax error near unexpected token `{tok}'\n{syntax_name}: line {err_line}: `{line_text}'\n"
        );
    }
    if syn_msg.contains("unexpected end of file") || syn_msg.contains("unclosed") {
        let eof_line =
            diag_offset + source.split('\n').count() + usize::from(!source.ends_with('\n'));
        let ctx = if include_context
            && let Some((cmd_name, cmd_line)) = find_incomplete_command(source)
        {
            format!(
                " from `{cmd_name}' command on line {}",
                diag_offset + cmd_line
            )
        } else {
            String::new()
        };
        return format!(
            "{syntax_name}: line {eof_line}: syntax error: unexpected end of file{ctx}\n"
        );
    }
    let clean = syn_msg.strip_prefix("bash: ").unwrap_or(syn_msg);
    format!("{syntax_name}: line {}: {clean}\n", diag_offset + 1)
}

fn format_diagnostic_command_name(cmd: &str, byte_locale: bool) -> String {
    let bytes = stream_string_to_bytes(cmd);
    let mut needs_quote = false;
    let mut idx = 0usize;
    while idx < bytes.len() {
        let b = bytes[idx];
        if (32..=126).contains(&b) {
            idx += 1;
        } else if !byte_locale && (0xc2..=0xf4).contains(&b) {
            let len = utf8_seq_length(b);
            if idx + len <= bytes.len()
                && let Ok(s) = std::str::from_utf8(&bytes[idx..idx + len])
                && let Some(ch) = s.chars().next()
                && !ch.is_control()
            {
                idx += len;
            } else {
                needs_quote = true;
                idx += 1;
            }
        } else {
            needs_quote = true;
            idx += 1;
        }
    }
    if !needs_quote {
        return cmd.to_string();
    }
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len() * 4 + 3);
    out.extend_from_slice(b"$'");
    idx = 0;
    while idx < bytes.len() {
        let b = bytes[idx];
        let esc = match b {
            7 => Some(b'a'),
            8 => Some(b'b'),
            9 => Some(b't'),
            10 => Some(b'n'),
            11 => Some(b'v'),
            12 => Some(b'f'),
            13 => Some(b'r'),
            27 => Some(b'E'),
            39 => Some(b'\''),
            92 => Some(b'\\'),
            _ => None,
        };
        if let Some(e) = esc {
            out.push(b'\\');
            out.push(e);
            idx += 1;
        } else if (32..=126).contains(&b) {
            out.push(b);
            idx += 1;
        } else if !byte_locale && (0xc2..=0xf4).contains(&b) {
            let len = utf8_seq_length(b);
            if idx + len <= bytes.len()
                && let Ok(s) = std::str::from_utf8(&bytes[idx..idx + len])
                && let Some(ch) = s.chars().next()
                && !ch.is_control()
            {
                out.extend_from_slice(&bytes[idx..idx + len]);
                idx += len;
            } else {
                out.extend_from_slice(format!("\\{:03o}", b).as_bytes());
                idx += 1;
            }
        } else {
            out.extend_from_slice(format!("\\{:03o}", b).as_bytes());
            idx += 1;
        }
    }
    out.push(b'\'');
    bytes_to_stream_string(&out)
}

fn mapfile_help_header(cmd: &str) -> String {
    if cmd == "readarray" {
        "readarray: readarray [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]\n    Read lines from a file into an array variable.\n    \n    A synonym for `mapfile'.\n".to_string()
    } else {
        concat!(
            "mapfile: mapfile [-d delim] [-n count] [-O origin] [-s count] [-t] [-u fd] [-C callback] [-c quantum] [array]\n",
            "    Read lines from the standard input into an indexed array variable.\n",
            "    \n",
            "    Read lines from the standard input into the indexed array variable ARRAY, or\n",
            "    from file descriptor FD if the -u option is supplied.  The variable MAPFILE\n",
            "    is the default ARRAY.\n",
            "    \n",
            "    Options:\n",
            "      -d delim\tUse DELIM to terminate lines, instead of newline\n",
            "      -n count\tCopy at most COUNT lines.  If COUNT is 0, all lines are copied\n",
            "      -O origin\tBegin assigning to ARRAY at index ORIGIN.  The default index is 0\n",
            "      -s count\tDiscard the first COUNT lines read\n",
            "      -t\tRemove a trailing DELIM from each line read (default newline)\n",
            "      -u fd\tRead lines from file descriptor FD instead of the standard input\n",
            "      -C callback\tEvaluate CALLBACK each time QUANTUM lines are read\n",
            "      -c quantum\tSpecify the number of lines read between each call to\n",
            "    \t\t\tCALLBACK\n",
            "    \n",
            "    Arguments:\n",
            "      ARRAY\tArray variable name to use for file data\n",
            "    \n",
            "    If -C is supplied without -c, the default quantum is 5000.  When\n",
            "    CALLBACK is evaluated, it is supplied the index of the next array\n",
            "    element to be assigned and the line to be assigned to that element\n",
            "    as additional arguments.\n",
            "    \n",
            "    If not supplied with an explicit origin, mapfile will clear ARRAY before\n",
            "    assigning to it.\n",
            "    \n",
            "    Exit Status:\n",
            "    Returns success unless an invalid option is given or ARRAY is readonly or\n",
            "    not an indexed array.\n"
        )
        .to_string()
    }
}

fn format_mapfile_callback_command(callback: &str, index: u32, line: &[u8]) -> String {
    let quotes = line.iter().filter(|&&b| b == b'\'').count();
    let mut quoted = Vec::with_capacity(line.len() + quotes * 3 + 2);
    quoted.push(b'\'');
    for &b in line {
        if b == b'\'' {
            quoted.extend_from_slice(b"'\\''");
        } else {
            quoted.push(b);
        }
    }
    quoted.push(b'\'');
    let separator = format!(" {} ", index as i32);
    let cb_bytes = stream_string_to_bytes(callback);
    let capacity = cb_bytes.len() + quoted.len() + 13;
    let remaining = capacity
        .saturating_sub(1)
        .saturating_sub(cb_bytes.len())
        .saturating_sub(separator.len());
    let clipped = &quoted[..remaining.min(quoted.len())];
    format!("{callback}{separator}{}", bytes_to_stream_string(clipped))
}

fn utf8_seq_length(first: u8) -> usize {
    if (0xc2..=0xdf).contains(&first) {
        2
    } else if (0xe0..=0xef).contains(&first) {
        3
    } else if (0xf0..=0xf4).contains(&first) {
        4
    } else {
        1
    }
}

fn is_valid_utf8_continuation(first: u8, index: usize, byte: u8) -> bool {
    if !(0x80..=0xbf).contains(&byte) {
        return false;
    }
    if index == 1 {
        if (first == 0xe0 && byte < 0xa0)
            || (first == 0xed && byte > 0x9f)
            || (first == 0xf0 && byte < 0x90)
            || (first == 0xf4 && byte > 0x8f)
        {
            return false;
        }
    }
    true
}

fn read_display_width(bytes: &[u8], offset: usize) -> usize {
    if offset >= bytes.len() {
        return 0;
    }
    let first = bytes[offset];
    let length = utf8_seq_length(first);
    let limit = (offset + length).min(bytes.len());
    let mut index = offset + 1;
    while index < limit {
        if !is_valid_utf8_continuation(first, index - offset, bytes[index]) {
            break;
        }
        index += 1;
    }
    index - offset
}

fn split_read_fields(
    bytes: &[u8],
    escaped_byte_offsets: &[usize],
    separators: &[u8],
    maximum: Option<usize>,
    byte_count: bool,
) -> Vec<Vec<u8>> {
    if maximum == Some(0) || bytes.is_empty() {
        return Vec::new();
    }
    let escaped_start =
        |start: usize| -> bool { escaped_byte_offsets.binary_search(&start).is_ok() };
    let unit_width = |input: &[u8], start: usize| -> usize {
        if byte_count {
            return 1;
        }
        let len = read_display_width(input, start);
        if len == utf8_seq_length(input[start]) {
            len
        } else {
            1
        }
    };
    let unit_key = |input: &[u8], start: usize| -> u64 {
        let mut val = 1u64;
        let w = unit_width(input, start);
        for &b in &input[start..(start + w).min(input.len())] {
            val = val.wrapping_mul(257).wrapping_add(b as u64);
        }
        val
    };

    let mut keys = BTreeSet::new();
    let mut sep_pos = 0usize;
    while sep_pos < separators.len() {
        let w = unit_width(separators, sep_pos);
        keys.insert(unit_key(separators, sep_pos));
        for &b in &separators[sep_pos..(sep_pos + w).min(separators.len())] {
            keys.insert(257 + b as u64);
        }
        sep_pos += w;
    }

    let is_separator =
        |start: usize| -> bool { !escaped_start(start) && keys.contains(&unit_key(bytes, start)) };
    let is_whitespace = |start: usize| -> bool {
        matches!(bytes[start], b' ' | b'\t' | b'\n') && is_separator(start)
    };

    let mut end = 0usize;
    let mut scan = 0usize;
    while scan < bytes.len() {
        let w = unit_width(bytes, scan);
        if !is_whitespace(scan) {
            end = scan + w;
        }
        scan += w;
    }

    let mut position = 0usize;
    let mut fields: Vec<Vec<u8>> = Vec::new();
    let max_fields = maximum.unwrap_or(usize::MAX);

    while position < end && is_whitespace(position) {
        position += unit_width(bytes, position);
    }
    while position < end && fields.len() < max_fields {
        let start = position;
        while position < end && !is_separator(position) {
            position += unit_width(bytes, position);
        }
        let mut field_end = position;
        while position < end && is_whitespace(position) {
            position += unit_width(bytes, position);
        }
        if position < end && is_separator(position) {
            position += unit_width(bytes, position);
        }
        while position < end && is_whitespace(position) {
            position += unit_width(bytes, position);
        }
        if let Some(max) = maximum
            && fields.len() + 1 == max
            && position < end
        {
            field_end = end;
        }
        fields.push(bytes[start..field_end].to_vec());
    }
    fields
}

#[cfg(test)]
fn expand_braces(word: &str) -> Vec<String> {
    expand_braces_with_limits(word, usize::MAX, usize::MAX)
        .map(|(v, _)| v)
        .unwrap_or_else(|_| vec![word.to_string()])
}

// Direct printing needs one text value per word. Expansions that run commands,
// perform arithmetic, split fields, or expand pathnames require normal setup.
fn direct_print_word(word: &str, value: &str, noglob: bool) -> bool {
    if word.starts_with('~') || value.contains('\0') || stream_byte_len(value) != value.len() {
        return false;
    }
    let mut quote = None;
    let mut chars = word.chars().peekable();
    while let Some(ch) = chars.next() {
        if quote == Some('\'') {
            if ch == '\'' {
                quote = None;
            }
            continue;
        }
        match ch {
            '\\' => {
                chars.next();
            }
            '"' => quote = if quote.is_some() { None } else { Some('"') },
            '\'' if quote.is_none() => quote = Some('\''),
            '`' => return false,
            '$' => {
                if chars.peek() == Some(&'(') {
                    return false;
                }
                if quote.is_none() && chars.peek() == Some(&'\'') {
                    continue;
                }
                if quote.is_none()
                    && (value.is_empty() || value.contains([' ', '\t', '\n', '*', '?', '[']))
                {
                    return false;
                }
                let braced = chars.peek() == Some(&'{');
                if braced {
                    chars.next();
                }
                let mut name = String::new();
                while let Some(&c) = chars.peek()
                    && (c == '_' || c.is_ascii_alphanumeric())
                {
                    name.push(c);
                    chars.next();
                }
                if matches!(
                    name.as_str(),
                    "BASH_SUBSHELL"
                        | "BASHPID"
                        | "RANDOM"
                        | "SECONDS"
                        | "PIPESTATUS"
                        | "LINENO"
                        | "_"
                        | "FUNCNAME"
                        | "DIRSTACK"
                ) {
                    return false;
                }
                if braced
                    && chars
                        .by_ref()
                        .take_while(|&c| c != '}')
                        .any(|c| matches!(c, '=' | '?' | '$' | '`' | '[' | '!'))
                {
                    return false;
                }
            }
            '*' | '?' | '[' if quote.is_none() && !noglob => return false,
            '{' if quote.is_none() && (word.contains(',') || word.contains("..")) => return false,
            '<' | '>' if quote.is_none() => return false,
            _ => {}
        }
    }
    true
}

fn is_valid_shell_ident(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub(crate) fn format_function_display(name: &str, body: &CommandNode) -> String {
    format!("{name} () \n{}\n", format_command_node(body, ""))
}

fn format_script_node(script: &Script, indent: &str, terminate: bool) -> String {
    let mut parts = Vec::with_capacity(script.lists.len());
    for (list_idx, list) in script.lists.iter().enumerate() {
        let mut line = format_pipeline_node(&list.first, indent);
        for (op, pipe) in &list.rest {
            let op_s = match op {
                ListOp::And => "&&",
                ListOp::Or => "||",
            };
            line.push_str(&format!(" {op_s} {}", format_pipeline_node(pipe, indent)));
        }
        if list.background {
            line.push_str(" &");
        } else if terminate || list_idx + 1 < script.lists.len() {
            line.push(';');
        }
        parts.push(line);
    }
    parts.join(&format!("\n{indent}"))
}

fn format_pipeline_node(pipe: &Pipeline, indent: &str) -> String {
    let prefix = if pipe.negated { "! " } else { "" };
    let mut text = prefix.to_owned();
    for (i, cmd) in pipe.commands.iter().enumerate() {
        text.push_str(&format_command_node(cmd, indent));
        if i + 1 < pipe.commands.len() {
            let both = command_redirects(cmd).iter().any(|r| {
                matches!(
                    r.kind,
                    RedirectKind::DupOut {
                        origin: DupOrigin::Pipeline,
                        ..
                    }
                )
            });
            text.push_str(if both { " |& " } else { " | " });
        }
    }
    text
}

fn command_redirects(cmd: &CommandNode) -> &[Redirect] {
    match cmd {
        CommandNode::Simple(s) => &s.redirects,
        CommandNode::FuncDef { .. } => &[],
        CommandNode::Subshell { redirects, .. }
        | CommandNode::Group { redirects, .. }
        | CommandNode::If { redirects, .. }
        | CommandNode::ForIn { redirects, .. }
        | CommandNode::ForArith { redirects, .. }
        | CommandNode::While { redirects, .. }
        | CommandNode::ArithCommand { redirects, .. }
        | CommandNode::Select { redirects, .. }
        | CommandNode::Case { redirects, .. } => redirects,
    }
}

fn format_command_node(cmd: &CommandNode, indent: &str) -> String {
    use std::fmt::Write;
    let nested = format!("{indent}    ");
    let mut text = match cmd {
        CommandNode::Simple(s) => {
            let mut tokens = Vec::new();
            for (k, v, app) in &s.assignments {
                tokens.push(format!("{k}{}{v}", if *app { "+=" } else { "=" }));
            }
            tokens.extend(s.words.iter().cloned());
            tokens.join(" ")
        }
        CommandNode::Subshell { body, .. } => {
            format!("( {} )", format_script_node(body, indent, false))
        }
        CommandNode::Group { body, .. } => {
            format!(
                "{{ \n{nested}{}\n{indent}}}",
                format_script_node(body, &nested, false)
            )
        }
        CommandNode::ArithCommand { expr, .. } => format!("(( {expr} ))"),
        CommandNode::FuncDef { name, body } => {
            format!("{name} () \n{indent}{}", format_command_node(body, indent))
        }
        CommandNode::If {
            branches,
            else_branch,
            ..
        } => {
            let mut out = String::new();
            for (idx, (cond, body)) in branches.iter().enumerate() {
                if idx > 0 {
                    out.push_str(&format!("\n{indent}elif "));
                } else {
                    out.push_str("if ");
                }
                out.push_str(&format!(
                    "{} then\n{nested}{}",
                    format_script_node(cond, indent, true),
                    format_script_node(body, &nested, true)
                ));
            }
            if let Some(eb) = else_branch {
                out.push_str(&format!(
                    "\n{indent}else\n{nested}{}",
                    format_script_node(eb, &nested, true)
                ));
            }
            out.push_str(&format!("\n{indent}fi"));
            out
        }
        CommandNode::While {
            until, cond, body, ..
        } => {
            let kw = if *until { "until" } else { "while" };
            format!(
                "{kw} {} do\n{nested}{}\n{indent}done",
                format_script_node(cond, indent, true),
                format_script_node(body, &nested, true)
            )
        }
        CommandNode::ForIn {
            var, items, body, ..
        } => {
            let in_part = if items.is_empty() {
                String::new()
            } else {
                format!(" in {}", items.join(" "))
            };
            format!(
                "for {var}{in_part};\ndo\n{nested}{}\n{indent}done",
                format_script_node(body, &nested, true)
            )
        }
        CommandNode::Select {
            var, items, body, ..
        } => {
            let in_part = if items.is_empty() {
                String::new()
            } else {
                format!(" in {}", items.join(" "))
            };
            format!(
                "select {var}{in_part};\ndo\n{nested}{}\n{indent}done",
                format_script_node(body, &nested, true)
            )
        }
        CommandNode::ForArith {
            init,
            cond,
            step,
            body,
            ..
        } => format!(
            "for (( {init}; {cond}; {step} ));\ndo\n{nested}{}\n{indent}done",
            format_script_node(body, &nested, true)
        ),
        CommandNode::Case { word, arms, .. } => {
            let arm_strs: Vec<String> = arms
                .iter()
                .map(|(pats, body, _)| {
                    format!(
                        "{nested}{})\n{nested}    {}\n{nested};;",
                        pats.join(" | "),
                        format_script_node(body, &format!("{nested}    "), false)
                    )
                })
                .collect();
            format!("case {word} in\n{}\n{indent}esac", arm_strs.join("\n"))
        }
    };
    for r in command_redirects(cmd) {
        let (fd, operator, target) = match &r.kind {
            RedirectKind::Out(fd) => (*fd, ">", &r.target),
            RedirectKind::Append(fd) => (*fd, ">>", &r.target),
            RedirectKind::Clobber(fd) => (*fd, ">|", &r.target),
            RedirectKind::In(fd) => (*fd, "<", &r.target),
            RedirectKind::ReadWrite(fd) => (*fd, "<>", &r.target),
            RedirectKind::HereString(fd) => (*fd, "<<<", &r.target),
            RedirectKind::HereDoc {
                fd,
                spelling,
                strip_tabs,
                ..
            } => (*fd, if *strip_tabs { "<<-" } else { "<<" }, spelling),
            RedirectKind::DupOut {
                origin: DupOrigin::Pipeline,
                ..
            } => continue,
            RedirectKind::DupOut { fd, .. } => (*fd, ">&", &r.target),
            RedirectKind::DupIn { fd, .. } => (*fd, "<&", &r.target),
            RedirectKind::BothOut => (1, "&>", &r.target),
            RedirectKind::BothAppend => (1, "&>>", &r.target),
        };
        text.push(' ');
        if let Some(name) = &r.variable {
            write!(text, "{{{name}}}").unwrap();
        } else if fd != u32::from(!operator.starts_with('<')) {
            write!(text, "{fd}").unwrap();
        }
        write!(text, "{operator} {target}").unwrap();
        if matches!(
            r.kind,
            RedirectKind::DupIn { raw_move: true, .. }
                | RedirectKind::DupOut { raw_move: true, .. }
        ) {
            text.push('-');
        }
        if let RedirectKind::HereDoc { delimiter, .. } = &r.kind {
            write!(text, "\n{}{delimiter}\n", r.target).unwrap();
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use crate::vfs::fuse::FuseAttributes;
    use crate::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path, stat_fuse_path};
    use super::*;

    #[test]
    fn notified_job_retirement_preserves_prefix_boundaries_and_saved_state() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        for pid in ["", "42", "λ"] {
            for notified in [None, Some(""), Some("0"), Some("1")] {
                for saved in [None, Some(""), Some("0"), Some("1")] {
                    for active in [false, true] {
                        let mut cwd = "/".to_owned();
                        let mut env = BTreeMap::from([
                            ("\0job_notified_".into(), "before".into()),
                            ("\0job_notified_`".into(), "after".into()),
                            ("job_notified__42".into(), "ordinary".into()),
                            (format!("\0job_status__{pid}"), "17".into()),
                        ]);
                        for other_pid in ["100", "999"] {
                            env.insert(format!("\0job_notified__{other_pid}"), "1".into());
                            env.insert(format!("\0job_active__{other_pid}"), "1".into());
                        }
                        if let Some(value) = notified {
                            env.insert(format!("\0job_notified__{pid}"), value.into());
                        }
                        if let Some(value) = saved {
                            env.insert(format!("\0job_saved__{pid}"), value.into());
                        }
                        if active {
                            env.insert(format!("\0job_active__{pid}"), "1".into());
                        }
                        let mut state = EvalState::new(
                            &mut cwd, &mut env, &view, &budget, &custom, false,
                        );
                        let mut expected = state.env.clone();
                        for other_pid in ["100", "999"] {
                            expected.insert(format!("\0job_saved__{other_pid}"), "1".into());
                            expected.remove(&format!("\0job_active__{other_pid}"));
                        }
                        if notified.is_some() && saved.is_none() {
                            expected.insert(format!("\0job_saved__{pid}"), "1".into());
                            expected.remove(&format!("\0job_active__{pid}"));
                        }
                        state.retire_notified_jobs();
                        assert_eq!(*state.env, expected);
                        state.retire_notified_jobs();
                        assert_eq!(*state.env, expected);
                    }
                }
            }
        }
    }

    #[test]
    fn unit_brace_expansion_and_sequences() {
        assert_eq!(
            expand_braces("pre-{a,b,c}-post"),
            vec!["pre-a-post", "pre-b-post", "pre-c-post"]
        );
        assert_eq!(expand_braces("n{01..03}"), vec!["n01", "n02", "n03"]);
        assert_eq!(expand_braces("{d..a..2}"), vec!["d", "b"]);
    }

    #[test]
    fn unit_nested_brace_expansion_and_zero_padded_descending_ranges() {
        assert_eq!(expand_braces("v{003..001}"), vec!["v003", "v002", "v001"]);
        assert_eq!(expand_braces("{x,y}{1..2}"), vec!["x1", "x2", "y1", "y2"]);
        assert_eq!(
            expand_braces("literal_without_range"),
            vec!["literal_without_range"]
        );
    }

    #[test]
    fn output_redirects_do_not_buffer_inherited_input() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let mut cwd = "/".to_owned();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let redirect = Redirect {
            variable: None,
            kind: RedirectKind::Out(1),
            target: "/log".into(),
        };
        let (_, _, local_input, redirected, _, error) = state
            .setup_redirects(&[redirect], "still on descriptor zero")
            .unwrap();
        assert!(error.is_none() && !redirected && local_input.is_empty());
    }

    #[test]
    fn input_redirects_check_search_permissions_before_opening_the_operand() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/locked/f", b"hidden").unwrap();
        seed_file(&fs, "/public", b"visible").unwrap();
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/locked", &FuseAttributes { mode: Some(0o600), ..Default::default() }, &Default::default())).unwrap();
        for (script, operand, reason) in [
            ("cat </locked/f", "/locked/f", "Permission denied"),
            (
                "cat 3</locked/../public <&3",
                "/locked/../public",
                "Permission denied",
            ),
            ("cat </public/", "/public/", "Not a directory"),
            ("cat <''", "", "No such file or directory"),
        ] {
            let r = shell.exec(script).unwrap();
            assert_eq!((r.exit_code, r.stdout.as_str()), (1, ""), "{script}");
            assert_eq!(r.stderr, format!("shell: line 1: {operand}: {reason}\n"));
        }
    }

    #[test]
    fn denied_output_redirects_preserve_files_and_do_not_create_entries() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/private/f", b"hidden").unwrap();
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/private", &FuseAttributes { mode: Some(0o600), ..Default::default() }, &Default::default())).unwrap();
        seed_file(&fs, "/public/f", b"original").unwrap();
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/public/f", &FuseAttributes { mode: Some(0o400), ..Default::default() }, &Default::default())).unwrap();
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/public", &FuseAttributes { mode: Some(0o555), ..Default::default() }, &Default::default())).unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::symlink_fuse_path(&fs.fuse(), b"/public/f", b"/alias", &Default::default())).unwrap();
        for op in [">", "2>>", ">|", "&>", "&>>", "<>", ">&"] {
            for path in ["/private/f", "/private/../alias", "/alias", "/public/new"] {
                let r = shell.exec(&format!("echo changed {op}{path}")).unwrap();
                assert_eq!((r.exit_code, r.stdout.as_str()), (1, ""), "{op}{path}");
                assert_eq!(
                    r.stderr,
                    format!("shell: line 1: {path}: Permission denied\n")
                );
            }
        }
        assert_eq!(contents(&fs, "/public/f").unwrap(), b"original");
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/private", &FuseAttributes { mode: Some(0o700), ..Default::default() }, &Default::default())).unwrap();
        assert_eq!(contents(&fs, "/private/f").unwrap(), b"hidden");
        assert!(!stat_fuse_path(&fs.fuse(), b"/public/new", &Default::default()).is_ok());
    }

    #[test]
    fn redirect_errors_report_shell_line_and_filesystem_reason() {
        use crate::vfs::{MemoryVfs, mount::{FuseMount, MountFuse}};
        let root = std::sync::Arc::new(MemoryVfs::new());
        run_fuse_future(crate::vfs::fuse_runtime::symlink_fuse_path(&root.fuse(), b"/mnt", b"/dir-link", &Default::default())).unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::symlink_fuse_path(&root.fuse(), b"/mnt/f", b"/file-link", &Default::default())).unwrap();
        let view: Arc<dyn FuseFileSystem> = Arc::new(MountFuse::new(vec![
            FuseMount { path: "/".into(), core: Arc::new(root.fuse()), read_only: false },
            FuseMount { path: "/mnt".into(), core: Arc::new(MemoryVfs::new().fuse()), read_only: false },
        ]).unwrap());
        for target in ["/file-link", "/dir-link/f"] {
            for redirect in [">", ">>", "<", "<>", "2>", "&>", ">|"] {
                let mut cwd = "/".to_string();
                let mut env = BTreeMap::new();
                let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
                let custom = BTreeMap::new();
                let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
                let res = state
                    .eval_script_str(&format!("true\nprintf x {redirect} {target}"), "")
                    .unwrap();
                assert_eq!(res.exit_code, 1, "{redirect} {target}");
                assert_eq!(
                    res.stderr,
                    format!("shell: line 2: {target}: Permission denied\n")
                );
            }
        }
    }

    #[test]
    fn root_input_pulls_chunks_on_demand_and_shares_unread_bytes_and_eof() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        seed_file(&fs, "/named", b"z").unwrap();
        let commands = BTreeMap::new();
        for (script, expected, pulls) in [
            ("echo ok; cat </named", "ok\nz", 0),
            ("head -c1", "a", 1),
            ("cat & wait; head -c1", "a", 1),
            ("absent-cmd 2>/dev/null; echo $?", "127\n", 0),
            (
                "ssh -GT -F none -o Port=24 example.invalid >/dev/null; head -c1",
                "a",
                1,
            ),
            ("which cat >/dev/null; head -c1", "a", 1),
            ("grep z /named; head -c1", "z\na", 1),
            ("grep --help >/dev/null; rg --version >/dev/null", "", 0),
            ("rg --files >/dev/null; rg z /named; head -c1", "z\na", 1),
            ("grep -m0 ab -; head -c1", "a", 1),
            ("grep -q z /named -; head -c1", "a", 1),
            ("grep ab - -; cat", "(standard input):ab\n", 3),
            ("rg ab - -; cat", "<stdin>:ab\n", 3),
            ("(head -c1); head -c1", "ab", 1),
            ("env head -c1; cat", "ab\ncd", 3),
            ("head -c1 | cat; cat", "ab\ncd", 3),
            ("xargs -a /named -n1 sh -c 'head -c1'; cat", "ab\ncd", 3),
            (
                "{ read v <&3; echo \"$v\"; head -c1; cat <&3; cat; } 3<&0",
                "ab\ncd",
                3,
            ),
            ("echo pipe | cat; head -c1", "pipe\na", 1),
            ("cat; cat", "ab\ncd", 3),
        ] {
            let mut cwd = "/".to_string();
            let mut env = BTreeMap::new();
            let budget = ExecutionBudget::default();
            let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &commands, false);
            let reads = Rc::new(Cell::new(0));
            let count = reads.clone();
            let mut chunks = [b"ab\nc".to_vec(), b"d".to_vec()].into_iter();
            let source = std::iter::from_fn(move || {
                count.set(count.get() + 1);
                chunks.next().map(Ok)
            });
            let r = state.eval_script_with_stream(script, source).unwrap();
            assert_eq!(
                (
                    r.exit_code,
                    r.stdout.as_str(),
                    r.stderr.as_str(),
                    reads.get()
                ),
                (0, expected, "", pulls),
                "{script}"
            );
        }
    }

    #[test]
    fn stream_calls_restore_a_redirected_fd_zero_after_close_or_syntax_error() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        seed_file(&fs, "/named", b"xyz").unwrap();
        let commands = BTreeMap::new();
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::default();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &commands, false);
        assert_eq!(
            state
                .eval_script_str("exec 3</named; exec 0<&3; head -c1", "")
                .unwrap()
                .stdout,
            "x"
        );
        let result = state
            .eval_script_with_stream("head -c1; exec 0<&-", std::iter::once(Ok(vec![b'a'])))
            .unwrap();
        assert_eq!(result.stdout, "a");
        assert!(
            state
                .eval_script_with_stream("if", std::iter::empty())
                .is_err()
        );
        assert_eq!(
            state
                .eval_script_str("head -c1; cat <&3", "")
                .unwrap()
                .stdout,
            "yz"
        );
    }

    #[test]
    fn search_distinguishes_empty_stdin_from_directory_search_and_keeps_complete_records_on_error()
    {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/named", b"hit\n").unwrap();
        assert_eq!(shell.exec("rg hit").unwrap().stdout, "named:hit\n");
        let empty = shell
            .exec_with_stream("rg hit", std::iter::empty())
            .unwrap();
        assert_eq!((empty.exit_code, empty.stdout.as_str()), (1, ""));
        for cmd in ["grep", "rg"] {
            for (script, expected) in [
                (format!("{cmd} hit -"), "hit\n"),
                (format!("{cmd} -f - /named"), ""),
            ] {
                let chunks = [Ok(b"hit\nhit".to_vec()), Err("read failed".into())];
                let result = shell.exec_with_stream(&script, chunks.into_iter()).unwrap();
                assert_eq!(
                    (result.exit_code, result.stdout.as_str()),
                    (2, expected),
                    "{script}"
                );
                assert_eq!(result.stderr, format!("{cmd}: read failed\n"));
            }
        }
    }

    #[test]
    fn ffprobe_retires_failed_input_and_preserves_read_error() {
        struct Input(std::rc::Rc<std::cell::Cell<usize>>);
        impl Iterator for Input {
            type Item = Result<Vec<u8>, String>;
            fn next(&mut self) -> Option<Self::Item> {
                Some(Err("probe source failed".into()))
            }
        }
        impl Drop for Input {
            fn drop(&mut self) {
                self.0.set(self.0.get() + 1);
            }
        }
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let closed = std::rc::Rc::new(std::cell::Cell::new(0));
        let result = shell
            .exec_with_stream("ffprobe -v error -show_format -", Input(closed.clone()))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "ffprobe: probe source failed\n");
        assert_eq!(closed.get(), 1);
        assert_eq!(shell.exec("printf recovered").unwrap().stdout, "recovered");
    }

    #[test]
    fn empty_chunks_do_not_end_stdin_and_a_producer_error_retires_it() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let commands = BTreeMap::new();
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::default();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &commands, false);
        let chunks = [
            Ok(vec![]),
            Ok(vec![0xff, 0]),
            Err("input failed".into()),
            Ok(vec![1]),
        ];
        let r = state
            .eval_script_with_stream("cat; cat", chunks.into_iter())
            .unwrap();
        assert_eq!(stream_string_to_bytes(&r.stdout), [0xff, 0]);
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, "cat: input failed\n"));
    }

    #[test]
    fn bounded_cursor_reads_charge_whole_producer_chunks_including_prior_pulls() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let commands = BTreeMap::new();
        for (script, limited) in [
            ("cat", false),
            ("head -c0", false),
            ("head -c1", true),
            ("tail -c1", false),
            ("read -n1 v", true),
            ("cat; head -c1", true),
            ("head -c-1", false),
            ("mapfile -t A", false),
            ("mapfile -t A; head -c1", true),
        ] {
            let mut cwd = "/".to_string();
            let mut env = BTreeMap::new();
            let budget = ExecutionBudget::new(
                crate::budget::ShellLimits {
                    max_input_bytes: 2,
                    ..Default::default()
                },
                None,
            );
            let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &commands, false);
            let result =
                state.eval_script_with_stream(script, std::iter::once(Ok(b"abcd".to_vec())));
            if limited {
                assert!(
                    matches!(result, Err(EvalError::Budget(ref e)) if e.contains("maxInputBytes")),
                    "{script}: {result:?}"
                );
            } else {
                assert_eq!(result.unwrap().exit_code, 0, "{script}");
                assert!(budget.check_exceeded().is_ok());
            }
        }
    }

    #[test]
    fn independent_evaluators_start_with_their_own_virtual_time() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let commands = BTreeMap::new();
        for (script, expected) in [("sleep 2; echo $SECONDS", "2\n"), ("echo $SECONDS", "0\n")] {
            let mut cwd = "/".to_string();
            let mut env = BTreeMap::new();
            let budget = ExecutionBudget::default();
            let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &commands, false);
            let result = state.eval_script_str(script, "").unwrap();
            assert_eq!(result.stdout, expected);
        }
    }

    #[test]
    fn unit_subshell_outer_redirection_does_not_double_route() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let res = state
            .eval_script_str(
            "swapped=$( (echo out_msg; echo err_msg >&2) 2>&1 >/dev/null ); echo \"swapped=$swapped\"",
            "",
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "swapped=err_msg\n");
    }

    #[test]
    fn unit_eval_return_trap_and_process_substitution() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let res = state
            .eval_script_str(
                "f() { trap 'echo RET' RETURN; echo IN; }; f; cat <(printf 'procsub\\n')",
                "",
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(res.stdout, "IN\nRET\nprocsub\n");
    }

    #[test]
    fn unit_readwrite_redirect_local_array_shadowing_and_unset_subscripts() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/tmp").unwrap();
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let res = state
            .eval_script_str(
                "exec 3<> /tmp/rw.txt; printf 'hello\\nworld\\n' >&3; exec 3<&-; exec 3< /tmp/rw.txt; read -r l1 <&3; read -r l2 <&3; exec 3<&-; echo \"rw=$l1|$l2\"; \
                 arr=(outer1 outer2); f() { local arr=(inner1 inner2 inner3); echo \"in:${arr[*]}\"; }; f; echo \"out:${arr[*]}\"; \
                 u=(a b c d); unset 'u[-2]'; echo \"u:${!u[*]}:${u[*]}\"",
                "",
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(
            res.stdout,
            "rw=hello|world\nin:inner1 inner2 inner3\nout:outer1 outer2\nu:0 1 3:a b d\n"
        );
    }

    #[test]
    fn unit_builtin_command_v_shopt_and_readonly_abort_semantics() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let b_err = state.eval_script_str("builtin cat", "").unwrap();
        assert_eq!(b_err.exit_code, 1);
        assert_eq!(b_err.stderr, "builtin: cat: not a shell builtin\n");

        let cv = state
            .eval_script_str("command -v echo nonexistent_xyz", "")
            .unwrap();
        assert_eq!(cv.exit_code, 0);
        assert_eq!(cv.stdout, "echo\n");

        let shopt_err = state.eval_script_str("shopt bogus_opt", "").unwrap();
        assert_eq!(shopt_err.exit_code, 1);
        assert!(
            shopt_err
                .stderr
                .contains("shopt: bogus_opt: unsupported shell option name")
        );

        let ro_abort = state
            .eval_script_str("readonly R=1; R=2; echo unreachable", "")
            .unwrap();
        assert_eq!(ro_abort.exit_code, 1);
        assert_eq!(ro_abort.stdout, "");
        assert!(ro_abort.stderr.contains("R: readonly variable"));
    }

    #[test]
    fn unit_declare_f_set_o_control_flow_and_readonly_builtins() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let decl_f = state
            .eval_script_str("b_fn() { :; }; a_fn() { :; }; declare -F", "")
            .unwrap();
        assert_eq!(decl_f.exit_code, 0);
        assert_eq!(decl_f.stdout, "a_fn\nb_fn\n");

        let set_o = state.eval_script_str("set -o", "").unwrap();
        assert_eq!(set_o.exit_code, 0);
        assert!(set_o.stdout.contains("braceexpand\ton\n"));
        assert!(set_o.stdout.contains("errexit\toff\n"));

        let ret_outside = state
            .eval_script_str("return 1; echo after:$?", "")
            .unwrap();
        assert_eq!(ret_outside.exit_code, 0);
        assert_eq!(ret_outside.stdout, "after:2\n");
        assert_eq!(
            ret_outside.stderr,
            "return: can only `return' from a function or sourced script\n"
        );

        let read_ro = state
            .eval_script_str("readonly RO_R=1; echo hi | { read RO_R; echo rc:$?; }", "")
            .unwrap();
        assert_eq!(read_ro.stdout, "rc:1\n");
        assert!(read_ro.stderr.contains("RO_R: readonly variable"));

        let type_out = state
            .eval_script_str(
                "fn_d() { echo d; }; type -t if fn_d echo cat; type fn_d",
                "",
            )
            .unwrap();
        assert_eq!(type_out.exit_code, 0);
        assert_eq!(
            type_out.stdout,
            "keyword\nfunction\nbuiltin\nfile\nfn_d is a function\nfn_d () \n{ \n    echo d\n}\n"
        );
    }

    #[test]
    fn missing_declarations_report_the_shell_source_line() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let result = shell.exec("unset OPTIND;\ndeclare -p OPTIND; OPTIND=4+5; declare -p OPTIND").unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "declare -- OPTIND=\"4+5\"\n");
        assert_eq!(result.stderr, "shell: line 2: declare: OPTIND: not found\n");
    }

    #[test]
    fn repeated_local_dash_preserves_the_first_saved_option_state() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let result = shell.exec("set +uf; inner() { local -; set +u -f; }; outer() { local -; set -u; local -; inner; [[ -o nounset ]] && echo outer; [[ -o noglob ]] || echo glob; }; outer; [[ -o nounset ]] && echo restored; [[ -o noglob ]] || echo glob").unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "outer\nglob\nglob\n");
        assert_eq!(result.stderr, "");
    }

    #[test]
    fn inherited_globignore_activates_only_after_assignment() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let result = shell.exec("mkdir /work; cd /work; touch plain skip .hidden; GLOBIGNORE=skip bash -c 'shopt -p dotglob; echo *; GLOBIGNORE=$GLOBIGNORE; shopt -p dotglob; echo *; unset GLOBIGNORE; echo *'").unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "shopt -u dotglob\nplain skip\nshopt -s dotglob\n.hidden plain\nplain skip\n");
        assert_eq!(result.stderr, "");
    }

    #[test]
    fn declared_functions_display_redirections_and_here_document_delimiters() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (definition, expected) in [
            ("f() { cat <input >>log 2>&1; }", "cat < input >> log 2>& 1"),
            (
                "f() { { echo nested; } >dest; }",
                "{ \n        echo nested\n    } > dest",
            ),
            ("f() { echo hi |& cat; }", "echo hi |& cat"),
            ("f() { printf hi | cat >out; }", "printf hi | cat > out"),
            (
                "f() { cat <<'E';\nliteral $arg\nE\n}",
                "cat << 'E'\nliteral $arg\nE\n",
            ),
            (
                "f() { while false; do :; done 2>err; }",
                "while false; do\n        :;\n    done 2> err",
            ),
        ] {
            let res = shell.exec(&format!("{definition}; declare -f f")).unwrap();
            assert_eq!(
                res.stdout,
                format!("f () \n{{ \n    {expected}\n}}\n"),
                "{definition}"
            );
        }
    }

    #[test]
    fn unit_type_command_unset_declare_local_functions_and_print_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let local_err = state.eval_script_str("local x=1", "").unwrap();
        assert_eq!(local_err.exit_code, 1);
        assert_eq!(local_err.stderr, "local: not in a function\n");

        let unset_err = state.eval_script_str("unset -v -f x", "").unwrap();
        assert_eq!(unset_err.exit_code, 1);
        assert_eq!(
            unset_err.stderr,
            "unset: cannot simultaneously unset a function and a variable\n"
        );

        let print_out = state
            .eval_script_str(
                "print -n hello ' ' world; print !; setopt a; unsetopt b",
                "",
            )
            .unwrap();
        assert_eq!(print_out.exit_code, 0);
        assert_eq!(print_out.stdout, "hello   world!\n");
    }

    #[test]
    fn unit_eval_source_exec_trap_jobs_wait_disown_and_kill_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let eval_err = state.eval_script_str("eval -z", "").unwrap();
        assert_eq!(eval_err.exit_code, 2);
        assert_eq!(
            eval_err.stderr,
            "shell: line 1: eval: -z: invalid option\neval: usage: eval [arg ...]\n"
        );

        let src_err = state.eval_script_str("source", "").unwrap();
        assert_eq!(src_err.exit_code, 2);
        assert_eq!(
            src_err.stderr,
            "shell: line 1: source: filename argument required\nsource: usage: source [-p path] filename [arguments]\n"
        );

        let trap_l = state.eval_script_str("trap -l", "").unwrap();
        assert_eq!(trap_l.exit_code, 0);
        assert!(trap_l.stdout.contains("1) SIGHUP"));
        assert!(trap_l.stdout.contains("31) SIGSYS"));

        let trap_sort = state
            .eval_script_str("trap 'echo term' TERM; trap 'echo ex' EXIT; trap 'echo int' INT; trap -p; trap 0 2 15; trap -p", "")
            .unwrap();
        assert_eq!(trap_sort.exit_code, 0);
        assert_eq!(
            trap_sort.stdout,
            "trap -- 'echo ex' EXIT\ntrap -- 'echo int' SIGINT\ntrap -- 'echo term' SIGTERM\n"
        );

        let wait_err = state.eval_script_str("wait 999", "").unwrap();
        assert_eq!(wait_err.exit_code, 127);
        assert_eq!(
            wait_err.stderr,
            "shell: line 1: wait: pid 999 is not a child of this shell\n"
        );

        let disown_err = state.eval_script_str("disown", "").unwrap();
        assert_eq!(disown_err.exit_code, 1);
        assert_eq!(
            disown_err.stderr,
            "shell: line 1: disown: current: no such job\n"
        );

        let kill_err = state.eval_script_str("kill -s BOGUS 123", "").unwrap();
        assert_eq!(kill_err.exit_code, 1);
        assert_eq!(
            kill_err.stderr,
            "shell: line 1: kill: invalid signal specification\n"
        );

        let kill_l_err = state.eval_script_str("kill -l BOGUS", "").unwrap();
        assert_eq!(kill_l_err.exit_code, 1);
        assert_eq!(
            kill_l_err.stderr,
            "shell: line 1: kill: BOGUS: invalid signal specification\n"
        );
    }

    #[test]
    fn unit_eval_set_dump_and_getopts_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let set_out = state
            .eval_script_str(
                "SCALAR='a b'; SIMPLE=ok; ARR=(one 'two three'); myfn() { echo hi; }; set",
                "",
            )
            .unwrap();
        assert_eq!(set_out.exit_code, 0);
        assert!(
            set_out
                .stdout
                .contains("ARR=([0]=\"one\" [1]=\"two three\")\n")
        );
        assert!(set_out.stdout.contains("SCALAR=\"a b\"\n"));
        assert!(set_out.stdout.contains("SIMPLE=ok\n"));
        assert!(set_out.stdout.contains("myfn () \n{ \n    echo hi\n}\n"));

        let getopts_bad = state.eval_script_str("getopts -z ab opt", "").unwrap();
        assert_eq!(getopts_bad.exit_code, 2);
        assert_eq!(
            getopts_bad.stderr,
            "getopts: -z: invalid option\ngetopts: usage: getopts optstring name [arg ...]\n"
        );

        let getopts_end = state
            .eval_script_str(
                "OPTARG=stale; getopts -- 'a:b' opt -a val -- rest; r1=\"$opt:$OPTARG:$OPTIND\"; getopts 'a:b' opt -a val -- rest; r2=\"$?:$opt:${OPTARG:-unset}:$OPTIND\"; echo \"$r1|$r2\"",
                "",
            )
            .unwrap();
        assert_eq!(getopts_end.exit_code, 0);
        assert_eq!(getopts_end.stdout, "a:val:3|1:?:unset:4\n");
    }

    #[test]
    fn unit_eval_dynamic_variables_random_seconds_lineno_last_arg_dirstack() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        env.insert("PWD".to_string(), "/".to_string());
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let out = state
            .eval_script_str(
                "RANDOM=7\nr1=$RANDOM\nr2=$RANDOM\nRANDOM=7\nr3=$RANDOM\n: first second third-arg\nlast1=$_\nlast_after_assign=$_\nf() { echo \"in:$_\"; }\n: before-fn\nf fn-arg\nlast2=$_\necho \"$r1:$r2:$r3|$last1|$last_after_assign|$last2|$BASHPID|$0|${DIRSTACK[0]}|$LINENO\"",
                "",
            )
            .unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(
            out.stdout,
            "in:before-fn\n19344:26956:19344|third-arg||fn-arg|1|virtual-bash|/|13\n"
        );
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    fn conditional_orders_expanded_text_in_the_selected_locale() {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        for (locale, expression, code) in [
            ("de_DE.UTF-8@euro", "ä < z", 0),
            ("sv_SE.utf8", "ä > z", 0),
            ("da_DK.UTF-8", "A < a", 0),
            ("da-u-kf-lower.UTF-8", "A < a", 1),
            ("C", r"$'\x80' < �", 1),
            ("de_DE.UTF-8", r"$'\xff' > $'\x80'", 1),
            ("zz-ZZ.UTF-8", "a < b", 2),
            ("en_US.ISO8859-1", "a < b", 2),
        ] {
            let result = shell
                .exec(&format!("LC_ALL={locale}\n[[ {expression} ]]"))
                .unwrap();
            assert_eq!(result.exit_code, code, "{locale}: {expression}");
            assert_eq!(
                result.stderr,
                if code == 2 {
                    "shell: line 2: [[ collation locale: unsupported conditional profile\n"
                } else {
                    ""
                }
            );
        }
    }

    #[test]
    fn unit_eval_double_bracket_short_circuit_ere_and_var_present() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let out = state
            .eval_script_str(
                "x=0\n[[ 1 -eq 2 && $((x++)) -eq 0 ]]\ns1=\"$?:$x\"\n[[ 1 -eq 1 || $((x++)) -eq 0 ]]\ns2=\"$?:$x\"\n[[ 'a+b' =~ 'a+'([a-z]) ]]\ns3=\"$?:${BASH_REMATCH[0]}:${BASH_REMATCH[1]}\"\narr=([2]=val)\ni=2\ndeclare -n ref='arr[2]'\n[[ -v arr ]]; v_base=$?\n[[ -v arr[i++] ]]; v_sub=$?\n[[ -v ref ]]; v_ref=$?\n: keep-last\n[[ 1 -eq 1 ]]\nlast=$_\necho \"$s1|$s2|$s3|$v_base:$v_sub:$v_ref:$i|$last\"",
                "",
            )
            .unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(out.stdout, "1:0|0:0|0:a+b:b|1:0:0:3|keep-last\n");
    }

    #[test]
    fn unit_eval_traps_extdebug_errtrace_functrace_and_parse_time_aliases() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let out = state
            .eval_script_str(
                "shopt -s expand_aliases\nalias greet='printf \"hi;\"'\nf() {\n  greet\n}\nunalias greet\nf\nshopt -s extdebug\ng() { trap 'trap - DEBUG; (exit 2)' DEBUG; printf bad; }\ng\nprintf 'g:%s;' \"$?\"\nh() { trap 'trap - RETURN; return 8' RETURN; return 7; }\nh\nprintf 'h:%s' \"$?\"",
                "",
            )
            .unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(out.stdout, "hi;g:2;h:8");
    }

    #[test]
    fn unit_eval_select_menu_reply_continuation_and_eof() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        env.insert("COLUMNS".to_string(), "20".to_string());
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let menu_res = state
            .eval_script_str(
                "PS3='P>'; select x in a b c d e f; do printf '%s:%s' \"$x\" \"$REPLY\"; break; done",
                "\\2\\\n\n",
            )
            .unwrap();
        assert_eq!(menu_res.exit_code, 0);
        assert_eq!(menu_res.stdout, "b:2");
        assert_eq!(menu_res.stderr, "1) a  3) c  5) e\n2) b  4) d  6) f\nP>");

        let empty_res = state
            .eval_script_str("select x in; do echo bad; done", "1\n")
            .unwrap();
        assert_eq!(empty_res.exit_code, 0);
        assert_eq!(empty_res.stdout, "");
        assert_eq!(empty_res.stderr, "");

        let eof_res = state
            .eval_script_str(
                "x=old; select x in a; do :; done; printf '%s|%s|%s' \"$REPLY\" \"$x\" \"$?\"",
                "2",
            )
            .unwrap();
        assert_eq!(eof_res.exit_code, 0);
        assert_eq!(eof_res.stdout, "\n2|old|1");
    }

    #[test]
    fn unit_eval_tilde_and_cross_segment_ifs_splitting() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();
        env.insert("HOME".to_string(), "/home/a b:*".to_string());
        env.insert("OLDPWD".to_string(), "/var/log".to_string());
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let res = state
            .eval_script_str(
                "IFS=' :'; x='a '; y=' b '; z=': c'; printf '<%s>\\n' $x$y$z $x\"\"$z ~ ${u:-~/dir} ~+/sub ~-/sub; p=~/a:~/b; q=~/a\\:~/b; printf '<%s>\\n' \"$p\" \"$q\"",
                "",
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(
            res.stdout,
            "<a>\n<b>\n<c>\n<a>\n<>\n<c>\n</home/a b:*>\n</home/a b:*/dir>\n</work/sub>\n</var/log/sub>\n</home/a b:*/a:/home/a b:*/b>\n</home/a b:*/a:~/b>\n"
        );

        let alt_split = state
            .eval_script_str(
                "IFS=' '; unset u; printf '[%s]' ${u:-a b} ${u:-\"a b\"}",
                "",
            )
            .unwrap();
        assert_eq!(alt_split.exit_code, 0);
        assert_eq!(alt_split.stdout, "[a][b][a b]");
    }

    #[test]
    fn unit_eval_brace_expansion_ranges_declarations_arrays_and_redirects() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let res = state
            .eval_script_str(
                "value=tail; printf '<%s>\\n' {Y..c..3}$value {Y..c..3}\"post\" {-03..03..2}; export ex={a,b}; values=([2]={x,y} [5]=last); declare -A m; m=([{a,b}]={c,d}); ( : > {left,right} ) 2>/dev/null; printf 'ex=%s|arr=%s|mk=%s|mv=%s|rc=%s\\n' \"$ex\" \"${values[*]}\" \"${!m[*]}\" \"${m[*]}\" \"$?\"",
                "",
            )
            .unwrap();
        assert_eq!(res.exit_code, 0);
        assert_eq!(
            res.stdout,
            "<Ytail>\n<$value>\n<_tail>\n<btail>\n<Ypost>\n<\"post>\n<_post>\n<bpost>\n<-03>\n<-01>\n<001>\n<003>\nex=b|arr=[2]=x [2]=y last|mk={a,b}|mv={c,d}|rc=1\n"
        );

        let z_to_a = state.eval_script_str("printf '<%s>' {Z..a}", "").unwrap();
        assert_eq!(z_to_a.exit_code, 0);
        assert_eq!(z_to_a.stdout, "<Z><[><><]><^><_><`><a>");

        let pre_z_to_a_post = state
            .eval_script_str(
                "(printf '<%s>' pre{Z..a}post) 2>/dev/null; printf '%s' \"$?\"",
                "",
            )
            .unwrap();
        assert_eq!(pre_z_to_a_post.exit_code, 0);
        assert_eq!(pre_z_to_a_post.stdout, "1");
    }

    #[test]
    fn read_preserves_bash53_delimiters_and_unread_bytes() {
        for (input, expected) in [
            (b"\xc3\ntail".as_slice(), b"0\0\xc3\0\ntail".as_slice()),
            (b"\xc3Atail", b"0\0\xc3A\0tail"),
            (b"\xc3\0tail", b"0\0\xc3\0tail"),
            (b"\xe2\x82\ntail", b"0\0\xe2\x82\0\ntail"),
            (b"\xe2\x82", b"0\0\xe2\x82\0"),
        ] {
            let vfs = crate::vfs::MemoryVfs::new();
            let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
            let mut cwd = "/".to_string();
            let mut env = BTreeMap::from([("LC_ALL".into(), "en_US.UTF-8".into())]);
            let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
            let custom = BTreeMap::new();
            let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
            let result = state
                .eval_script_str(
                    r#"IFS= read -rn1 value; status=$?; printf '%s\0%s\0' "$status" "$value"; cat"#,
                    &crate::vfs::bytes_to_stream_string(input),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(crate::vfs::stream_string_to_bytes(&result.stdout), expected);
        }
    }

    #[test]
    fn unit_eval_read_mapfile_readarray_fd_aliasing_and_callbacks() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        // 1. read escaping, line continuation, IFS single vs double trailing delimiter, and array element 0 preservation
        let r1 = state
            .eval_script_str(
                r#"IFS=: read a b <<< 'x\:y:z:'; IFS=: read c d <<< 'x:y::'; A=(old keep); read A <<< 'new'; printf '<%s>|<%s>|<%s>|<%s>|<%s:%s>\n' "$a" "$b" "$c" "$d" "${A[0]}" "${A[1]}""#,
                "",
            )
            .unwrap();
        assert_eq!(r1.exit_code, 0);
        assert_eq!(r1.stdout, "<x:y>|<z>|<x>|<y::>|<new:keep>\n");

        // 2. read -u with fd aliasing (4<&3, 3<&-) and move (4<&3-)
        let r2 = state
            .eval_script_str(
                r#"{ read -r u1 <&3; read -r -u 4 u2; } 3<<<$'first\nsecond' 4<&3; { read -r -u 4 u3; } 3<<<$'moved' 4<&3-; { read -r -u 4 u4; } 3<<<$'kept' 4<&3 3<&-; printf '%s|%s|%s|%s\n' "$u1" "$u2" "$u3" "$u4""#,
                "",
            )
            .unwrap();
        assert_eq!(r2.exit_code, 0);
        assert_eq!(r2.stdout, "first|second|moved|kept\n");

        // 3. mapfile / readarray options, NUL truncation, NUL delimiter, origin -O 0 preserving elements, and callbacks
        let r3 = state
            .eval_script_str(
                r#"M=(keep0 keep1 keep2); mapfile -t -O 0 -n 1 M <<< $'rep0\nrep1'; cb() { printf 'cb:%s:%s\n' "$1" "$2"; }; readarray -t -C cb -c 2 R <<< $'one\ntwo\nthree'; printf 'M=%s,%s,%s|R=%s,%s,%s\n' "${M[0]}" "${M[1]}" "${M[2]}" "${R[0]}" "${R[1]}" "${R[2]}""#,
                "",
            )
            .unwrap();
        assert_eq!(r3.exit_code, 0);
        assert_eq!(r3.stdout, "cb:1:two\nM=rep0,keep1,keep2|R=one,two,three\n");

        // 4. mapfile callback immediate break termination before current element write
        let r4 = state
            .eval_script_str(
                r#"for x in 1 2; do mapfile -t -C 'printf direct; break; printf never' -c 1 D <<< $'a\nb'; printf wrong; done; printf '|D=%s,%s\n' "${D[0]}" "${D[1]}""#,
                "",
            )
            .unwrap();
        assert_eq!(r4.exit_code, 0);
        assert_eq!(r4.stdout, "direct|D=,\n");
    }

    #[test]
    fn pipestatus_preserves_bindings_and_neighbors_in_large_environments() {
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        let mut cwd = "/".to_owned();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let mut unrelated = BTreeMap::new();
        for i in 0..5_000 {
            unrelated.insert(format!("AUDIT_UNUSED_{i:05}"), "before".into());
            unrelated.insert(format!("Z_UNUSED_{i:05}"), "after".into());
        }
        for key in [
            "PIPESTATUR[0]",
            "PIPESTATUS0",
            "PIPESTATUS]",
            "PIPESTATUS_",
            "\0keys__PIPESTATUS_extra",
        ] {
            unrelated.insert(key.into(), "neighbor".into());
        }
        for attrs in ["", "r", "x", "rx", "a", "ar", "ax", "A"] {
            // A bare scalar/local binding is protected; any existing array
            // representation still receives the pipeline's statuses.
            for binding in ["absent", "scalar", "metadata", "elements"] {
                for local in [false, true] {
                    for codes in [&[][..], &[7][..], &[3, 0, 7][..]] {
                        *state.env = unrelated.clone();
                        state.env.insert("\0attr__PIPESTATUS".into(), attrs.into());
                        state
                            .env
                            .insert("\0unexported__PIPESTATUS".into(), "1".into());
                        if binding != "absent" {
                            state.env.insert("PIPESTATUS".into(), "keep".into());
                        }
                        if binding == "metadata" {
                            state
                                .env
                                .insert("\0keys__PIPESTATUS".into(), "2\x1f0\x1f99".into());
                        }
                        if binding == "elements" {
                            state.env.insert("PIPESTATUS[99]".into(), "stale".into());
                            state
                                .env
                                .insert("PIPESTATUS[malformed".into(), "stale".into());
                        }
                        state.local_scopes = if local {
                            vec![BTreeMap::from([("PIPESTATUS".into(), None)])]
                        } else {
                            Vec::new()
                        };
                        let mut expected = state.env.clone();
                        let indexed = attrs.contains('a') || matches!(binding, "metadata" | "elements");
                        let protected =
                            binding == "scalar" || attrs.contains('r') || attrs.contains('x') || local;
                        if indexed || !protected {
                            expected.remove("PIPESTATUS[99]");
                            expected.remove("PIPESTATUS[malformed");
                            for (i, code) in codes.iter().enumerate() {
                                expected.insert(format!("PIPESTATUS[{i}]"), code.to_string());
                            }
                            let keys = if attrs == "A" && binding == "metadata" && codes.len() == 3 {
                                "2\x1f0\x1f1"
                            } else {
                                match codes.len() {
                                    0 => "",
                                    1 => "0",
                                    _ => "0\x1f1\x1f2",
                                }
                            };
                            expected.insert("\0keys__PIPESTATUS".into(), keys.into());
                            if let Some(first) = codes.first() {
                                expected.insert("PIPESTATUS".into(), first.to_string());
                            } else {
                                expected.remove("PIPESTATUS");
                            }
                        }
                        state.set_pipestatus(codes);
                        assert_eq!(
                            *state.env, expected,
                            "attrs={attrs} binding={binding} local={local} codes={codes:?}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn unit_eval_getopts_pipestatus_path_hash_shebang_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        // 1. OPTIND integer arithmetic before unset, mid-cluster OPTIND advance, and local OPTIND scope restoration
        let g1 = state
            .eval_script_str(
                r#"OPTIND=1+1; r_int="$OPTIND"; OPTIND=1; getopts ab opt -ab -c; OPTIND=2; getopts abc opt -ab -c; r_mid="$opt:$OPTIND"; fn() { local OPTIND; getopts x opt -x; printf 'in=%s:%s|' "$opt" "$OPTIND"; }; fn; printf 'int=%s|mid=%s|out=%s\n' "$r_int" "$r_mid" "$OPTIND""#,
                "",
            )
            .unwrap();
        assert_eq!(g1.exit_code, 0);
        assert_eq!(g1.stdout, "in=x:2|int=2|mid=b:3|out=3\n");

        // 2. PIPESTATUS protection for scalar, local, and readonly
        let p1 = state
            .eval_script_str(
                r#"bash -c 'PIPESTATUS=keep; false | true; printf "scalar=%s|" "${PIPESTATUS[@]}"'; fn_p() { local PIPESTATUS; false | true; printf 'local=%s|' "${PIPESTATUS-unset}"; }; fn_p; bash -c 'readonly PIPESTATUS; false | true; printf "ro=%s\n" "${PIPESTATUS-unset}"'"#,
                "",
            )
            .unwrap();
        assert_eq!(p1.exit_code, 0);
        assert_eq!(p1.stdout, "scalar=keep|local=|ro=unset\n");

        // 3. PATH lookup, hash insertion order, VFS script permissions, and shebang execution
        let s1 = state
            .eval_script_str(
                r#"mkdir -p /tmp/bin
printf '#!/bin/sh -e\necho "sh:$0:$1"\nfalse\necho never\n' > /tmp/bin/fail_sh
chmod +x /tmp/bin/fail_sh
/tmp/bin/fail_sh arg1
printf 'rc=%d\n' "$?"
hash -r
hash -p /tmp/bin/fail_sh z_cmd
hash -p /bin/echo a_cmd
hash -l
"#,
                "",
            )
            .unwrap();
        assert_eq!(s1.exit_code, 0);
        assert_eq!(
            s1.stdout,
            "sh:/tmp/bin/fail_sh:arg1\nrc=1\nbuiltin hash -p '/tmp/bin/fail_sh' 'z_cmd'\nbuiltin hash -p '/bin/echo' 'a_cmd'\n"
        );
    }

    #[test]
    fn foreground_children_share_input_positions_but_can_replace_their_own_descriptor() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/letters", b"abcdef").unwrap();
        seed_file(&fs, "/other", b"XYZ").unwrap();
        for (child, read) in [
            ("(head -c1 <&3)", "a"),
            (r#"printf '%s' "$(head -c1 <&3)""#, "a"),
            ("head -c1 <&3 | cat", "a"),
            ("bash -c 'head -c1 <&3'", "a"),
            ("(head -c1 <&3; exec 3</other; head -c1 <&3)", "aX"),
            ("(exec 4<&3; head -c1 <&4; exec 3<&-)", "a"),
            (r#"(read -u3 -N1 x; printf '%s' "$x")"#, "a"),
        ] {
            let result = shell
                .exec(&format!("exec 3</letters; {child}; echo :; cat <&3"))
                .unwrap();
            assert_eq!(result.stdout, format!("{read}:\nbcdef"), "{child}");
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        }
    }

    #[test]
    fn nested_commands_share_inherited_file_positions_and_isolate_rebindings() {
        for (child, expected) in [
            ("env env head -c1 <&3", "aaYc:c"),
            ("timeout 1 sh -c 'head -c1 <&3'", "aaYc:c"),
            ("env sh -c 'printf X >&3; exec 3>&-'", "XYc:c"),
            ("printf z | xargs -I{} sh -c 'cat; head -c1 <&3'", "aaYc:c"),
            ("printf pipe | env head -c1", "pYbc:bc"),
            ("env sh -c 'head -c1 <&4' 4<&3", "aaYc:c"),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abc").unwrap();
            let r = shell
                .exec(&format!(
                    "exec 3<>/f; {child}; printf Y >&3; cat /f; printf :; cat <&3"
                ))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{child}"
            );
        }
    }

    #[test]
    fn alternating_between_stdin_and_its_file_alias_reads_each_byte_once() {
        for reader in [
            "{ head -c1; head -c1 <&3; head -c1; }",
            "env sh -c 'head -c1; head -c1 <&3; head -c1'",
            "(head -c1 <&3; head -c1; head -c1 <&3)",
            r#"{ read -N1 -u3 x; printf %s "$x"; head -c1; head -c1 <&3; }"#,
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abcdef").unwrap();
            let r = shell
                .exec(&format!("exec 3</f; {reader} <&3; cat <&3"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, "abcdef", ""),
                "{reader}"
            );
        }
    }

    #[test]
    fn shell_line_readers_keep_completed_work_and_locate_source_errors_at_the_call() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/script", b"echo A\necho B\necho C\n")
            .unwrap();
        seed_file(&fs, "/choices", b"1\n123456789012345").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 12,
            ..Default::default()
        });
        for (script, output, diagnostic) in [
            (
                "echo parent\nsh </script; echo rc:$?",
                "parent\nA\nrc:1\n",
                "shell: line 2: EFBIG: file too large, read '/script'\n",
            ),
            (
                "PS3='>'; select v in A; do echo $v; done </choices; echo rc:$?",
                "A\nrc:1\n",
                "1) A\n>>shell: line 1: EFBIG: file too large, read '/choices'\n",
            ),
        ] {
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, output, diagnostic)
            );
        }
    }

    #[test]
    fn shell_script_lines_and_commands_advance_the_same_file_on_stdin() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        shell.set_limits(crate::budget::ShellLimits {
            max_commands: 30,
            ..Default::default()
        });
        seed_file(&fs, "/script", b"echo once\nhead -c1\nXecho after\n")
            .unwrap();
        for script in ["sh </script", "exec 3</script; env sh <&3; cat <&3"] {
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, "once\nXafter\n", "")
            );
        }
    }

    #[test]
    fn select_consumes_its_reply_before_running_its_body() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/choices", b"1\n2\n").unwrap();
        let r = shell.exec("exec 3</choices; PS3='>'; select v in A B; do head -c1 <&3; break; done <&3; cat <&3").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "2\n", "1) A\n2) B\n>")
        );
    }

    #[test]
    fn a_readwrite_file_on_stdin_retains_its_offset_through_reads_and_writes() {
        for (script, expected, file) in [
            ("{ head -c1; printf X >&0; cat; } 0<>/f", "ac", "aXc"),
            ("{ read -N1 x; printf X >&0; cat; } 0<>/f", "c", "aXc"),
            ("exec 0<>/f; head -c1; printf X >&0; cat", "ac", "aXc"),
            (
                "exec 3<>/f; xargs -I{} sh -c 'cat; head -c1 <&3' <&3",
                "",
                "abc",
            ),
            (
                "exec 3<>/f; env sh -c 'printf X 2>/err >&0 || printf Y >&3' <&3; cat /err",
                "sh: line 1: 0: Bad file descriptor\n",
                "Ybc",
            ),
            (
                "exec 3<>/f; env env cat <&3 3<&-; printf X >&3",
                "abc",
                "abcX",
            ),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abc").unwrap();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
            assert_eq!(contents(&fs, "/f").unwrap(), file.as_bytes(), "{script}");
        }
    }

    #[test]
    fn builtin_read_leaves_readwrite_descriptors_at_the_consumed_offset() {
        // Recorded Bash expectations; the filesystem and reference results stay in memory.
        for (initial, script, expected) in [
            ("abc", "read -r -N1 first <&3; printf X >&3", "aXc"),
            ("a\nbc", "read -r first <&3; printf X >&3", "a\nXc"),
            ("abc", "exec 4<&3; read -r -N1 first <&4; printf X >&3; exec 4>&-", "aXc"),
            ("abc", "read -r -N1 first <&3; read -r -N1 second <&3; printf X >&3", "abX"),
            ("abc", "read -r -N1 -u3 first; printf X >&3", "aXc"),
            ("abc", "printf X >&3", "Xbc"),
            ("abc", "printf X >&3; read -r -N1 first <&3; printf Y >&3", "XbY"),
            ("abc", "read -r first <&3; printf X >&3", "abcX"),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", initial.as_bytes()).unwrap();
            shell.set_limits(crate::budget::ShellLimits {
                max_input_bytes: initial.len(),
                ..Default::default()
            });
            let result = shell.exec(&format!("exec 3<>/f; {script}; exec 3>&-")).unwrap();
            assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "", ""), "{script}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(contents(&fs, "/f").unwrap(), expected.as_bytes(), "{script}");
        }
    }

    #[test]
    fn duplicating_a_readwrite_file_in_either_direction_keeps_the_same_cursor() {
        for redirect in [
            "4>&3",
            "4<&3",
            "4>&3-",
            "4<&3-",
            "4>&3; exec 3>&-",
            "4>&3; exec 3<>/g",
            "4<&3; exec 5<&3-; exec 4<&5",
            "3>&3-; exec 4<&3",
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abc").unwrap();
            let r = shell
                .exec(&format!(
                    "exec 3<>/f; exec {redirect}; head -c1 <&4; printf Y >&4; cat <&4"
                ))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, "ac", ""),
                "{redirect}"
            );
            assert_eq!(contents(&fs, "/f").unwrap(), b"aYc", "{redirect}");
        }
    }

    #[test]
    fn readwrite_descriptor_offsets_follow_the_open_file_across_children_and_reopens() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        for (child, letters, other) in [
            ("(printf X >&3)", "XYcdef", "ghijkl"),
            ("printf X >&3 | cat", "XYcdef", "ghijkl"),
            ("(exec 4>&3; printf X >&4; exec 3>&-)", "XYcdef", "ghijkl"),
            (
                "(printf X >&3; exec 3<>/g; printf Z >&3)",
                "XYcdef",
                "Zhijkl",
            ),
            ("printf X >&3; { printf Z >&3; } 3<>/g", "XYcdef", "Zhijkl"),
        ] {
            seed_file(&fs, "/f", b"abcdef").unwrap();
            seed_file(&fs, "/g", b"ghijkl").unwrap();
            let r = shell
                .exec(&format!("exec 3<>/f; {child}; printf Y >&3"))
                .unwrap();
            assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""), "{child}");
            assert_eq!(contents(&fs, "/f").unwrap(), letters.as_bytes(), "{child}");
            assert_eq!(contents(&fs, "/g").unwrap(), other.as_bytes(), "{child}");
        }
    }

    #[test]
    fn output_redirects_retain_the_opened_file_and_their_own_write_position() {
        for (command, expected) in [
            ("exec 3>/f; printf ab >/f; printf X >&3", "Xb"),
            ("exec 3>>/f; printf ab >/f; printf X >&3", "abX"),
            (
                "exec 3>/f; printf ab >&3; printf Q >/f; printf Y >&3",
                "Q\0Y",
            ),
            ("exec 3>>/f; rm /f; printf other >/f; printf X >&3", "other"),
            (
                "{ mv /f /old; printf Q >/f; echo yes; } >|/f; cat /old",
                "yes\nQ",
            ),
            (
                "{ mv /f /old; printf Q >/f; echo yes; echo no >&2; } &>/f; cat /old",
                "yes\nno\nQ",
            ),
            (
                "{ mv /f /old; printf Q >/f; echo yes; echo no >&2; } &>>/f; cat /old",
                "zzzyes\nno\nQ",
            ),
            (
                "exec 3>/f; printf X >&3; (printf Z >&3); printf Y >&3",
                "XZY",
            ),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"zzz").unwrap();
            let r = shell.exec(&format!("{command}; cat /f")).unwrap();
            assert_eq!(
                (r.stdout.as_str(), r.stderr.as_str(), r.exit_code),
                (expected, "", 0),
                "{command}"
            );
        }
    }

    #[test]
    fn open_readwrite_file_outlives_rename_unlink_and_permission_changes() {
        for (script, expected) in [
            (
                "mv /f /saved; printf other >/f; printf Z >&3; cat /saved /f",
                "Zbcother",
            ),
            ("rm /f; printf other >/f; printf Z >&3; cat /f", "other"),
            (
                "ln /f /alias; rm /f; printf Z >&3; cat /alias; test ! -e /f",
                "Zbc",
            ),
            ("chmod 200 /f; printf Z >&3; chmod 600 /f; cat /f", "Zbc"),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abc").unwrap();
            let r = shell.exec(&format!("exec 3<>/f; {script}")).unwrap();
            assert_eq!(
                (r.stdout.as_str(), r.stderr.as_str(), r.exit_code),
                (expected, "", 0),
                "{script}"
            );
        }
    }

    #[test]
    fn read_keeps_utf8_and_escape_state_across_file_chunks() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let prefix = "a".repeat(65535);
        for (suffix, last) in [("🦊Z", "🦊"), ("\\\nXZ", "X")] {
            seed_file(&fs, "/f", format!("{prefix}{suffix}").as_bytes())
                .unwrap();
            let r = shell
                .exec(r#"{ LC_ALL=C.UTF-8 read -N65536 x; printf '%s|' "$x"; cat; } </f"#)
                .unwrap();
            assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
            assert_eq!(r.stdout, format!("{prefix}{last}|Z"));
        }
    }

    #[test]
    fn mapfile_keeps_completed_records_when_its_next_file_read_fails() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        seed_file(&fs, "/f", b"a\nb\n0123456789").unwrap();
        for (script, expected) in [
            ("mapfile -t a </f; echo $?:${a[*]}", "0:a b\n"),
            (
                "exec 3</f; readarray -tn1 -s1 -u3 a; head -c2 <&3; echo :${a[*]}",
                "01:b\n",
            ),
        ] {
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn read_prefetches_a_file_chunk_and_reports_a_later_failure_without_assigning() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/f", b"abcdefghijk").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        let r = shell.exec("exec 3</f; read -N1 -u3 x; printf %s $x; head -c7 <&3; read -N1 -u3 x; echo :$?:$x").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                0,
                "abcdefgh:1:a\n",
                "shell: line 1: EFBIG: file too large, read '/f'\n"
            )
        );
    }

    #[test]
    fn redirected_file_reads_charge_bytes_pulled_and_keep_partial_output_on_error() {
        for (script, expected, error, status) in [
            ("head -c1 </f", "a", "", 0),
            ("head -c0 </f; env true </f; cat /small </f", "xyz", "", 0),
            (
                "head -c9 </f",
                "abcdefgh",
                "head: EFBIG: file too large, read '/f'\n",
                1,
            ),
            ("wc -c /small </f", "3 /small\n", "", 0),
            ("wc -c </f", "", "wc: EFBIG: file too large, read '/f'\n", 1),
            (
                "cat </f",
                "abcdefgh",
                "cat: EFBIG: file too large, read '/f'\n",
                1,
            ),
            ("exec 3</f; head -c4 <&3; head -c4 <&3", "abcdefgh", "", 0),
            (
                "exec 3</f; head -c4 <&3; head -c5 <&3; cat <&3",
                "abcd",
                "head: EFBIG: file too large, read '/f'\n",
                0,
            ),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/f", b"abcdefghijklmnop").unwrap();
            seed_file(&fs, "/small", b"xyz").unwrap();
            shell.set_limits(crate::budget::ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            });
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (status, expected, error),
                "{script}"
            );
        }
    }

    #[test]
    fn commands_without_input_leave_a_redirected_file_unread() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        seed_file(&fs, "/f", b"0123456789abcdef").unwrap();
        let r = shell.exec("{ seq 2; basename /f; expr 4 + 3; ssh -GT -F none host >/dev/null; head -c1; } </f").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "1\n2\nf\n7\n0", "")
        );
    }

    #[test]
    fn filesystem_metadata_commands_leave_redirected_input_unread() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/f", b"0123456789abcdef").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        let r = shell
            .exec("{ mkdir /d; touch /d/x; chmod 600 /d/x; ls /d; stat -c %s /f; head -c1; } </f")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "x\n16\n0", "")
        );
    }

    #[test]
    fn file_command_reads_stdin_only_for_the_first_dash_operand_or_filename_list() {
        for (script, code, stdout, stderr) in [
            (
                "{ file -b /small; head -c1; } </big",
                0,
                "ASCII text, with no line terminators\na",
                "",
            ),
            (
                "{ file -b - -; head -c1; } </small",
                0,
                "ASCII text, with no line terminators\nempty\n",
                "",
            ),
            ("{ file -bf -; head -c1; } </names", 0, "ASCII text, with no line terminators\n", ""),
            (
                "file -b - /small - </big",
                1,
                "ASCII text, with no line terminators\nempty\n",
                "file: -: EFBIG: file too large, read '/big'\n",
            ),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            for (name, data) in [
                ("/big", "abcdefghijklmnop"),
                ("/small", "hello"),
                ("/names", "/small\n"),
            ] {
                seed_file(&fs, name, data.as_bytes()).unwrap();
            }
            shell.set_limits(crate::budget::ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            });
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (code, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn interactive_filesystem_commands_pull_input_chunks_only_when_prompting() {
        for (cmd, prompt, declined) in [
            ("cp -i /s /d", "cp: overwrite '/d'? ", 1),
            ("mv -i /s /d", "mv: overwrite '/d'? ", 1),
            ("ln -si /s /d", "ln: replace '/d'? ", 1),
            ("rm -i /d", "rm: remove regular file '/d'? ", 0),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            seed_file(&fs, "/s", b"s").unwrap();
            seed_file(&fs, "/d", b"d").unwrap();
            let answers = format!("n\n{}TAIL", "x".repeat(65534));
            seed_file(&fs, "/answers", answers.as_bytes()).unwrap();
            let r = shell
                .exec(&format!("{{ {cmd}; echo $?; head -c4; }} </answers"))
                .unwrap();
            assert_eq!(
                (r.stdout, r.stderr.as_str()),
                (format!("{declined}\nTAIL"), prompt),
                "{cmd}"
            );
            assert_eq!(contents(&fs, "/d").unwrap(), b"d");

            shell.set_limits(crate::budget::ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            });
            seed_file(&fs, "/answers", b"y\nn\nTAIL").unwrap();
            let r = shell
                .exec(&format!("{{ {cmd}; echo $?; head -c4; }} </answers"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr),
                (
                    1,
                    "0\n",
                    format!("{prompt}head: EFBIG: file too large, read '/answers'\n")
                ),
                "{cmd}"
            );
        }
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/f", b"0123456789").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        seed_file(&fs, "/source", b"copy").unwrap();
        let r = shell.exec("{ cp -i /source /copy; mv -i /copy /moved; ln -si /moved /link; rm -f /link; head -c1; } </f").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "0", "")
        );
        assert_eq!(contents(&fs, "/moved").unwrap(), b"copy");
        assert!(
            shell
                .exec("cp -b /f /moved")
                .unwrap_err()
                .contains("maxInputBytes")
        );
        assert_eq!(contents(&fs, "/moved").unwrap(), b"copy");
        assert!(!stat_fuse_path(&fs.fuse(), b"/moved~", &Default::default()).is_ok());
    }

    #[test]
    fn sort_checks_records_as_the_input_arrives_and_honors_input_limits() {
        for (script, status, stdout, stderr) in [
            ("{ sort /small; head -c2; } </big", 0, "x\nb\n", ""),
            (
                "sort /",
                2,
                "",
                "sort: EISDIR: illegal operation on a directory, readStream '/'\n",
            ),
            (
                "sort </big",
                2,
                "",
                "sort: EFBIG: file too large, read '/big'\n",
            ),
            (
                "{ sort -c; echo $?; head -c2; } </big",
                1,
                "1\n",
                "sort: disorder at record 2\nhead: EFBIG: file too large, read '/big'\n",
            ),
            ("sort -Cu </dup", 1, "", ""),
            (
                "sort --max-records=1 /small /small",
                2,
                "",
                "sort: EFBIG: sort input record limit exceeded\n",
            ),
            (
                "sort --max-input-bytes=1 /small",
                2,
                "",
                "sort: EFBIG: sort input byte limit exceeded\n",
            ),
            (
                "sort --max-records=no </big",
                2,
                "",
                "sort: invalid number 'no'\n",
            ),
        ] {
            let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
            for (name, bytes) in [
                ("/big", "b\na\nc\nd\ne\n"),
                ("/small", "x\n"),
                ("/dup", "a\na"),
            ] {
                seed_file(&fs, name, bytes.as_bytes()).unwrap();
            }
            shell.set_limits(crate::budget::ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            });
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (status, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn sort_merge_preserves_emitted_records_on_a_late_error() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/input", b"y 1\ny 2\nx 3\nz 4\n").unwrap();
        for (options, stdout) in [
            ("", "y 1\ny 2\nx 3\n"),
            ("-uk1,1", "y 1\nx 3\n"),
            ("-o /input", ""),
        ] {
            let r = shell
                .exec(&format!("sort -m {options} --max-records=3 /input"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (2, stdout, "sort: EFBIG: sort input record limit exceeded\n")
            );
            assert_eq!(contents(&fs, "/input").unwrap(), b"y 1\ny 2\nx 3\nz 4\n");
        }
    }

    #[test]
    fn sort_merge_advances_only_the_winning_source_and_defers_named_output() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/a", b"a\nc\ne\n").unwrap();
        seed_file(&fs, "/b", b"b\nd\n").unwrap();
        for (operands, stdout) in [
            ("/a /b", "a\nb\n"),
            ("- /b </a", "a\nb\n"),
            ("-o /a /a /b", ""),
            ("--batch-size=2 /a /b /b", ""),
        ] {
            let r = shell
                .exec(&format!("sort -m --max-records=3 {operands}"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (2, stdout, "sort: EFBIG: sort input record limit exceeded\n"),
                "{operands}"
            );
            assert_eq!(contents(&fs, "/a").unwrap(), b"a\nc\ne\n");
        }
    }

    #[test]
    fn sort_spills_runs_to_the_selected_filesystem_and_releases_them() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let rows: Vec<_> = (0..800)
            .map(|i| format!("{i:04}{}\n", "x".repeat(1019)))
            .collect();
        seed_file(&fs,
            "/rows",
            rows.iter().rev().cloned().collect::<String>().as_bytes(),
        )
        .unwrap();
        seed_file(&fs, "/dest", b"original").unwrap();
        for (tmp, diagnostic) in [
            (
                "/missing",
                "ENOENT: no such file or directory, stat '/missing'",
            ),
            ("/dest", "ENOTDIR: not a directory '/dest'"),
        ] {
            let r = shell
                .exec(&format!("TMPDIR={tmp} sort -S1M /rows -o /dest"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stderr),
                (2, format!("sort: {diagnostic}\n"))
            );
            assert_eq!(contents(&fs, "/dest").unwrap(), b"original");
        }
        // Leave enough room to start spilling but not to finish. A second attempt
        // with exactly enough space must be able to reuse all the scratch quota.
        fs.set_max_total_bytes(800 * 1024 + 350 * 1024);
        let r = shell.exec("TMPDIR=/ sort -S1M /rows -o /dest").unwrap();
        assert_eq!(r.exit_code, 2);
        assert!(r.stderr.contains("ENOSPC"), "{}", r.stderr);
        assert_eq!(contents(&fs, "/dest").unwrap(), b"original");
        fs.set_max_total_bytes(800 * (1024 + 1040) + 20);
        let r = shell.exec("TMPDIR=/ sort -S1M /rows -o /dest").unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
        assert_eq!(contents(&fs, "/dest").unwrap(), rows.concat().as_bytes());
        assert!(
            crate::vfs::fuse_runtime::read_fuse_directory(&fs.fuse(), b"/", &Default::default()).map(|entries| entries.into_iter().map(|entry| bytes_to_stream_string(&entry.name)).collect::<Vec<_>>())
                .unwrap()
                .iter()
                .all(|p| !p.starts_with(".storage-"))
        );
        for name in ["a", "b", "c", "d", "e"] {
            seed_file(&fs,
                &format!("/{name}"),
                format!("x {name}\ny {name}\n").as_bytes(),
            )
            .unwrap();
        }
        let r = shell
            .exec("sort -msk1,1 --batch-size=2 /a /b /c /d /e")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "x a\nx b\nx c\nx d\nx e\ny a\ny b\ny c\ny d\ny e\n", "")
        );
    }

    #[test]
    fn sort_long_records_use_scratch_in_check_merge_and_sort_modes() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let prefix = "a".repeat(70000);
        let input = format!("{prefix}b\n{prefix}a\n");
        seed_file(&fs, "/rows", input.as_bytes()).unwrap();
        for options in ["-c", "-m", ""] {
            let r = shell
                .exec(&format!("TMPDIR=/missing sort {options} /rows"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (
                    2,
                    "",
                    "sort: ENOENT: no such file or directory, stat '/missing'\n"
                ),
                "{options}"
            );
        }
        let r = shell.exec("TMPDIR=/ sort -c /rows").unwrap();
        assert_eq!(
            (r.exit_code, r.stderr.as_str()),
            (1, "sort: disorder at record 2\n")
        );
        let r = shell.exec("TMPDIR=/ sort -um /rows").unwrap();
        assert_eq!((r.exit_code, r.stdout, r.stderr.as_str()), (0, input, ""));
        let r = shell.exec("TMPDIR=/ sort -S1M /rows").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout, r.stderr.as_str()),
            (0, format!("{prefix}a\n{prefix}b\n"), "")
        );
    }

    #[test]
    fn sort_general_numeric_reads_latin1_decimal_whitespace_and_hex_exponents_at_any_size() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        for padding in [0, 70000] {
            for (a, b) in [
                (b"2".as_slice(), b"0x1p   20".as_slice()),
                (b"1", b"\xa02"),
                (b"0x1p-999999999999", b"0.01"),
            ] {
                let mut rows = vec![b'z'; padding];
                rows.push(b':');
                rows.extend_from_slice(a);
                rows.push(b'\n');
                rows.extend(std::iter::repeat_n(b'z', padding));
                rows.push(b':');
                rows.extend_from_slice(b);
                seed_file(&fs, "/rows", &rows).unwrap();
                let r = shell.exec("TMPDIR=/ sort -c -t: -k2,2g /rows").unwrap();
                assert_eq!(
                    (r.exit_code, r.stderr.as_str()),
                    (0, ""),
                    "{a:?} {b:?} {padding}"
                );
            }
        }
    }

    #[test]
    fn sort_key_positions_saturate_beyond_the_address_space() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/rows", b"y c\nx b\n").unwrap();
        for key in ["4294967300", "2.9007199254740991", "2.1,2.9007199254740991"] {
            let r = shell.exec(&format!("sort -sk{key} /rows")).unwrap();
            assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""), "{key}");
            assert_eq!(
                r.stdout,
                if key.starts_with("2.1,") {
                    "x b\ny c\n"
                } else {
                    "y c\nx b\n"
                },
                "{key}"
            );
        }
        // GNU sort saturates oversized positions; empty keys still obey -s and -u.
        for key in ["9007199254740992".to_string(), "18446744073709551616".to_string(), "9".repeat(400)] {
            for (flags, expected) in [("", "x b\ny c\n"), ("s", "y c\nx b\n"), ("u", "y c\n")] {
                let r = shell.exec(&format!("sort -{flags}k{key} /rows")).unwrap();
                assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""), "{flags}: {key}");
                assert_eq!(r.stdout, expected, "{flags}: {key}");
            }
        }
    }

    #[test]
    fn sort_validates_memory_and_fan_in_before_reading_input() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (options, error) in [
            ("-S1k", "sort memory budget must be at least 1048576 bytes"),
            (
                "--buffer-size=8388608G",
                "sort memory budget must be at least 1048576 bytes",
            ),
            ("-S0G --max-records=x", "invalid number '0'"),
            ("--batch-size 1", "invalid number '1'"),
            (
                "--batch-size=33",
                "sort merge fan-in must be between 2 and 32",
            ),
            ("-S1k --batch-size=-1", "invalid number '-1'"),
            ("--buffer-size=bad -S+1m --batch-size=x --batch-size=32", ""),
        ] {
            let r = shell.exec(&format!("sort {options}")).unwrap();
            let expected = if error.is_empty() {
                String::new()
            } else {
                format!("sort: {error}\n")
            };
            assert_eq!(
                (r.exit_code, r.stderr),
                (if error.is_empty() { 0 } else { 2 }, expected),
                "{options}"
            );
        }
    }

    #[test]
    fn fmt_flushes_its_text_and_word_windows_before_reflowing_the_tail() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let word = "A".repeat(5001);
        seed_file(&fs, "/input", format!("> {word} end").as_bytes())
            .unwrap();
        let r = shell.exec("fmt -p '> ' -w20 /input").unwrap();
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stdout, format!("{}> A end\n", &word[..5000]));
        let line = |n: usize| format!("{}a\n", "a ".repeat(n - 1));
        seed_file(&fs, "/input", line(999).as_bytes()).unwrap();
        let r = shell.exec("fmt -w17 /input").unwrap();
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            [line(8), line(9).repeat(109), line(8), line(2)].concat()
        );
    }

    #[test]
    fn fmt_validates_before_reading_and_keeps_published_output_on_input_overflow() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let data = "x\n\n".repeat(30000);
        seed_file(&fs, "/input", data.as_bytes()).unwrap();
        seed_file(&fs, "/small", b"y").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 65536,
            ..Default::default()
        });
        let r = shell.exec("{ fmt /small; head -c1; } </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "y\nx", "")
        );
        let r = shell.exec("fmt </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.len(), r.stderr.as_str()),
            (1, 64512, "fmt: byte command input limit exceeded\n")
        );
        assert_eq!(r.stdout, &data[..64512]);
        let r = shell.exec("fmt /small/foo /small").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "y\n",
                "fmt: cannot open '/small/foo' for reading: Not a directory\n"
            )
        );
    }

    #[test]
    fn tac_reverses_only_successfully_read_operands_and_leaves_unused_stdin_alone() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/input", b"q\nw\nERROR").unwrap();
        seed_file(&fs, "/small", b"a\nb\n").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        let r = shell.exec("tac /small - /missing /small </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "b\na\nb\na\n",
                "tac: EFBIG: file too large, read '/input'\ntac: ENOENT: no such file or directory, stat '/missing'\n"
            )
        );
        let r = shell.exec("{ tac /small; head -c1; } </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "b\na\nq", "")
        );
    }

    #[test]
    fn fold_emits_wrapped_lines_before_errors_and_keeps_split_utf8_units_together() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let prefix = "x".repeat(65535);
        seed_file(&fs, "/utf8", format!("{prefix}界y").as_bytes())
            .unwrap();
        let r = shell.exec("LC_ALL=C.UTF-8 fold -cw65536 /utf8").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout, r.stderr.as_str()),
            (0, format!("{prefix}界\ny"), "")
        );
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        seed_file(&fs, "/input", b"abcdefghi").unwrap();
        seed_file(&fs, "/end", b"z").unwrap();
        let r = shell.exec("fold -w3 /missing - /end </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "abc\nz",
                "fold: ENOENT: no such file or directory, stat '/missing'\nfold: EFBIG: file too large, read '/input'\n"
            )
        );
    }

    #[test]
    fn expand_and_unexpand_carry_columns_through_read_errors_and_later_files() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/input", b"x   ERROR").unwrap();
        seed_file(&fs, "/end", b"\tZ").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        for (name, expected) in [("expand", "x       Z"), ("unexpand", "x\t\tZ")] {
            let r = shell
                .exec(&format!("{name} -t4 /missing - /end </input"))
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr),
                (
                    1,
                    expected,
                    format!(
                        "{name}: ENOENT: no such file or directory, stat '/missing'\n{name}: EFBIG: file too large, read '/input'\n"
                    )
                )
            );
            let r = shell
                .exec(&format!("{{ {name} /end; head -c1; }} </input"))
                .unwrap();
            assert_eq!(r.exit_code, 0);
            assert!(r.stderr.is_empty());
            assert!(r.stdout.ends_with("Zx"));
        }
    }

    #[test]
    fn nl_preserves_complete_lines_and_numbering_after_read_errors() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/input", b"a\nb\nfragment").unwrap();
        seed_file(&fs, "/last", b"c").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 5,
            ..Default::default()
        });
        let r = shell.exec("nl -w1 /missing - /last </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "1\ta\n2\tb\n3\tc\n",
                "nl: ENOENT: no such file or directory, stat '/missing'\nnl: EFBIG: file too large, read '/input'\n"
            )
        );
        let r = shell.exec("{ nl -w1 /last; head -c1; } </input").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "1\tc\na", "")
        );
    }

    #[test]
    fn tr_caps_large_repeat_counts_without_confusing_them_with_indefinite_repeats() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (args, status, stdout, stderr) in [
            ("-d '[a*999999999999999999999999999]'", 0, "b", ""),
            ("-s '[a*0777777777777777777777777]'", 0, "ab", ""),
            (
                "a ''",
                2,
                "",
                "tr: second character set must not be empty\n",
            ),
        ] {
            let r = shell.exec(&format!("printf aaab | tr {args}")).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (status, stdout, stderr)
            );
        }
    }

    #[test]
    fn tr_validates_arguments_before_input_and_preserves_squeeze_state_across_reads() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let data = format!("{}aabb", "a".repeat(65536));
        seed_file(&fs, "/data", data.as_bytes()).unwrap();
        let r = shell.exec("tr -s ab AB </data").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "AB", "")
        );
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        let r = shell.exec("tr -s ab AB </data").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (1, "A", "tr: EFBIG: file too large, read '/data'\n")
        );
        let r = shell
            .exec("{ tr --wrong; echo $?; head -c1; } </data")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "2\na", "tr: unrecognized option '--wrong'\n")
        );
    }

    #[test]
    fn cut_emits_complete_records_before_read_errors_and_continues_with_later_files() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/big", b"ab\ncd\nefghij").unwrap();
        seed_file(&fs, "/small", b"hi").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        let r = shell.exec("cut -b1 /missing - - /small </big").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                1,
                "a\nc\nh\n",
                "cut: ENOENT: no such file or directory, readStream '/missing'\ncut: EFBIG: file too large, read '/big'\n"
            )
        );
        let r = shell.exec("{ cut -b1 /small; head -c1; } </big").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "h\na", "")
        );
    }

    #[test]
    fn uniq_preserves_its_input_when_the_output_is_an_alias() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        for (link, output) in [
            ("ln /src /hard", "/hard"),
            ("ln -s /src /soft", "/soft"),
            ("ln /src ./-", "-"),
        ] {
            seed_file(&fs, "/src", b"a\na\nb\n").unwrap();
            let r = shell.exec(&format!("{link}; uniq /src {output}")).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (2, "", "uniq: input and output must be different files\n"),
                "{link}"
            );
            assert_eq!(contents(&fs, "/src").unwrap(), b"a\na\nb\n");
        }
        let r = shell.exec("rm ./-; uniq /src -; cat ./-").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "a\nb\n", "")
        );
    }

    #[test]
    fn uniq_publishes_completed_groups_on_read_failure() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        seed_file(&fs, "/big", b"a\na\nb\nc\nxyz").unwrap();
        seed_file(&fs, "/old", b"old").unwrap();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        for (args, stdout) in [
            ("-c", "      2 a\n      1 b\n"),
            ("--group=both", "\na\na\n\nb\n\nc\n"),
            ("- /old", ""),
        ] {
            let r = shell.exec(&format!("uniq {args} </big")).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (1, stdout, "uniq: EFBIG: file too large, read '/big'\n"),
                "{args}"
            );
        }
        assert_eq!(contents(&fs, "/old").unwrap(), b"a\nb\n");
        let r = shell.exec("{ uniq /old; head -c1; } </big").unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "a\nb\na", "")
        );
        let r = shell
            .exec("{ uniq - /absent/dst; head -c1; } </big")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                0,
                "a",
                "uniq: ENOENT: no such file or directory, writeStream '/absent/dst'\n"
            )
        );
    }

    #[test]
    fn record_filters_follow_links_before_parent_components() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let r = shell.exec("mkdir -p /target/sub; ln -s /target/sub /link; ln -s /missing/file /dangling; printf 'yes\\nyes\\n' >/target/src; echo no >/src").unwrap();
        assert_eq!(r.exit_code, 0);
        let r = shell
            .exec("cut -b1 /link/../src; sort /link/../src; uniq /link/../src /target/src")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (
                2,
                "y\ny\nyes\nyes\n",
                "uniq: input and output must be different files\n"
            )
        );
        for dst in ["/missing/../target/src", "/dangling"] {
            let r = shell.exec(&format!("uniq /src {dst}")).unwrap();
            assert_eq!(
                (r.exit_code, r.stderr),
                (
                    1,
                    format!("uniq: ENOENT: no such file or directory, writeStream '{dst}'\n")
                )
            );
        }
        assert!(!stat_fuse_path(&fs.fuse(), b"/missing", &Default::default()).is_ok());
        assert_eq!(contents(&fs, "/target/src").unwrap(), b"yes\nyes\n");
    }

    #[test]
    fn sort_output_follows_links_before_parent_components() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let r = shell.exec("mkdir -p /dir/sub; ln -s /dir/sub /link; ln -s /missing/file /dangling; echo keep >/dst; printf 'b\\na\\n' >/src; sort -o /link/../dst /src").unwrap();
        assert_eq!((r.exit_code, r.stderr.as_str()), (0, ""));
        assert_eq!(contents(&fs, "/dst").unwrap(), b"keep\n");
        assert_eq!(contents(&fs, "/dir/dst").unwrap(), b"a\nb\n");
        for dst in ["/missing/../dst", "/dangling"] {
            let r = shell.exec(&format!("sort -o {dst} /src")).unwrap();
            assert_eq!(
                (r.exit_code, r.stderr),
                (
                    2,
                    format!("sort: ENOENT: no such file or directory, writeStream '{dst}'\n")
                )
            );
        }
        assert!(!stat_fuse_path(&fs.fuse(), b"/missing", &Default::default()).is_ok());
        assert_eq!(contents(&fs, "/dst").unwrap(), b"keep\n");
    }

    #[test]
    fn sort_and_uniq_do_not_overwrite_read_only_outputs_or_create_in_read_only_directories() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        shell.exec("mkdir /dir; echo keep >/locked; chmod 444 /locked; chmod 555 /dir; ln -s /locked /link; echo a >/src").unwrap();
        for (cmd, status) in [("sort", 2), ("uniq", 1)] {
            for (dst, op) in [
                ("/dir/new", "writeStream"),
                ("/dir", "access"),
                ("/locked", "access"),
                ("/link", "access"),
            ] {
                let script = if cmd == "sort" {
                    format!("sort -o {dst} /src")
                } else {
                    format!("uniq /src {dst}")
                };
                let r = shell.exec(&script).unwrap();
                assert_eq!(
                    (r.exit_code, r.stderr),
                    (
                        status,
                        format!("{cmd}: EACCES: permission denied, {op} '{dst}'\n")
                    )
                );
            }
        }
        assert!(!stat_fuse_path(&fs.fuse(), b"/dir/new", &Default::default()).is_ok());
        assert_eq!(contents(&fs, "/locked").unwrap(), b"keep\n");
    }

    #[test]
    fn opening_or_writing_a_file_redirect_does_not_consume_its_read_budget() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        shell.set_limits(crate::budget::ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        seed_file(&fs, "/big", b"0123456789abcdef").unwrap();
        let r = shell
            .exec("exec 3<>/big; printf XY >&3; : </big; true <&3; exec 3<&-; echo ok")
            .unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "ok\n", "")
        );
        assert_eq!(contents(&fs, "/big").unwrap(), b"XY23456789abcdef");
    }

    #[test]
    fn file_input_reads_new_file_bytes_after_preserving_prefetched_data() {
        for (script, expected) in [
            ("printf ABCDE >/f; cat <&3", "ABCDE"),
            ("head -c1 <&3; printf XYZ >/f; cat <&3", "aYZ"),
            ("read -N1 -u3 x; printf XYZABCDEF >/f; cat <&3", "YZABCDEF"),
            ("printf XY >/f; read -N1 -u3 x; echo $x; cat <&3", "X\nY"),
            (
                r#"printf 'X\nY\n' >/f; mapfile -u3 xs; printf '<%s>' "${xs[@]}""#,
                "<X\n><Y\n>",
            ),
            (
                "mv /f /old; printf WORLD >/f; printf QQQ >>/old; cat <&3",
                "abcQQQ",
            ),
            ("cat <&3; printf X >>/f; cat <&3", "abcX"),
        ] {
            for redirect in ["3<", "3<>"] {
                let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
                seed_file(&fs, "/f", b"abc").unwrap();
                let r = shell.exec(&format!("exec {redirect}/f; {script}")).unwrap();
                assert_eq!(
                    (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                    (0, expected, ""),
                    "{redirect}: {script}"
                );
            }
        }
    }

    #[test]
    fn bounded_and_buffered_reads_advance_the_shared_file_position_differently() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        for (child, output, file) in [
            ("{ printf z | head -c1; } <&3", "zb\ncdef", "Yb\ncdef"),
            ("head -c1 <&3 >&3", "cdef", "aaYcdef"),
            ("head -c1 <&3", "a\ncdef", "aY\ncdef"),
            ("(head -c1 <&3; printf X >&3)", "acdef", "aXYcdef"),
            ("head -c1 <&3; head -c2 <&3", "ab\ndef", "ab\nYdef"),
            ("head -n1 <&3; head -c1 <&3", "ab\ncdef", "ab\ncdefY"),
            ("read -N1 -u3 x; head -c1 <&3", "bcdef", "abYcdef"),
        ] {
            seed_file(&fs, "/f", b"ab\ncdef").unwrap();
            let r = shell
                .exec(&format!("exec 3<>/f; {child}; printf Y >&3; cat <&3"))
                .unwrap();
            assert_eq!(
                (r.stdout.as_str(), r.stderr.as_str(), r.exit_code),
                (output, "", 0),
                "{child}"
            );
            assert_eq!(contents(&fs, "/f").unwrap(), file.as_bytes(), "{child}");
        }
    }

    #[test]
    fn nested_command_substitutions_consume_the_original_stdin_in_order() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                r#"echo "$(printf '[%s]' "$(head -c1)")$(head -c2)"; cat"#,
                crate::shell::ExecOptions {
                    stdin: Some("abcdef".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "[a]bc\ndef", "")
        );
    }

    #[test]
    fn external_inline_input_expansion_keeps_its_variable_changes_local() {
        for (cmd, expected) in [
            ("i=0; x=$((i++)) cat <<<foo; echo $i", "foo\n1\n"),
            ("i=0; cat <<<$((i++)); echo $i", "0\n0\n"),
            ("i=0; x=$((i++)) : <<<foo; echo $i", "1\n"),
            (
                "i=0; f() { cat; }; x=$((i++)) f <<<foo; echo $i",
                "foo\n1\n",
            ),
            (
                r#"unset x; x=inner cat <<<"${x:=changed}:$(echo $x)"; echo $x"#,
                "changed:changed\n\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(cmd).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{cmd}"
            );
        }
    }

    #[test]
    fn inline_input_uses_prefix_values_without_repeating_the_assignment() {
        for (script, expected) in [
            (
                "x=$(echo once >>/log; head -c1) bash -c 'echo $x; cat' <<<xyz; cat /log; cat",
                "a\nxyz\nonce\nbcdef",
            ),
            (
                r#"A=outer; A=one A+=two B=$A bash -c 'echo $A:$B; cat' <<<"$A:$(echo $A):$B:$(echo $B)"; echo $A:$B"#,
                "onetwo:onetwo\nouter:outer::\nouter:\n",
            ),
            (
                r#"declare -i n=2; n+=3 m=$n bash -c 'echo $n:$m; cat' <<<"$n:$(echo $n)"; echo $n"#,
                "5:5\n2:2\n2\n",
            ),
            (
                r#"declare -n ref=x; x=old; ref=new bash -c 'echo $x; cat' <<<"$x:$(echo $x)"; echo $x"#,
                "new\nold:old\nold\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell
                .exec_with_options(
                    script,
                    crate::shell::ExecOptions {
                        stdin: Some("abcdef".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn prefix_substitutions_consume_the_commands_input_before_dispatch() {
        for (script, expected) in [
            (
                "x=$(head -c1) y=$(head -c2) bash -c 'echo $x:$y; cat'; cat",
                "a:bc\ndef",
            ),
            (
                "printf xyz >/f; x=$(head -c1) bash -c 'echo $x; cat' </f; cat",
                "a\nxyzbcdef",
            ),
            (
                "printf xyz >/f; exec 3</f; x=$(head -c1) bash -c 'echo $x' <&3; cat <&3; cat",
                "a\nxyzbcdef",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell
                .exec_with_options(
                    script,
                    crate::shell::ExecOptions {
                        stdin: Some("abcdef".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn standalone_assignment_substitutions_read_inherited_and_redirected_input() {
        for (script, expected) in [
            (
                r#"x=$(head -c1) y=$(head -c2); echo "$x:$y"; cat"#,
                "a:bc\ndef",
            ),
            (
                r#"printf FILE >f; x=$(head -c1) <f; echo "$x"; cat"#,
                "F\nabcdef",
            ),
            (r#"x=$(head -c1) <<<xyz; echo "$x"; cat"#, "a\nbcdef"),
            (
                r#"exec 3<&0; x=$(head -c1 <&3); echo "$x"; cat <&3"#,
                "a\nbcdef",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    script,
                    crate::shell::ExecOptions {
                        stdin: Some("abcdef".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn assignment_expansion_errors_follow_the_active_redirects() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        for (script, code, stdout) in [
            (
                r#"(a[0]=$((1/0)) 2>err; echo after); echo "$?"; cat err"#,
                0,
                "1\nshell: line 1: 1/0: division by 0 (error token is \"0\")\n",
            ),
            (
                r#"x=${missing:?bad} 2>&1 || echo after"#,
                127,
                "shell: line 1: missing: bad\n",
            ),
            (
                r#"(x=${missing:?bad} 2>err) 2>outer; echo "$?"; cat err outer"#,
                0,
                "1\nshell: line 1: missing: bad\n",
            ),
        ] {
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (code, stdout, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn declaration_operands_require_a_variable_name_before_assignment() {
        for (command, label) in [
            ("declare", "declare"),
            ("typeset", "declare"),
            ("declare -a", "declare"),
            ("local", "local"),
            ("export", "export"),
            ("readonly -a", "readonly"),
        ] {
            let script = format!(
                r#"i=0; a=(keep); f() {{ {command} 'a[i++]=bad' ok=yes; echo "$?:$i:${{a[@]}}:$ok"; }}; f"#
            );
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(&script).unwrap();
            assert_eq!(r.stdout, "1:0:keep:yes\n", "{command}");
            assert_eq!(
                r.stderr,
                format!("shell: line 1: {label}: `a[i++]=bad': not a valid identifier\n"),
                "{command}"
            );
        }
    }

    #[test]
    fn invalid_indexed_writes_fail_the_assignment_and_respect_shell_control_flow() {
        for (script, code, stdout, stderr) in [
            (
                r#"a=(); a[2147483648]=5"#,
                1,
                "",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(); a[-1]=5 b=ok; echo "$?:$b""#,
                0,
                "1:\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(); b=ok a[-1]=5; echo "$?:$b""#,
                0,
                "1:ok\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(); a[-1]=$((b=5)); echo "$?:$b""#,
                0,
                "1:\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(); a[2147483647]=yes; a[-1]+=ok; echo "${a[-1]}""#,
                0,
                "yesok\n",
                "",
            ),
            (
                r#"a=(foo); a[-2]=x || echo fail:$?; echo "${a[@]}""#,
                0,
                "fail:1\nfoo\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(10); a[-2]=5 2>err; cat err; echo ok"#,
                0,
                "shell: line 1: indexed array: index outside 0..2147483647\nok\n",
                "",
            ),
            (
                r#"a=(10); a[1/0]=5; echo rc:$?"#,
                0,
                "rc:1\n",
                "shell: line 1: 1/0: division by 0 (error token is \"0\")\n",
            ),
            (
                r#"a=(); a[0]="$((b[-2]))"; echo after"#,
                1,
                "",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(); a[$((1/0))]=5; echo rc:$?"#,
                1,
                "",
                "shell: line 1: 1/0: division by 0 (error token is \"0\")\n",
            ),
            (
                r#"set -u; a=(); a[missing]=5; echo rc:$?"#,
                127,
                "",
                "shell: line 1: missing: unbound variable\n",
            ),
            (r#"a=(); a[$empty]=5; echo "$?:${a[@]}""#, 0, "0:5\n", ""),
            (
                r#"a=(); a[]=5; echo rc:$?"#,
                0,
                "rc:1\n",
                "shell: line 1: indexed array: bad array subscript\n",
            ),
            (
                r#"readonly x; a=(); a[-2]=2 x=5; echo rc:$?"#,
                0,
                "rc:1\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (code, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn indexed_assignment_selects_the_element_before_expanding_its_value() {
        for (script, expected) in [
            (
                r#"a=(1 20); a[a[0]++]="$((a[0]+5))"; echo "${a[@]}""#,
                "2 7\n",
            ),
            (
                r#"a=(10 20); i=0; a[i++]=$i; echo "$i:${a[@]}""#,
                "1:1 20\n",
            ),
            (
                r#"a=(10 20); i=0; a[i++]+=$i; echo "$i:${a[@]}""#,
                "1:101 20\n",
            ),
            (
                r#"a=(10 20); i=0; ((a[i++]=i+5)); echo "$i:${a[@]}""#,
                "1:5 20\n",
            ),
            (
                r#"a=(10 20); i=0; a[-1]=$((a[5]=4)); echo "${!a[@]}:${a[@]}""#,
                "0 1 5:10 4 4\n",
            ),
            (
                r#"declare -A a; i=0; a[$((i++))]=$i; echo "$i:${!a[@]}:${a[@]}""#,
                "1:0:0\n",
            ),
            (r#"a=10; a[2]="$((a=25))"; echo "${a[@]}""#, "25 25\n"),
            (
                r#"a=(10 20); i=0; a[$((i++))]=$i; echo "$i:${a[@]}""#,
                "1:1 20\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn associative_writes_keep_literal_quotes_and_reject_empty_keys() {
        for (script, code, stdout, stderr) in [
            (
                r#"declare -A a; k='"hi"'; a[$k]=ok; echo "${!a[@]}:${a[$k]}""#,
                0,
                "\"hi\":ok\n",
                "",
            ),
            (
                r#"declare -A a; k="'hi'"; a[$k]=ok; echo "${!a[@]}:${a[$k]}""#,
                0,
                "'hi':ok\n",
                "",
            ),
            (
                r#"declare -A a; a[""]=v; echo after"#,
                1,
                "",
                "shell: line 1: associative array: bad array subscript\n",
            ),
            (
                r#"declare -A a; a[$missing]=v; echo after"#,
                1,
                "",
                "shell: line 1: associative array: bad array subscript\n",
            ),
            (
                r#"declare -A a; a=([x]=one [""]=two); echo after"#,
                1,
                "",
                "shell: line 1: associative array: bad array subscript\n",
            ),
            (
                r#"declare -A a; (a[]=v 2>err; echo after); echo rc:$?; cat err"#,
                0,
                "rc:1\nshell: line 1: associative array: bad array subscript\n",
                "",
            ),
            (
                r#"declare -A a; (a[""]=$((1/0)); echo after); echo rc:$?"#,
                0,
                "rc:1\n",
                "shell: line 1: 1/0: division by 0 (error token is \"0\")\n",
            ),
            (
                r#"declare -A a; a=([' ']=yes); echo "<${!a[@]}>:${a[@]}""#,
                0,
                "< >:yes\n",
                "",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (code, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn compound_implicit_indices_check_bounds_at_the_correct_expansion_stage() {
        for (script, stdout) in [
            (
                r#"a=(old); a=([2147483647]=$((i++)) tail); echo "$?:$i:${a[@]}""#,
                "1::old\n",
            ),
            (
                r#"a=(old); a=([2147483647]=$((i++)) $((i++))); echo "$?:$i:${a[@]}""#,
                "1:2:old\n",
            ),
            (
                r#"a=(old); a=([2147483646]=$((i++)) "\$@" tail); echo "$?:$i:${a[@]}""#,
                "1::old\n",
            ),
            (
                r#"a=(old); a=([2147483647+0]=max tail); echo "$?:${a[@]}""#,
                "1:max\n",
            ),
            (
                r#"declare -ai a=([2147483647]=1 tail); declare -p a"#,
                "declare -i a\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (
                    0,
                    stdout,
                    "shell: line 1: indexed array: index outside 0..2147483647\n"
                ),
                "{script}"
            );
        }
    }

    #[test]
    fn compound_indexed_subscripts_observe_preceding_writes_and_fail_the_command() {
        for (script, stdout, stderr) in [
            (
                r#"a=(old); a=([2]=new [-1]+=yes); declare -p a"#,
                "declare -a a=([2]=\"newyes\")\n",
                "",
            ),
            (
                r#"a=(old); a=([1]=new [9223372036854775807]=$((i++))); echo "$?:$i:${!a[@]}:${a[@]}""#,
                "1:1:1:new\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"declare -ai a=([1]=9 [-3]=4); declare -p a"#,
                "declare -ai a=([1]=\"9\")\n",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(old); a=([1/0]=x); echo "$?:${a[@]}""#,
                "1:\n",
                "shell: line 1: 1/0: division by 0 (error token is \"0\")\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn associative_compound_assignments_require_selectors_before_expanding_values() {
        let diagnostic =
            "shell: line 1: indexed array: associative compound entry requires a subscript\n";
        for (script, stdout, stderr) in [
            (
                r#"declare -A a=([k]=old); a+=([z]=$((i++)) plain); echo "$?:$i:${!a[@]}:${a[@]}""#,
                "1::k:old\n",
                diagnostic,
            ),
            (
                r#"declare -Ai a=(plain) b=$((i++)); echo "$?:$i:$b"; declare -p a"#,
                "1:1:\ndeclare -i a\n",
                diagnostic,
            ),
            (
                r#"declare -A a; a=("[x]=bad") 2>err || echo rc:$?; cat err"#,
                "rc:1\nshell: line 1: indexed array: associative compound entry requires a subscript\n",
                "",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn compound_array_values_expand_before_keys_are_resolved() {
        for (script, expected) in [
            (
                r#"declare -A a; i=0; a=([$((i++))]=$((i++)) [$((i++))]=$((i++))); echo "$i:${!a[@]}:${a[@]}""#,
                "4:2 3:0 1\n",
            ),
            (
                r#"a=(1); i=0; a=([$i]=$((i++)) [$i]=$((i++))); echo "$i:${!a[@]}:${a[@]}""#,
                "2:2:1\n",
            ),
            (
                r#"a=(1); i=0; a=([$((i++))]=$i [$((i++))]=$i); echo "$i:${!a[@]}:${a[@]}""#,
                "2:0 1:0 0\n",
            ),
            (
                r#"declare -A a; k=key; a=([$k]=foo [${a[key]}x]=bar); echo "${!a[@]}:${a[@]}""#,
                "key x:foo bar\n",
            ),
            (
                r#"a=(); a=([0]=10 [$((a[0]+1))]=yes); echo "${!a[@]}:${a[@]}""#,
                "0 11:10 yes\n",
            ),
            (
                r#"declare -Ai a; a=([x]=5 [${a[x]}y]=8); echo "${!a[@]}:${a[@]}""#,
                "x 5y:5 8\n",
            ),
            (
                r#"declare -A a=([x]=old); a=([x]=new [${a[x]}y]=yes); echo "${!a[@]}:${a[@]}""#,
                "x oldy:new yes\n",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn compound_array_entries_preserve_subscripts_and_word_boundaries() {
        for (script, expected) in [
            (
                r#"declare -A a=([9223372036854775807]=first); a+=([key]=second); echo "${!a[@]}:${a[@]}""#,
                "9223372036854775807 key:first second\n",
            ),
            (
                r#"declare -A a; a=([x]=$(echo one two) [y]=$((4 << 2))); printf "<%s>\n" "${a[@]}""#,
                "<one two>\n<16>\n",
            ),
            (
                r#"a=(${v:-one two} "$(echo "three four")" `echo five six`); printf "<%s>\n" "${a[@]}""#,
                "<one>\n<two>\n<three four>\n<five>\n<six>\n",
            ),
            (
                r#"a=([0]=10 [a[0] + 1]=20); echo "${!a[@]}:${a[@]}""#,
                "0 11:10 20\n",
            ),
            (r#"a=([0]=foo]+=bar); echo "${a[0]}""#, "foo]+=bar\n"),
            (r#"a=([1]=abc [1]+=def); echo "${a[1]}""#, "abcdef\n"),
            (
                r#"declare -A a; a=(['left] side']=ok); echo "${!a[@]}:${a[@]}""#,
                "left] side:ok\n",
            ),
            (
                r#"declare -A a; a=(['left]=side']=ok); echo "${!a[@]}:${a[@]}""#,
                "left]=side:ok\n",
            ),
            (r#"a=(x[y z); printf "<%s>\n" "${a[@]}""#, "<x[y>\n<z>\n"),
            (r#"a=(x\ y z); printf "<%s>\n" "${a[@]}""#, "<x y>\n<z>\n"),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{script}"
            );
        }
    }

    #[test]
    fn quoted_arrays_expand_in_order_and_keep_each_argument() {
        for (word, expected) in [
            (r#""$((a[0]++)):${a[@]}""#, "<10:11>\n<two words>\n"),
            (r#""p$@s""#, "<px>\n<y zs>\n"),
            (r#""${a[@]}-${b[@]}""#, "<10>\n<two words->\n<last>\n"),
            (r#"start"${a[@]}"tail"#, "<start10>\n<two wordstail>\n"),
            (r#""${empty[@]}""${empty[@]}""#, ""),
            (r#""${empty[@]}$unset""#, "<>\n"),
            (r#""$unset${empty[@]}""#, "<>\n"),
            (r#""${b[@]}""${a[@]}""#, "<>\n<last10>\n<two words>\n"),
            (r#""${a[@]:1:1}""#, "<two words>\n"),
            (r#""\${a[@]}""#, "<${a[@]}>\n"),
            (
                r#""x${a[@]}$((a[0]+=5))${a[@]}""#,
                "<x10>\n<two words1515>\n<two words>\n",
            ),
            (r#""x$@"y"#, "<xx>\n<y zy>\n"),
            (r#""${a[@]}"*"#, "<10>\n<two words*>\n"),
        ] {
            let script = format!(
                r#"a=(10 "two words"); b=("" last); empty=(); set -- x "y z"; for v in {word}; do printf "<%s>\n" "$v"; done"#
            );
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(&script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (0, expected, ""),
                "{word}"
            );
        }
    }

    #[test]
    fn arithmetic_array_references_preserve_scalar_zero_and_report_invalid_indices() {
        for (script, status, stdout, stderr) in [
            (r#"a=10; ((a[2]=42)); echo "${a[@]}""#, 0, "10 42\n", ""),
            (r#"a=10; echo "$((a[-1]))""#, 0, "10\n", ""),
            (
                r#"a=(10); echo "$((a[-2]))""#,
                1,
                "",
                "shell: line 1: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"a=(10); ((a[2147483648]=7))"#,
                1,
                "",
                "shell: line 1: ((: indexed array: index outside 0..2147483647\n",
            ),
            (
                r#"i="a[i]"; echo "$((a[i]))""#,
                1,
                "",
                "shell: line 1: Arithmetic subscript recursion nesting\n",
            ),
            (
                r#"a=("a[1]+1" "a[2]+2" 7); echo "$((a[0]))""#,
                0,
                "10\n",
                "",
            ),
        ] {
            let (mut shell, _) = crate::shell::Shell::with_memory_fs();
            let r = shell.exec(script).unwrap();
            assert_eq!(
                (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
                (status, stdout, stderr),
                "{script}"
            );
        }
    }

    #[test]
    fn unit_eval_arithmetic_arrays_and_parameter_transforms_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        // 1. Scalar-to-array promotion, compound [k]+=val, and -i/-u/-l array attributes
        let r1 = state
            .eval_script_str(
                r#"s=zero; s[2]=two
s2=first; s2+=(second third)
arr=([0]=foo [0]+=bar [2]=baz)
declare -ia nums=([0]="2+3" [0]+="4*5" "10-3")
declare -ua up=([0]=hello world)
printf 's=%s|s2=%s|arr=%s|nums=%s|up=%s\n' "${s[*]}" "${s2[*]}" "${arr[*]}" "${nums[*]}" "${up[*]}""#,
                "",
            )
            .unwrap();
        assert_eq!(r1.exit_code, 0);
        assert_eq!(
            r1.stdout,
            "s=zero two|s2=first second third|arr=foobar baz|nums=25 7|up=HELLO WORLD\n"
        );

        // 2. Associative array insertion order, slicing, @K/@k, and empty array fallback
        let r2 = state
            .eval_script_str(
                r#"declare -A map
map[z]=last
map[a]=first
map[m]=mid
empty=()
printf 'keys=%s|slice=%s|k=%s|empty=%s:%s\n' "${!map[*]}" "${map[*]:1:2}" "${map[*]@k}" "${empty[@]-unset_ok}" "${empty[@]+set_bad}""#,
                "",
            )
            .unwrap();
        assert_eq!(r2.exit_code, 0);
        assert_eq!(
            r2.stdout,
            "keys=z a m|slice=first mid|k=z last a first m mid|empty=unset_ok:\n"
        );

        // 3. unset array[@], unset -n, invalid unset, and until (( 1 / 0 )) termination
        let r3 = state
            .eval_script_str(
                r#"declare -a keep=(x y)
unset 'keep[@]'
target=alive
declare -n ref=target
unset -n ref
until (( 1 / 0 )); do echo unreachable; done 2>/dev/null
u_rc="$?"
for (( 1 / 0; 1; 1 )); do echo unreachable; done 2>/dev/null
f_rc="$?"
printf 'rc=%d:%d|keep_a=%s|keep_len=%d|target=%s\n' "$u_rc" "$f_rc" "${keep@a}" "${#keep[@]}" "$target""#,
                "",
            )
            .unwrap();
        assert_eq!(r3.exit_code, 0);
        assert_eq!(r3.stdout, "rc=0:1|keep_a=a|keep_len=0|target=alive\n");
    }

    #[test]
    fn unit_eval_globignore_trailing_slash_broken_symlinks_case_and_arith_redirects() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/work".to_string();
        seed_directory(&vfs, "/work").unwrap();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let r1 = state
            .eval_script_str(
                r#"mkdir -p sub
touch a.txt b.log .hidden
ln -s /nonexistent dangling
ln -s sub linkdir
ln -s . sub/loop
echo "dirs:" */
echo "all:" *
GLOBIGNORE='*.log:dangling:linkdir'
echo "gi:" *
unset GLOBIGNORE
shopt -s globstar
echo "gs:" sub/**"#,
                "",
            )
            .unwrap();
        assert_eq!(r1.exit_code, 0);
        assert_eq!(
            r1.stdout,
            "dirs: linkdir/ sub/\nall: a.txt b.log dangling linkdir sub\ngi: .hidden a.txt sub\ngs: sub/ sub/loop\n"
        );

        let r2 = state
            .eval_script_str(
                r#"{ (( 08 )); } 2>/dev/null
rc_err="$?"
(( x = $(echo sub_err >&2; echo 42) )) 2>sub.err
false
case fi in
  fi) ;;
esac
rc_empty_arm="$?"
case done in
  done) out=$(echo case) ;;
esac
printf 'rc=%d:%d|x=%s|sub=%s|out=%s\n' "$rc_err" "$rc_empty_arm" "$x" "$(cat sub.err)" "$out""#,
                "",
            )
            .unwrap();
        assert_eq!(r2.exit_code, 0);
        assert_eq!(r2.stderr, "");
        assert_eq!(r2.stdout, "rc=1:0|x=42|sub=sub_err|out=case\n");
    }

    #[test]
    fn unit_eval_fd_dup_readwrite_heredoc_cmdsub_and_subshell_disambiguation() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        let mut cwd = "/work".to_string();
        seed_directory(&vfs, "/work").unwrap();
        let mut env = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::budget::ShellLimits::default(), None);
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let r1 = state
            .eval_script_str(
                r#"printf 'abcdef\n' > rw.txt
exec 3<>rw.txt
printf 'XY' >&3
read -u 3 rest_line
exec 3<&-

mkdir -p sub_dir
shortcut_file=$(< rw.txt)
shortcut_dir=$(< sub_dir)
shortcut_dir_rc="$?"

X=outer
inline_hs=$(X=inner cat <<< "$X:$(echo "$X")")

nested_hd=$(cat <<EOF
line1 \
continued
literal \\
next
EOF
)

sub_pair=$((echo s1); (echo s2))

printf 'rw=%s|%s\ndir=%s:%d\nhs=%s\nhd=%s\nsub=%s\n' \
  "$rest_line" "$shortcut_file" \
  "$shortcut_dir" "$shortcut_dir_rc" \
  "$inline_hs" \
  "$(printf '%s' "$nested_hd" | tr '\n' '|')" \
  "$(printf '%s' "$sub_pair" | tr '\n' '|')""#,
                "",
            )
            .unwrap();
        assert_eq!(r1.stderr, "");
        assert_eq!(r1.exit_code, 0);
        assert_eq!(
            r1.stdout,
            "rw=cdef|XYcdef\ndir=:0\nhs=outer:outer\nhd=line1 continued|literal \\|next\nsub=s1|s2\n"
        );

        let r2 = state
            .eval_script_str(
                r#"echo hi 2>bad_out.err >&0
rc_bad_out="$?"
cat 2>bad_in.err <&1
rc_bad_in="$?"
mv_target="1-"
echo hi 2>ambig_mv.err >&$mv_target
rc_ambig_mv="$?"
(( 1 / 0 )) 2>arith_div.err
rc_arith_div="$?"
printf 'rc=%d:%d:%d:%d|o=%s|i=%s|m=%s|a=%s\n' \
  "$rc_bad_out" "$rc_bad_in" "$rc_ambig_mv" "$rc_arith_div" \
  "$(cat bad_out.err)" "$(cat bad_in.err)" "$(cat ambig_mv.err)" "$(cat arith_div.err)""#,
                "",
            )
            .unwrap();
        assert_eq!(r2.exit_code, 0);
        assert_eq!(
            r2.stdout,
            "rc=1:1:1:1|o=shell: line 1: 0: Bad file descriptor|i=shell: line 3: 1: Bad file descriptor|m=shell: line 6: 1-: ambiguous redirect|a=shell: line 8: ((: 1 / 0 : division by 0 (error token is \"0 \")\n"
        );
    }

    #[test]
    fn command_substitution_shellopts_tracks_errexit_inheritance() {
        let (mut shell, _) = crate::shell::Shell::with_memory_fs();
        let result = shell
            .exec(
                r#"set -e
echo "$(echo "$SHELLOPTS")"
echo "$SHELLOPTS"
shopt -s inherit_errexit
echo "$(echo "$SHELLOPTS")"
"#,
            )
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            "braceexpand:hashall\nbraceexpand:errexit:hashall\nbraceexpand:errexit:hashall\n"
        );
    }

    #[test]
    fn unit_eval_conditional_test_tilde_and_errexit_parity() {
        let mut cwd = "/workspace".to_string();
        let mut env = BTreeMap::new();
        let fs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(fs.fuse());
        seed_directory(&fs, "/workspace").unwrap();
        let budget = ExecutionBudget::default();
        let cmds = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &cmds, false);

        let r1 = state
            .eval_script_str(
                r#"[[
  # comment inside conditional
  -n a &&
  ( "(" =~ [(] && ")" =~ [^]a(b] )
]]&& echo "multiline:ok"

[[ -e "" || -d "" || -r "" || "" -ef "" ]] && echo "empty:bad" || echo "empty:ok"
[ -e "" -o -d "" -o "" -ef "" ] && echo "posix_empty:bad" || echo "posix_empty:ok"

[[ ! ( 1/0 -eq 0 ) ]] 2>db_arith.err
printf 'db_arith=%d:%s\n' "$?" "$(cat db_arith.err)"

LC_CTYPE=en_US.UTF-8
[[ ! ( a == [[:alpha:]] ) ]] 2>db_loc.err
printf 'db_loc=%d:%s\n' "$?" "$(cat db_loc.err)"
unset LC_CTYPE

[[ -e /dev/fd/0 ]] 2>db_fd.err
printf 'db_fd=%d:%s\n' "$?" "$(cat db_fd.err)"

declare -n ref_unset=missing_var
scalar="hello"
declare -n ref_elem='scalar[-1]'
[[ ! -v ref_unset && -R ref_unset && -v 'scalar[-1]' && -v ref_elem && -v _ && ! -v '123' ]] && echo "var:ok"

side=0
arr=(10 20)
[ -z "nonempty" -a -v 'arr[side+=1]' ]
[ -n "nonempty" -o -v 'arr[side+=1]' ]
printf 'side=%d\n' "$side"

PWD=/custom/pwd
printf 'tilde_custom=%s\n' ~+/sub
unset PWD
printf 'tilde_unset=%s\n' ~+/sub
PWD=/workspace

set -e
if [[ -o errexit ]] && [ -o errexit ] && [[ $- == *e* ]]; then
  sub_off=$([[ -o errexit ]] && echo on || echo off):$([ -o errexit ] && echo on || echo off):$((-1)):$(echo "$-")
  shopt -s inherit_errexit
  sub_on=$([[ -o errexit ]] && echo on || echo off):$([ -o errexit ] && echo on || echo off)
  shopt -u inherit_errexit
  printf 'errexit=%s|%s\n' "$sub_off" "$sub_on"
fi"#,
                "",
            )
            .unwrap();
        assert_eq!(r1.stderr, "");
        assert_eq!(r1.exit_code, 0);
        assert_eq!(
            r1.stdout,
            "multiline:ok\nempty:ok\nposix_empty:ok\ndb_arith=1:[[: 1/0: division by 0 (error token is \"0\")\ndb_loc=1:\ndb_fd=0:\nvar:ok\nside=0\ntilde_custom=/custom/pwd/sub\ntilde_unset=~+/sub\nerrexit=off:off:-1:hB|on:on\n"
        );

        let r_nonempty_op = state.eval_script_str("[[ -z && -n = -n ]]", "").unwrap();
        assert_eq!(r_nonempty_op.exit_code, 0);
        assert!(state.eval_script_str("[[ ]]", "").is_err());
        assert!(state.eval_script_str("[[ a == ]]", "").is_err());
        assert!(state.eval_script_str("[[ -z a b ]]", "").is_err());
        assert!(state.eval_script_str("[[ a =~ (b\nc) ]]", "").is_err());
        assert!(state.eval_script_str("[[ -n a ]] extra", "").is_err());
    }

    #[test]
    fn source_resolves_proc_paths_in_the_filesystem() {
        let (mut shell, fs) = crate::shell::Shell::with_memory_fs();
        let path = "/proc/self/fd/3";
        let script = format!("source {path} 3<<<'echo descriptor'");
        let r = shell.exec(&script).unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr),
            (
                1,
                "",
                format!("shell: line 1: {path}: No such file or directory\n")
            )
        );
        seed_directory(&fs, &crate::vfs::dirname_posix_path(path)).unwrap();
        seed_file(&fs, path, b"echo file").unwrap();
        let r = shell.exec(&script).unwrap();
        assert_eq!(
            (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
            (0, "file\n", "")
        );
    }

    #[test]
    fn unit_eval_read_mapfile_callback_pipe_fd_and_diagnostic_parity() {
        let mut cwd = "/workspace".to_string();
        let mut env = BTreeMap::new();
        env.insert("LC_ALL".to_string(), "C".to_string());
        let vfs = crate::vfs::MemoryVfs::new();
        vfs.set_devices(crate::vfs::memory::Devices::None);
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/workspace").unwrap();
        seed_directory(&vfs, "/dev/fd").unwrap();
        seed_file(&vfs, "/dev/fd/3", b"cb_src() {\n  missing_cb_cmd\n}\n")
            .unwrap();
        let budget = ExecutionBudget::default();
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);

        let r = state
            .eval_script_str(
                r#"read -s val 2>e_term; printf 'term=%d:%s\n' "$?" "$(cat e_term)"
read -t0 -s val <<< "hi" 2>e_t0s; printf 't0s=%d:%s\n' "$?" "$(cat e_t0s)"
read -N 4 -n 2 exact_val <<< " a b"; printf 'exact=<%s>\n' "$exact_val"
read -n ' 0x0 ' v 2>e_hex1; read -n '-0x0' v 2>e_hex2; read -n '0x0' v 2>e_hex3
printf 'hex=%s|%s|%s\n' "$(cat e_hex1)" "$(cat e_hex2)" "$(cat e_hex3)"
read -t 4294967296 v <<< "ready"; printf 't_mask0=%d\n' "$?"
read -t 1.123456junk v <<< "ok\n"; printf 't_junk=%d:<%s>\n' "$?" "$v"
read -t ' 0' v 2>e_t_ws; printf 't_ws=%d:%s\n' "$?" "$(cat e_t_ws)"
read -t0 -u1 v 2>e_r1; printf 'r1=%d:%s\n' "$?" "$(cat e_r1)"
read -t.02 -u1 v 2>e_to1; printf 'to1=%d:%s\n' "$?" "$(cat e_to1)"
{ read -t0 -u3 v 3>/dev/null; printf 'null_t0=%d\n' "$?"; read -t.02 -u3 v 3>/dev/null 2>e_null_to; printf 'null_to=%d:%s\n' "$?" "$(cat e_null_to)"; }
{ { [ -p /dev/fd/3 ] && echo "pipe_fd3=yes"; v=OLD; read -t0 -u3 v; printf 'p_t0=%d:<%s>\n' "$?" "$v"; read -t.02 -u3 v; printf 'p_to=%d:<%s>\n' "$?" "$v"; } 3>&1 1>&4 | cat; } 4>&1
{ v=OLD; read -t1 -u1 v 2>e_peer; printf 'peer=%d:<%s>:%s\n' "$?" "$v" "$(cat e_peer)" >&2; } 2>peer_out | true
cat peer_out
mapfile -n 4294967296 a 2>e_mf_n; mapfile -c 4294967296 a 2>e_mf_c
printf 'mf_lim=%s|%s\n' "$(cat e_mf_n)" "$(cat e_mf_c)"
mapfile -tn1 -c1 -C $':\n)' a <<< $'one\ntwo\n' 2>e_mf_syn
printf 'mf_syn=<%s>:%s\n' "${a[*]}" "$(tr '\n' '|' < e_mf_syn)"
. /dev/fd/3 3<<'EOF'
cb_src() {
  missing_cb_cmd
}
EOF
mapfile -tn1 -c1 -C cb_src a <<< $'one\n' 2>e_mf_src
printf 'mf_src=<%s>:%s\n' "${a[*]}" "$(cat e_mf_src)"
$'bad\x1b[31m' 2>e_badcmd
printf 'badcmd=%d:%s\n' "$?" "$(cat e_badcmd)"
"#,
                "",
            )
            .unwrap();
        assert_eq!(
            r.stderr,
            "shell: line 11: read: descriptor readiness unavailable through this extension API\n"
        );
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            concat!(
                "term=1:shell: line 1: read: -s: terminal input capabilities unavailable through this extension API\n",
                "t0s=0:\n",
                "exact=< a>\n",
                "hex=shell: line 4: read:  0x0 : invalid number|shell: line 4: read: -0x0: invalid number|shell: line 4: read: 0x0: invalid hex number\n",
                "t_mask0=0\n",
                "t_junk=0:<okn>\n",
                "t_ws=1:shell: line 8: read:  0: invalid timeout specification\n",
                "r1=1:shell: line 9: read: descriptor readiness unavailable through this extension API\n",
                "to1=1:shell: line 10: read: descriptor timeout observation unavailable through this extension API\n",
                "null_t0=1\n",
                "null_to=1:shell: line 11: read: descriptor timeout observation unavailable through this extension API\n",
                "pipe_fd3=yes\n",
                "p_t0=1:<OLD>\n",
                "p_to=142:<>\n",
                "peer=1:<OLD>:shell: line 13: read: 1: read error: Bad file descriptor\n",
                "mf_lim=shell: line 15: mapfile: 4294967296: invalid line count|shell: line 15: mapfile: 4294967296: invalid callback quantum\n",
                "mf_syn=<one>:shell: stdin: line 18: syntax error near unexpected token `)'|shell: stdin: line 18: `) 0 'one''|\n",
                "mf_src=<one>:/dev/fd/3: line 2: missing_cb_cmd: command not found\n",
                "badcmd=127:shell: line 26: $'bad\\E[31m': command not found\n",
            )
        );
    }

    #[test]
    fn unit_eval_jobs_wait_negation_retirement_and_destination_parity() {
        let mut cwd = "/workspace".to_string();
        let mut env = BTreeMap::new();
        env.insert("LC_ALL".to_string(), "C".to_string());
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/workspace").unwrap();
        let budget = ExecutionBudget::default();
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let r = state
            .eval_script_str(
                r#"
set -e
! true & p1=$!
! false & p2=$!
: && ! true & p3=$!
: && ! false & p4=$!
: && ! { exit 7; } & p5=$!
set +e
wait "$p1"; s1=$?
wait "$p2"; s2=$?
wait "$p3"; s3=$?
wait "$p4"; s4=$?
wait "$p5"; s5=$?
printf 'neg=%d:%d:%d:%d:%d\n' "$s1" "$s2" "$s3" "$s4" "$s5"

{
  read -r bg_default &
  wait $!
  read -r fg_after
  printf 'bg_stdin=<%s>:<%s>\n' "${bg_default-UNSET}" "$fg_after"
} <<< $'first\nsecond\n'

{
  { read -r bg_dup0; printf 'bg_dup0=<%s>\n' "$bg_dup0"; } <&0 &
  wait $!
  read -r fg_dup0
  printf 'fg_dup0=<%s>\n' "$fg_dup0"
} <<< $'one\ntwo\n'

{
  exec 3<&0
  { read -r bg_fd3; printf 'bg_fd3=<%s>\n' "$bg_fd3"; } <&3 &
  wait $!
  read -r fg_fd3
  printf 'fg_fd3=<%s>\n' "$fg_fd3"
  exec 3<&-
} <<< $'alpha\nbeta\n'

( exit 9 ) & cpid=$!
(
  wait "$cpid" 2>e_sub_wait; sw=$?
  jobs > e_sub_jobs
  printf 'sub_wait=%d:%s|sub_jobs=%s\n' "$sw" "$(cat e_sub_wait)" "$(cat e_sub_jobs)"
)
wait "$cpid"; pw=$?
printf 'parent_wait=%d\n' "$pw"

shopt -s lastpipe
( exit 11 ) & lpid=$!
printf 'go\n' | { wait "$lpid"; lw=$?; }
jobs > e_lp_jobs
printf 'lastpipe=%d:<%s>\n' "$lw" "$(cat e_lp_jobs)"
shopt -u lastpipe

( exit 7 ) & j1=$!
wait "$j1"
:
who=old
wait -n -p who "$j1"; nr_st=$?
printf 'no_retire=%d:<%s>\n' "$nr_st" "${who+x}"
wait

( exit 7 ) & k1=$!
wait "$k1"
(:)
who=old
wait -n -p who "$k1"; sr_st=$?
printf 'sub_retire=%d:<%s>\n' "$sr_st" "${who+x}"
wait

( exit 17 ) & s_pid=$!
wait "$s_pid"
( exit 23 ) & a_pid=$!
wait -n -p win1 "$s_pid" "$a_pid"; w1=$?
wait -n -p win2 "$a_pid"; w2=$?
printf 'saved_prepass=%d:%s|%d:%s\n' "$w1" "$win1" "$w2" "$win2"

arr=(keep0 keep1)
wait -n -p 'arr[1]'; we=$?
printf 'arr_keep=%d:<%s>:<%s>\n' "$we" "${arr[0]}" "${arr[1]}"
scalar=OLD
wait -n -p scalar; ws=$?
printf 'scalar_unset=%d:%s\n' "$ws" "${scalar+SET}"
wait -p 'bad-name' -Z 2>e_order; wo=$?
printf 'order=%d:%s\n' "$wo" "$(tr '\n' '|' < e_order)"
( exit 5 ) & fpid=$!
wait "$fpid"
(:)
wait " +$fpid" 2>e_flex; wf=$?
wait -n -p fwin " +$fpid"; wfn=$?
printf 'flex=%d:%s|%d:%s\n' "$wf" "$(cat e_flex)" "$wfn" "$fwin"
"#,
                "",
            )
            .unwrap();
        assert_eq!(r.stderr, "");
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            concat!(
                "neg=0:1:1:0:7\n",
                "bg_stdin=<UNSET>:<first>\n",
                "bg_dup0=<one>\n",
                "fg_dup0=<two>\n",
                "bg_fd3=<alpha>\n",
                "fg_fd3=<beta>\n",
                "sub_wait=127:shell: line 41: wait: pid 1009 is not a child of this shell|sub_jobs=[1]+  Running                 ( exit 9 ) &\n",
                "parent_wait=9\n",
                "lastpipe=11:<>\n",
                "no_retire=127:<>\n",
                "sub_retire=7:<x>\n",
                "saved_prepass=17:1013|23:1014\n",
                "arr_keep=127:<keep0>:<keep1>\n",
                "scalar_unset=127:\n",
                "order=2:shell: line 84: wait: -Z: invalid option|wait: usage: wait [-fn] [-p var] [id ...]|\n",
                "flex=1:shell: line 89: wait: ` +1015': not a pid or valid job spec|5:1015\n",
            )
        );
    }

    #[test]
    fn unit_eval_source_dot_eval_command_syntax_locale_and_bounds_parity() {
        let mut cwd = "/workspace".to_string();
        let mut env = BTreeMap::new();
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/workspace").unwrap();
        let budget = ExecutionBudget::default();
        let custom = BTreeMap::new();
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        let r = state
            .eval_script_str(
                r#"
mkdir -p /workspace/sd
cd /workspace/sd

printf '%s\n' 'set -- changed' > set_lib.sh
set -- orig
. ./set_lib.sh arg1
printf 'top_set=%s\n' "$1"

fn_set() {
  set -- fn_orig
  . ./set_lib.sh arg1
  printf 'fn_set=%s\n' "$1"
}
fn_set

printf '%s\n' 'printf "seen=%s\n" "${P-unset}"' > p_lib.sh
P=outer
P=inner . ./p_lib.sh
printf 'bash_dot_after=%s\n' "$P"
P=inner eval 'printf "eval_seen=%s\n" "$P"'
printf 'bash_eval_after=%s\n' "$P"

sh -c '
  P=outer
  P=inner . ./p_lib.sh
  printf "sh_dot_after=%s\n" "$P"
  P=outer
  P=inner command . ./p_lib.sh
  printf "sh_cmd_dot_after=%s\n" "$P"
'

printf '%s\n' 'LATE=kept' 'if true; then' > late_bad.sh
( . ./late_bad.sh ) 2>e_dot_eof; d_st=$?
printf 'dot_eof=%d:%s\n' "$d_st" "$(tr '\n' '|' < e_dot_eof)"

( eval $'EVAL_KEEP=1\n(\necho nope' ) 2>e_eval_eof; e_st=$?
printf 'eval_eof=%d:%s\n' "$e_st" "$(tr '\n' '|' < e_eval_eof)"

LC_ALL=C eval $'c_val=$\'\\u00e9\\U000003a9\\U0001f600\\u0041\''
LC_ALL=en_US.UTF-8 eval $'u_val=$\'\\u00e9\''
printf 'locale=%s|%s\n' "$c_val" "$u_val"
"#,
                "",
            )
            .unwrap();
        assert_eq!(r.stderr, "");
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            concat!(
                "top_set=changed\n",
                "fn_set=fn_orig\n",
                "seen=inner\n",
                "bash_dot_after=outer\n",
                "eval_seen=inner\n",
                "bash_eval_after=outer\n",
                "seen=inner\n",
                "sh_dot_after=inner\n",
                "seen=inner\n",
                "sh_cmd_dot_after=outer\n",
                "dot_eof=2:./late_bad.sh: line 3: syntax error: unexpected end of file from `if' command on line 2|\n",
                "eval_eof=2:shell: eval: line 40: syntax error: unexpected end of file|\n",
                "locale=\\u00E9\\u03A9\\U0001F600A|\u{00e9}\n",
            )
        );

        let mut lim = crate::ShellLimits::default();
        lim.max_source_bytes = 20;
        let budget_lim = ExecutionBudget::new(lim, None);
        drop(state);
        let mut state_lim = EvalState::new(&mut cwd, &mut env, &view, &budget_lim, &custom, false);
        let err = state_lim
            .eval_script_str("eval 'VALUE=12345678901234567890'", "")
            .unwrap_err();
        assert!(
            matches!(err, EvalError::Budget(ref msg) if msg.contains("Shell limit exceeded: maxSourceBytes")),
            "unexpected err: {err:?}"
        );
    }

    #[test]
    fn unit_eval_invocation_closure_sh_discovery_modes_options_parity() {
        let vfs = crate::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/work/bin").unwrap();
        seed_directory(&vfs, "/tmp").unwrap();
        seed_file(&vfs, "/work/bin/tool", b"#!/bin/sh\nprintf 'tool:%s\\n' \"$1\"\n")
            .unwrap();
        run_fuse_future(setattr_fuse_path(&vfs.fuse(), b"/work/bin/tool", &FuseAttributes { mode: Some(0o755), ..Default::default() }, &Default::default())).unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();
        env.insert("PATH".to_string(), "".to_string());
        env.insert("LC_ALL".to_string(), "C".to_string());
        let custom = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::ShellLimits::default(), None);
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        state.script_name = Some("shell".to_string());

        let r = state
            .eval_script_str(
                r#"
VALUE=old; VALUE=new export OTHER=ok; printf 'bash_exp=%s:%s\n' "$VALUE" "$OTHER"
VALUE=old; VALUE=new command export VALUE; printf 'bash_cmd_exp=%s\n' "$VALUE"
sh -c 'VALUE=old; VALUE=new export OTHER=ok; printf "sh_exp=%s:%s\n" "$VALUE" "$OTHER"' sh
sh -c 'VALUE=old; VALUE=new command export OTHER=ok; printf "sh_cmd_exp=%s:%s\n" "$VALUE" "$OTHER"' sh
sh -c 'VALUE=old; VALUE=new command unset VALUE; printf "sh_cmd_unset=%s\n" "${VALUE-unset}"' sh
sh -c 'export() { :; }' sh 2>/tmp/sh_fn_err; printf 'sh_fn=%s:%s\n' "$?" "$(cat /tmp/sh_fn_err)"
sh -c 'readonly LOCK=1; LOCK=2 : >/work/m1' sh 2>/tmp/sh_ro_err; printf 'sh_ro=%s:%s:%s\n' "$?" "$(test -e /work/m1 && echo yes || echo no)" "$(cat /tmp/sh_ro_err)"
sh -c 'PATH=bin; printf "sh_disc=%s|%s\n" "$(command -v tool)" "$(type -p tool)"' sh
bash -c 'PATH=bin; printf "bash_disc=%s|%s\n" "$(command -v tool)" "$(type -p tool)"' bash
bash -c ': >/work/b1
)
: >/work/b2' named 2>/tmp/c_syn_err; printf 'c_syn=%s:%s:%s\n' "$?" "$(test -e /work/b1 && echo yes || echo no)" "$(tr '\n' '|' </tmp/c_syn_err)"
printf 'read -r v\nhello world\nprintf "stdin_rd=[%%s]\\n" "$v"\n' | bash -s
bash -o noclobber -c '[[ -o noclobber ]]; printf "opt_c=%s\n" "$?"'
"#,
                "",
            )
            .unwrap();
        assert_eq!(r.stderr, "");
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            concat!(
                "bash_exp=old:ok\n",
                "bash_cmd_exp=new\n",
                "sh_exp=new:ok\n",
                "sh_cmd_exp=old:ok\n",
                "sh_cmd_unset=unset\n",
                "sh_fn=2:sh: line 1: `export': is a special builtin\n",
                "sh_ro=127:no:sh: line 1: LOCK: readonly variable\n",
                "sh_disc=/work/bin/tool|/work/bin/tool\n",
                "bash_disc=bin/tool|bin/tool\n",
                "c_syn=2:yes:named: -c: line 2: syntax error near unexpected token `)'|named: -c: line 2: `)'|\n",
                "stdin_rd=[hello world]\n",
                "opt_c=0\n",
            )
        );
    }

    #[test]
    fn test_errexit_native_expanded_gaps_bounds_and_env_split_parity() {
        let vfs = crate::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/work").unwrap();
        seed_directory(&vfs, "/tmp").unwrap();
        seed_file(&vfs, "/work/plain_file", b"x").unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();
        let custom = BTreeMap::new();
        let budget = ExecutionBudget::new(crate::ShellLimits::default(), None);
        let mut state = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
        state.script_name = Some("shell".to_string());

        let r = state
            .eval_script_units(
                r#"
(set -e; { false && true; }; printf 'grp=%s\n' "$?")
(set -e; for v in a; do false && true; done; printf 'for=%s\n' "$?")
(set -e; f() { false && true; printf 'fn=%s\n' "$?"; }; f)
(set -e; ! true; printf 'neg=%s\n' "$?")
(set -e; { true; } 2>/tmp/r1 > /work/missing/out; printf 'BAD\n'); printf 'redir_miss=%s:%s\n' "$?" "$(cat /tmp/r1)"
(set -e; { true; } 2>/tmp/r2 > /work/plain_file/out; printf 'BAD\n'); printf 'redir_notdir=%s:%s\n' "$?" "$(cat /tmp/r2)"
sh -c 'set -e; v=$(false; printf sub); printf "BAD:%s\n" "$v"'; printf 'posix_sub=%s\n' "$?"
set -o inherit_errexit 2>/tmp/set_inv; printf 'set_inv=%s:%s\n' "$?" "$(cat /tmp/set_inv)"
set -o xtrace 2>/tmp/set_unsup; printf 'set_unsup=%s:%s\n' "$?" "$(cat /tmp/set_unsup)"
LOOP='-S ${LOOP}' env -S '${LOOP}' 2>/tmp/env_loop; printf 'env_loop=%s:%s\n' "$?" "$(cat /tmp/env_loop)"
"#,
                &mut String::new(),
            )
            .unwrap();
        assert_eq!(r.stderr, "");
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            r.stdout,
            concat!(
                "grp=1\n",
                "for=1\n",
                "fn=1\n",
                "neg=1\n",
                "redir_miss=1:shell: line 6: /work/missing/out: No such file or directory\n",
                "redir_notdir=1:shell: line 7: /work/plain_file/out: Not a directory\n",
                "posix_sub=1\n",
                "set_inv=2:shell: line 9: set: inherit_errexit: invalid option name\n",
                "set_unsup=1:shell: line 10: set: xtrace: unsupported shell option\n",
                "env_loop=125:env: split-string expansion limit exceeded (32)\n",
            )
        );

        // Check maxOutputBytes across pipeline intermediate stage
        {
            let mut lim = crate::ShellLimits::default();
            lim.max_output_bytes = 7;
            let b = ExecutionBudget::new(lim, None);
            let mut c = "/work".to_string();
            let mut e = BTreeMap::new();
            let mut st = EvalState::new(&mut c, &mut e, &view, &b, &custom, false);
            let err = st
                .eval_script_str("set -e; env -i printf 1234 | cat", "")
                .unwrap_err();
            assert!(format!("{err:?}").contains("maxOutputBytes"));
        }
        // Check maxExpansionBytes working-memory bound on parameter trim
        {
            let mut lim = crate::ShellLimits::default();
            lim.max_expansion_bytes = 256;
            let b = ExecutionBudget::new(lim, None);
            let mut c = "/work".to_string();
            let mut e = BTreeMap::new();
            let mut st = EvalState::new(&mut c, &mut e, &view, &b, &custom, false);
            let val = "a".repeat(200);
            let err = st
                .eval_script_str(&format!("v={val}; printf '%s' \"${{v#a*}}\""), "")
                .unwrap_err();
            assert!(format!("{err:?}").contains("maxExpansionBytes"));
        }
    }

    #[test]
    fn unit_eval_extglob_fatal_diagnostics_file_shortcut_and_pipestatus_parity() {
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/work").unwrap();
        let budget = ExecutionBudget::default();
        let custom = BTreeMap::new();

        // 1. Fresh shell PIPESTATUS is empty before any command runs
        {
            let (mut sh, _) = crate::Shell::with_memory_fs();
            sh.set_cwd("/work");
            let out = sh
                .exec("printf 'before=<%s>\\n' \"${PIPESTATUS[*]}\"")
                .unwrap();
            assert_eq!(out.exit_code, 0);
            assert_eq!(out.stdout, "before=<>\n");
        }

        // 2. Parse-time extglob affects subsequent lines after shopt -s / -u extglob
        {
            let mut st = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
            let r = st
                .eval_script_str(
                    "x=\"\"\nprintf '<%s>|<%s>\\n' \"${x//o/X}\" \"${x/#foo/X}\"\nshopt -s extglob\necho @(a|b)\nshopt -u extglob\necho @(a|b)",
                    "",
                )
                .unwrap();
            assert_eq!(r.exit_code, 2);
            assert_eq!(r.stdout, "<>|<>\n@(a|b)\n");
            assert_eq!(
                r.stderr,
                "shell: -c: line 6: syntax error near unexpected token `('\nshell: -c: line 6: `echo @(a|b)'\n"
            );
        }

        // 3. Inline input expansion error isolates for external commands vs aborts for builtins
        {
            let mut c1 = "/work".to_string();
            let mut e1 = BTreeMap::new();
            let mut st1 = EvalState::new(&mut c1, &mut e1, &view, &budget, &custom, false);
            let r1 = st1
                .eval_script_str(
                    "cat <<<\"${missing:?stop}\"\nprintf 'status=%d\\n' \"$?\"",
                    "",
                )
                .unwrap();
            assert_eq!(r1.exit_code, 0);
            assert_eq!(r1.stdout, "status=127\n");
            assert_eq!(r1.stderr, "shell: line 1: missing: stop\n");

            let mut c2 = "/work".to_string();
            let mut e2 = BTreeMap::new();
            let mut st2 = EvalState::new(&mut c2, &mut e2, &view, &budget, &custom, false);
            let r2 = st2
                .eval_script_str(": <<<\"${missing:?stop}\"\necho after", "")
                .unwrap();
            assert_eq!(r2.exit_code, 127);
            assert_eq!(r2.stdout, "");
            assert_eq!(r2.stderr, "shell: line 1: missing: stop\n");
        }
    }

    #[test]
    fn unit_eval_deferred_heredoc_integer_nounset_and_local_array_parity() {
        let vfs = crate::vfs::MemoryVfs::new();
        let view: Arc<dyn FuseFileSystem> = Arc::new(vfs.fuse());
        seed_directory(&vfs, "/work").unwrap();
        let budget = ExecutionBudget::default();
        let custom = BTreeMap::new();

        // 1. Deferred heredoc: syntax error in $(...) aborts before earlier command in substitution, while malformed backtick sets $?=2 and continues
        {
            let mut cwd = "/work".to_string();
            let mut env = BTreeMap::new();
            let mut st = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
            let r = st
                .eval_script_str(
                    ": >before\ncat <<EOF\n$(: >inside; (\nEOF\nprintf 'cat=%d\\n' \"$?\"\n: >after",
                    "",
                )
                .unwrap();
            assert_eq!(r.exit_code, 0);
            assert_eq!(r.stdout, "cat=1\n");
            assert_eq!(
                r.stderr,
                "shell: command substitution: line 4: unexpected EOF while looking for matching `)'\n"
            );
            assert!(stat_fuse_path(&vfs.fuse(), b"/work/before", &Default::default()).is_ok());
            assert!(!stat_fuse_path(&vfs.fuse(), b"/work/inside", &Default::default()).is_ok());
            assert!(stat_fuse_path(&vfs.fuse(), b"/work/after", &Default::default()).is_ok());

            let mut cwd2 = "/work".to_string();
            let mut env2 = BTreeMap::new();
            let mut st2 = EvalState::new(&mut cwd2, &mut env2, &view, &budget, &custom, false);
            let r2 = st2
                .eval_script_str("cat <<EOF\n`echo hi; (` status:$?\nEOF\n", "")
                .unwrap();
            assert_eq!(r2.exit_code, 0);
            assert_eq!(r2.stdout, " status:2\n");
            assert_eq!(
                r2.stderr,
                "shell: command substitution: line 2: syntax error: unexpected end of file\n"
            );
        }

        // 2. Integer nounset: 127 in parent shell, 1 in isolated subshell / command substitution
        {
            let mut cwd = "/work".to_string();
            let mut env = BTreeMap::new();
            let mut st = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
            let r = st
                .eval_script_str(
                    "set -u\ndeclare -i n=missing || echo recovered\necho unreachable",
                    "",
                )
                .unwrap();
            assert_eq!(r.exit_code, 127);
            assert_eq!(r.stdout, "");
            assert_eq!(r.stderr, "shell: line 2: missing: unbound variable\n");

            let mut cwd2 = "/work".to_string();
            let mut env2 = BTreeMap::new();
            let mut st2 = EvalState::new(&mut cwd2, &mut env2, &view, &budget, &custom, false);
            let r2 = st2
                .eval_script_str(
                    "set -u\nn=$(declare -i n=missing; echo unreachable); echo status:$?\necho parent",
                    "",
                )
                .unwrap();
            assert_eq!(r2.exit_code, 0);
            assert_eq!(r2.stdout, "status:1\nparent\n");
            assert_eq!(r2.stderr, "shell: line 2: missing: unbound variable\n");
        }

        // 3. Arithmetic quotes, recursive variable syntax errors, and local array attributes
        {
            let mut cwd = "/work".to_string();
            let mut env = BTreeMap::new();
            let mut st = EvalState::new(&mut cwd, &mut env, &view, &budget, &custom, false);
            let r = st
                .eval_script_str(
                    "(( '5' == 5 )); echo $?\na=0; b=\"foo bar\"; (( a++, x = b )); echo \"a=$a\"\narr=(); set -a; readonly arr=9; declare -p arr; set +a\narr2=(x y); f() { local -u arr2+=new; declare -p arr2; }; f\nfunction time { :; }; type -t time",
                    "",
                )
                .unwrap();
            assert_eq!(r.exit_code, 0);
            assert_eq!(
                r.stdout,
                "1\na=1\ndeclare -arx arr=([0]=\"9\")\ndeclare -u arr2=\"NEW\"\nkeyword\n"
            );
            assert_eq!(
                r.stderr,
                "shell: line 1: ((: '5' == 5 : syntax error: operand expected (error token is \"'5' == 5 \")\nshell: line 2: ((: foo bar: arithmetic syntax error in expression (error token is \"bar\")\n"
            );
        }
    }
}
