use super::{CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::SafeBashFs;
use std::collections::BTreeMap;

fn advance_lines(
    distance: i64,
    fine: bool,
    write: &mut CommandWriter,
    outcome: &mut BuiltinOutcome,
) -> bool {
    let full_lines = if fine { distance / 2 } else { distance };
    for _ in 0..full_lines {
        if !write(1, "\n", outcome) {
            return false;
        }
    }
    !fine
        || distance % 2 == 0
        || write(
            1,
            if full_lines == 0 {
                "\u{1b}9\r"
            } else {
                "\u{1b}9"
            },
            outcome,
        )
}

pub(super) fn run(
    args: &[String],
    mut stdin: CommandInput,
    fs: &dyn SafeBashFs,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let fail = |message: &str| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("col: {message}\n"),
        exit_code: 1,
    };
    let mut tabs = true;
    let mut no_backspaces = false;
    let mut fine = false;
    let mut pass = false;
    let mut help = false;
    let mut version = false;
    let mut operands = false;
    let mut unexpected_operand = false;
    for arg in args {
        if arg == "--" && !operands {
            operands = true;
            continue;
        }
        if operands || !arg.starts_with('-') || arg == "-" {
            unexpected_operand = true;
            continue;
        }
        let flags = if let Some(name) = arg.strip_prefix("--") {
            let Some((_, flag)) = [
                ("no-backspaces", "b"),
                ("fine", "f"),
                ("tabs", "h"),
                ("spaces", "x"),
                ("pass", "p"),
                ("help", "H"),
                ("version", "V"),
            ]
            .into_iter()
            .find(|(option, _)| !name.is_empty() && option.starts_with(name)) else {
                return fail(&format!("unrecognized option '{arg}'"));
            };
            flag
        } else {
            &arg[1..]
        };
        for flag in flags.chars() {
            match flag {
                'b' => no_backspaces = true,
                'f' => fine = true,
                'h' => tabs = true,
                'x' => tabs = false,
                'p' => pass = true,
                'H' => help = true,
                'V' => version = true,
                _ => return fail(&format!("invalid option -- '{flag}'")),
            }
        }
    }
    let mut outcome = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    if help || version {
        outcome.stdout = if help {
            "Usage: col [options]\nFilter reverse line feeds and overstrikes from standard input.\n  -b, --no-backspaces  keep the last character at each column\n  -f, --fine           preserve half-line spacing\n  -x, --spaces         expand tabs to spaces\n  -h, --tabs           compress spaces to tabs (default)\n  -p, --pass           preserve unknown control characters\n  -H, --help\n  -V, --version\n"
        } else {
            "col (safe-bash virtual implementation)\n"
        }.into();
        return outcome;
    }
    if unexpected_operand {
        return fail("unexpected operand");
    }
    let limits = fs.shell_limits();
    let record_limit = 1024 * 1024;
    let input_limit = limits.max_input_bytes.min(16 * 1024 * 1024);
    let mut rows: BTreeMap<i64, BTreeMap<usize, Vec<(char, usize, bool)>>> = BTreeMap::new();
    let (mut row, mut column, mut last_line, mut first_line) = (0i64, 0usize, i64::MIN, 0i64);
    let mut max_motion = 0;
    let mut retained = 0usize;
    let mut escape = false;
    let mut alternate = false;
    let mut consume = |text: &str| -> Result<(), String> {
        for character in text.chars() {
            if escape {
                escape = false;
                match character {
                    '7' | '\u{7}' => row -= 2,
                    '8' | '\u{8}' => row -= 1,
                    '9' | '\t' => {
                        row += 1;
                        max_motion = max_motion.max(row);
                        last_line = last_line.max((row + 1).div_euclid(2));
                    }
                    _ => {}
                }
                continue;
            }
            match character {
                '\u{1b}' => {
                    escape = true;
                    continue;
                }
                '\n' => {
                    row += 2;
                    column = 0;
                    max_motion = max_motion.max(row);
                    last_line = last_line.max((row + 1).div_euclid(2));
                    continue;
                }
                '\u{b}' => {
                    row -= 2;
                    continue;
                }
                '\r' => {
                    column = 0;
                    continue;
                }
                '\u{8}' => {
                    column = column.saturating_sub(1);
                    continue;
                }
                '\t' => {
                    column += 8 - column % 8;
                    continue;
                }
                ' ' => {
                    column += 1;
                    continue;
                }
                '\u{e}' | '\u{f}' => {
                    alternate = character == '\u{e}';
                    continue;
                }
                _ => {}
            }
            let control = character.is_control();
            if control && !pass {
                continue;
            }
            let width = if control {
                0
            } else {
                super::coreutils::fold_char_width(character as u32)
            };
            if column >= record_limit {
                return Err("column limit exceeded".into());
            }
            retained += character.len_utf8();
            if retained > record_limit {
                return Err("record limit exceeded".into());
            }
            let position = if fine { row } else { (row + 1).div_euclid(2) };
            let cells = rows.entry(position).or_default().entry(column).or_default();
            if no_backspaces {
                cells.clear();
            }
            cells.push((character, width, alternate));
            column += width;
            first_line = first_line.min(position);
            last_line = last_line.max(position + 1);
        }
        Ok(())
    };
    let mut pending = Vec::new();
    let mut input_bytes = 0usize;
    let mut result = Ok(());
    let read = stdin.read_stdin(|chunk| {
        input_bytes = input_bytes.saturating_add(chunk.len());
        if input_bytes > input_limit {
            result = Err(fs.limit_error("maxInputBytes", input_limit));
            return false;
        }
        pending.extend_from_slice(chunk);
        let valid = match std::str::from_utf8(&pending) {
            Ok(text) => text.len(),
            Err(error) if error.error_len().is_none() => error.valid_up_to(),
            Err(_) => {
                result = Err("input must be valid UTF-8".into());
                return false;
            }
        };
        result = consume(std::str::from_utf8(&pending[..valid]).unwrap());
        pending.drain(..valid);
        result.is_ok()
    });
    if let Err(error) = read.and(result) {
        return fail(&error);
    }
    if !pending.is_empty() {
        return fail("input must be valid UTF-8");
    }
    last_line = last_line.max(first_line + i64::from(input_bytes > 0));
    let mut output_line = first_line;
    let mut output_alternate = false;
    for (&line_number, line) in &rows {
        if !advance_lines(line_number - output_line, fine, write, &mut outcome) {
            return outcome;
        }
        output_line = line_number;
        let mut output_column = 0;
        for (&position, cells) in line {
            while output_column < position {
                let next_tab = output_column + 8 - output_column % 8;
                let use_tab = tabs && next_tab <= position && next_tab > output_column + 1;
                if !write(1, if use_tab { "\t" } else { " " }, &mut outcome) {
                    return outcome;
                }
                output_column = if use_tab { next_tab } else { output_column + 1 };
            }
            let mut previous_width = 0;
            for &(character, width, alternate) in cells {
                if !write(1, &"\u{8}".repeat(previous_width), &mut outcome) {
                    return outcome;
                }
                if alternate != output_alternate {
                    if !write(1, if alternate { "\u{e}" } else { "\u{f}" }, &mut outcome) {
                        return outcome;
                    }
                    output_alternate = alternate;
                }
                let mut bytes = [0; 4];
                if !write(
                    1,
                    &crate::vfs::shell_text(character.encode_utf8(&mut bytes)),
                    &mut outcome,
                ) {
                    return outcome;
                }
                previous_width = width;
            }
            output_column = position + previous_width;
        }
    }
    if output_alternate && !write(1, "\u{f}", &mut outcome) {
        return outcome;
    }
    let trailing = if fine {
        let distance = max_motion - output_line.max(0);
        if max_motion % 2 != 0 {
            distance + 1
        } else if distance == 0 && input_bytes > 0 {
            2
        } else {
            distance
        }
    } else {
        last_line - output_line
    };
    advance_lines(trailing, fine, write, &mut outcome);
    outcome
}
