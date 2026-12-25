use super::{CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::{ExecutionBudget, ShellLimits};

pub(super) fn run(
    args: &[String],
    mut stdin: CommandInput,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let fail = |message: &str| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("colrm: {message}\n"),
        exit_code: 1,
    };
    let mut operands = [None; 2];
    let mut count = 0;
    let mut options = true;
    let mut outcome = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    for arg in args {
        if options && arg == "--" {
            options = false;
            continue;
        }
        if options && arg.starts_with('-') && arg != "-" {
            let flag = if let Some(name) = arg.strip_prefix("--") {
                if !name.is_empty() && "help".starts_with(name) {
                    'h'
                } else if !name.is_empty() && "version".starts_with(name) {
                    'V'
                } else {
                    return fail(&format!("unrecognized option '{arg}'"));
                }
            } else {
                // Both recognized flags exit immediately, including in a cluster.
                arg[1..].chars().next().unwrap()
            };
            outcome.stdout = match flag {
                'h' => "Usage: colrm [startcol [endcol]]\nRemove inclusive, one-based display columns from standard input.\nOmit endcol to remove through the end of each line.\n  -h, --help\n  -V, --version\n".into(),
                'V' => "colrm (safe-bash virtual implementation)\n".into(),
                _ => return fail(&format!("invalid option -- '{flag}'")),
            };
            return outcome;
        }
        if count < operands.len() {
            operands[count] = Some(arg.as_str());
            count += 1;
        }
    }
    let mut columns = [0u64; 2];
    for (column, operand) in columns.iter_mut().zip(operands) {
        if let Some(operand) = operand {
            let digits = operand.trim_start_matches([' ', '\t', '\n', '\u{b}', '\u{c}', '\r']);
            let digits = digits.strip_prefix('+').unwrap_or(digits);
            let Some(value) = digits
                .parse::<u64>()
                .ok()
                .filter(|_| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
            else {
                return fail(&format!("invalid number '{operand}'"));
            };
            *column = value;
        }
    }
    let [start, end] = columns;
    let mut column = 0u64;
    let mut cutting = false;
    let mut finished = false;
    // Only an incomplete UTF-8 character survives a read; no line buffer or
    // range-sized padding allocation is needed.
    let mut pending = [0u8; 4];
    let mut pending_len = 0;
    let mut input_bytes = 0usize;
    let mut result = Ok(());
    let read = stdin.read_stdin(|chunk| {
        result = (|| -> Result<(), String> {
            budget.check_cancelled()?;
            input_bytes = input_bytes.saturating_add(chunk.len());
            if input_bytes > budget.limits.max_input_bytes {
                return Err(budget.record_exceeded(ShellLimits::limit_error(
                    "maxInputBytes",
                    budget.limits.max_input_bytes,
                )));
            }
            if start == 0 {
                return if write(1, &crate::vfs::bytes_to_stream_string(chunk), &mut outcome) {
                    Ok(())
                } else {
                    Err(String::new())
                };
            }
            for &byte in chunk {
                pending[pending_len] = byte;
                pending_len += 1;
                let character = match std::str::from_utf8(&pending[..pending_len]) {
                    Ok(text) => text.chars().next().unwrap(),
                    Err(error) if error.error_len().is_none() => continue,
                    Err(_) => return Err("input must be valid UTF-8".into()),
                };
                pending_len = 0;
                budget.tick_iteration()?;
                if character == '\n' {
                    column = 0;
                    cutting = false;
                    finished = false;
                } else if finished {
                    // util-linux defers right padding until another non-newline
                    // character, including for reversed ranges.
                    while column > end {
                        budget.tick_iteration()?;
                        if !write(1, " ", &mut outcome) {
                            return Err(String::new());
                        }
                        column -= 1;
                    }
                } else {
                    let previous = column;
                    column = match character {
                        '\t' => column + 8 - column % 8,
                        '\u{8}' => column.saturating_sub(1),
                        // fold counts controls as one; colrm clamps their
                        // negative portable width to zero instead.
                        _ if character.is_control() => column,
                        _ => column + super::coreutils::fold_char_width(character as u32) as u64,
                    };
                    if cutting || column >= start {
                        if !cutting {
                            cutting = true;
                            for _ in previous..start - 1 {
                                budget.tick_iteration()?;
                                if !write(1, " ", &mut outcome) {
                                    return Err(String::new());
                                }
                            }
                        }
                        if end != 0 && column >= end {
                            finished = true;
                        }
                        continue;
                    }
                }
                let mut bytes = [0; 4];
                if !write(
                    1,
                    &crate::vfs::shell_text(character.encode_utf8(&mut bytes)),
                    &mut outcome,
                ) {
                    return Err(String::new());
                }
            }
            Ok(())
        })();
        result.is_ok()
    });
    if let Err(error) = read.and(result).and_then(|()| {
        if pending_len == 0 {
            Ok(())
        } else {
            Err("input must be valid UTF-8".into())
        }
    }) {
        if !error.is_empty() {
            outcome.stderr.push_str(&format!("colrm: {error}\n"));
        }
        outcome.exit_code = 1;
    }
    outcome
}
