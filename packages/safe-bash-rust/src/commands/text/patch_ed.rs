use super::{ExecutionBudget, FuseFileSystem, PatchOpts, flush_patched_file, resolve_posix_path};

// Interpret only diff's numeric a/c/d commands, never arbitrary editor commands.
pub(super) fn command(line: &str, current: usize) -> Option<(usize, usize, u8)> {
    let (&operation, address) = line.as_bytes().split_last()?;
    if !matches!(operation, b'a' | b'c' | b'd') {
        return None;
    }
    if address.is_empty() {
        return (operation == b'a').then_some((current, current, operation));
    }
    let number = |bytes: &[u8]| {
        if bytes.is_empty() || !bytes.iter().all(u8::is_ascii_digit) {
            return None;
        }
        bytes.iter().try_fold(0usize, |n, b| {
            n.checked_mul(10)?.checked_add(usize::from(b - b'0'))
        })
    };
    let mut range = address.split(|b| *b == b',');
    let first = number(range.next()?)?;
    let last = match range.next() {
        Some(end) => number(end)?,
        None => first,
    };
    (range.next().is_none() && first <= last && (operation == b'a' || first > 0))
        .then_some((first, last, operation))
}

pub(super) fn apply<'a>(
    script: impl Iterator<Item = &'a str>,
    target: Option<&str>,
    output: Option<&str>,
    opts: &PatchOpts,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    let target = target.ok_or("ed patch requires a target file")?;
    let full = resolve_posix_path(&opts.work_cwd, target);
    let original = super::super::collect_operand(fs, budget, &full)?;
    let original = crate::vfs::bytes_to_stream_string(&original);
    let mut file_lines: Vec<String> = original.split_terminator('\n').map(str::to_owned).collect();
    let mut no_trailing_newline = !original.is_empty() && !original.ends_with('\n');
    let mut script = script.peekable();
    let mut current = 0;
    let mut changed = false;
    while let Some(line) = script.next() {
        budget.tick_loop()?;
        if line.is_empty() {
            continue;
        }
        let (first, last, operation) =
            command(line, current).ok_or("malformed ed patch command")?;
        if last > file_lines.len() {
            return Err("ed address outside target".into());
        }
        let start = if operation == b'a' { last } else { first - 1 };
        let mut replacement = Vec::new();
        if operation != b'd' {
            loop {
                budget.tick_loop()?;
                let body = script.next().ok_or("truncated ed patch body")?;
                if body == "." {
                    break;
                }
                replacement.push(body.to_owned());
            }
            // GNU diff quotes a literal dot as '..', then unquotes that line.
            if replacement.last().is_some_and(|line| line == "..")
                && script.peek() == Some(&"s/.//")
            {
                *replacement.last_mut().unwrap() = ".".into();
                script.next();
            }
        }
        current = start + replacement.len();
        if last == file_lines.len() {
            no_trailing_newline = false;
        }
        file_lines.splice(start..last, replacement);
        changed = true;
    }
    let mut stdout = String::new();
    if changed {
        // Nothing reaches the filesystem until every command and address passes.
        flush_patched_file(
            target,
            output,
            &file_lines,
            no_trailing_newline,
            false,
            false,
            opts.always_backup,
            opts,
            fs,
            budget,
            &mut None,
            &mut stdout,
        )?;
    }
    Ok(stdout)
}
