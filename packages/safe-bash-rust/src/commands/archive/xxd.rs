use super::{BuiltinOutcome, ExecutionBudget, FuseFileSystem, err_out, ok_out};
use crate::commands::{CommandInput, CommandWriter, coreutils::stream_file_error};
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::*;
use std::fmt::Write;

fn input_error(e: &str) -> BuiltinOutcome {
    err_out(
        &format!("xxd: {e}\n"),
        if e.starts_with("ENOENT:") { 2 } else { 1 },
    )
}

fn named_write_error(error: String, operation: &str, path: &str) -> String {
    if path == "/" && error.starts_with("EISDIR:") {
        "EISDIR: illegal operation on a directory '/'".into()
    } else {
        stream_file_error(error, operation, path)
    }
}

fn read_input(
    stdin: &mut CommandInput,
    name: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    mut consume: impl FnMut(&[u8]) -> bool,
) -> Result<(), String> {
    let limit = budget.limits.max_input_bytes;
    let mut left = limit;
    let mut feed = |chunk: &[u8]| {
        left = left.checked_sub(chunk.len()).ok_or_else(|| {
            budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit))
        })?;
        Ok(chunk.chunks(8192).all(&mut consume))
    };
    if name == "-" {
        let mut status = Ok(true);
        stdin.read_stdin(|chunk| {
            status = feed(chunk);
            matches!(status, Ok(true))
        })?;
        status.map(|_| ())
    } else {
        let path = crate::vfs::path::absolute_operand(cwd, name);
        let options = budget.fuse_path_options(&path)?;
        let mut file = run_fuse_future(open_fuse_file(
            fs, &crate::vfs::stream_string_to_bytes(&path),
            &FuseOpenOptions { access: FuseAccess::Read, synchronization: None, write_operation: None, special: None }, &options,
        )).map_err(|error| stream_file_error(error, "readStream", &path))?;
        let reading = (|| {
            let stat = &file.path.entry.stat.metadata;
            if stat.kind == crate::vfs::VfsEntryKind::Directory {
                return Err("EISDIR: illegal operation on a directory".into());
            }
            let end = if stat.kind == crate::vfs::VfsEntryKind::File && stat.mode & 0o170000 == 0o100000 {
                stat.size as u64
            } else {
                u64::MAX
            };
            let mut position = 0;
            while position < end {
                options.operation.check()?;
                let maximum = (end - position).min(8192) as usize;
                let chunk = fs.read(file.path.entry.ino, file.fh, position, maximum, &options.operation)?;
                options.operation.check()?;
                if chunk.len() > maximum {
                    return Err("EIO: provider exceeded requested read size".into());
                }
                position += chunk.len() as u64;
                if chunk.is_empty() || !feed(&chunk)? {
                    break;
                }
            }
            Ok(())
        })();
        combine_cleanup(reading, file.release(&Default::default()))
            .map_err(|error| stream_file_error(error, "readStream", &path))
    }
}

const MAX_ADDRESS: u64 = (1 << 53) - 1;

fn hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn parse_xxd_num(text: &str) -> Result<u64, String> {
    let (digits, radix) =
        if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
            (hex, 16)
        } else if text.starts_with('0') {
            (text, 8)
        } else {
            (text, 10)
        };
    if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return Err(format!("invalid number '{text}'"));
    }
    u64::from_str_radix(digits, radix)
        .ok()
        .filter(|&v| v <= MAX_ADDRESS)
        .ok_or_else(|| format!("number out of range '{text}'"))
}

