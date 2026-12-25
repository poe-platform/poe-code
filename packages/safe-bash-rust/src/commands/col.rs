use super::{CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::{ExecutionBudget, ShellLimits};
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

// A BTreeMap node has up to 11 entries and 12 child pointers. Charge a
// full internal node per entry, including padding/header space. This bounds
// sparse nodes and splits without depending on the tree's private occupancy.
fn tree_entry_bytes<K, V>() -> usize {
    11 * (size_of::<K>() + size_of::<V>()) + 16 * size_of::<usize>()
}

struct WorkingMemory<'a> {
    budget: &'a ExecutionBudget,
    bytes: usize,
}

impl WorkingMemory<'_> {
    fn reserve(&mut self, bytes: usize) -> Result<(), String> {
        self.budget.alloc_guard.try_reserve(bytes).map_err(|_| {
            self.budget.record_exceeded(ShellLimits::limit_error(
                "maxMemoryBytes",
                self.budget.limits.max_memory_bytes,
            ))
        })?;
        self.bytes += bytes;
        Ok(())
    }

    fn grow<T>(&mut self, values: &mut Vec<T>, required: usize) -> Result<(), String> {
        if required <= values.capacity() {
            return Ok(());
        }
        let capacity = required.max(values.capacity() * 2);
        // The old and replacement buffers overlap until the move completes.
        self.reserve(capacity * size_of::<T>())?;
        let mut replacement = Vec::with_capacity(capacity);
        replacement.append(values);
        let old_bytes = values.capacity() * size_of::<T>();
        *values = replacement;
        self.bytes -= old_bytes;
        self.budget.alloc_guard.release(old_bytes);
        Ok(())
    }
}

impl Drop for WorkingMemory<'_> {
    fn drop(&mut self) {
        self.budget.alloc_guard.release(self.bytes);
    }
}

struct Row<'a> {
    columns: BTreeMap<usize, Vec<(char, i64, bool)>>,
    // Drop the allocations before returning their admission to the caller.
    memory: WorkingMemory<'a>,
}

struct LineBuffer<'a> {
    rows: BTreeMap<i64, Row<'a>>,
    memory: WorkingMemory<'a>,
    retained: usize,
    first_line: i64,
    output_line: Option<i64>,
    output_alternate: bool,
    fine: bool,
    tabs: bool,
    no_backspaces: bool,
}

impl LineBuffer<'_> {
    fn cells(&mut self, row: i64, column: usize) -> Result<&mut Vec<(char, i64, bool)>, String> {
        let row = match self.rows.entry(row) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                self.memory.reserve(tree_entry_bytes::<i64, Row<'_>>())?;
                entry.insert(Row {
                    columns: BTreeMap::new(),
                    memory: WorkingMemory {
                        budget: self.memory.budget,
                        bytes: 0,
                    },
                })
            }
        };
        let cells = match row.columns.entry(column) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                row.memory
                    .reserve(tree_entry_bytes::<usize, Vec<(char, i64, bool)>>())?;
                entry.insert(Vec::new())
            }
        };
        let required = if self.no_backspaces {
            1
        } else {
            cells.len() + 1
        };
        row.memory.grow(cells, required)?;
        Ok(cells)
    }

    fn flush(
        &mut self,
        before: i64,
        write: &mut CommandWriter,
        outcome: &mut BuiltinOutcome,
    ) -> bool {
        self.output_line.get_or_insert(self.first_line);
        while self
            .rows
            .first_key_value()
            .is_some_and(|(&number, _)| number < before)
        {
            let (line_number, line) = self.rows.pop_first().unwrap();
            if self.rows.is_empty() {
                // pop_first can retain an empty root; free it before returning
                // the last tree admission.
                self.rows = BTreeMap::new();
            }
            let row_bytes = tree_entry_bytes::<i64, Row<'_>>();
            self.memory.bytes -= row_bytes;
            self.memory.budget.alloc_guard.release(row_bytes);
            if !advance_lines(
                line_number - self.output_line.unwrap(),
                self.fine,
                write,
                outcome,
            ) {
                return false;
            }
            self.output_line = Some(line_number);
            let mut output_column = 0;
            self.retained -= line
                .columns
                .values()
                .flatten()
                .map(|(ch, _, _)| ch.len_utf8())
                .sum::<usize>();
            for (&position, cells) in &line.columns {
                if self.no_backspaces && position < output_column {
                    break;
                }
                while output_column < position {
                    let next_tab = output_column + 8 - output_column % 8;
                    let use_tab = self.tabs && next_tab <= position && next_tab > output_column + 1;
                    if !write(1, if use_tab { "\t" } else { " " }, outcome) {
                        return false;
                    }
                    output_column = if use_tab { next_tab } else { output_column + 1 };
                }
                let mut previous_width = 0i64;
                for &(character, width, alternate) in cells {
                    if !write(1, &"\u{8}\u{8}"[..previous_width.max(0) as usize], outcome) {
                        return false;
                    }
                    if alternate != self.output_alternate {
                        if !write(1, if alternate { "\u{e}" } else { "\u{f}" }, outcome) {
                            return false;
                        }
                        self.output_alternate = alternate;
                    }
                    let mut bytes = [0; 4];
                    if !write(
                        1,
                        &crate::vfs::shell_text(character.encode_utf8(&mut bytes)),
                        outcome,
                    ) {
                        return false;
                    }
                    previous_width = width;
                }
                // Preserve the column-zero boundary instead of native unsigned wraparound.
                output_column = (output_column as i64 + previous_width).max(0) as usize;
            }
        }
        true
    }
}

