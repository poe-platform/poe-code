use super::pattern_locale::PatternLocale;
use crate::commands::search::regex_captures;
use crate::shell::expand::{
    apply_var_attributes, eval_arith, glob_match_ext, is_c_locale, resolve_nameref_base, sync_array_metadata,
    write_dynamic_variable,
};
use crate::budget::ExecutionBudget;
use crate::vfs::{FileStat, VfsEntryKind, bytes_to_stream_string, resolve_posix_path, stream_string_to_bytes};
use crate::vfs::fuse::FuseFileSystem;
use crate::vfs::fuse_runtime::{resolve_fuse_path, stat_fuse_path};
use crate::vfs::path::absolute_operand;
use safe_bash_byte_codec_engine::escapes;
use safe_bash_command_printf::parse_integer;
use std::collections::BTreeMap;

#[derive(Debug, Clone)]
pub struct BuiltinOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

pub(super) fn shell_stat(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow_final: bool,
) -> Result<FileStat, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = follow_final;
    stat_fuse_path(fs, &stream_string_to_bytes(path), &options).map(|stat| stat.metadata)
}

fn canonical_path(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, path: &str) -> Result<String, String> {
    let mut resolved = resolve_fuse_path(fs, &stream_string_to_bytes(path), &budget.fuse_path_options(path)?)?;
    resolved.forget()?;
    Ok(bytes_to_stream_string(&resolved.canonical_path))
}

pub(super) fn same_file(cwd: &str, left: &str, right: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> bool {
    let resolve = |operand: &str| {
        let path = absolute_operand(cwd, operand);
        resolve_fuse_path(fs, &stream_string_to_bytes(&path), &budget.fuse_path_options(&path)?)
    };
    let Ok(mut left) = resolve(left) else { return false; };
    let Ok(mut right) = resolve(right) else { return false; };
    let same = match (&left.entry.stat.metadata.identity, &right.entry.stat.metadata.identity) {
        (Some(a), Some(b)) => a == b,
        _ => left.entry.ino == right.entry.ino,
    };
    let released = right.forget().and(left.forget());
    same && released.is_ok()
}

pub(super) fn pwd(
    args: &[String],
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    external: Option<&str>,
) -> BuiltinOutcome {
    let posix = env.contains_key("POSIXLY_CORRECT");
    let mut physical = if external.is_some() {
        !posix
    } else {
        env.get("\0set_physical").is_some_and(|value| value == "1")
    };
    let mut ignored = false;
    let mut out = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    for (i, arg) in args.iter().enumerate() {
        if arg == "--" {
            ignored |= i + 1 < args.len();
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            ignored = true;
            if external.is_none() || posix {
                break;
            }
            continue;
        }
        if external.is_none() && arg == "--help" {
            out.exit_code = 2;
            out.stdout = concat!(
                "pwd: pwd [-LP]\n",
                "    Print the name of the current working directory.\n",
                "    \n",
                "    Options:\n",
                "      -L\tprint the value of $PWD if it names the current working\n",
                "    \t\tdirectory\n",
                "      -P\tprint the physical directory, without any symbolic links\n",
                "    \n",
                "    By default, `pwd' behaves as if `-L' were specified.\n",
                "    \n",
                "    Exit Status:\n",
                "    Returns 0 unless an invalid option is given or the current directory\n",
                "    cannot be read.\n",
            )
            .into();
            return out;
        }
        let mut diagnostic = None;
        if external.is_some()
            && let Some(long) = arg.strip_prefix("--")
        {
            let name = long.split('=').next().unwrap_or(long);
            if let Some(option) = ["logical", "physical", "help", "version"]
                .iter()
                .find(|option| !name.is_empty() && option.starts_with(name))
            {
                if long.contains('=') {
                    diagnostic = Some(format!("option '--{option}' doesn't allow an argument"));
                } else if matches!(*option, "help" | "version") {
                    return crate::commands::coreutils::gnu_information_sync(
                        "pwd",
                        &[format!("--{option}")],
                        posix,
                    )
                    .expect("pwd has GNU information metadata");
                } else {
                    physical = *option == "physical";
                }
            } else {
                diagnostic = Some(format!("unrecognized option '{arg}'"));
            }
        } else {
            for ch in arg[1..].chars() {
                match ch {
                    'L' => physical = false,
                    'P' => physical = true,
                    _ => {
                        diagnostic = Some(if external.is_some() {
                            format!("invalid option -- '{ch}'")
                        } else {
                            format!("-{ch}: invalid option")
                        });
                        break;
                    }
                }
            }
        }
        if let Some(message) = diagnostic {
            if let Some(name) = external {
                out.exit_code = 1;
                out.stderr =
                    format!("{name}: {message}\nTry '{name} --help' for more information.\n");
            } else {
                out.exit_code = 2;
                out.stderr = format!("pwd: {message}\npwd: usage: pwd [-LP]\n");
            }
            return out;
        }
    }
    if let Some(name) = external {
        if ignored {
            out.stderr = format!("{name}: ignoring non-option arguments\n");
        }
        if !physical
            && let Some(logical) = env.get("PWD")
            && logical.starts_with('/')
            && !logical.split('/').any(|s| matches!(s, "." | ".."))
            && same_file("/", logical, cwd, fs, budget)
        {
            out.stdout = format!("{logical}\n");
            return out;
        }
    }
    let path = if physical || external.is_some() {
        canonical_path(fs, budget, cwd)
    } else {
        Ok(cwd.to_owned())
    };
    match path {
        Ok(path) => out.stdout = format!("{path}\n"),
        Err(e) => {
            let message = if e.starts_with("ENOENT") {
                if external.is_some() {
                    "couldn't find directory entry in '..' with matching i-node"
                } else {
                    "error retrieving current directory: getcwd: cannot access parent directories: No such file or directory"
                }
            } else {
                &e
            };
            out.stderr
                .push_str(&format!("{}: {message}\n", external.unwrap_or("pwd")));
            out.exit_code = 1;
        }
    }
    out
}

pub fn try_run_builtin(
    cmd: &str,
    args: &[String],
    _stdin: &mut String,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Option<BuiltinOutcome> {
    match cmd {
        ":" | "true" => Some(BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        }),
        "false" => Some(BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        }),
        "pwd" => Some(pwd(args, cwd, env, fs, budget, None)),
        "cd" => Some(builtin_cd("cd", args, false, cwd, env, fs, budget)),
        "pushd" | "popd" | "dirs" => Some(builtin_directory_stack(cmd, args, cwd, env, fs, budget)),
        "echo" => {
            let mut newline = true;
            let mut interpret_escapes = env.get("\0shopt_xpg_echo").is_some_and(|v| v == "1");
            let mut idx = 0usize;
            while idx < args.len() {
                let arg = &args[idx];
                if arg.starts_with('-')
                    && arg.len() > 1
                    && arg[1..].chars().all(|c| matches!(c, 'n' | 'e' | 'E'))
                {
                    for c in arg[1..].chars() {
                        match c {
                            'n' => newline = false,
                            'e' => interpret_escapes = true,
                            'E' => interpret_escapes = false,
                            _ => {}
                        }
                    }
                    idx += 1;
                } else {
                    break;
                }
            }
            let raw = args[idx..].join(" ");
            let mut body = if interpret_escapes {
                let decoded = escapes::decode(
                    &crate::vfs::stream_string_to_bytes(&raw),
                    usize::MAX,
                    escapes::Options {
                        zero_octal: true,
                        unicode: Some(!is_c_locale(env)),
                        ..Default::default()
                    },
                );
                newline &= !decoded.stop;
                crate::vfs::bytes_to_stream_string(&decoded.bytes)
            } else {
                raw
            };
            if newline {
                body.push('\n');
            }
            Some(BuiltinOutcome {
                stdout: body,
                stderr: String::new(),
                exit_code: 0,
            })
        }
        "printf" => Some(builtin_printf(args, env)),
        "test" | "[" | "[[" => Some(builtin_test(cmd, args, cwd, env, fs, budget)),
        "umask" => Some(builtin_umask(args, env)),
        "hash" => Some(builtin_hash(args, cwd, env, fs, budget)),
        "let" => {
            if args.first().map(|s| s.as_str()) == Some("--help") {
                return Some(BuiltinOutcome {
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
                return Some(BuiltinOutcome {
                    stdout: String::new(),
                    stderr: "let: expression expected\n".to_string(),
                    exit_code: 1,
                });
            }
            let mut last = 0i64;
            for arg in &args[offset..] {
                match eval_arith(arg, env) {
                    Ok(v) => last = v,
                    Err(e) => {
                        let clean = e.strip_prefix("__nounset__").unwrap_or(&e);
                        return Some(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!("let: {clean}\n"),
                            exit_code: 1,
                        });
                    }
                }
            }
            Some(BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: if last == 0 { 1 } else { 0 },
            })
        }
        _ => None,
    }
}

pub(super) const WATCH_STACK_CWD: &str = "\0watch_stack_cwd";

fn directory_diagnostic(fragments: &[&str], maximum: usize) -> String {
    let bytes = fragments
        .iter()
        .fold(0usize, |bytes, part| bytes.saturating_add(part.len()));
    let suffix = if bytes > maximum {
        &" [truncated]"[..maximum.min(12)]
    } else {
        ""
    };
    let mut remaining = maximum - suffix.len();
    let mut diagnostic = String::new();
    for fragment in fragments {
        let end = fragment.floor_char_boundary(fragment.len().min(remaining));
        diagnostic.push_str(&fragment[..end]);
        remaining -= end;
        if end < fragment.len() {
            break;
        }
    }
    diagnostic.push_str(suffix);
    diagnostic.push('\n');
    diagnostic
}

fn builtin_cd(
    invoked: &str,
    args: &[String],
    skip_opts: bool,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut physical = env.get("\0set_physical").is_some_and(|value| value == "1");
    let mut offset = 0usize;
    if !skip_opts {
        while offset < args.len() {
            let option = &args[offset];
            if option == "--" {
                offset += 1;
                break;
            }
            if !option.starts_with('-') || option == "-" {
                break;
            }
            for flag in option[1..].chars() {
                if flag == 'L' || flag == 'P' {
                    physical = flag == 'P';
                } else {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!("cd: -{flag}: invalid option\n"),
                        exit_code: 2,
                    };
                }
            }
            offset += 1;
        }
    }
    if args.len().saturating_sub(offset) > 1 {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{invoked}: too many arguments\n"),
            exit_code: 1,
        };
    }
    let operand = args.get(offset).map(|s| s.as_str());
    let target = match operand {
        Some("-") => match env.get("OLDPWD") {
            Some(old) => old.as_str(),
            None => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{invoked}: OLDPWD not set\n"),
                    exit_code: 1,
                };
            }
        },
        Some(t) => t,
        None => match env.get("HOME") {
            Some(home) => home.as_str(),
            None => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{invoked}: HOME not set\n"),
                    exit_code: 1,
                };
            }
        },
    };

    if target.len() > budget.limits.max_cd_path_bytes {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{invoked}: path byte limit exceeded\n"),
            exit_code: 1,
        };
    }
    let probe_target = if target.is_empty() {
        "."
    } else {
        target
    };
    let remaining = std::cell::Cell::new(budget.limits.max_cd_work);
    let remaining_probes = std::cell::Cell::new(budget.limits.max_cd_probes);
    let charge = |amount: usize| -> Result<(), &'static str> {
        let left = remaining.get().checked_sub(amount)
            .ok_or("helper work limit exceeded")?;
        remaining.set(left);
        Ok(())
    };
    let result = (|| {
        charge(target.len())?;
        if !probe_target.starts_with('/') {
            charge(cwd.len())?;
        }
        let check_logical_parents = |raw_path: &str| -> Result<(), &'static str> {
            let mut comps: Vec<&str> = Vec::new();
            for comp in raw_path.split('/') {
                charge(1)?;
                if comp == ".." {
                    charge(raw_path.len().saturating_add(1))?;
                    let parent = if comps.is_empty() {
                        "/".to_string()
                    } else {
                        format!("/{}", comps.join("/"))
                    };
                    match shell_stat(fs, budget, &parent, true) {
                        Ok(stat) if stat.kind == VfsEntryKind::Directory => {}
                        Ok(_) => return Err("Not a directory"),
                        Err(_) => return Err("No such file or directory"),
                    }
                    comps.pop();
                } else if !comp.is_empty() && comp != "." {
                    comps.push(comp);
                }
            }
            Ok(())
        };

        let eligible_cdpath = !probe_target.starts_with('/')
            && probe_target != "."
            && probe_target != ".."
            && !probe_target.starts_with("./")
            && !probe_target.starts_with("../");

        let lookup = |path: &str, component: &str| -> Result<String, &'static str> {
            let left = remaining_probes.get().checked_sub(1)
                .ok_or("probe limit exceeded")?;
            remaining_probes.set(left);
            let path = if path.is_empty() { "." } else { path };
            let prefix_len = if path.starts_with('/') || component.starts_with('/') {
                0
            } else if cwd == "/" {
                1
            } else {
                cwd.len().saturating_add(1)
            };
            let raw_len = prefix_len.saturating_add(component.len())
                .saturating_add(usize::from(!component.is_empty()))
                .saturating_add(path.len());
            // Charge construction and normalization before allocating either path.
            charge(raw_len.saturating_mul(2))?;
            let raw = if path.starts_with('/') {
                path.to_string()
            } else if component.starts_with('/') {
                format!("{component}/{path}")
            } else {
                let prefix = if cwd == "/" { "" } else { cwd.as_str() };
                if component.is_empty() {
                    format!("{prefix}/{path}")
                } else {
                    format!("{prefix}/{component}/{path}")
                }
            };
            if !physical {
                check_logical_parents(&raw)?;
            }
            let candidate = if physical {
                charge(1)?;
                canonical_path(fs, budget, &raw).map_err(|error| {
                    if error.starts_with("ENOTDIR") {
                        "Not a directory"
                    } else if error.starts_with("ELOOP") {
                        "Too many levels of symbolic links"
                    } else {
                        "No such file or directory"
                    }
                })?
            } else {
                resolve_posix_path(cwd, &raw)
            };
            charge(candidate.len().saturating_add(1))?;
            match shell_stat(fs, budget, &candidate, true) {
                Ok(stat) if stat.kind == VfsEntryKind::Directory => Ok(candidate),
                Ok(_) => Err("Not a directory"),
                Err(_) => Err("No such file or directory"),
            }
        };

        if eligible_cdpath
            && let Some(cdpath) = env.get("CDPATH")
            && !cdpath.is_empty()
        {
            charge(cdpath.len())?;
            if cdpath.split(':').nth(budget.limits.max_cd_path_components).is_some() {
                return Err("CDPATH component limit exceeded");
            }
            for component in cdpath.split(':') {
                match lookup(probe_target, component) {
                    Ok(candidate) => {
                        let printed = if component.is_empty() {
                            None
                        } else if physical {
                            Some(format!(
                                "{component}{}{probe_target}",
                                if component.ends_with('/') { "" } else { "/" },
                            ))
                        } else {
                            Some(candidate.clone())
                        };
                        return Ok((candidate, printed));
                    }
                    // A quota failure must not become a CDPATH miss or trigger fallback.
                    Err(reason @ ("helper work limit exceeded" | "probe limit exceeded")) => return Err(reason),
                    Err(_) => {}
                }
            }
        }

        let mut result = lookup(probe_target, "").map(|path| (path, None));
        if result.is_err() && !matches!(result, Err("helper work limit exceeded" | "probe limit exceeded"))
            && env.get("\0shopt_cdable_vars").is_some_and(|v| v == "1")
            && target
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
            && target.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            && let Some(value) = env.get(resolve_nameref_base(target, env))
        {
            result = lookup(value, "").map(|path| (path, Some(value.clone())));
        }
        result
    })();
    let (resolved, printed_from_cdpath) = match result {
        Ok(selected) => selected,
        Err(reason) => {
            let fragments: &[&str] = if matches!(reason, "helper work limit exceeded" | "probe limit exceeded" | "CDPATH component limit exceeded") {
                &[invoked, ": ", reason]
            } else {
                &[invoked, ": ", target, ": ", reason]
            };
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: directory_diagnostic(fragments, budget.limits.max_directory_diagnostic_bytes),
                exit_code: 1,
            };
        }
    };

    if env.get("\0attr__OLDPWD").is_some_and(|a| a.contains('r')) {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "OLDPWD: readonly variable\n".to_string(),
            exit_code: 1,
        };
    }
    let printed = printed_from_cdpath.or_else(|| {
        if operand == Some("-") {
            Some(target.to_string())
        } else {
            None
        }
    });
    env.insert("OLDPWD".to_string(), cwd.clone());
    env.remove("\0unexported__OLDPWD");
    *cwd = resolved.clone();
    if matches!(invoked, "pushd" | "popd")
        && let Some(marker) = env.get_mut(WATCH_STACK_CWD)
        && marker.is_empty()
    {
        marker.push('1');
    }
    if env.get("\0attr__PWD").is_some_and(|a| a.contains('r')) {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "PWD: readonly variable\n".to_string(),
            exit_code: 1,
        };
    }
    env.insert("PWD".to_string(), resolved);
    env.remove("\0unexported__PWD");

    BuiltinOutcome {
        stdout: printed.map(|p| format!("{p}\n")).unwrap_or_default(),
        stderr: String::new(),
        exit_code: 0,
    }
}