pub(crate) fn cmd_xxd(
    args: &[String],
    mut stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut autoskip = false;
    let mut capitalize = false;
    let mut plain = false;
    let mut reverse = false;
    let mut decimal_addr = false;
    let mut upper_hex = false;
    let mut bits_mode = false;
    let mut c_include = false;
    let mut little_endian = false;
    let mut numbers = Vec::new();
    let mut custom_name: Option<String> = None;
    let mut operands: Vec<String> = Vec::new();

    let mut ended = false;
    let mut normalized_args: Vec<String> = Vec::with_capacity(args.len());
    for arg in args {
        if ended {
            normalized_args.push(arg.clone());
            continue;
        }
        if arg == "--" {
            ended = true;
            normalized_args.push(arg.clone());
            continue;
        }
        let mapped = match arg.as_str() {
            "-ps" | "-plain" | "-postscript" => "-p",
            "-revert" => "-r",
            "-cols" => "-c",
            "-groupsize" => "-g",
            "-len" => "-l",
            "-bits" => "-b",
            "-include" => "-i",
            "-name" => "-n",
            "-autoskip" => "-a",
            "-capitalize" => "-C",
            other => other,
        };
        normalized_args.push(mapped.to_string());
    }

    ended = false;
    let mut i = 0usize;
    while i < normalized_args.len() {
        let a = normalized_args[i].as_str();
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            operands.push(a.to_string());
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            return err_out(&format!("xxd: unrecognized option '{a}'\n"), 2);
        }
        let chars: Vec<char> = a[1..].chars().collect();
        let mut c_idx = 0usize;
        while c_idx < chars.len() {
            let ch = chars[c_idx];
            match ch {
                'a' => autoskip = !autoskip,
                'C' => capitalize = true,
                'p' => plain = true,
                'r' => reverse = true,
                'd' => decimal_addr = true,
                'u' => upper_hex = true,
                'b' => bits_mode = true,
                'i' => c_include = true,
                'e' => little_endian = true,
                'c' | 'g' | 'l' | 's' | 'o' | 'n' => {
                    let rest: String = chars[c_idx + 1..].iter().collect();
                    let val = if !rest.is_empty() {
                        rest
                    } else if i + 1 < normalized_args.len() {
                        i += 1;
                        normalized_args[i].clone()
                    } else {
                        return err_out(
                            &format!("xxd: option requires an argument -- '{ch}'\n"),
                            2,
                        );
                    };
                    if ch == 'n' {
                        custom_name = Some(val);
                    } else {
                        numbers.push((ch, val));
                    }
                    break;
                }
                _ => return err_out(&format!("xxd: invalid option -- '{ch}'\n"), 2),
            }
            c_idx += 1;
        }
        i += 1;
    }

    if operands.len() > 2 {
        return err_out(&format!("xxd: extra operand '{}'\n", operands[2]), 2);
    }
    let infile = operands.first().map(String::as_str).unwrap_or("-");
    let mode = 0o666
        & !env
            .get("\0umask")
            .and_then(|s| u32::from_str_radix(s, 8).ok())
            .unwrap_or(0o022);
    let outpath = operands
        .get(1)
        .filter(|name| name.as_str() != "-")
        .map(|s| crate::vfs::path::absolute_operand(cwd, s));
    let mut named_output = None;
    if !reverse && let Some(path) = &outpath {
        let opened = (|| {
            let options = OpenFuseOutputOptions {
                resolution: budget.fuse_path_options(path)?,
                mode: Some(mode),
                write_operation: Some(FuseWriteOperation::Write),
                ..Default::default()
            };
            run_fuse_future(FuseOutputStream::open(
                fs,
                &crate::vfs::stream_string_to_bytes(path),
                options,
            ))
        })();
        match opened {
            Ok(output) => named_output = Some(output),
            Err(e) => return input_error(&named_write_error(e, "writeFile", path)),
        }
    }
    let mut result = (|| {
        if (plain && (bits_mode || c_include || little_endian))
            || (little_endian && (bits_mode || c_include))
            || (bits_mode && c_include)
        {
            return err_out("xxd: incompatible display modes\n", 2);
        }
        if reverse && (bits_mode || c_include || little_endian) {
            return err_out("xxd: cannot revert this type of hexdump\n", 2);
        }
        let default_cols = if plain {
            30
        } else if c_include {
            12
        } else if bits_mode {
            6
        } else {
            16
        };
        let mut cols = default_cols;
        let mut group_bytes = if little_endian {
            4
        } else if bits_mode {
            1
        } else {
            2
        };
        let mut seek = 0i64;
        let mut max_len = None;
        let mut displacement = 0;
        for key in ['c', 'g', 's', 'l', 'o'] {
            for (_, val) in numbers.iter().filter(|(flag, _)| *flag == key) {
                let spec = if key == 's' {
                    val.strip_prefix('+').unwrap_or(val)
                } else {
                    val
                };
                let negative = key == 's' && spec.starts_with('-');
                let number = match parse_xxd_num(if negative { &spec[1..] } else { spec }) {
                    Ok(n) => n,
                    Err(e) => return err_out(&format!("xxd: {e}\n"), 2),
                };
                match key {
                    'c' => {
                        cols = if number == 0 && !plain {
                            default_cols
                        } else {
                            usize::try_from(number).unwrap_or(usize::MAX)
                        }
                    }
                    'g' => group_bytes = usize::try_from(number).unwrap_or(usize::MAX),
                    's' => {
                        seek = if negative {
                            -(number as i64)
                        } else {
                            number as i64
                        }
                    }
                    'l' => max_len = Some(number),
                    _ => displacement = number,
                }
            }
            if key == 'g' && little_endian && group_bytes != 0 && !group_bytes.is_power_of_two() {
                return err_out(
                    "xxd: number of octets per group must be a power of 2 with -e\n",
                    2,
                );
            }
        }
        if reverse && (numbers.iter().any(|(c, _)| *c == 'l' || *c == 'o') || decimal_addr) {
            return err_out(
                "xxd: reverse does not support seek, length, displacement, or decimal addresses\n",
                2,
            );
        }
        if reverse {
            if let Some(path) = &outpath {
                let opened = (|| {
                    let options = OpenFuseOutputOptions {
                        resolution: budget.fuse_path_options(path)?,
                        flag: FuseCreateFlag::Append,
                        mode: Some(mode),
                        write_operation: Some(FuseWriteOperation::Write),
                        ..Default::default()
                    };
                    run_fuse_future(FuseOutputStream::open(
                        fs,
                        &crate::vfs::stream_string_to_bytes(path),
                        options,
                    ))
                })();
                match opened {
                    Ok(output) => named_output = Some(output),
                    Err(e) => return input_error(&stream_file_error(e, "open", path)),
                }
            }
            let mut result = ok_out("");
            let mut emit = |offset: u64, bytes: &[u8]| -> Result<(), String> {
                if let Some(path) = &outpath {
                    let written = (|| {
                        budget.add_output_bytes(bytes.len())?;
                        let file = named_output.as_ref().unwrap().file();
                        let operation = FuseOptions {
                            cancel: Some(&budget.cancel_token),
                            ..Default::default()
                        };
                        let mutation = FuseMutationOptions {
                            operation,
                            ..Default::default()
                        };
                        let mut consumed = 0;
                        while consumed < bytes.len() {
                            budget.check_cancelled()?;
                            let chunk = &bytes[consumed..bytes.len().min(consumed + 65536)];
                            let count = fs.write(
                                file.path.entry.ino,
                                file.fh,
                                offset + consumed as u64,
                                chunk,
                                &mutation,
                            )?;
                            if count == 0 || count > chunk.len() {
                                return Err("EIO: invalid output write count".into());
                            }
                            consumed += count;
                        }
                        Ok(())
                    })();
                    written.map_err(|e| stream_file_error(e, "write", path))
                } else if write(1, &crate::vfs::bytes_to_stream_string(bytes), &mut result) {
                    Ok(())
                } else {
                    Err(String::new())
                } // The shell writer has already reported the failure.
            };
            let positioned = outpath.is_some();
            let mut pos = 0u64;
            let mut send = |address: i64, bytes: &[u8]| -> Result<(), String> {
                if address.unsigned_abs() > MAX_ADDRESS {
                    return Err("input address exceeds safe integer range".into());
                }
                if address < 0 || !positioned && (address as u64) < pos {
                    return Err(if positioned {
                        "Sorry, cannot seek."
                    } else {
                        "invalid input: cannot seek backwards on output stream"
                    }
                    .into());
                }
                let address = address as u64;
                if !positioned {
                    while pos < address {
                        let len = (address - pos).min(8192) as usize;
                        emit(pos, &[0; 8192][..len])?;
                        pos += len as u64;
                    }
                }
                pos = address;
                if !bytes.is_empty() {
                    if pos + bytes.len() as u64 > MAX_ADDRESS {
                        return Err("input address exceeds safe integer range".into());
                    }
                    emit(pos, bytes)?;
                    pos += bytes.len() as u64;
                }
                Ok(())
            };
            let mut status = Ok(());
            let mut decoded = Vec::new();
            if plain {
                status = send(seek, &[]);
                if status.is_ok() {
                    let mut high = None;
                    let mut cursor = seek;
                    let read = read_input(&mut stdin, infile, cwd, fs, budget, |chunk| {
                        decoded.clear();
                        for &b in chunk {
                            if b == b' ' || (9..=13).contains(&b) {
                                continue;
                            }
                            if let Some(digit) = hex_digit(b) {
                                if let Some(h) = high.take() {
                                    decoded.push(h << 4 | digit);
                                } else {
                                    high = Some(digit);
                                }
                            } else {
                                high = None;
                            }
                        }
                        status = send(cursor, &decoded);
                        cursor += decoded.len() as i64;
                        status.is_ok()
                    });
                    status = status.and(read);
                }
            } else {
                let mut pending = Vec::new();
                let mut row = |line: &[u8]| -> Result<(), String> {
                    if line == b"*" || line.iter().all(|&b| b == b' ' || (9..=13).contains(&b)) {
                        return Ok(());
                    }
                    let invalid = "invalid input: expected hexadecimal address and colon";
                    let colon = line
                        .iter()
                        .position(|&b| b == b':')
                        .filter(|n| (1..=14).contains(n))
                        .ok_or(invalid)?;
                    let mut address = 0i64;
                    for &b in &line[..colon] {
                        address = 16 * address + i64::from(hex_digit(b).ok_or(invalid)?);
                    }
                    address += seek;
                    send(address, &[])?;
                    let mut high = None;
                    let mut spaces = 0;
                    decoded.clear();
                    for &b in &line[colon + 1..] {
                        if matches!(b, b' ' | b'\t' | b'\r') {
                            spaces += 1;
                            if !decoded.is_empty() && spaces >= 2 {
                                break;
                            }
                            continue;
                        }
                        let Some(digit) = hex_digit(b) else {
                            break;
                        };
                        spaces = 0;
                        if let Some(h) = high.take() {
                            decoded.push(h << 4 | digit);
                            if decoded.len() == cols {
                                break;
                            }
                        } else {
                            high = Some(digit);
                        }
                    }
                    if decoded.is_empty() {
                        return Err("invalid input: malformed hexadecimal data field".into());
                    }
                    send(address, &decoded)
                };
                let read = read_input(&mut stdin, infile, cwd, fs, budget, |chunk| {
                    for part in chunk.split_inclusive(|&b| b == 10) {
                        if let Some(line) = part.strip_suffix(b"\n") {
                            status = if pending.is_empty() {
                                row(line)
                            } else {
                                pending.extend_from_slice(line);
                                let r = row(&pending);
                                pending.clear();
                                r
                            };
                            if status.is_err() {
                                return false;
                            }
                        } else {
                            pending.extend_from_slice(part);
                        }
                    }
                    true
                });
                status = status.and(read);
                if status.is_ok() && !pending.is_empty() {
                    status = row(&pending);
                }
            }
            if let Err(e) = status
                && !e.is_empty()
            {
                result.exit_code = if e == "Sorry, cannot seek." {
                    4
                } else if e.starts_with("ENOENT:") {
                    2
                } else {
                    1
                };
                write(2, &format!("xxd: {e}\n"), &mut result);
            }
            return result;
        }

        let seek_offset = if seek < 0 {
            if infile == "-" || infile.is_empty() {
                return err_out("xxd: negative seek requires an input file\n", 2);
            }
            let path = crate::vfs::path::absolute_operand(cwd, infile);
            let size = match crate::commands::operand_stat(fs, budget, &path, true) {
                Ok(st) => st.metadata.size,
                Err(e) => return input_error(&stream_file_error(e, "stat", &path)),
            };
            let Some(start) = size.checked_sub(seek.unsigned_abs()) else {
                return err_out("xxd: Sorry, cannot seek.\n", 4);
            };
            start
        } else {
            seek as u64
        };
        let mut offset = seek_offset + displacement;
        if offset > MAX_ADDRESS {
            return err_out("xxd: input address exceeds safe integer range\n", 1);
        }
        let raw_var = custom_name.or_else(|| {
            if infile != "-" {
                Some(infile.to_string())
            } else {
                None
            }
        });
        let var_name = raw_var.map(|f| {
            let mut ident: String = f
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
                .collect();
            if ident.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                ident.insert_str(0, "__");
            }
            if capitalize {
                ident = ident.to_ascii_uppercase();
            }
            ident
        });
        let mut out = String::new();
        if c_include && let Some(vn) = &var_name {
            out = format!("unsigned char {vn}[] = {{\n");
        }
        let octets = if group_bytes == 0 {
            cols
        } else {
            group_bytes.min(cols)
        };
        let width = if plain || c_include {
            0
        } else if little_endian {
            cols.div_ceil(octets)
                .saturating_mul(octets.saturating_mul(2).saturating_add(1))
                - 1
        } else {
            cols.saturating_mul(if bits_mode { 8 } else { 2 })
                .saturating_add((cols - 1).checked_div(group_bytes).unwrap_or(0))
        };

        let mut zero_run = 0usize;
        let mut zero_second = String::new();
        let mut zero_last = String::new();
        let finish_zeros =
            |out_buf: &mut String, z_run: &mut usize, z_sec: &str, z_last: &str, at_end: bool| {
                if *z_run >= if at_end { 4 } else { 3 } {
                    out_buf.push_str("*\n");
                    if at_end {
                        out_buf.push_str(z_last);
                    }
                } else if *z_run == 3 {
                    out_buf.push_str(z_sec);
                    out_buf.push_str(z_last);
                } else if *z_run == 2 {
                    out_buf.push_str(z_last);
                }
                *z_run = 0;
            };

        let mut result = ok_out("");
        let mut emitted = false;
        let mut writable = true;
        let mut flush = |out: &mut String| {
            if out.is_empty() {
                return true;
            }
            let ok = if let Some(path) = &outpath {
                match budget
                    .add_output_bytes(out.len())
                    .and_then(|()| named_output.as_mut().unwrap().push(out.as_bytes()))
                {
                    Ok(()) => true,
                    Err(e) => {
                        result = input_error(&named_write_error(e, "appendFile", path));
                        false
                    }
                }
            } else {
                write(1, out, &mut result)
            };
            out.clear();
            ok
        };
        let mut any = false;
        let mut include_row = String::new();
        let mut length = 0u64;
        let row_width = if plain && cols == 0 { 4096 } else { cols };
        let hex = if upper_hex {
            b"0123456789ABCDEF"
        } else {
            b"0123456789abcdef"
        };
        let put_hex = |out: &mut String, b: u8| {
            out.push(hex[(b >> 4) as usize] as char);
            out.push(hex[(b & 15) as usize] as char);
        };
        let mut format_error = None;
        let mut batch = |data: &[u8]| {
            for chunk in data.chunks(row_width) {
                any = true;
                if c_include {
                    if !include_row.is_empty() {
                        out.push_str(&include_row);
                        out.push_str(",\n");
                    }
                    include_row.clear();
                    include_row.push_str("  ");
                    for (i, byte) in chunk.iter().enumerate() {
                        if i != 0 {
                            include_row.push_str(", ");
                        }
                        include_row.push_str(if upper_hex { "0X" } else { "0x" });
                        put_hex(&mut include_row, *byte);
                    }
                    length += chunk.len() as u64;
                } else if plain {
                    for &b in chunk {
                        put_hex(&mut out, b);
                    }
                    if cols != 0 {
                        out.push('\n');
                    }
                } else {
                    if width > budget.limits.max_output_bytes {
                        format_error =
                            Some(budget.record_exceeded(crate::ShellLimits::limit_error(
                                "maxOutputBytes",
                                budget.limits.max_output_bytes,
                            )));
                        return false;
                    }
                    let skipped = autoskip && chunk.len() == cols && chunk.iter().all(|&b| b == 0);
                    let start_row = if skipped {
                        zero_last.clear();
                        &mut zero_last
                    } else {
                        finish_zeros(&mut out, &mut zero_run, &zero_second, &zero_last, false);
                        &mut out
                    };
                    if decimal_addr {
                        write!(start_row, "{offset:08}: ").unwrap();
                    } else {
                        write!(start_row, "{offset:08x}: ").unwrap();
                    }
                    let field_start = start_row.len();
                    for (idx, &b) in chunk.iter().enumerate() {
                        if !little_endian && group_bytes > 0 && idx > 0 && idx % group_bytes == 0 {
                            start_row.push(' ');
                        }
                        if !little_endian {
                            if bits_mode {
                                const BITS: [&str; 16] = [
                                    "0000", "0001", "0010", "0011", "0100", "0101", "0110", "0111",
                                    "1000", "1001", "1010", "1011", "1100", "1101", "1110", "1111",
                                ];
                                start_row.push_str(BITS[usize::from(b >> 4)]);
                                start_row.push_str(BITS[usize::from(b & 15)]);
                            } else {
                                put_hex(start_row, b);
                            }
                        }
                    }
                    if little_endian {
                        let mut start = 0usize;
                        while start < chunk.len() {
                            if start > 0 {
                                start_row.push(' ');
                            }
                            for k in (start..start + octets).rev() {
                                if let Some(&b) = chunk.get(k) {
                                    put_hex(start_row, b);
                                } else {
                                    start_row.push_str("  ");
                                }
                            }
                            start += octets;
                        }
                    }
                    let used = start_row.len() - field_start;
                    start_row.extend(std::iter::repeat_n(' ', width.saturating_sub(used) + 2));
                    for &b in chunk {
                        start_row.push(if (0x20..=0x7e).contains(&b) {
                            b as char
                        } else {
                            '.'
                        });
                    }
                    start_row.push('\n');
                    if skipped {
                        if zero_run == 0 {
                            out.push_str(&zero_last);
                        }
                        if zero_run == 1 {
                            zero_second.clone_from(&zero_last);
                        }
                        zero_run += 1;
                    }
                }
                offset += chunk.len() as u64;
                if offset > MAX_ADDRESS {
                    format_error = Some("input address exceeds safe integer range".into());
                    return false;
                }
                if (!emitted || out.len() >= 16384) && !out.is_empty() {
                    emitted = true;
                    if !flush(&mut out) {
                        return false;
                    }
                }
            }
            flush(&mut out)
        };

        let mut skip = seek_offset;
        let mut left = max_len.unwrap_or(u64::MAX);
        let mut pending = Vec::new();
        let read = if skip == 0 && left == 0 {
            Ok(())
        } else {
            read_input(&mut stdin, infile, cwd, fs, budget, |chunk| {
                let drop = skip.min(chunk.len() as u64);
                skip -= drop;
                let n = left.min(chunk.len() as u64 - drop);
                left -= n;
                let mut data = &chunk[drop as usize..(drop + n) as usize];
                if !pending.is_empty() {
                    let take = (row_width - pending.len()).min(data.len());
                    pending.extend_from_slice(&data[..take]);
                    data = &data[take..];
                    if pending.len() == row_width {
                        writable = batch(&pending);
                        pending.clear();
                    }
                }
                let full = data.len() / row_width * row_width;
                if writable && full != 0 {
                    writable = batch(&data[..full]);
                }
                pending.extend_from_slice(&data[full..]);
                writable && (skip != 0 || left != 0)
            })
        };
        if writable && read.is_ok() && !pending.is_empty() {
            writable = batch(&pending);
        }
        if !writable && format_error.is_none() {
            return result;
        }
        let read = read.and_then(|_| format_error.map_or(Ok(()), Err));
        let seek_failed = skip != 0 && infile == "-";
        if read.is_ok() && !seek_failed || any {
            finish_zeros(&mut out, &mut zero_run, &zero_second, &zero_last, true);
            if !include_row.is_empty() {
                out.push_str(&include_row);
                out.push('\n');
                if read.is_ok() && (!emitted || out.len() >= 16384) && !flush(&mut out) {
                    return result;
                }
            }
            if read.is_ok() {
                if c_include && let Some(vn) = var_name {
                    let suffix = if capitalize { "_LEN" } else { "_len" };
                    write!(out, "}};\nunsigned int {vn}{suffix} = {length};\n").unwrap();
                }
                if plain && cols == 0 && any {
                    out.push('\n');
                }
            }
            if !flush(&mut out) {
                return result;
            }
        }
        if let Err(e) = read {
            let error = input_error(&e);
            result.stderr.push_str(&error.stderr);
            result.exit_code = error.exit_code;
        } else if seek_failed {
            result.stderr.push_str("xxd: Sorry, cannot seek.\n");
            result.exit_code = 4;
        }
        result
    })();
    if let Some(output) = named_output {
        let status = if result.exit_code == 0 {
            Ok(())
        } else {
            Err(result.stderr.clone())
        };
        if let Err(error) = run_fuse_future(output.finish(status)) {
            if result.exit_code == 0 {
                result = input_error(&error);
            } else if error != result.stderr {
                result.stderr = format!("xxd: {error}\n");
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{collect_operand, write_operand};
    use crate::vfs::MemoryVfs;

    #[test]
    fn named_input_observes_live_writes_between_8192_byte_reads() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::default();
        let mut original = vec![b'a'; 8192];
        original.extend_from_slice(b"old");
        write_operand(&fs, &budget, "/input", &original, FuseCreateFlag::Write).unwrap();
        let mut text = String::new();
        let mut stdin = CommandInput { text: &mut text, file: None };
        let mut observed = Vec::new();
        read_input(&mut stdin, "/input", "/", &fs, &budget, |chunk| {
            if observed.is_empty() {
                assert_eq!(chunk.len(), 8192);
                let mut file = run_fuse_future(open_fuse_file(&fs, b"/input",
                    &FuseOpenOptions { access: FuseAccess::Write, synchronization: None, write_operation: None, special: None },
                    &Default::default())).unwrap();
                assert_eq!(fs.write(file.path.entry.ino, file.fh, 8192, b"new", &Default::default()).unwrap(), 3);
                file.release(&Default::default()).unwrap();
            }
            observed.extend_from_slice(chunk);
            true
        }).unwrap();
        original[8192..].copy_from_slice(b"new");
        assert_eq!(observed, original);
    }

    #[test]
    fn input_keeps_its_inode_after_rename_and_unlink_between_chunks() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::default();
        let original: Vec<_> = (0..200_000).map(|i| (i % 251) as u8).collect();
        write_operand(&fs, &budget, "/input", &original, FuseCreateFlag::Write).unwrap();
        let mut text = String::new();
        let mut input = CommandInput {
            text: &mut text,
            file: None,
        };
        let mut observed = Vec::new();
        read_input(&mut input, "input", "/", &fs, &budget, |chunk| {
            if observed.is_empty() {
                run_fuse_future(rename_fuse_path(
                    &fs,
                    b"/input",
                    b"/renamed",
                    false,
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(remove_fuse_path(&fs, b"/renamed", &Default::default())).unwrap();
                write_operand(
                    &fs,
                    &budget,
                    "/input",
                    b"replacement",
                    FuseCreateFlag::Write,
                )
                .unwrap();
            }
            observed.extend_from_slice(chunk);
            true
        })
        .unwrap();
        assert_eq!(observed, original);
        assert_eq!(
            collect_operand(&fs, &budget, "/input").unwrap(),
            b"replacement"
        );
    }
}