pub(super) fn run(
    args: &[String],
    mut stdin: CommandInput,
    env: &BTreeMap<String, String>,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let fail = |message: &str| BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("col: {message}\n"),
        exit_code: 1,
    };
    let mut tabs = None;
    let mut no_backspaces = false;
    let mut fine = false;
    let mut pass = false;
    let mut information = None;
    let mut operands = false;
    let mut unexpected_operand = false;
    let mut buffer_lines = 32i64;
    let mut arguments = args.iter();
    'arguments: while let Some(arg) = arguments.next() {
        if arg == "--" && !operands {
            operands = true;
            continue;
        }
        if operands || !arg.starts_with('-') || arg == "-" {
            unexpected_operand = true;
            continue;
        }
        let mut attached = None;
        let flags = if let Some(name) = arg.strip_prefix("--") {
            let name = if let Some((name, value)) = name.split_once('=') {
                attached = Some(value);
                name
            } else {
                name
            };
            let Some((_, flag)) = [
                ("no-backspaces", "b"),
                ("fine", "f"),
                ("tabs", "h"),
                ("spaces", "x"),
                ("pass", "p"),
                ("lines", "l"),
                ("help", "H"),
                ("version", "V"),
            ]
            .into_iter()
            .find(|(option, _)| !name.is_empty() && option.starts_with(name)) else {
                return fail(&format!("unrecognized option '{arg}'"));
            };
            if attached.is_some() && flag != "l" {
                return fail(&format!("option '{arg}' does not take an argument"));
            }
            flag
        } else {
            &arg[1..]
        };
        let mut flags = flags.chars();
        while let Some(flag) = flags.next() {
            match flag {
                'b' => no_backspaces = true,
                'f' => fine = true,
                'h' | 'x' => {
                    let requested_tabs = flag == 'h';
                    if tabs.is_some_and(|tabs| tabs != requested_tabs) {
                        return fail("mutually exclusive arguments: --tabs --spaces");
                    }
                    tabs = Some(requested_tabs);
                }
                'p' => pass = true,
                'H' | 'V' => {
                    information = Some(flag);
                    break 'arguments;
                }
                'l' => {
                    let value = attached
                        .or_else(|| (!flags.as_str().is_empty()).then_some(flags.as_str()))
                        .or_else(|| arguments.next().map(String::as_str));
                    let Some(value) = value else {
                        return fail("option requires an argument -- 'l'");
                    };
                    let trimmed =
                        value.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
                    let digits = trimmed.strip_prefix('+').unwrap_or(trimmed);
                    let Ok(lines) = digits.parse::<u32>() else {
                        return fail("bad -l argument");
                    };
                    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
                        return fail("bad -l argument");
                    }
                    buffer_lines = i64::from(lines);
                    break;
                }
                _ => {
                    return fail(&format!(
                        "invalid option -- '{flag}'\nTry 'col --help' for more information."
                    ));
                }
            }
        }
    }
    let mut outcome = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 0,
    };
    if let Some(flag) = information {
        outcome.stdout = if flag == 'H' {
            "Usage: col [options]\nFilter reverse line feeds and overstrikes from standard input.\n  -b, --no-backspaces  keep the last character at each column\n  -f, --fine           preserve half-line spacing\n  -x, --spaces         expand tabs to spaces\n  -h, --tabs           compress spaces to tabs (default)\n  -p, --pass           preserve unknown control characters\n  -l, --lines NUM      buffer at least NUM lines (default 32)\n  -H, --help\n  -V, --version\n"
        } else {
            "col (safe-bash virtual implementation)\n"
        }.into();
        return outcome;
    }
    if unexpected_operand {
        return fail("unexpected operand");
    }
    let bytewise = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
        .and_then(|locale| locale.split('@').next())
        .is_some_and(|charset| {
            charset.eq_ignore_ascii_case("C") || charset.eq_ignore_ascii_case("POSIX")
        });
    let limits = &budget.limits;
    let record_limit = 1024 * 1024;
    let input_limit = limits.max_input_bytes.min(16 * 1024 * 1024);
    // Input work and emitted work share a cumulative budget, never reset on flush.
    let work = std::cell::Cell::new(64 * 1024 * 1024usize);
    let writer = write;
    let write: &mut CommandWriter = &mut |fd, text, outcome| {
        let Some(remaining) = work.get().checked_sub(text.len() + 1) else {
            outcome.stderr.push_str("col: work limit exceeded\n");
            outcome.exit_code = 1;
            return false;
        };
        work.set(remaining);
        writer(fd, text, outcome)
    };
    let mut buffer = LineBuffer {
        rows: BTreeMap::new(),
        memory: WorkingMemory { budget, bytes: 0 },
        retained: 0,
        first_line: 0,
        output_line: None,
        output_alternate: false,
        fine,
        tabs: tabs.unwrap_or(true),
        no_backspaces,
    };
    let mut flushed_half_lines = 0;
    let mut warned = false;
    let mut output_stopped = false;
    let scale = if fine { 1 } else { 2 };
    let (mut row, mut column, mut last_line) = (0i64, 0usize, i64::MIN);
    let mut max_motion = 0;
    let mut last_width = 1;

    let mut escape = false;
    let mut alternate = false;
    let mut consume = |text: &str| -> Result<(), String> {
        for character in text.chars() {
            let remaining = work.get().checked_sub(1).ok_or("work limit exceeded")?;
            work.set(remaining);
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
                    if column > 0 {
                        column = (column as i64 - last_width).max(0) as usize;
                    }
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
            // C.UTF-8 iswspace excludes nonbreaking spaces. Handle whitespace
            // before -p, moving the cursor without retaining an output cell.
            match character {
                '\u{c}' | '\u{2028}' | '\u{2029}' => continue,
                '\u{1680}'
                | '\u{2000}'..='\u{2006}'
                | '\u{2008}'..='\u{200a}'
                | '\u{205f}'
                | '\u{3000}' => {
                    column += super::coreutils::fold_char_width(character as u32);
                    continue;
                }
                _ => {}
            }
            let control = character.is_control();
            if control && !pass {
                continue;
            }
            let width = if control && character != '\0' {
                -1
            } else {
                super::coreutils::fold_char_width(character as u32) as i64
            };
            if column >= record_limit {
                return Err("column limit exceeded".into());
            }
            let mut position = if fine { row } else { (row + 1).div_euclid(2) };
            let floor = buffer.first_line + flushed_half_lines / scale;
            if flushed_half_lines > 0 && position < floor {
                if !warned {
                    let warning = if row < 0 {
                        "past first line"
                    } else {
                        "-- line already flushed"
                    };
                    if !write(
                        2,
                        &format!("col: warning: can't back up {warning}.\n"),
                        &mut outcome,
                    ) {
                        output_stopped = true;
                        return Err(String::new());
                    }
                    warned = true;
                }
                row += (floor - position) * scale;
                position = floor;
            }
            buffer.first_line = buffer.first_line.min(position);
            // Match native col's 32-half-line flush margin; motion alone does not flush.
            if position * scale - flushed_half_lines >= buffer_lines * 2 + 32 {
                flushed_half_lines = position * scale - buffer_lines * 2;
                if !buffer.flush(
                    buffer.first_line + flushed_half_lines / scale,
                    write,
                    &mut outcome,
                ) {
                    output_stopped = true;
                    return Err(String::new());
                }
            }
            let mut retained = buffer.retained + character.len_utf8();
            if no_backspaces
                && let Some(cells) = buffer
                    .rows
                    .get(&position)
                    .and_then(|row| row.columns.get(&column))
            {
                retained -= cells.iter().map(|(ch, _, _)| ch.len_utf8()).sum::<usize>();
            }
            if retained > record_limit {
                return Err("record limit exceeded".into());
            }
            let cells = buffer.cells(position, column)?;
            if no_backspaces {
                cells.clear();
            }
            cells.push((character, width, alternate));
            buffer.retained = retained;
            last_width = width;
            column += width.max(0) as usize;
            last_line = last_line.max(position + 1);
        }
        Ok(())
    };
    let mut pending_memory = WorkingMemory { budget, bytes: 0 };
    let mut pending = Vec::new();
    let mut input_bytes = 0usize;
    let mut result = Ok(());
    let read = stdin.read_stdin(|chunk| {
        input_bytes = input_bytes.saturating_add(chunk.len());
        if input_bytes > input_limit {
            result =
                Err(budget.record_exceeded(ShellLimits::limit_error("maxInputBytes", input_limit)));
            return false;
        }
        if bytewise {
            for &byte in chunk {
                // C/POSIX escapes are four cursor cells, not a single wide cell.
                // Feed them through the same limits and motion as ASCII input.
                let escaped = [
                    b'\\',
                    b'x',
                    b"0123456789abcdef"[(byte >> 4) as usize],
                    b"0123456789abcdef"[(byte & 15) as usize],
                ];
                let bytes = if byte.is_ascii() {
                    std::slice::from_ref(&byte)
                } else {
                    &escaped
                };
                result = consume(std::str::from_utf8(bytes).unwrap());
                if result.is_err() {
                    return false;
                }
            }
            return true;
        }
        let required = pending.len() + chunk.len();
        if let Err(error) = pending_memory.grow(&mut pending, required) {
            result = Err(error);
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
    if output_stopped {
        return outcome;
    }
    if let Err(error) = read.and(result).and_then(|()| {
        if pending.is_empty() {
            Ok(())
        } else {
            Err("input must be valid UTF-8".into())
        }
    }) {
        outcome.stderr.push_str(&format!("col: {error}\n"));
        outcome.exit_code = 1;
        return outcome;
    }
    if max_motion == 0 && column == 0 {
        return outcome;
    }
    last_line = last_line.max(buffer.first_line + i64::from(input_bytes > 0));
    if !buffer.flush(i64::MAX, write, &mut outcome) {
        return outcome;
    }
    let output_line = buffer.output_line.unwrap();
    if buffer.output_alternate && !write(1, "\u{f}", &mut outcome) {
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
        (last_line - output_line.max(0)).max(i64::from(input_bytes > 0))
    };
    advance_lines(trailing, fine, write, &mut outcome);
    outcome
}

#[cfg(test)]
#[path = "col_memory_tests.rs"]
mod memory_tests;

#[cfg(test)]
#[path = "col_options_tests.rs"]
mod options_tests;

#[cfg(test)]
#[path = "col_information_tests.rs"]
mod information_tests;