fn parse_dirstack_index(token: &str) -> Option<i64> {
    let bytes = token.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let mut phase = 0u8; // 0: leading, 1: sign, 2: digits, 3: trailing
    let mut negative = false;
    let mut digits = false;
    let mut value: u128 = 0;
    for &b in &bytes[1..] {
        let ws = b == b' ' || (9..=13).contains(&b);
        if phase == 0 && ws {
            continue;
        }
        if phase == 0 && (b == b'+' || b == b'-') {
            negative = b == b'-';
            phase = 1;
            continue;
        }
        if b.is_ascii_digit() && phase != 3 {
            phase = 2;
            digits = true;
            value = value.saturating_mul(10).saturating_add((b - b'0') as u128);
            let max = if negative {
                9_223_372_036_854_775_808u128
            } else {
                9_223_372_036_854_775_807u128
            };
            if value > max {
                return None;
            }
        } else if (phase == 2 || phase == 3) && ws {
            phase = 3;
        } else {
            return None;
        }
    }
    if !digits {
        return None;
    }
    if negative {
        if value == 9_223_372_036_854_775_808u128 {
            Some(i64::MIN)
        } else {
            Some(-(value as i64))
        }
    } else {
        Some(value as i64)
    }
}

fn format_dirstack_display(
    cwd: &str,
    entries: &[String],
    long: bool,
    lines: bool,
    verbose: bool,
    single_index: Option<usize>,
    home: Option<&str>,
    max_bytes: usize,
) -> Option<String> {
    let start = single_index.unwrap_or(0);
    let end = single_index.unwrap_or(entries.len());
    let mut out = String::new();
    let mut emit = |text: &str| {
        if text.len() > max_bytes - out.len() {
            return None;
        }
        out.push_str(text);
        Some(())
    };
    for index in start..=end {
        let raw_entry = if index == 0 {
            cwd
        } else {
            entries[index - 1].as_str()
        };
        if index != start && !lines && !verbose {
            emit(" ")?;
        }
        if verbose {
            emit(&format!("{index:>2}  "))?;
        }
        if !long
            && let Some(h) = home
            && h.len() > 1
            && raw_entry.starts_with(h)
            && (raw_entry.len() == h.len() || raw_entry.as_bytes().get(h.len()) == Some(&b'/'))
        {
            emit("~")?;
            emit(&raw_entry[h.len()..])?;
        } else {
            emit(raw_entry)?;
        }
        if lines || verbose {
            emit("\n")?;
        }
    }
    if !lines && !verbose {
        emit("\n")?;
    }
    Some(out)
}

fn builtin_directory_stack(
    cmd: &str,
    args: &[String],
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let tail: Vec<String> = env
        .get("\0dirstack")
        .filter(|s| !s.is_empty())
        .map(|s| s.split('\x1f').map(|p| p.to_string()).collect())
        .unwrap_or_default();
    let count = tail.len() as i64;
    let mut no_cd = false;
    let mut clear = false;
    let mut long = false;
    let mut lines = false;
    let mut verbose = false;
    let mut selected: Option<i64> = None;
    let mut target: Option<String> = None;

    let fail = |msg: &str, code: i32| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("{cmd}: {msg}\n"),
        exit_code: code,
    };

    for (offset, token) in args.iter().enumerate() {
        if token == "--" {
            if cmd == "pushd" && selected.is_none() && offset + 1 < args.len() {
                target = Some(args[offset + 1].clone());
                if !no_cd && offset + 2 < args.len() {
                    return fail("too many arguments", 1);
                }
            }
            break;
        }
        if cmd == "dirs" && matches!(token.as_str(), "-c" | "-l" | "-p" | "-v") {
            match token.as_str() {
                "-c" => clear = true,
                "-l" => long = true,
                "-p" => lines = true,
                "-v" => verbose = true,
                _ => {}
            }
            continue;
        }
        if cmd != "dirs" && token == "-n" {
            no_cd = true;
            continue;
        }
        if (token.starts_with('+') || token.starts_with('-')) && !(cmd == "pushd" && token == "-") {
            let Some(num) = parse_dirstack_index(token) else {
                return fail("invalid directory stack index", 2);
            };
            let sel = if token.starts_with('+') {
                num
            } else {
                count.saturating_sub(num)
            };
            if cmd == "pushd" && (sel < 0 || sel > count) {
                return fail("directory stack index out of range", 1);
            }
            selected = Some(sel);
            continue;
        }
        if cmd == "popd" && token.is_empty() {
            break;
        }
        if cmd != "pushd" {
            return fail("invalid directory stack argument", 2);
        }
        if selected.is_none() {
            target = Some(token.clone());
            if !no_cd && offset + 1 < args.len() {
                return fail("too many arguments", 1);
            }
        }
        break;
    }

    if cmd == "dirs" {
        if clear {
            sync_dirstack_env(cwd, &[], env);
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        let single = if let Some(sel) = selected {
            if sel < 0 || sel > count {
                return fail("directory stack index out of range", 1);
            }
            Some(sel as usize)
        } else {
            None
        };
        let home = env.get("HOME").cloned();
        let Some(out) = format_dirstack_display(
            cwd, &tail, long, lines, verbose, single, home.as_deref(),
            budget.limits.max_directory_stack_output_bytes,
        ) else {
            return fail("display byte limit exceeded", 1);
        };
        return BuiltinOutcome {
            stdout: out,
            stderr: String::new(),
            exit_code: 0,
        };
    }

    let tail_bytes = tail.iter().try_fold(0usize, |bytes, path| bytes.checked_add(path.len()));
    let fits_bytes = |removed: usize, added: usize| {
        tail_bytes
            .and_then(|bytes| bytes.checked_sub(removed))
            .and_then(|bytes| bytes.checked_add(added))
            .is_some_and(|bytes| bytes <= budget.limits.max_directory_stack_bytes)
    };

    if cmd == "pushd" {
        if let Some(sel) = selected {
            if sel < 0 || sel > count {
                return fail("directory stack index out of range", 1);
            }
            let index = sel as usize;
            let mut out = String::new();
            if !(no_cd && index == 0) {
                let (removed, added) = if index == 0 { (0, 0) } else { (tail[index - 1].len(), cwd.len()) };
                if !fits_bytes(removed, added) {
                    return fail("directory stack byte limit exceeded", 1);
                }
                let old_cwd = cwd.clone();
                let total = tail.len() + 1;
                let at = |full_idx: usize| -> String {
                    if full_idx == 0 {
                        old_cwd.clone()
                    } else {
                        tail[full_idx - 1].clone()
                    }
                };
                let next_tail: Vec<String> = (0..tail.len())
                    .map(|slot| at((index + slot + 1) % total))
                    .collect();
                let target_dir = at(index);
                sync_dirstack_env(cwd, &next_tail, env);
                if !no_cd {
                    let cd_res = builtin_cd(
                        "pushd",
                        std::slice::from_ref(&target_dir),
                        true,
                        cwd,
                        env,
                        fs, budget,
                    );
                    if cd_res.exit_code != 0 {
                        return cd_res;
                    }
                    out.push_str(&cd_res.stdout);
                    sync_dirstack_env(cwd, &next_tail, env);
                    let home = env.get("HOME").cloned();
                    let Some(display) = format_dirstack_display(
                        cwd,
                        &next_tail,
                        long,
                        lines,
                        verbose,
                        None,
                        home.as_deref(),
                        budget.limits.max_directory_stack_output_bytes,
                    ) else {
                        return fail("display byte limit exceeded", 1);
                    };
                    out.push_str(&display);
                }
            }
            return BuiltinOutcome {
                stdout: out,
                stderr: String::new(),
                exit_code: 0,
            };
        } else if let Some(tgt) = target {
            if tail.len() >= budget.limits.max_directory_stack_entries {
                return fail("directory stack entry limit exceeded", 1);
            }
            let saved = if no_cd { &tgt } else { &*cwd };
            if !fits_bytes(0, saved.len()) {
                return fail("directory stack byte limit exceeded", 1);
            }
            let mut next_tail = Vec::with_capacity(tail.len() + 1);
            next_tail.push(saved.clone());
            next_tail.extend(tail);
            let mut out = String::new();
            if !no_cd {
                let cd_res = builtin_cd("pushd", std::slice::from_ref(&tgt), true, cwd, env, fs, budget);
                if cd_res.exit_code != 0 {
                    return cd_res;
                }
                out.push_str(&cd_res.stdout);
            }
            sync_dirstack_env(cwd, &next_tail, env);
            let home = env.get("HOME").cloned();
            let Some(display) = format_dirstack_display(
                cwd,
                &next_tail,
                long,
                lines,
                verbose,
                None,
                home.as_deref(),
                budget.limits.max_directory_stack_output_bytes,
            ) else {
                return fail("display byte limit exceeded", 1);
            };
            out.push_str(&display);
            return BuiltinOutcome {
                stdout: out,
                stderr: String::new(),
                exit_code: 0,
            };
        } else if !no_cd {
            if tail.is_empty() {
                return fail("no other directory", 1);
            }
            if !fits_bytes(tail[0].len(), cwd.len()) {
                return fail("directory stack byte limit exceeded", 1);
            }
            let old_cwd = cwd.clone();
            let top = tail[0].clone();
            let mut next_tail = tail;
            next_tail[0] = old_cwd;
            sync_dirstack_env(cwd, &next_tail, env);
            let cd_res = builtin_cd("pushd", std::slice::from_ref(&top), true, cwd, env, fs, budget);
            if cd_res.exit_code != 0 {
                return cd_res;
            }
            sync_dirstack_env(cwd, &next_tail, env);
            let mut out = cd_res.stdout;
            let home = env.get("HOME").cloned();
            let Some(display) = format_dirstack_display(
                cwd,
                &next_tail,
                long,
                lines,
                verbose,
                None,
                home.as_deref(),
                budget.limits.max_directory_stack_output_bytes,
            ) else {
                return fail("display byte limit exceeded", 1);
            };
            out.push_str(&display);
            return BuiltinOutcome {
                stdout: out,
                stderr: String::new(),
                exit_code: 0,
            };
        }
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
    }

    let sel = selected.unwrap_or(0);
    if sel < 0 || sel > count {
        return fail("directory stack index out of range", 1);
    }
    if tail.is_empty() {
        return fail("directory stack empty", 1);
    }
    let index = sel as usize;
    let removed = index.saturating_sub(1);
    if !fits_bytes(tail[removed].len(), 0) {
        return fail("directory stack byte limit exceeded", 1);
    }
    let top = tail[0].clone();
    let mut next_tail = tail;
    next_tail.remove(removed);
    let mut out = String::new();
    if index == 0 && !no_cd {
        let cd_res = builtin_cd("popd", std::slice::from_ref(&top), true, cwd, env, fs, budget);
        if cd_res.exit_code != 0 {
            return cd_res;
        }
        out.push_str(&cd_res.stdout);
    }
    sync_dirstack_env(cwd, &next_tail, env);
    let home = env.get("HOME").cloned();
    let Some(display) = format_dirstack_display(
        cwd,
        &next_tail,
        long,
        lines,
        verbose,
        None,
        home.as_deref(),
        budget.limits.max_directory_stack_output_bytes,
    ) else {
        return fail("display byte limit exceeded", 1);
    };
    out.push_str(&display);
    BuiltinOutcome {
        stdout: out,
        stderr: String::new(),
        exit_code: 0,
    }
}

fn parse_umask_mode(value: &str, previous: u32) -> Option<u32> {
    let bytes = value.as_bytes();
    if !bytes.is_empty() && bytes[0].is_ascii_digit() {
        let mut mode = 0u32;
        for &b in bytes {
            if !(b'0'..=b'7').contains(&b) {
                return None;
            }
            mode = mode * 8 + (b - b'0') as u32;
            if mode > 0o777 {
                return None;
            }
        }
        return Some(mode);
    }
    let mut allowed = (!previous) & 0o777;
    for clause in value.split(',') {
        let cbytes = clause.as_bytes();
        let mut index = 0usize;
        let mut who = 0u32;
        while index < cbytes.len() {
            match cbytes[index] {
                b'u' => who |= 0o700,
                b'g' => who |= 0o070,
                b'o' => who |= 0o007,
                b'a' => who |= 0o777,
                _ => break,
            }
            index += 1;
        }
        if who == 0 {
            who = 0o777;
        }
        let mut operations = 0usize;
        while index < cbytes.len() {
            let operator = cbytes[index];
            index += 1;
            if !matches!(operator, b'+' | b'-' | b'=') {
                return None;
            }
            operations += 1;
            let mut bits = 0u32;
            while index < cbytes.len() && !matches!(cbytes[index], b'+' | b'-' | b'=') {
                match cbytes[index] {
                    b'r' => bits |= 0o444,
                    b'w' => bits |= 0o222,
                    b'x' => bits |= 0o111,
                    b'u' | b'g' | b'o' => {
                        let shift = match cbytes[index] {
                            b'u' => 6,
                            b'g' => 3,
                            _ => 0,
                        };
                        let triad = (allowed >> shift) & 7;
                        bits |= triad | (triad << 3) | (triad << 6);
                    }
                    _ => return None,
                }
                index += 1;
            }
            bits &= who;
            allowed = match operator {
                b'=' => (allowed & !who) | bits,
                b'+' => allowed | bits,
                _ => allowed & !bits,
            };
        }
        if operations == 0 {
            return None;
        }
    }
    Some((!allowed) & 0o777)
}

fn format_symbolic_umask(mask: u32) -> String {
    let allowed = (!mask) & 0o777;
    let fmt_bits = |bits: u32| -> String {
        let mut s = String::new();
        if bits & 4 != 0 {
            s.push('r');
        }
        if bits & 2 != 0 {
            s.push('w');
        }
        if bits & 1 != 0 {
            s.push('x');
        }
        s
    };
    let u = fmt_bits((allowed >> 6) & 7);
    let g = fmt_bits((allowed >> 3) & 7);
    let o = fmt_bits(allowed & 7);
    format!("u={u},g={g},o={o}")
}

fn builtin_umask(args: &[String], env: &mut BTreeMap<String, String>) -> BuiltinOutcome {
    let cur_str = env
        .get("\0umask")
        .cloned()
        .unwrap_or_else(|| "0022".to_string());
    let mut cur_val = u32::from_str_radix(&cur_str, 8).unwrap_or(0o022);

    let mut symbolic = false;
    let mut printable = false;
    let mut index = 0usize;
    while index < args.len() && args[index].starts_with('-') && args[index] != "-" {
        let option = &args[index];
        index += 1;
        if option == "--" {
            break;
        }
        for flag in option[1..].chars() {
            if flag == 'S' {
                symbolic = true;
            } else if flag == 'p' {
                printable = true;
            } else {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("umask: {option}: invalid option\n"),
                    exit_code: 2,
                };
            }
        }
    }

    if let Some(operand) = args.get(index) {
        let Some(new_mask) = parse_umask_mode(operand, cur_val) else {
            let reason = if operand
                .as_bytes()
                .first()
                .is_some_and(|b| b.is_ascii_digit())
            {
                "octal number out of range"
            } else {
                "invalid mode"
            };
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("umask: {operand}: {reason}\n"),
                exit_code: 1,
            };
        };
        cur_val = new_mask;
        env.insert("\0umask".to_string(), format!("{new_mask:04o}"));
        if !symbolic {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        printable = false;
    }

    let value = if symbolic {
        format_symbolic_umask(cur_val)
    } else {
        format!("{cur_val:04o}")
    };
    let prefix = if printable {
        if symbolic { "umask -S " } else { "umask " }
    } else {
        ""
    };
    BuiltinOutcome {
        stdout: format!("{prefix}{value}\n"),
        stderr: String::new(),
        exit_code: 0,
    }
}

pub fn path_targets<'a>(
    path_env: Option<&'a str>,
    name: &'a str,
    budget: &'a ExecutionBudget,
) -> impl Iterator<Item = String> + 'a {
    let path_env = path_env.filter(|_| !name.contains('/'));
    let direct = path_env.is_none().then(|| name.to_string());
    direct.into_iter().chain(
        path_env
            .into_iter()
            .flat_map(|path| path.split(':'))
            .enumerate()
            .take_while(move |(consulted, _)| {
                if *consulted < budget.limits.max_path_components {
                    return true;
                }
                budget.record_exceeded(crate::budget::ShellLimits::limit_error(
                    "maxPathComponents",
                    budget.limits.max_path_components,
                ));
                false
            })
            .map(move |(_, entry)| {
                let dir = if entry.is_empty() { "." } else { entry };
                if dir.ends_with('/') {
                    format!("{dir}{name}")
                } else {
                    format!("{dir}/{name}")
                }
            }),
    )
}

pub fn effective_path_env<'a>(env: &'a BTreeMap<String, String>) -> Option<&'a str> {
    if let Some(p) = env.get("PATH") {
        Some(p.as_str())
    } else if env.contains_key("\0path_unset__") {
        None
    } else {
        Some("/bin:/usr/bin")
    }
}

pub fn is_virtual_executable_path(target: &str, cwd: &str) -> bool {
    if target.ends_with('/') || target.ends_with("/.") || target.ends_with("/..") {
        return false;
    }
    let resolved = resolve_posix_path(cwd, target);
    if resolved.ends_with('/') || resolved.ends_with("/.") || resolved.ends_with("/..") {
        return false;
    }
    if let Some(cmd) = resolved
        .strip_prefix("/bin/")
        .or_else(|| resolved.strip_prefix("/usr/bin/"))
    {
        if !cmd.contains('/')
            && (crate::commands::search::is_known_command(cmd)
                || matches!(
                    cmd,
                    "echo"
                        | "printf"
                        | "test"
                        | "["
                        | "true"
                        | "false"
                        | "pwd"
                        | "kill"
                        | "bash"
                        | "sh"
                        | "zsh"
                ))
        {
            return true;
        }
    }
    if let Some(cmd) = resolved.strip_prefix("/tmp/") {
        if matches!(cmd, "bash" | "sh" | "zsh") {
            return true;
        }
    }
    false
}

pub fn resolve_hash_command(
    name: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Option<String> {
    if name.is_empty() {
        return None;
    }
    let path_opt = effective_path_env(env);
    for candidate in path_targets(path_opt, name, budget) {
        if is_virtual_executable_path(&candidate, cwd) {
            return Some(candidate);
        }
        let resolved = absolute_operand(cwd, &candidate);
        if let Ok(st) = shell_stat(fs, budget, &resolved, true) {
            if st.kind == crate::vfs::VfsEntryKind::File && (st.mode & 0o111) != 0 {
                return Some(candidate);
            }
        }
    }
    None
}

pub(super) fn hash_order_insert(
    env: &mut BTreeMap<String, String>,
    name: &str,
    target: String,
    check_dot: bool,
) {
    let mut order: Vec<String> = env
        .get("\0hash_order")
        .map(|s| {
            s.split('\n')
                .filter(|x| !x.is_empty())
                .map(|x| x.to_string())
                .collect()
        })
        .unwrap_or_default();
    if !env.contains_key(&format!("\0hash__{name}")) {
        order.push(name.to_string());
    }
    env.insert("\0hash_order".to_string(), order.join("\n"));
    env.insert(format!("\0hash__{name}"), target);
    env.insert(format!("\0hash_hits__{name}"), "0".into());
    env.insert(
        format!("\0hash_dot__{name}"),
        if check_dot { "1" } else { "0" }.into(),
    );
}

pub(super) fn hash_order_remove(env: &mut BTreeMap<String, String>, name: &str) -> Option<String> {
    let removed = env.remove(&format!("\0hash__{name}"));
    env.remove(&format!("\0hash_dot__{name}"));
    env.remove(&format!("\0hash_hits__{name}"));
    if let Some(s) = env.get("\0hash_order").cloned() {
        let order: Vec<&str> = s
            .split('\n')
            .filter(|x| !x.is_empty() && *x != name)
            .collect();
        if order.is_empty() {
            env.remove("\0hash_order");
        } else {
            env.insert("\0hash_order".to_string(), order.join("\n"));
        }
    }
    removed
}

pub(crate) fn clear_command_hashes(env: &mut BTreeMap<String, String>) {
    env.retain(|key, _| {
        !key.starts_with("\0hash__")
            && !key.starts_with("\0hash_dot__")
            && !key.starts_with("\0hash_hits__")
            && key != "\0hash_order"
    });
}

pub(super) fn path_search_checks_cwd(
    name: &str,
    target: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    budget: &ExecutionBudget,
) -> bool {
    for candidate in path_targets(effective_path_env(env), name, budget) {
        let parent = candidate
            .rsplit_once('/')
            .map(|(parent, _)| parent)
            .unwrap_or(".");
        if candidate.starts_with('.') && resolve_posix_path(cwd, parent) == cwd {
            return true;
        }
        if candidate == target {
            break;
        }
    }
    false
}

pub(super) fn cached_command_path(
    name: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Option<String> {
    if env.get("\0set_hashall").is_some_and(|v| v == "0") {
        return None;
    }
    let path = env.get(&format!("\0hash__{name}"))?;
    if !path.starts_with('/')
        || env
            .get(&format!("\0hash_dot__{name}"))
            .is_some_and(|v| v == "1")
    {
        let relative = if path.starts_with('/') { name } else { path };
        let dotted = if relative.starts_with("./") {
            relative.to_string()
        } else {
            format!("./{relative}")
        };
        let resolved = absolute_operand(cwd, &dotted);
        if is_virtual_executable_path(&dotted, cwd)
            || shell_stat(fs, budget, &resolved, true)
                .is_ok_and(|st| st.kind == crate::vfs::VfsEntryKind::File && st.mode & 0o111 != 0)
        {
            return Some(dotted);
        }
        if path.starts_with('.')
            && path
                .rsplit_once('/')
                .is_some_and(|(parent, _)| same_file(cwd, ".", parent, fs, budget))
        {
            return None;
        }
    }
    Some(path.clone())
}

pub(crate) fn hash_ordered_entries(env: &BTreeMap<String, String>) -> Vec<(String, String)> {
    let mut result = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    if let Some(order_str) = env.get("\0hash_order") {
        for name in order_str.split('\n').filter(|x| !x.is_empty()) {
            if let Some(target) = env.get(&format!("\0hash__{name}")) {
                seen.insert(name.to_string());
                result.push((name.to_string(), target.clone()));
            }
        }
    }
    for (k, target) in env.iter() {
        if let Some(name) = k.strip_prefix("\0hash__") {
            if !seen.contains(name) {
                result.push((name.to_string(), target.clone()));
            }
        }
    }
    result
}

fn builtin_hash(
    args: &[String],
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    if env.get("\0set_hashall").is_some_and(|v| v == "0") {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "hash: hashing disabled\n".into(),
            exit_code: 1,
        };
    }
    let mut hash_args: Vec<String> = args.to_vec();
    let mut reset = false;
    let mut list_mode = false;
    let mut delete_mode = false;
    let mut print_target = false;
    let mut custom_path: Option<String> = None;

    while let Some(first) = hash_args.first() {
        if !first.starts_with('-') || first == "-" {
            break;
        }
        let option = hash_args.remove(0);
        if option == "--" {
            break;
        }
        let chars: Vec<char> = option.chars().collect();
        let mut i = 1usize;
        while i < chars.len() {
            let flag = chars[i];
            match flag {
                'r' => reset = true,
                'l' => list_mode = true,
                'd' => delete_mode = true,
                't' => print_target = true,
                'p' => {
                    let inline: String = chars[i + 1..].iter().collect();
                    let p = if !inline.is_empty() {
                        Some(inline)
                    } else if !hash_args.is_empty() {
                        Some(hash_args.remove(0))
                    } else {
                        None
                    };
                    let Some(path) = p else {
                        return BuiltinOutcome {
                            stdout: String::new(),
                            stderr: "hash: -p: option requires an argument\n".to_string(),
                            exit_code: 2,
                        };
                    };
                    custom_path = Some(path);
                    break;
                }
                _ => {
                    return BuiltinOutcome {
                        stdout: String::new(),
                        stderr: format!(
                            "hash: -{flag}: invalid option\nhash: usage: hash [-lr] [-p pathname] [-dt] [name ...]\n"
                        ),
                        exit_code: 2,
                    };
                }
            }
            i += 1;
        }
    }

    if reset {
        clear_command_hashes(env);
    }

    if print_target && hash_args.is_empty() {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "hash: -t: option requires arguments\n".to_string(),
            exit_code: 1,
        };
    }

    if hash_args.is_empty() {
        let mut stdout = String::new();
        if !reset {
            let entries = hash_ordered_entries(env);
            if !list_mode && !entries.is_empty() {
                stdout.push_str("hits\tcommand\n");
            } else if !list_mode && !delete_mode {
                stdout.push_str("hash: hash table empty\n");
            }
            for (name, target) in entries {
                if list_mode {
                    stdout.push_str(&format!(
                        "builtin hash -p '{}' '{}'\n",
                        target.replace('\'', "'\\''"),
                        name.replace('\'', "'\\''")
                    ));
                } else {
                    let hits = env
                        .get(&format!("\0hash_hits__{name}"))
                        .map_or("0", String::as_str);
                    stdout.push_str(&format!("{hits:>4}\t{target}\n"));
                }
            }
        }
        return BuiltinOutcome {
            stdout,
            stderr: String::new(),
            exit_code: 0,
        };
    }

    let mut status = 0;
    let mut stdout = String::new();
    let mut stderr = String::new();
    for name in &hash_args {
        if delete_mode {
            if hash_order_remove(env, name).is_none() {
                stderr.push_str(&format!("hash: {name}: not found\n"));
                status = 1;
            }
            continue;
        }
        if let Some(ref cp) = custom_path {
            hash_order_insert(env, name, cp.clone(), false);
            continue;
        }
        if print_target {
            let existing = cached_command_path(name, cwd, env, fs, budget);
            if let Some(target) = existing {
                if hash_args.len() > 1 {
                    stdout.push_str(&format!("{name}\t{target}\n"));
                } else {
                    stdout.push_str(&format!("{target}\n"));
                }
            } else {
                stderr.push_str(&format!("hash: {name}: not found\n"));
                status = 1;
            }
            continue;
        }
        if let Some(resolved) = resolve_hash_command(name, cwd, env, fs, budget) {
            let check_dot = path_search_checks_cwd(name, &resolved, cwd, env, budget);
            hash_order_insert(env, name, resolved, check_dot);
        } else if crate::commands::search::is_known_command(name)
            || matches!(
                name.as_str(),
                ":" | "true"
                    | "false"
                    | "cd"
                    | "pwd"
                    | "pushd"
                    | "popd"
                    | "dirs"
                    | "echo"
                    | "printf"
                    | "test"
                    | "["
                    | "read"
                    | "mapfile"
                    | "readarray"
                    | "getopts"
                    | "set"
                    | "shopt"
                    | "shift"
                    | "export"
                    | "local"
                    | "readonly"
                    | "declare"
                    | "typeset"
                    | "unset"
                    | "trap"
                    | "eval"
                    | "source"
                    | "."
                    | "exec"
                    | "command"
                    | "builtin"
                    | "type"
                    | "hash"
                    | "umask"
                    | "ulimit"
                    | "let"
                    | "exit"
                    | "return"
                    | "break"
                    | "continue"
                    | "wait"
                    | "kill"
                    | "jobs"
                    | "disown"
                    | "alias"
                    | "unalias"
                    | "caller"
                    | "print"
                    | "functions"
                    | "setopt"
                    | "unsetopt"
                    | "bash"
                    | "sh"
                    | "zsh"
            )
        {
            // Builtins and subshells are recognized by hash without error.
        } else {
            stderr.push_str(&format!("hash: {name}: not found\n"));
            status = 1;
        }
    }

    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: status,
    }
}

pub fn builtin_printf(args: &[String], env: &mut BTreeMap<String, String>) -> BuiltinOutcome {
    let mut idx = 0usize;
    let mut assign_var: Option<String> = None;
    while let Some(arg) = args.get(idx) {
        if !arg.starts_with("-v") {
            break;
        }
        idx += 1;
        let target = if arg.len() > 2 {
            Some(arg[2..].to_string())
        } else {
            let t = args.get(idx).cloned();
            if t.is_some() {
                idx += 1;
            }
            t
        };
        let Some(target) = target else {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "printf: -v: option requires an argument\n".to_string(),
                exit_code: 2,
            };
        };
        let (base, has_bracket) = match target.split_once('[') {
            Some((b, _)) => (b, true),
            None => (target.as_str(), false),
        };
        let valid_ident = !base.is_empty()
            && base
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && base.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            && (!has_bracket || (target.ends_with(']') && !target.ends_with("[]")));
        if !valid_ident {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("printf: '{target}': not a valid identifier\n"),
                exit_code: 2,
            };
        }
        assign_var = Some(target);
    }
    let mut dash_dash = false;
    if args.get(idx).map(|s| s.as_str()) == Some("--") {
        dash_dash = true;
        idx += 1;
    }
    let Some(raw_fmt) = args.get(idx) else {
        if assign_var.is_some() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "printf: usage: printf [-v var] format [arguments]\n".to_string(),
                exit_code: 2,
            };
        }
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: "printf: missing operand\n".to_string(),
            exit_code: 1,
        };
    };
    if !dash_dash && raw_fmt.starts_with('-') {
        if assign_var.is_some() {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "printf: usage: printf [-v var] format [arguments]\n".to_string(),
                exit_code: 2,
            };
        }
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("printf: invalid option '{raw_fmt}'\n"),
            exit_code: 1,
        };
    }
    let BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code,
    } = format_printf(raw_fmt, &args[idx + 1..], env, None).unwrap();
    if let Some(var) = assign_var {
        let resolved = resolve_nameref_base(&var, env).to_string();
        let base = resolved
            .split_once('[')
            .map(|(b, _)| b)
            .unwrap_or(&resolved);
        if env
            .get(&format!("\0attr__{base}"))
            .is_some_and(|a| a.contains('r'))
        {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: format!("{stderr}printf: {base}: readonly variable\n"),
                exit_code: 1,
            };
        }
        if base != "FUNCNAME" {
            let truncated = match apply_var_attributes(base, out.split('\0').next().unwrap_or(""), env) {
                Ok(value) => value,
                Err(error) => return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: format!("{stderr}printf: {}\n", error.strip_prefix("__param_err__").unwrap_or(&error)),
                    exit_code: 1,
                },
            };
            if resolved.contains('[')
                && !env.contains_key(&format!("\0keys__{base}"))
                && let Some(scalar) = env.get(base).cloned()
            {
                env.insert(format!("{base}[0]"), scalar);
            }
            if !write_dynamic_variable(&resolved, &truncated, env) {
                env.insert(resolved.clone(), truncated);
            }
            if let Some((base, _)) = resolved.split_once('[') {
                sync_array_metadata(base, env);
            }
        }
        BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code,
        }
    } else {
        BuiltinOutcome {
            stdout: out,
            stderr,
            exit_code,
        }
    }
}

pub(super) fn format_printf(
    raw_fmt: &str,
    val_args: &[String],
    env: &BTreeMap<String, String>,
    direct_limit: Option<usize>,
) -> Option<BuiltinOutcome> {
    if direct_limit.is_some() {
        if raw_fmt.encode_utf16().count() > 256 {
            return None;
        }
        let mut chars = raw_fmt.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch != '\\' {
                continue;
            }
            match chars.next()? {
                'a' | 'b' | 'e' | 'E' | 'f' | 'n' | 'r' | 't' | 'v' | '\\' | '"' | '\'' => {}
                ch @ ('0'..='7' | 'x') => {
                    let (base, mut n) = if ch == 'x' {
                        (16, chars.next()?.to_digit(16)?)
                    } else {
                        (8, ch.to_digit(8)?)
                    };
                    for _ in 0..if base == 16 { 1 } else { 2 } {
                        let Some(d) = chars.peek().and_then(|c| c.to_digit(base)) else {
                            break;
                        };
                        chars.next();
                        n = n * base + d;
                    }
                    if !(1..128).contains(&(n & 255)) {
                        return None;
                    }
                }
                _ => return None,
            }
        }
    }
    let unicode = !is_c_locale(env);
    let decode_escapes = |input: &str, literal: bool, stderr: &mut String| {
        let decoded = escapes::decode(
            &crate::vfs::stream_string_to_bytes(input),
            usize::MAX,
            escapes::Options {
                zero_octal: !literal,
                bare_octal: true,
                unicode: Some(unicode),
                literal,
                ..Default::default()
            },
        );
        for &warning in &decoded.warnings {
            let kind = if warning == b'x' { "hex" } else { "unicode" };
            stderr.push_str(&format!(
                "printf: missing {kind} digit for \\{}\n",
                char::from(warning)
            ));
        }
        decoded
    };
    let quoted_number = |operand: &str| {
        operand.strip_prefix(['\'', '"']).map(|rest| {
            let end = rest.char_indices().nth(6).map_or(rest.len(), |(i, _)| i);
            let bytes = crate::vfs::stream_string_to_bytes(&rest[..end]);
            safe_bash_command_printf::quoted_number(&bytes, unicode)
        })
    };
    let parse_printf_integer_checked = |operand: &str, unsigned| {
        if let Some(value) = quoted_number(operand) {
            (i128::from(value), None)
        } else {
            parse_integer(operand, unsigned)
        }
    };
    let mut out = String::new();
    let mut stderr = String::new();
    let mut exit_code = 0;
    let mut arg_i = 0usize;
    let mut stop_all = false;

    loop {
        let start_arg_i = arg_i;
        let mut offset = 0usize;
        while offset < raw_fmt.len() && !stop_all {
            if direct_limit.is_some_and(|limit| out.len() > limit) {
                return None;
            }
            if !raw_fmt[offset..].starts_with('%') {
                let next_pct = raw_fmt[offset..]
                    .find('%')
                    .map(|p| offset + p)
                    .unwrap_or(raw_fmt.len());
                let literal = &raw_fmt[offset..next_pct];
                let decoded = decode_escapes(literal, true, &mut stderr);
                out.push_str(&crate::vfs::bytes_to_stream_string(&decoded.bytes));
                offset = next_pct;
                continue;
            }
            if raw_fmt[offset..].starts_with("%%") {
                out.push('%');
                offset += 2;
                continue;
            }
            let dir_start = offset;
            offset += 1;
            let mut flags = String::new();
            while let Some(fc) = raw_fmt[offset..].chars().next() {
                if "-+ #0'".contains(fc) {
                    if !flags.contains(fc) {
                        flags.push(fc);
                    }
                    offset += fc.len_utf8();
                } else {
                    break;
                }
            }
            let width: Option<i128> = if raw_fmt[offset..].starts_with('*') {
                offset += 1;
                let tok = val_args.get(arg_i).map(|s| s.as_str()).unwrap_or("0");
                arg_i += 1;
                let (v, err) = parse_printf_integer_checked(tok, false);
                if let Some(msg) = err {
                    stderr.push_str(&format!("printf: '{tok}': {msg}\n"));
                    exit_code = 1;
                }
                Some(v)
            } else {
                let mut ws = String::new();
                while let Some(wc) = raw_fmt[offset..].chars().next() {
                    if wc.is_ascii_digit() {
                        ws.push(wc);
                        offset += 1;
                    } else {
                        break;
                    }
                }
                if ws.is_empty() {
                    None
                } else {
                    Some(ws.parse::<i128>().unwrap_or(i128::MAX))
                }
            };
            let precision: Option<i128> = if raw_fmt[offset..].starts_with('.') {
                offset += 1;
                if raw_fmt[offset..].starts_with('*') {
                    offset += 1;
                    let tok = val_args.get(arg_i).map(|s| s.as_str()).unwrap_or("0");
                    arg_i += 1;
                    let (v, err) = parse_printf_integer_checked(tok, false);
                    if let Some(msg) = err {
                        stderr.push_str(&format!("printf: '{tok}': {msg}\n"));
                        exit_code = 1;
                    }
                    if v < 0 { None } else { Some(v) }
                } else {
                    let mut ps = String::new();
                    while let Some(pc) = raw_fmt[offset..].chars().next() {
                        if pc.is_ascii_digit() {
                            ps.push(pc);
                            offset += 1;
                        } else {
                            break;
                        }
                    }
                    Some(if ps.is_empty() {
                        0
                    } else {
                        ps.parse::<i128>().unwrap_or(i128::MAX)
                    })
                }
            } else {
                None
            };
            if direct_limit.is_some() {
                let spec = &raw_fmt[dir_start + 1..offset];
                if !spec
                    .bytes()
                    .all(|c| c.is_ascii_digit() || matches!(c, b'-' | b'.'))
                    || width.is_some_and(|w| w > 128)
                    || precision.is_some_and(|p| p > 128)
                    || spec
                        .split(['-', '.'])
                        .any(|digits| !digits.is_empty() && digits.parse::<u32>().is_err())
                {
                    return None;
                }
            }
            let spec_end = offset;
            let mut wide = false;
            let mut time_format: Option<String> = None;
            if raw_fmt[offset..].starts_with('(') {
                offset += 1;
                let Some(close_rel) = raw_fmt[offset..].find(')') else {
                    return Some(BuiltinOutcome {
                        stdout: out,
                        stderr: format!("{stderr}printf: invalid time format\n"),
                        exit_code: 1,
                    });
                };
                let tf = raw_fmt[offset..offset + close_rel].to_string();
                offset += close_rel + 1;
                if !raw_fmt[offset..].starts_with('T') {
                    return Some(BuiltinOutcome {
                        stdout: out,
                        stderr: format!("{stderr}printf: invalid time format\n"),
                        exit_code: 1,
                    });
                }
                time_format = Some(tf);
            } else {
                while let Some(mc) = raw_fmt[offset..].chars().next() {
                    if "hlLjzt".contains(mc) {
                        wide |= mc == 'l';
                        offset += mc.len_utf8();
                    } else {
                        break;
                    }
                }
            }

            let Some(conv) = raw_fmt[offset..].chars().next() else {
                let preview = &raw_fmt[dir_start..];
                return Some(BuiltinOutcome {
                    stdout: out,
                    stderr: format!("{stderr}printf: invalid format near '{preview}'\n"),
                    exit_code: 1,
                });
            };
            offset += conv.len_utf8();
            let conv = if unicode && wide && matches!(conv, 's' | 'c') {
                conv.to_ascii_uppercase()
            } else {
                conv
            };
            if !"sbqQcCSdiouxXfFeEgGaAT".contains(conv) {
                let preview = &raw_fmt[dir_start..];
                return Some(BuiltinOutcome {
                    stdout: out,
                    stderr: format!("{stderr}printf: invalid format near '{preview}'\n"),
                    exit_code: 1,
                });
            }
            let supplied_idx = arg_i;
            let raw_arg = val_args.get(arg_i).map(|s| s.as_str()).unwrap_or("");
            arg_i += 1;

            // Admit fields before narrowing them for the host pointer size or
            // negating a signed width. Native and Wasm use the same bounds.
            let signed_width = width.unwrap_or(0);
            let abs_width = signed_width.unsigned_abs();
            if abs_width > 1_000_000 || precision.is_some_and(|p| p > 1000) {
                return Some(BuiltinOutcome {
                    stdout: out,
                    stderr: format!("{stderr}printf: format width or precision is too large\n"),
                    exit_code: 1,
                });
            }
            let precision = precision.map(|p| p as usize);
            let w_usize = abs_width as usize;
            if signed_width < 0 && !flags.contains('-') {
                flags.push('-');
            }
            let left_align = flags.contains('-');
            let zero_pad = flags.contains('0') && !left_align;
            let alt_form = flags.contains('#');

            if direct_limit.is_some() {
                let direct = spec_end + conv.len_utf8() == offset
                    && match conv {
                        's' => {
                            !zero_pad
                                && !raw_arg.contains('\0')
                                && (precision.is_none() || raw_arg.is_ascii())
                        }
                        'c' => {
                            !zero_pad
                                && raw_arg
                                    .as_bytes()
                                    .first()
                                    .is_some_and(|&b| b != 0 && b.is_ascii())
                        }
                        'd' | 'i' | 'u' | 'o' | 'x' | 'X' => {
                            let arg = val_args.get(supplied_idx).map_or("0", String::as_str);
                            let digits = if matches!(conv, 'd' | 'i') {
                                arg.strip_prefix(['+', '-']).unwrap_or(arg)
                            } else {
                                arg
                            };
                            arg.len() <= 15
                                && !digits.is_empty()
                                && digits.bytes().all(|b| b.is_ascii_digit())
                                && (digits.len() == 1 || !digits.starts_with('0'))
                        }
                        _ => false,
                    };
                if !direct {
                    return None;
                }
            }
            let formatted = match conv {
                's' | 'S' | 'c' | 'C' => {
                    let character = matches!(conv, 'c' | 'C');
                    let value = if character {
                        let end = raw_arg
                            .char_indices()
                            .nth(6)
                            .map_or(raw_arg.len(), |(i, _)| i);
                        &raw_arg[..end]
                    } else {
                        raw_arg
                    };
                    let bytes = crate::vfs::stream_string_to_bytes(value);
                    let wide = matches!(conv, 'S' | 'C');
                    let (end, characters) = if wide && unicode {
                        safe_bash_command_printf::wide(&bytes, character, precision)
                    } else if character {
                        (bytes.len().min(1), 1)
                    } else {
                        let end = precision.unwrap_or(bytes.len()).min(bytes.len());
                        (end, end)
                    };
                    let bytes = if character && bytes.is_empty() && characters > 0 {
                        b"\0"
                    } else {
                        &bytes[..end]
                    };
                    if wide && !unicode && bytes.iter().any(|&byte| byte >= 128) {
                        return Some(BuiltinOutcome {
                            stdout: out,
                            stderr: format!(
                                "{stderr}printf: Invalid or incomplete multibyte or wide character\n"
                            ),
                            exit_code: 1,
                        });
                    }
                    let padding = " ".repeat(w_usize.saturating_sub(characters));
                    let text = crate::vfs::bytes_to_stream_string(bytes);
                    if left_align {
                        format!("{text}{padding}")
                    } else {
                        format!("{padding}{text}")
                    }
                }
                'b' => {
                    let decoded = decode_escapes(raw_arg, false, &mut stderr);
                    stop_all = decoded.stop;
                    let bytes = &decoded.bytes[..precision
                        .unwrap_or(decoded.bytes.len())
                        .min(decoded.bytes.len())];
                    let padding = " ".repeat(w_usize.saturating_sub(bytes.len()));
                    let text = crate::vfs::bytes_to_stream_string(bytes);
                    if left_align {
                        format!("{text}{padding}")
                    } else {
                        format!("{padding}{text}")
                    }
                }
                'q' | 'Q' => {
                    let bytes = crate::vfs::stream_string_to_bytes(raw_arg);
                    let source = if conv == 'Q' {
                        &bytes[..precision.unwrap_or(bytes.len()).min(bytes.len())]
                    } else {
                        &bytes
                    };
                    let quoted = safe_bash_command_printf::quote(source, unicode, if alt_form {
                        safe_bash_command_printf::QuoteStyle::Single
                    } else {
                        safe_bash_command_printf::QuoteStyle::Backslash
                    });
                    let bytes = if conv == 'q' {
                        &quoted.as_bytes()[..precision.unwrap_or(quoted.len()).min(quoted.len())]
                    } else {
                        quoted.as_bytes()
                    };
                    let padding = " ".repeat(w_usize.saturating_sub(bytes.len()));
                    let text = crate::vfs::bytes_to_stream_string(bytes);
                    if left_align {
                        format!("{text}{padding}")
                    } else {
                        format!("{padding}{text}")
                    }
                }
                'T' => {
                    let operand = if supplied_idx < val_args.len() {
                        raw_arg
                    } else {
                        "-1"
                    };
                    let (parsed_val, err) = parse_printf_integer_checked(operand, false);
                    if let Some(msg) = err {
                        stderr.push_str(&format!("printf: '{raw_arg}': {msg}\n"));
                        exit_code = 1;
                    }
                    let secs = if parsed_val == -1 || parsed_val == -2 {
                        1_700_000_000i64
                    } else {
                        parsed_val as i64
                    };
                    let tf = time_format
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("%X");
                    let mut rendered = crate::commands::coreutils::format_strftime_for_printf(
                        tf,
                        secs,
                        env.get("TZ").map(|s| s.as_str()),
                    )
                    .unwrap_or_default();
                    if let Some(p) = precision {
                        rendered = rendered.chars().take(p).collect::<String>();
                    }
                    pad_string(&rendered, w_usize, left_align, false)
                }
                'd' | 'i' | 'u' | 'o' | 'x' | 'X' => {
                    let (value, err) = if supplied_idx < val_args.len() {
                        parse_printf_integer_checked(raw_arg, !matches!(conv, 'd' | 'i'))
                    } else {
                        (0, None)
                    };
                    if let Some(msg) = err {
                        stderr.push_str(&format!("printf: '{raw_arg}': {msg}\n"));
                        exit_code = 1;
                    }
                    match safe_bash_command_printf::format_integer(
                        value, conv, precision, &flags, w_usize,
                        &safe_bash_command_printf::NumericLocale::default(),
                    ) {
                        Ok(text) => text,
                        Err(message) => {
                            return Some(BuiltinOutcome {
                                stdout: out,
                                stderr: format!("{stderr}printf: {message}\n"),
                                exit_code: 1,
                            });
                        }
                    }
                }
                'f' | 'F' | 'e' | 'E' | 'g' | 'G' | 'a' | 'A' => {
                    let quoted;
                    let operand = if supplied_idx >= val_args.len() {
                        "0"
                    } else if let Some(value) = quoted_number(raw_arg) {
                        quoted = value.to_string();
                        &quoted
                    } else {
                        raw_arg
                    };
                    let result = match safe_bash_command_printf::format_float(
                        operand, conv, precision, &flags, w_usize,
                        &safe_bash_command_printf::NumericLocale::default(),
                    ) {
                        Ok(result) => result,
                        Err(message) => {
                            return Some(BuiltinOutcome {
                                stdout: out,
                                stderr: format!("{stderr}printf: {message}\n"),
                                exit_code: 1,
                            });
                        }
                    };
                    if let Some(message) = result.error {
                        let operand = if message == "Numerical result out of range" {
                            raw_arg.to_owned()
                        } else {
                            format!("'{raw_arg}'")
                        };
                        stderr.push_str(&format!("printf: {operand}: {message}\n"));
                        exit_code = 1;
                    }
                    result.text
                }
                _ => raw_arg.to_string(),
            };
            out.push_str(&formatted);
        }
        if stop_all || arg_i >= val_args.len() || arg_i == start_arg_i {
            break;
        }
    }

    if direct_limit.is_some_and(|limit| out.len() > limit) {
        return None;
    }
    Some(BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code,
    })
}

fn pad_string(val: &str, width: usize, left_align: bool, zero_pad: bool) -> String {
    if val.len() >= width {
        return val.to_string();
    }
    let pad = width - val.len();
    if left_align {
        format!("{val}{}", " ".repeat(pad))
    } else if zero_pad {
        format!("{}{val}", "0".repeat(pad))
    } else {
        format!("{}{val}", " ".repeat(pad))
    }
}

pub fn builtin_test(
    cmd: &str,
    raw_args: &[String],
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut args = raw_args;
    if cmd == "[" {
        if args.last().map(|s| s.as_str()) != Some("]") {
            return BuiltinOutcome {
                stdout: String::new(),
                stderr: "[: missing ']'\n".to_string(),
                exit_code: 2,
            };
        }
        args = &args[..args.len() - 1];
    } else if cmd == "[[" {
        if args.last().map(|s| s.as_str()) == Some("]]") {
            args = &args[..args.len() - 1];
        }
        let mut pos = 0usize;
        let ok = eval_test_or(args, &mut pos, cwd, env, fs, budget, true);
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: if ok { 0 } else { 1 },
        };
    }

    match eval_posix_test(args, cwd, env, fs, budget) {
        Ok(ok) => BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: if ok { 0 } else { 1 },
        },
        Err(msg) => BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{cmd}: {msg}\n"),
            exit_code: 2,
        },
    }
}

pub fn is_test_unary_op(op: &str) -> bool {
    matches!(
        op,
        "-n" | "-z"
            | "-e"
            | "-a"
            | "-f"
            | "-d"
            | "-c"
            | "-L"
            | "-h"
            | "-s"
            | "-r"
            | "-w"
            | "-x"
            | "-b"
            | "-p"
            | "-S"
            | "-u"
            | "-g"
            | "-k"
            | "-O"
            | "-G"
            | "-t"
            | "-v"
            | "-o"
            | "-R"
            | "-N"
    )
}

fn is_test_binary_op(op: &str) -> bool {
    matches!(
        op,
        "=" | "=="
            | "!="
            | "<"
            | ">"
            | "-eq"
            | "-ne"
            | "-lt"
            | "-le"
            | "-gt"
            | "-ge"
            | "-nt"
            | "-ot"
            | "-ef"
    )
}

fn is_test_numeric_op(op: &str) -> bool {
    matches!(op, "-eq" | "-ne" | "-lt" | "-le" | "-gt" | "-ge")
}

fn parse_test_integer(text: &str) -> Result<i64, String> {
    let trimmed = text.trim_matches(|c| c == ' ' || c == '\t');
    let rest = trimmed
        .strip_prefix('+')
        .or_else(|| trimmed.strip_prefix('-'))
        .unwrap_or(trimmed);
    if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("integer expression expected: '{text}'"));
    }
    trimmed
        .parse::<i64>()
        .map_err(|_| format!("integer expression expected: '{text}'"))
}

fn eval_test_var_present(val: &str, env: &mut BTreeMap<String, String>) -> bool {
    fn is_valid_ident(s: &str) -> bool {
        let mut chars = s.chars();
        let Some(first) = chars.next() else {
            return false;
        };
        (first.is_ascii_alphabetic() || first == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    }

    let eff_val = if val.contains('[') {
        val.to_string()
    } else {
        resolve_nameref_base(val, env).to_string()
    };
    if let Some((base, sub_with_bracket)) = eff_val.split_once('[') {
        let Some(sub) = sub_with_bracket.strip_suffix(']') else {
            return false;
        };
        if sub.is_empty() || !is_valid_ident(base) {
            return false;
        }
        let resolved_base = resolve_nameref_base(base, env).to_string();
        if !is_valid_ident(&resolved_base) {
            return false;
        }
        if resolved_base == "DIRSTACK" {
            if sub == "@" || sub == "*" {
                return true;
            }
            let tail_len = env
                .get("\0dirstack")
                .filter(|s| !s.is_empty())
                .map(|s| s.split('\x1f').count() as i64)
                .unwrap_or(0);
            let idx = eval_arith(sub, env).unwrap_or(0);
            let eff = if idx < 0 { tail_len + 1 + idx } else { idx };
            return eff >= 0 && eff <= tail_len;
        }
        let is_assoc = env
            .get(&format!("\0assoc__{resolved_base}"))
            .is_some_and(|v| v == "1");
        if !is_assoc && matches!(sub, "@" | "*") {
            let prefix = format!("{resolved_base}[");
            return env.contains_key(&resolved_base) || env.keys().any(|k| k.starts_with(&prefix));
        }
        let key = if is_assoc {
            format!("{resolved_base}[{sub}]")
        } else {
            let idx = eval_arith(sub, env).unwrap_or(0);
            if idx < 0 {
                let prefix = format!("{resolved_base}[");
                let max_idx = env
                    .keys()
                    .filter_map(|k| {
                        k.strip_prefix(&prefix)?
                            .strip_suffix(']')?
                            .parse::<i64>()
                            .ok()
                    })
                    .max()
                    .unwrap_or(if env.contains_key(&resolved_base) {
                        0
                    } else {
                        -1
                    });
                let eff = max_idx + 1 + idx;
                if eff < 0 {
                    return false;
                }
                format!("{resolved_base}[{eff}]")
            } else {
                format!("{resolved_base}[{idx}]")
            }
        };
        return env.contains_key(&key)
            || (key.ends_with("[0]") && env.contains_key(&resolved_base));
    }
    let resolved = eff_val.as_str();
    if !is_valid_ident(resolved) {
        return false;
    }
    if matches!(
        resolved,
        "DIRSTACK" | "BASHPID" | "BASH_SUBSHELL" | "LINENO" | "_"
    ) {
        return true;
    }
    if resolved == "FUNCNAME" {
        return env.contains_key("FUNCNAME") || env.contains_key("FUNCNAME[0]");
    }
    if resolved == "RANDOM" {
        return !env
            .get("\0random_disabled")
            .map(|v| v == "1")
            .unwrap_or(false)
            || env.contains_key("RANDOM");
    }
    if resolved == "SECONDS" {
        return !env
            .get("\0seconds_disabled")
            .map(|v| v == "1")
            .unwrap_or(false)
            || env.contains_key("SECONDS");
    }
    if env.contains_key(resolved) || env.contains_key(&format!("{resolved}[0]")) {
        return true;
    }
    false
}

pub fn eval_test_unary_predicate(
    op: &str,
    val: &str,
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> bool {
    match op {
        "-z" => return val.is_empty(),
        "-n" => return !val.is_empty(),
        "-t" => return false,
        "-v" => return eval_test_var_present(val, env),
        "-R" => {
            return env.contains_key(&format!("\0nameref__{val}"))
                || env
                    .get(&format!("\0attr__{val}"))
                    .is_some_and(|a| a.contains('n'));
        }
        "-o" => {
            return if matches!(val, "braceexpand" | "hashall") {
                env.get(&format!("\0set_{val}"))
                    .map(|v| v != "0")
                    .unwrap_or(true)
            } else {
                env.get(&format!("\0set_{val}")).is_some_and(|v| v == "1")
            };
        }
        _ => {}
    }
    if val.is_empty() {
        return false;
    }
    let path = absolute_operand(cwd, val);
    if op == "-p"
        && let Some(fd) = path.strip_prefix("/dev/fd/").or_else(|| path.strip_prefix("/proc/self/fd/"))
            .and_then(|s| s.parse::<u32>().ok())
        && env.get(&format!("\0pipe_fd__{fd}")).is_some_and(|v| v == "1") {
        return true;
    }
    shell_stat(fs, budget, &path, !matches!(op, "-L" | "-h"))
        .is_ok_and(|stat| eval_test_file_predicate(op, &stat, env))
}

pub(super) fn eval_test_file_predicate(op: &str, stat: &FileStat, env: &BTreeMap<String, String>) -> bool {
    match op {
        "-f" => stat.kind == VfsEntryKind::File && (stat.mode & 0o170000) != 0o020000,
        "-d" => stat.kind == VfsEntryKind::Directory,
        "-c" => (stat.mode & 0o170000) == 0o020000,
        "-b" => (stat.mode & 0o170000) == 0o060000,
        "-p" => (stat.mode & 0o170000) == 0o010000,
        "-S" => (stat.mode & 0o170000) == 0o140000,
        "-u" => stat.mode & 0o4000 != 0,
        "-g" => stat.mode & 0o2000 != 0,
        "-k" => stat.mode & 0o1000 != 0,
        "-s" => stat.size > 0,
        "-L" | "-h" => stat.kind == VfsEntryKind::Symlink,
        "-r" => stat.mode & 0o444 != 0,
        "-w" => stat.mode & 0o222 != 0,
        "-x" => stat.kind == VfsEntryKind::Directory || stat.mode & 0o111 != 0,
        "-O" => env.get("\0euid").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0) == 0,
        "-G" => env.get("\0egid").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0) == 0,
        "-N" => stat.mtime_ms > stat.atime_ms,
        _ => true,
    }
}

fn eval_posix_test(
    raw_args: &[String],
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<bool, String> {
    let mut args: Vec<String> = raw_args.to_vec();
    let mut negate = false;
    if args.len() == 4 {
        if args[0] == "!" {
            negate = true;
            args.remove(0);
        } else if args[0] == "(" && args[3] == ")" {
            args.pop();
            args.remove(0);
        }
    }
    if args.len() == 3 && !is_test_binary_op(&args[1]) {
        if args[1] == "-a" || args[1] == "-o" {
            let val = if args[1] == "-a" {
                !args[0].is_empty() && !args[2].is_empty()
            } else {
                !args[0].is_empty() || !args[2].is_empty()
            };
            return Ok(val != negate);
        }
        if args[0] == "!" {
            negate = !negate;
            args.remove(0);
        } else if args[0] == "(" && args[2] == ")" {
            args.pop();
            args.remove(0);
        }
    }
    if args.len() == 2 && args[0] == "!" {
        negate = !negate;
        args.remove(0);
    }
    if args.len() < 2 {
        let val = args.first().is_some_and(|s| !s.is_empty());
        return Ok(val != negate);
    }

    enum TestAtom {
        Const(bool),
        Unary(String, String),
        Binary(String, String, String),
    }
    enum TestExpr {
        Atom(TestAtom),
        Not(Box<TestExpr>),
        Or(Vec<Vec<TestExpr>>),
    }
    struct TestFrame {
        groups: Vec<Vec<TestExpr>>,
        negate: bool,
        pending_not: bool,
    }

    let mut offset = 0usize;
    let parse_primary = |offset: &mut usize| -> Result<TestAtom, String> {
        let Some(token) = args.get(*offset).cloned() else {
            return Err("argument expected".to_string());
        };
        *offset += 1;
        if args.len() > 3 && token == "(" && args.get(*offset + 1).map(|s| s.as_str()) == Some(")")
        {
            let val = args.get(*offset).is_some_and(|s| !s.is_empty());
            *offset += 2;
            return Ok(TestAtom::Const(val));
        }
        if token == "("
            && args.get(*offset).map(|s| s.as_str()) == Some("!")
            && args.get(*offset + 2).map(|s| s.as_str()) == Some(")")
        {
            let val = !args.get(*offset + 1).is_some_and(|s| !s.is_empty());
            *offset += 3;
            return Ok(TestAtom::Const(val));
        }
        let left_length = token == "-l"
            && args
                .get(*offset + 1)
                .is_some_and(|op| is_test_numeric_op(op));
        let left = if left_length {
            let l = args[*offset].clone();
            *offset += 1;
            l
        } else {
            token.clone()
        };
        if *offset + 1 < args.len()
            && let Some(operator) = args.get(*offset).cloned()
            && is_test_binary_op(&operator)
        {
            *offset += 1;
            let right_length = is_test_numeric_op(&operator)
                && args.get(*offset).map(|s| s.as_str()) == Some("-l");
            if right_length {
                *offset += 1;
            }
            let Some(right) = args.get(*offset).cloned() else {
                return Err("binary operator requires two operands".to_string());
            };
            *offset += 1;
            if is_test_numeric_op(&operator) {
                let l_num = if left_length {
                    left.len() as i64
                } else {
                    parse_test_integer(&left)?
                };
                let r_num = if right_length {
                    right.len() as i64
                } else {
                    parse_test_integer(&right)?
                };
                return Ok(TestAtom::Const(match operator.as_str() {
                    "-eq" => l_num == r_num,
                    "-ne" => l_num != r_num,
                    "-lt" => l_num < r_num,
                    "-le" => l_num <= r_num,
                    "-gt" => l_num > r_num,
                    _ => l_num >= r_num,
                }));
            }
            return Ok(TestAtom::Binary(operator, token, right));
        }
        if is_test_unary_op(&token) {
            let Some(operand) = args.get(*offset).cloned() else {
                return Err("unary operator requires an operand".to_string());
            };
            *offset += 1;
            return Ok(TestAtom::Unary(token, operand));
        }
        Ok(TestAtom::Const(!token.is_empty()))
    };

    let mut frames = vec![TestFrame {
        groups: vec![Vec::new()],
        negate: false,
        pending_not: false,
    }];
    let mut expecting = true;
    loop {
        let tok = args.get(offset).map(|s| s.as_str());
        if expecting {
            let short_group = tok == Some("(")
                && ((args.len() > 3 && args.get(offset + 2).map(|s| s.as_str()) == Some(")"))
                    || (args.get(offset + 1).map(|s| s.as_str()) == Some("!")
                        && args.get(offset + 3).map(|s| s.as_str()) == Some(")")));
            if !short_group
                && matches!(tok, Some("!" | "("))
                && !(args.len() == 3 && offset == 0 && is_test_binary_op(&args[1]))
            {
                offset += 1;
                let frame = frames.last_mut().unwrap();
                if tok == Some("!") {
                    frame.pending_not = !frame.pending_not;
                } else {
                    let neg = frame.pending_not;
                    frame.pending_not = false;
                    frames.push(TestFrame {
                        groups: vec![Vec::new()],
                        negate: neg,
                        pending_not: false,
                    });
                }
                continue;
            }
            let atom_val = parse_primary(&mut offset)?;
            let frame = frames.last_mut().unwrap();
            let mut expr = TestExpr::Atom(atom_val);
            if frame.pending_not {
                expr = TestExpr::Not(Box::new(expr));
            }
            frame.pending_not = false;
            frame.groups.last_mut().unwrap().push(expr);
            expecting = false;
        } else if matches!(tok, Some("-a" | "-o")) {
            offset += 1;
            if tok == Some("-o") {
                frames.last_mut().unwrap().groups.push(Vec::new());
            }
            expecting = true;
        } else if frames.len() > 1 {
            if args.get(offset).map(|s| s.as_str()) != Some(")") {
                return Err("missing ')'".to_string());
            }
            offset += 1;
            let frame = frames.pop().unwrap();
            let mut expr = TestExpr::Or(frame.groups);
            if frame.negate {
                expr = TestExpr::Not(Box::new(expr));
            }
            frames
                .last_mut()
                .unwrap()
                .groups
                .last_mut()
                .unwrap()
                .push(expr);
        } else {
            break;
        }
    }
    if offset != args.len() {
        return Err(format!("unexpected argument '{}'", args[offset]));
    }

    fn eval_atom(
        atom: &TestAtom,
        cwd: &str,
        env: &mut BTreeMap<String, String>,
        fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    ) -> bool {
        let stat_nonempty = |raw: &str| {
            if raw.is_empty() {
                Err("empty path".to_string())
            } else {
                shell_stat(fs, budget, &absolute_operand(cwd, raw), true)
            }
        };
        match atom {
            TestAtom::Const(v) => *v,
            TestAtom::Unary(op, operand) => eval_test_unary_predicate(op, operand, cwd, env, fs, budget),
            TestAtom::Binary(op, left, right) => match op.as_str() {
                "=" | "==" => left == right,
                "!=" => left != right,
                "<" => left < right,
                ">" => left > right,
                "-nt" => match (stat_nonempty(left), stat_nonempty(right)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms > rs.mtime_ms,
                    (Ok(_), Err(_)) => true,
                    _ => false,
                },
                "-ot" => match (stat_nonempty(left), stat_nonempty(right)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms < rs.mtime_ms,
                    (Err(_), Ok(_)) => true,
                    _ => false,
                },
                "-ef" => same_file(cwd, left, right, fs, budget),
                _ => false,
            },
        }
    }

    fn eval_expr(
        expr: &TestExpr,
        cwd: &str,
        env: &mut BTreeMap<String, String>,
        fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    ) -> bool {
        match expr {
            TestExpr::Atom(atom) => eval_atom(atom, cwd, env, fs, budget),
            TestExpr::Not(inner) => !eval_expr(inner, cwd, env, fs, budget),
            TestExpr::Or(groups) => {
                for and_group in groups {
                    let mut group_ok = true;
                    for term in and_group {
                        if !eval_expr(term, cwd, env, fs, budget) {
                            group_ok = false;
                            break;
                        }
                    }
                    if group_ok {
                        return true;
                    }
                }
                false
            }
        }
    }
    let root = TestExpr::Or(frames.pop().unwrap().groups);
    Ok(eval_expr(&root, cwd, env, fs, budget) != negate)
}

fn eval_test_or(
    args: &[String],
    pos: &mut usize,
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    is_db: bool,
) -> bool {
    let mut left = eval_test_and(args, pos, cwd, env, fs, budget, is_db);
    while let Some(tok) = args.get(*pos) {
        if tok == "||" || tok == "-o" {
            *pos += 1;
            let right = eval_test_and(args, pos, cwd, env, fs, budget, is_db);
            left = left || right;
        } else {
            break;
        }
    }
    left
}

fn eval_test_and(
    args: &[String],
    pos: &mut usize,
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    is_db: bool,
) -> bool {
    let mut left = eval_test_not(args, pos, cwd, env, fs, budget, is_db);
    while let Some(tok) = args.get(*pos) {
        if tok == "&&" || tok == "-a" {
            *pos += 1;
            let right = eval_test_not(args, pos, cwd, env, fs, budget, is_db);
            left = left && right;
        } else {
            break;
        }
    }
    left
}

fn eval_test_not(
    args: &[String],
    pos: &mut usize,
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    is_db: bool,
) -> bool {
    if args.get(*pos).map(|s| s.as_str()) == Some("!") {
        *pos += 1;
        return !eval_test_not(args, pos, cwd, env, fs, budget, is_db);
    }
    if args.get(*pos).map(|s| s.as_str()) == Some("(") {
        *pos += 1;
        let val = eval_test_or(args, pos, cwd, env, fs, budget, is_db);
        if args.get(*pos).map(|s| s.as_str()) == Some(")") {
            *pos += 1;
        }
        return val;
    }
    eval_test_primary(args, pos, cwd, env, fs, budget, is_db)
}

fn eval_test_primary(
    args: &[String],
    pos: &mut usize,
    cwd: &str,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    is_db: bool,
) -> bool {
    if *pos >= args.len() {
        return false;
    }

    // Binary expression: left op right
    if *pos + 2 <= args.len()
        && let Some(op) = args.get(*pos + 1).map(|s| s.as_str())
        && matches!(
            op,
            "=" | "=="
                | "!="
                | "=~"
                | "<"
                | ">"
                | "-eq"
                | "-ne"
                | "-lt"
                | "-le"
                | "-gt"
                | "-ge"
                | "-nt"
                | "-ot"
                | "-ef"
        )
    {
        let left = &args[*pos];
        let right = args.get(*pos + 2).map(|s| s.as_str()).unwrap_or("");
        *pos += 3;
        let nocase = env
            .get("\0shopt_nocasematch")
            .map(|v| v == "1")
            .unwrap_or(false);
        return match op {
            "=" | "==" => {
                if is_db {
                    glob_match_ext(right, left, nocase)
                } else if nocase {
                    left.eq_ignore_ascii_case(right)
                } else {
                    left == right
                }
            }
            "!=" => {
                if is_db {
                    !glob_match_ext(right, left, nocase)
                } else if nocase {
                    !left.eq_ignore_ascii_case(right)
                } else {
                    left != right
                }
            }
            "=~" => {
                // Clean old BASH_REMATCH
                let old_keys: Vec<String> = env
                    .keys()
                    .filter(|k| k.starts_with("BASH_REMATCH["))
                    .cloned()
                    .collect();
                for k in old_keys {
                    env.remove(&k);
                }
                if let Some(caps) = regex_captures(right, left, nocase) {
                    for (i, cap) in caps.iter().enumerate() {
                        env.insert(format!("BASH_REMATCH[{i}]"), cap.clone());
                    }
                    sync_array_metadata("BASH_REMATCH", env);
                    true
                } else {
                    false
                }
            }
            "<" => left.as_str() < right,
            ">" => left.as_str() > right,
            "-eq" => eval_arith(left, env).unwrap_or(0) == eval_arith(right, env).unwrap_or(0),
            "-ne" => eval_arith(left, env).unwrap_or(0) != eval_arith(right, env).unwrap_or(0),
            "-lt" => eval_arith(left, env).unwrap_or(0) < eval_arith(right, env).unwrap_or(0),
            "-le" => eval_arith(left, env).unwrap_or(0) <= eval_arith(right, env).unwrap_or(0),
            "-gt" => eval_arith(left, env).unwrap_or(0) > eval_arith(right, env).unwrap_or(0),
            "-ge" => eval_arith(left, env).unwrap_or(0) >= eval_arith(right, env).unwrap_or(0),
            "-nt" => {
                let lp = absolute_operand(cwd, left);
                let rp = absolute_operand(cwd, right);
                match (shell_stat(fs, budget, &lp, true), shell_stat(fs, budget, &rp, true)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms > rs.mtime_ms,
                    (Ok(_), Err(_)) => true,
                    _ => false,
                }
            }
            "-ot" => {
                let lp = absolute_operand(cwd, left);
                let rp = absolute_operand(cwd, right);
                match (shell_stat(fs, budget, &lp, true), shell_stat(fs, budget, &rp, true)) {
                    (Ok(ls), Ok(rs)) => ls.mtime_ms < rs.mtime_ms,
                    (Err(_), Ok(_)) => true,
                    _ => false,
                }
            }
            "-ef" => same_file(cwd, left, right, fs, budget),
            _ => false,
        };
    }

    // Unary expression: -op arg
    if *pos + 1 < args.len() && is_test_unary_op(args[*pos].as_str()) {
        let op = args[*pos].as_str();
        let val = &args[*pos + 1];
        *pos += 2;
        return eval_test_unary_predicate(op, val, cwd, env, fs, budget);
    }

    let single = &args[*pos];
    *pos += 1;
    !single.is_empty()
}

#[derive(Clone, Debug)]
enum EreNode {
    Empty,
    Start,
    End,
    Dot,
    Literal {
        code: char,
        insensitive: bool,
    },
    Set {
        ranges: Vec<(char, char)>,
        classes: Vec<String>,
        equivalents: Vec<char>,
        negate: bool,
        insensitive: bool,
    },
    Backreference { index: usize, insensitive: bool },
    Sequence(Vec<EreNode>),
    Alternative(Vec<EreNode>),
    Group {
        index: usize,
        child: Box<EreNode>,
    },
    Repeat {
        child: Box<EreNode>,
        min: usize,
        max: Option<usize>,
    },
}

impl EreNode {
    fn is_nullable(&self) -> bool {
        match self {
            EreNode::Empty | EreNode::Start | EreNode::End | EreNode::Backreference { .. } => true,
            EreNode::Dot | EreNode::Literal { .. } | EreNode::Set { .. } => false,
            EreNode::Sequence(children) => children.iter().all(EreNode::is_nullable),
            EreNode::Alternative(children) => children.iter().any(EreNode::is_nullable),
            EreNode::Group { child, .. } => child.is_nullable(),
            EreNode::Repeat { child, min, .. } => *min == 0 || child.is_nullable(),
        }
    }

    fn is_captured(&self) -> bool {
        match self {
            EreNode::Group { .. } => true,
            EreNode::Sequence(children) | EreNode::Alternative(children) => {
                children.iter().any(EreNode::is_captured)
            }
            EreNode::Repeat { child, .. } => child.is_captured(),
            _ => false,
        }
    }

    fn reset_descendants(&self, captures: &mut [Option<(usize, usize)>]) {
        match self {
            EreNode::Group { index, child } => {
                if *index < captures.len() {
                    captures[*index] = None;
                }
                if child.is_captured() {
                    child.reset_descendants(captures);
                }
            }
            EreNode::Repeat { child, .. } => {
                if child.is_captured() {
                    child.reset_descendants(captures);
                }
            }
            EreNode::Sequence(children) | EreNode::Alternative(children) => {
                for c in children {
                    if c.is_captured() {
                        c.reset_descendants(captures);
                    }
                }
            }
            _ => {}
        }
    }
}

struct EreParser<'a> {
    pattern: &'a [char],
    quoted: &'a [bool],
    offset: usize,
    groups: usize,
    insensitive: bool,
    locale: &'a PatternLocale,
    closed_groups: Vec<usize>,
    budget: &'a ExecutionBudget,
}

impl<'a> EreParser<'a> {
    fn at(&self, ch: char, offset: usize) -> bool {
        offset < self.pattern.len() && !self.quoted[offset] && self.pattern[offset] == ch
    }

    fn parse_expression(&mut self) -> Result<EreNode, String> {
        let mut alts = Vec::new();
        loop {
            alts.push(self.parse_sequence()?);
            if !self.at('|', self.offset) {
                break;
            }
            self.offset += 1;
        }
        if alts.len() == 1 {
            Ok(alts.pop().unwrap())
        } else {
            Ok(EreNode::Alternative(alts))
        }
    }

    fn parse_sequence(&mut self) -> Result<EreNode, String> {
        let mut children = Vec::new();
        while self.offset < self.pattern.len()
            && !self.at('|', self.offset)
            && !self.at(')', self.offset)
        {
            let mut child = self.parse_atom()?;
            let op = if self.offset < self.pattern.len() && !self.quoted[self.offset] {
                Some(self.pattern[self.offset])
            } else {
                None
            };
            if let Some(operator @ ('*' | '+' | '?' | '{')) = op {
                let begin = self.offset;
                self.offset += 1;
                let mut min = if operator == '+' { 1 } else { 0 };
                let mut max = if operator == '?' { Some(1) } else { None };
                if operator == '{' {
                    min = self.parse_count()?;
                    max = Some(min);
                    if self.at(',', self.offset) {
                        self.offset += 1;
                        max = if self.at('}', self.offset) {
                            None
                        } else {
                            Some(self.parse_count()?)
                        };
                    }
                    if !self.at('}', self.offset) || max.is_some_and(|m| m < min) {
                        return Err(format!("invalid ERE at {begin}: invalid interval"));
                    }
                    self.offset += 1;
                }
                if matches!(child, EreNode::Start | EreNode::End) {
                    return Err(format!(
                        "unsupported ERE profile at {begin}: repeated anchor"
                    ));
                }
                if child.is_nullable() && child.is_captured() && max.is_none_or(|m| m > 1) {
                    return Err(format!(
                        "unsupported ERE profile at {begin}: nullable captured repetition"
                    ));
                }
                child = EreNode::Repeat {
                    child: Box::new(child),
                    min,
                    max,
                };
                if self.offset < self.pattern.len()
                    && !self.quoted[self.offset]
                    && matches!(self.pattern[self.offset], '*' | '+' | '?' | '{')
                {
                    return Err(format!(
                        "unsupported ERE profile at {}: stacked repetition",
                        self.offset
                    ));
                }
            }
            children.push(child);
        }
        if children.is_empty() {
            Ok(EreNode::Empty)
        } else if children.len() == 1 {
            Ok(children.pop().unwrap())
        } else {
            Ok(EreNode::Sequence(children))
        }
    }

    fn parse_count(&mut self) -> Result<usize, String> {
        let begin = self.offset;
        let mut value: u64 = 0;
        while self.offset < self.pattern.len()
            && !self.quoted[self.offset]
            && self.pattern[self.offset].is_ascii_digit()
        {
            value = value
                .saturating_mul(10)
                .saturating_add((self.pattern[self.offset] as u8 - b'0') as u64);
            self.offset += 1;
            if value > 9_007_199_254_740_991 {
                return Err(format!(
                    "unsupported ERE profile at {begin}: interval count is not a safe integer"
                ));
            }
        }
        if begin == self.offset {
            return Err(format!("invalid ERE at {begin}: missing interval count"));
        }
        Ok(value as usize)
    }

    fn parse_atom(&mut self) -> Result<EreNode, String> {
        let begin = self.offset;
        let ch = self.pattern[self.offset];
        self.offset += 1;
        if self.quoted[begin] {
            return Ok(EreNode::Literal {
                code: ch,
                insensitive: self.insensitive,
            });
        }
        if ch == '(' {
            if self.at('?', self.offset) {
                return Err(format!(
                    "unsupported ERE profile at {begin}: extended group syntax"
                ));
            }
            self.groups += 1;
            let index = self.groups;
            self.budget.enter_recursion()?;
            let child = self.parse_expression();
            self.budget.leave_recursion();
            let child = child?;
            if !self.at(')', self.offset) {
                return Err(format!("invalid ERE at {begin}: unclosed group"));
            }
            self.offset += 1;
            self.closed_groups.push(index);
            return Ok(EreNode::Group {
                index,
                child: Box::new(child),
            });
        }
        if ch == '[' {
            return self.parse_set(begin);
        }
        if ch == '\\' {
            let Some(&escaped) = self.pattern.get(self.offset) else {
                return Err(format!("invalid ERE at {begin}: trailing escape"));
            };
            self.offset += 1;
            if ('1'..='9').contains(&escaped) {
                let index = (escaped as u8 - b'0') as usize;
                if !self.closed_groups.contains(&index) {
                    return Err(format!("invalid ERE at {begin}: invalid backreference"));
                }
                return Ok(EreNode::Backreference { index, insensitive: self.insensitive });
            }
            if !"\\.^$[]()|*+?{}".contains(escaped) {
                return Err(format!("unsupported ERE profile at {begin}: escape extension"));
            }
            return Ok(EreNode::Literal {
                code: escaped,
                insensitive: self.insensitive,
            });
        }
        if matches!(ch, '*' | '+' | '?' | '{') {
            return Err(format!(
                "invalid ERE at {begin}: repetition without operand"
            ));
        }
        if ch == '.' {
            return Ok(EreNode::Dot);
        }
        if ch == '^' {
            return Ok(EreNode::Start);
        }
        if ch == '$' {
            return Ok(EreNode::End);
        }
        Ok(EreNode::Literal {
            code: ch,
            insensitive: self.insensitive,
        })
    }

    fn parse_set(&mut self, begin: usize) -> Result<EreNode, String> {
        let mut ranges = Vec::new();
        let mut classes = Vec::new();
        let mut equivalents = Vec::new();
        let negate = self.at('^', self.offset);
        if negate { self.offset += 1; }
        let mut first = true;
        while self.offset < self.pattern.len() {
            if self.at(']', self.offset) && !first {
                self.offset += 1;
                return Ok(EreNode::Set { ranges, classes, equivalents, negate, insensitive: self.insensitive });
            }
            first = false;
            if self.at('[', self.offset) && self.at(':', self.offset + 1) {
                let class_begin = self.offset;
                self.offset += 2;
                let start = self.offset;
                while self.offset < self.pattern.len() && !self.at(':', self.offset) { self.offset += 1; }
                let name: String = self.pattern[start..self.offset].iter().collect();
                if !self.at(':', self.offset) || !self.at(']', self.offset + 1)
                    || self.locale.class(&name, 'a', false).is_none() {
                    return Err(format!("invalid ERE at {class_begin}: unknown character class"));
                }
                self.offset += 2;
                classes.push(name);
                if self.at('-', self.offset) && !self.at(']', self.offset + 1) {
                    return Err(format!("invalid ERE at {}: class cannot be a range endpoint", self.offset));
                }
                continue;
            }
            if self.at('[', self.offset) && self.at('=', self.offset + 1) {
                let value = self.parse_collating_element('=')?;
                equivalents.push(value);
                continue;
            }
            let lower = self.parse_set_character()?;
            let upper = if self.at('-', self.offset) && !self.at(']', self.offset + 1)
                && self.offset + 1 < self.pattern.len() {
                self.offset += 1;
                let upper = self.parse_set_character()?;
                if !self.locale.range(lower, lower, upper, false) {
                    return Err(format!("invalid ERE at {}: descending range", self.offset));
                }
                upper
            } else { lower };
            ranges.push((lower, upper));
        }
        Err(format!("invalid ERE at {begin}: unclosed bracket expression"))
    }

    fn parse_set_character(&mut self) -> Result<char, String> {
        if self.at('[', self.offset) && self.at('.', self.offset + 1) {
            return self.parse_collating_element('.');
        }
        let ch = self.pattern[self.offset];
        self.offset += 1;
        Ok(ch)
    }

    fn parse_collating_element(&mut self, marker: char) -> Result<char, String> {
        let begin = self.offset;
        if !self.at(marker, begin + 3) || !self.at(']', begin + 4) {
            return Err(format!("invalid ERE at {begin}: invalid collating element"));
        }
        self.offset += 5;
        Ok(self.pattern[begin + 2])
    }

}

#[derive(Clone)]
enum EreTask<'a> {
    Node {
        node: &'a EreNode,
        next: Option<Box<EreTask<'a>>>,
    },
    Close {
        group: usize,
        start: usize,
        next: Option<Box<EreTask<'a>>>,
    },
    Repeat {
        node: &'a EreNode,
        child: &'a EreNode,
        min: usize,
        max: Option<usize>,
        count: usize,
        previous: isize,
        next: Option<Box<EreTask<'a>>>,
    },
}

#[derive(Clone)]
struct EreState<'a> {
    position: usize,
    task: Option<Box<EreTask<'a>>>,
    captures: Vec<Option<(usize, usize)>>,
    histories: Vec<Vec<(usize, usize)>>,
}

fn span_order(left: (usize, usize), right: (usize, usize)) -> i32 {
    let l_len = (left.1 - left.0) as i32;
    let r_len = (right.1 - right.0) as i32;
    if l_len != r_len {
        l_len - r_len
    } else {
        (right.0 as i32) - (left.0 as i32)
    }
}

fn history_order(left: &[(usize, usize)], right: &[(usize, usize)]) -> i32 {
    if left.is_empty() || right.is_empty() {
        return (left.len() as i32) - (right.len() as i32);
    }
    for (l, r) in left.iter().zip(right.iter()) {
        let cmp = span_order(*l, *r);
        if cmp != 0 {
            return cmp;
        }
    }
    (left.len() as i32) - (right.len() as i32)
}

fn ere_state_preferred(candidate: &EreState<'_>, incumbent: &EreState<'_>) -> bool {
    if candidate.position != incumbent.position {
        return candidate.position > incumbent.position;
    }
    for group in 1..candidate.captures.len() {
        let cmp = history_order(&candidate.histories[group], &incumbent.histories[group]);
        if cmp != 0 {
            return cmp > 0;
        }
    }
    false
}

fn match_ere_ast(root: &EreNode, groups: usize, subject: &[char], locale: &PatternLocale, budget: &ExecutionBudget) -> Result<Option<Vec<Option<String>>>, String> {
    let width = groups + 1;
    for start in 0..=subject.len() {
        let mut pending: Vec<EreState<'_>> = vec![EreState {
            position: start,
            task: Some(Box::new(EreTask::Node {
                node: root,
                next: None,
            })),
            captures: vec![None; width],
            histories: vec![Vec::new(); width],
        }];
        let mut best: Option<EreState<'_>> = None;
        while let Some(state) = pending.pop() {
            budget.tick_iteration()?;
            let Some(current) = state.task.clone() else {
                if best
                    .as_ref()
                    .is_none_or(|inc| ere_state_preferred(&state, inc))
                {
                    best = Some(state);
                }
                continue;
            };
            match *current {
                EreTask::Close {
                    group,
                    start: g_start,
                    next,
                } => {
                    let span = (g_start, state.position);
                    let mut captures = state.captures.clone();
                    captures[group] = Some(span);
                    let mut histories = state.histories.clone();
                    histories[group].push(span);
                    pending.push(EreState {
                        position: state.position,
                        task: next,
                        captures,
                        histories,
                    });
                }
                EreTask::Repeat {
                    node,
                    child,
                    min,
                    max,
                    count,
                    previous,
                    next,
                } => {
                    if count >= min {
                        pending.push(EreState {
                            position: state.position,
                            task: next.clone(),
                            captures: state.captures.clone(),
                            histories: state.histories.clone(),
                        });
                    }
                    let no_progress = count > 0 && (state.position as isize) == previous;
                    if max.is_none_or(|m| count < m) && (!no_progress || count < min) {
                        let rep_task = Box::new(EreTask::Repeat {
                            node,
                            child,
                            min,
                            max,
                            count: count + 1,
                            previous: state.position as isize,
                            next,
                        });
                        pending.push(EreState {
                            position: state.position,
                            task: Some(Box::new(EreTask::Node {
                                node: child,
                                next: Some(rep_task),
                            })),
                            captures: state.captures,
                            histories: state.histories,
                        });
                    }
                }
                EreTask::Node { node, next } => match node {
                    EreNode::Empty => {
                        pending.push(EreState {
                            position: state.position,
                            task: next,
                            captures: state.captures,
                            histories: state.histories,
                        });
                    }
                    EreNode::Start => {
                        if state.position == 0 {
                            pending.push(EreState {
                                position: state.position,
                                task: next,
                                captures: state.captures,
                                histories: state.histories,
                            });
                        }
                    }
                    EreNode::End => {
                        if state.position == subject.len() {
                            pending.push(EreState {
                                position: state.position,
                                task: next,
                                captures: state.captures,
                                histories: state.histories,
                            });
                        }
                    }
                    EreNode::Dot => {
                        if state.position < subject.len() {
                            pending.push(EreState {
                                position: state.position + 1,
                                task: next,
                                captures: state.captures,
                                histories: state.histories,
                            });
                        }
                    }
                    EreNode::Literal { code, insensitive } => {
                        if let Some(&b) = subject.get(state.position) {
                            let ok = locale.equal(b, *code, *insensitive);
                            if ok {
                                pending.push(EreState {
                                    position: state.position + 1,
                                    task: next,
                                    captures: state.captures,
                                    histories: state.histories,
                                });
                            }
                        }
                    }
                    EreNode::Set { ranges, classes, equivalents, negate, insensitive } => {
                        if let Some(&ch) = subject.get(state.position) {
                            let member = ranges.iter().any(|&(lo, hi)| if lo == hi {
                                locale.equal(ch, lo, *insensitive)
                            } else { locale.range(ch, lo, hi, *insensitive) })
                                || classes.iter().any(|name| locale.class(name, ch, *insensitive) == Some(true))
                                || equivalents.iter().any(|&value| locale.equivalent(ch, value, *insensitive));
                            if member != *negate {
                                pending.push(EreState {
                                    position: state.position + 1, task: next,
                                    captures: state.captures, histories: state.histories,
                                });
                            }
                        }
                    }
                    EreNode::Backreference { index, insensitive } => {
                        if let Some((start, end)) = state.captures[*index] {
                            let length = end - start;
                            if subject.get(state.position..state.position + length).is_some_and(|text|
                                text.iter().zip(&subject[start..end]).all(|(&a, &b)| locale.equal(a, b, *insensitive))) {
                                pending.push(EreState {
                                    position: state.position + length, task: next,
                                    captures: state.captures, histories: state.histories,
                                });
                            }
                        }
                    }
                    EreNode::Sequence(children) => {
                        let mut seq_next = next;
                        for child in children.iter().rev() {
                            seq_next = Some(Box::new(EreTask::Node {
                                node: child,
                                next: seq_next,
                            }));
                        }
                        pending.push(EreState {
                            position: state.position,
                            task: seq_next,
                            captures: state.captures,
                            histories: state.histories,
                        });
                    }
                    EreNode::Alternative(children) => {
                        for child in children.iter().rev() {
                            pending.push(EreState {
                                position: state.position,
                                task: Some(Box::new(EreTask::Node {
                                    node: child,
                                    next: next.clone(),
                                })),
                                captures: state.captures.clone(),
                                histories: state.histories.clone(),
                            });
                        }
                    }
                    EreNode::Group { index, child } => {
                        let mut captures = state.captures;
                        if child.is_captured() {
                            child.reset_descendants(&mut captures);
                        }
                        let close_task = Box::new(EreTask::Close {
                            group: *index,
                            start: state.position,
                            next,
                        });
                        pending.push(EreState {
                            position: state.position,
                            task: Some(Box::new(EreTask::Node {
                                node: child,
                                next: Some(close_task),
                            })),
                            captures,
                            histories: state.histories,
                        });
                    }
                    EreNode::Repeat { child, min, max } => {
                        pending.push(EreState {
                            position: state.position,
                            task: Some(Box::new(EreTask::Repeat {
                                node,
                                child,
                                min: *min,
                                max: *max,
                                count: 0,
                                previous: -1,
                                next,
                            })),
                            captures: state.captures,
                            histories: state.histories,
                        });
                    }
                },
            }
        }
        if let Some(best_state) = best {
            let mut out = Vec::with_capacity(width);
            out.push(Some(
                subject[start..best_state.position].iter().collect(),
            ));
            for group in 1..width {
                let val = best_state.captures[group]
                    .map(|(s, e)| subject[s..e].iter().collect());
                out.push(val);
            }
            return Ok(Some(out));
        }
    }
    Ok(None)
}

pub fn eval_ere_match(
    subject: &str,
    fragments: &[(String, bool)],
    env: &mut BTreeMap<String, String>,
    stderr: &mut String,
    budget: &ExecutionBudget,
) -> i32 {
    let locale = PatternLocale::from_env(env);
    let units = |text: &str| -> Vec<char> {
        if locale.unicode { text.chars().collect() }
        else { crate::vfs::stream_string_to_bytes(text).into_iter().map(char::from).collect() }
    };
    let mut pattern = Vec::new();
    let mut quoted = Vec::new();
    for (text, literal) in fragments {
        let chars = units(text);
        quoted.extend(std::iter::repeat_n(*literal, chars.len()));
        pattern.extend(chars);
    }
    let nocase = env.get("\0shopt_nocasematch").is_some_and(|v| v == "1");
    let mut parser = EreParser {
        pattern: &pattern,
        quoted: &quoted,
        offset: 0,
        groups: 0,
        insensitive: nocase,
        locale: &locale,
        closed_groups: Vec::new(),
        budget,
    };
    let root = match parser.parse_expression() {
        Ok(node) => {
            if parser.offset != pattern.len() {
                stderr.push_str(&format!(
                    "[[ invalid ERE at {}: unmatched closing group\n",
                    parser.offset
                ));
                return 2;
            }
            node
        }
        Err(err) => {
            stderr.push_str(&format!("[[ {err}\n"));
            return 2;
        }
    };

    let matched = match match_ere_ast(&root, parser.groups, &units(subject), &locale, budget) {
        Ok(captures) => captures,
        Err(error) => { stderr.push_str(&format!("[[ {error}\n")); return 2; }
    };
    let status = if matched.is_some() { 0 } else { 1 };

    if env
        .get("\0attr__BASH_REMATCH")
        .is_some_and(|a| a.contains('r'))
    {
        stderr.push_str("BASH_REMATCH: readonly variable\n");
        return status;
    }

    let old_keys: Vec<String> = env
        .keys()
        .filter(|k| k.as_str() == "BASH_REMATCH" || k.starts_with("BASH_REMATCH["))
        .cloned()
        .collect();
    for k in old_keys {
        env.remove(&k);
    }
    if let Some(caps) = matched {
        for (i, cap) in caps.into_iter().enumerate() {
            let value = cap.unwrap_or_default();
            let value = if locale.unicode { value } else {
                crate::vfs::bytes_to_stream_string(&value.chars().map(|ch| ch as u8).collect::<Vec<_>>())
            };
            env.insert(format!("BASH_REMATCH[{i}]"), value);
        }
    }
    sync_array_metadata("BASH_REMATCH", env);
    status
}

fn sync_dirstack_env(cwd: &str, stack: &[String], env: &mut BTreeMap<String, String>) {
    if stack.is_empty() {
        env.remove("\0dirstack");
    } else {
        env.insert("\0dirstack".to_string(), stack.join("\x1f"));
    }
    let old: Vec<String> = env
        .keys()
        .filter(|k| k.starts_with("DIRSTACK["))
        .cloned()
        .collect();
    for k in old {
        env.remove(&k);
    }
    env.insert("DIRSTACK".to_string(), cwd.to_string());
    env.insert("DIRSTACK[0]".to_string(), cwd.to_string());
    for (idx, d) in stack.iter().enumerate() {
        env.insert(format!("DIRSTACK[{}]", idx + 1), d.clone());
    }
    sync_array_metadata("DIRSTACK", env);
}

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use crate::vfs::fuse::FuseAttributes;
    use crate::vfs::fuse_runtime::{run_fuse_future, setattr_fuse_path};
    use super::*;
    use crate::vfs::MemoryVfs;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn file_predicates_check_metadata_without_reading_contents() {
        let fs = crate::vfs::MemoryVfs::new();
        seed_file(&fs, "/file", b"hello").unwrap();
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/file", &FuseAttributes { atime_ns: Some(10_000_000), mtime_ns: Some(10_000_000), ..Default::default() }, &Default::default())).unwrap();
        let mut env = BTreeMap::new();
        let mut test = |op| eval_test_unary_predicate(op, "/file", "/", &mut env, &fs.fuse(), &ExecutionBudget::default());
        assert!(!test("-N"));
        run_fuse_future(setattr_fuse_path(&fs.fuse(), b"/file", &FuseAttributes { atime_ns: Some(10_000_000), mtime_ns: Some(20_000_000), ..Default::default() }, &Default::default())).unwrap();
        assert!(test("-s"));
        assert!(test("-N"));
        contents(&fs, "/file").unwrap();
        assert!(!test("-N"));
    }

    #[test]
    fn unit_builtins_printf_test_pushd_popd_and_cd() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/a/b").unwrap();
        let mut env = BTreeMap::new();
        let mut cwd = "/a".to_string();
        let mut stdin = String::new();

        let pf = builtin_printf(&args(&["%s:%04d\\n", "item", "7"]), &mut env);
        assert_eq!(pf.exit_code, 0);
        assert_eq!(pf.stdout, "item:0007\n");

        let t_ok = builtin_test("[", &args(&["-d", "/a/b", "]"]), "/", &mut env, &vfs.fuse(), &ExecutionBudget::default());
        assert_eq!(t_ok.exit_code, 0);

        let push = try_run_builtin(
            "pushd",
            &args(&["/a/b"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(push.exit_code, 0);
        assert_eq!(cwd, "/a/b");

        let pop = try_run_builtin("popd", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(pop.exit_code, 0);
        assert_eq!(cwd, "/a");
    }

    #[test]
    fn unit_builtins_declare_readonly_unset_getopts_and_eval_test() {
        let vfs = MemoryVfs::new();
        let mut env = BTreeMap::new();
        let mut cwd = "/".to_string();
        let mut stdin = "alpha beta gamma\n".to_string();

        let ec = try_run_builtin(
            "echo",
            &args(&["-n", "-e", "alpha\tbeta"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(ec.exit_code, 0);
        assert_eq!(ec.stdout, "alpha\tbeta");

        let t_num = builtin_test(
            "[",
            &args(&["42", "-gt", "10", "-a", "a", "=", "a", "]"]),
            "/",
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        );
        assert_eq!(t_num.exit_code, 0);
    }

    #[test]
    fn unit_builtins_printf_var_assign_regex_test_let_umask_and_dirs() {
        let vfs = MemoryVfs::new();
        let mut env = BTreeMap::new();
        let mut cwd = "/".to_string();
        let mut stdin = String::new();

        let pf = builtin_printf(&args(&["-v", "OUT_VAR", "%-6s:%03d", "tag", "9"]), &mut env);
        assert_eq!(pf.exit_code, 0);
        assert_eq!(env.get("OUT_VAR").map(String::as_str), Some("tag   :009"));

        let re_test = builtin_test(
            "[[",
            &args(&["v2.4.1", "=~", "^v([0-9]+)\\.([0-9]+)\\.([0-9]+)$", "]]"]),
            "/",
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        );
        assert_eq!(re_test.exit_code, 0);
        assert_eq!(env.get("BASH_REMATCH[1]").map(String::as_str), Some("2"));
        assert_eq!(env.get("BASH_REMATCH[2]").map(String::as_str), Some("4"));

        let lt = try_run_builtin(
            "let",
            &args(&["A = 6 * 7", "B = A + 8"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(lt.exit_code, 0);
        assert_eq!(env.get("A").map(String::as_str), Some("42"));
        assert_eq!(env.get("B").map(String::as_str), Some("50"));

        let um = try_run_builtin(
            "umask",
            &args(&["0027"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(um.exit_code, 0);
        let um_get = try_run_builtin("umask", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(um_get.stdout, "0027\n");
    }

    #[test]
    fn unit_builtins_true_false_colon_and_pwd() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/work/dir").unwrap();
        let mut env = BTreeMap::new();
        let mut cwd = "/work/dir".to_string();
        let mut stdin = String::new();
        assert_eq!(
            try_run_builtin("true", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            try_run_builtin(":", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap()
                .exit_code,
            0
        );
        assert_eq!(
            try_run_builtin("false", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap()
                .exit_code,
            1
        );
        assert_eq!(
            try_run_builtin("pwd", &[], &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default())
                .unwrap()
                .stdout,
            "/work/dir\n"
        );
    }

    #[test]
    fn unit_builtins_umask_symbolic_octal_diagnostics_and_cd_not_a_dir() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/work").unwrap();
        seed_file(&vfs, "/work/regular.txt", b"data").unwrap();
        let mut env = BTreeMap::new();
        let mut cwd = "/work".to_string();
        let mut stdin = String::new();

        let cd_file = try_run_builtin(
            "cd",
            &args(&["regular.txt"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(cd_file.exit_code, 1);
        assert_eq!(cd_file.stderr, "cd: regular.txt: Not a directory\n");

        let bad_opt = builtin_umask(&args(&["-z"]), &mut env);
        assert_eq!(bad_opt.exit_code, 2);
        assert_eq!(bad_opt.stderr, "umask: -z: invalid option\n");

        let bad_oct = builtin_umask(&args(&["0999"]), &mut env);
        assert_eq!(bad_oct.exit_code, 1);
        assert_eq!(bad_oct.stderr, "umask: 0999: octal number out of range\n");

        let bad_sym = builtin_umask(&args(&["u=z"]), &mut env);
        assert_eq!(bad_sym.exit_code, 1);
        assert_eq!(bad_sym.stderr, "umask: u=z: invalid mode\n");

        let set_sym = builtin_umask(&args(&["-S", "u=rwx,g=rx,o="]), &mut env);
        assert_eq!(set_sym.exit_code, 0);
        assert_eq!(set_sym.stdout, "u=rwx,g=rx,o=\n");

        let print_ps = builtin_umask(&args(&["-p", "-S"]), &mut env);
        assert_eq!(print_ps.exit_code, 0);
        assert_eq!(print_ps.stdout, "umask -S u=rwx,g=rx,o=\n");

        env.insert("RO_VAR".to_string(), "initial".to_string());
        env.insert("\0attr__RO_VAR".to_string(), "r".to_string());
        let printf_ro = builtin_printf(&args(&["-v", "RO_VAR", "%s", "changed"]), &mut env);
        assert_eq!(printf_ro.exit_code, 1);
        assert_eq!(printf_ro.stderr, "printf: RO_VAR: readonly variable\n");
        assert_eq!(env.get("RO_VAR").map(String::as_str), Some("initial"));
    }

    #[test]
    fn unit_builtins_dirstack_tilde_cdpath_pwd_and_let_options() {
        let vfs = MemoryVfs::new();
        seed_directory(&vfs, "/home/user/proj/sub").unwrap();
        seed_directory(&vfs, "/opt/libs/target_dir").unwrap();
        let mut env = BTreeMap::new();
        env.insert("HOME".to_string(), "/home/user".to_string());
        env.insert("CDPATH".to_string(), "/opt/libs".to_string());
        let mut cwd = "/home/user".to_string();
        let mut stdin = String::new();

        let push = try_run_builtin(
            "pushd",
            &args(&["/home/user/proj/sub"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(push.exit_code, 0);
        assert_eq!(push.stdout, "~/proj/sub ~\n");

        let dirs_l = try_run_builtin(
            "dirs",
            &args(&["-l", "-v"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(dirs_l.exit_code, 0);
        assert_eq!(dirs_l.stdout, " 0  /home/user/proj/sub\n 1  /home/user\n");

        let cdpath_out = try_run_builtin(
            "cd",
            &args(&["target_dir"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(cdpath_out.exit_code, 0);
        assert_eq!(cdpath_out.stdout, "/opt/libs/target_dir\n");
        assert_eq!(cwd, "/opt/libs/target_dir");

        let pwd_err =
            try_run_builtin("pwd", &args(&["-z"]), &mut stdin, &mut cwd, &mut env, &vfs.fuse(), &ExecutionBudget::default()).unwrap();
        assert_eq!(pwd_err.exit_code, 2);
        assert_eq!(
            pwd_err.stderr,
            "pwd: -z: invalid option\npwd: usage: pwd [-LP]\n"
        );

        let let_help = try_run_builtin(
            "let",
            &args(&["--help"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(let_help.exit_code, 2);
        assert_eq!(let_help.stderr, "let: --help: unsupported option\n");
    }

    #[test]
    fn unit_builtins_printf_test_echo_xpg_and_hash_parity() {
        let vfs = MemoryVfs::new();
        let mut env = BTreeMap::new();
        let mut cwd = "/".to_string();
        let mut stdin = String::new();

        env.insert("\0shopt_xpg_echo".to_string(), "1".to_string());
        let echo_xpg = try_run_builtin(
            "echo",
            &args(&["a\\tb\\c", "ignored"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(echo_xpg.exit_code, 0);
        assert_eq!(echo_xpg.stdout, "a\tb");

        let echo_no_esc = try_run_builtin(
            "echo",
            &args(&["-E", "a\\tb"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(echo_no_esc.stdout, "a\\tb\n");

        let pf_v = builtin_printf(
            &args(&["-vout_var", "%#q|%Q|%(%Y-%m-%d)T", "a b", "x\ny", "0"]),
            &mut env,
        );
        assert_eq!(pf_v.exit_code, 0);
        assert_eq!(
            env.get("out_var").map(String::as_str),
            Some("'a b'|$'x\\ny'|1970-01-01")
        );

        let pf_bad_num = builtin_printf(&args(&["%d", "12abc"]), &mut env);
        assert_eq!(pf_bad_num.exit_code, 1);
        assert_eq!(pf_bad_num.stdout, "12");
        assert_eq!(
            pf_bad_num.stderr,
            "printf: '12abc': value not completely converted\n"
        );

        let test_len = try_run_builtin(
            "test",
            &args(&["-l", "hello", "-eq", "5"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(test_len.exit_code, 0);

        let test_bad_int = try_run_builtin(
            "[",
            &args(&["1+2", "-eq", "3", "]"]),
            &mut stdin,
            &mut cwd,
            &mut env,
            &vfs.fuse(), &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(test_bad_int.exit_code, 2);
        assert_eq!(
            test_bad_int.stderr,
            "[: integer expression expected: '1+2'\n"
        );
    }

    #[test]
    fn unit_builtins_eval_ere_match_rematch_and_syntax_diagnostics() {
        let mut env = BTreeMap::new();
        let mut stderr = String::new();

        let status = eval_ere_match(
            "ab",
            &[("(a(b)|a)".to_string(), false), ("(b)?".to_string(), false)],
            &mut env,
            &mut stderr,
            &ExecutionBudget::new(Default::default(), None),
        );
        assert_eq!(status, 0);
        assert_eq!(stderr, "");
        assert_eq!(env.get("BASH_REMATCH[0]").map(String::as_str), Some("ab"));
        assert_eq!(env.get("BASH_REMATCH[1]").map(String::as_str), Some("ab"));
        assert_eq!(env.get("BASH_REMATCH[2]").map(String::as_str), Some("b"));
        assert_eq!(env.get("BASH_REMATCH[3]").map(String::as_str), Some(""));

        let lit_status = eval_ere_match("a+b", &[("a+b".to_string(), true)], &mut env, &mut stderr, &ExecutionBudget::new(Default::default(), None));
        assert_eq!(lit_status, 0);
        assert_eq!(env.get("BASH_REMATCH[0]").map(String::as_str), Some("a+b"));

        let mut err = String::new();
        let bad_syntax = eval_ere_match("abc", &[("[a-z".to_string(), false)], &mut env, &mut err, &ExecutionBudget::new(Default::default(), None));
        assert_eq!(bad_syntax, 2);
        assert_eq!(err, "[[ invalid ERE at 0: unclosed bracket expression\n");

        let mut ro_err = String::new();
        env.insert("\0attr__BASH_REMATCH".to_string(), "r".to_string());
        let ro_status = eval_ere_match(
            "xyz",
            &[("(x)(yz)".to_string(), false)],
            &mut env,
            &mut ro_err,
            &ExecutionBudget::new(Default::default(), None),
        );
        assert_eq!(ro_status, 0);
        assert_eq!(ro_err, "BASH_REMATCH: readonly variable\n");
        assert_eq!(env.get("BASH_REMATCH[0]").map(String::as_str), Some("a+b"));
    }
}
