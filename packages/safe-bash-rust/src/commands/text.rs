use safe_bash_command_awk::{self as awk_float, decimal_len as awk_decimal_len};
mod awk_fpat;
mod awk_input;
mod awk_patsplit;
mod awk_source;
mod awk_value;
mod patch_ed;
mod zcompare;
#[cfg(test)]
mod apply_patch_identity;
use awk_value::Scalar;
type StagedPatchWrites = Vec<(String, Option<Vec<u8>>, Option<u32>)>;
use crate::commands::search::ZeroRegex;
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::{path::absolute_operand, resolve_posix_path};
use crate::ExecutionBudget;
use crate::vfs::fuse::{FuseCreateFlag, FuseFileSystem};
use crate::vfs::fuse_runtime::{FuseOutputStream, OpenFuseOutputOptions, run_fuse_future};
use std::collections::BTreeMap;

pub fn try_run_text_command(
    cmd: &str,
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Option<BuiltinOutcome> {
    match cmd {
        "sed" => Some(cmd_sed(args, stdin, cwd, env, fs, budget)),
        "awk" | "gawk" | "mawk" => Some(cmd_awk(
            args,
            super::CommandInput {
                text: &mut stdin.to_owned(),
                file: None,
            },
            cwd,
            env,
            fs,
            budget,
            &mut super::capture_write,
        )),
        "diff" | "zdiff" => Some(cmd_diff(cmd, args, stdin, cwd, fs, budget)),
        "diff3" => Some(cmd_diff3(args, stdin, cwd, fs, budget)),
        "patch" => Some(cmd_patch(args, stdin, cwd, fs, budget)),
        "apply_patch" | "apply-patch" => Some(cmd_apply_patch(args, stdin, cwd, fs, budget)),
        "cmp" | "zcmp" => Some(cmd_cmp(cmd, args, stdin, cwd, env, fs, budget)),
        "wdiff" => Some(cmd_wdiff(args, stdin, cwd, env, fs, budget)),
        _ => None,
    }
}

fn ok_out(stdout: &str) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: stdout.to_string(),
        stderr: String::new(),
        exit_code: 0,
    }
}

fn err_out(stderr: &str, exit_code: i32) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: String::new(),
        stderr: stderr.to_string(),
        exit_code,
    }
}

#[derive(Clone, Debug)]
enum SedAddr {
    Line(usize),
    Step(usize, usize),
    RelPlus(usize),
    RelStep(usize),
    Last,
    Regex(String, bool),
}

#[derive(Clone, Debug)]
enum SedOp {
    Substitute {
        pat: String,
        repl: String,
        global: bool,
        ignore_case: bool,
        multiline: bool,
        print_flag: bool,
        nth: Option<usize>,
        write_file: Option<String>,
    },
    Delete,
    DeleteFirstLine,
    Print,
    PrintFirstLine,
    Quit(Option<i32>),
    QuitSilent(Option<i32>),
    Zap,
    Filename,
    List(Option<u32>),
    Append(SedAppend),
    ReadRecord(String),
    Insert(String),
    Change(String),
    Transliterate(Vec<char>, Vec<char>),
    TransliterateBytes(Box<[u8; 256]>),
    LineNumber,
    HoldCopy,
    HoldAppend,
    GetCopy,
    GetAppend,
    Exchange,
    Next,
    NextAppend,
    Label(String),
    Branch(Option<String>),
    BranchIfSubst(Option<String>),
    BranchIfNotSubst(Option<String>),
    WriteFile { name: String, first: bool },
    Group(Vec<SedCmd>),
}

#[derive(Clone, Debug)]
enum SedAppend {
    Text(String),
    File(String),
    Record(String),
}

#[derive(Clone, Default)]
struct SedBuffer {
    text: String,
    unterminated: bool,
}

impl SedBuffer {
    fn finish_record(&mut self, delimiter: char) {
        if self.unterminated {
            self.text.push(delimiter);
            self.unterminated = false;
        }
    }

    fn write_record(&mut self, text: &str, unterminated: bool, delimiter: char) {
        self.finish_record(delimiter);
        self.text.push_str(text);
        if !unterminated {
            self.text.push(delimiter);
        }
        self.unterminated = unterminated;
    }
}

struct SedFile<'a> {
    stream: FuseOutputStream<'a, 'a>,
    budget: &'a ExecutionBudget,
    pending: Vec<u8>,
    unterminated: bool,
    unbuffered: bool,
}

impl SedFile<'_> {
    fn flush(&mut self) -> Result<(), String> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let result = self.budget.add_output_bytes(self.pending.len()).and_then(|()| self.stream.push(&self.pending));
        self.pending.clear();
        result
    }

    fn put(&mut self, mut bytes: &[u8]) -> Result<(), String> {
        // GNU sed writes the pattern with fwrite and the delimiter separately.
        // A full regular-file buffer can remain pending until the next write.
        const BLOCK: usize = 4096;
        if !self.pending.is_empty() {
            let take = bytes.len().min(BLOCK - self.pending.len());
            self.pending.extend_from_slice(&bytes[..take]);
            bytes = &bytes[take..];
            if bytes.is_empty() {
                return Ok(());
            }
            self.flush()?;
        }
        let direct = bytes.len() / BLOCK * BLOCK;
        if direct != 0 {
            self.budget.add_output_bytes(direct)?;
            self.stream.push(&bytes[..direct])?;
        }
        self.pending.extend_from_slice(&bytes[direct..]);
        Ok(())
    }

    fn write(&mut self, text: &str, unterminated: bool, delimiter: char) -> Result<(), String> {
        let separator = [delimiter as u8];
        if self.unterminated {
            self.put(&separator)?;
        }
        self.put(&crate::vfs::stream_string_to_bytes(text))?;
        if !unterminated {
            self.put(&separator)?;
        }
        self.unterminated = unterminated;
        if self.unbuffered {
            self.flush()?;
            self.stream.flush()?;
        }
        Ok(())
    }
}

fn open_sed_files<'a>(
    cmds: &[SedCmd],
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    cwd: &str,
    mode: u32,
    unbuffered: bool,
    files: &mut BTreeMap<String, SedFile<'a>>,
) -> Result<(), String> {
    for cmd in cmds {
        let name = match &cmd.op {
            SedOp::Group(inner) => {
                open_sed_files(inner, fs, budget, cwd, mode, unbuffered, files)?;
                continue;
            }
            SedOp::WriteFile { name, .. }
            | SedOp::Substitute {
                write_file: Some(name),
                ..
            } => name,
            _ => continue,
        };
        if !files.contains_key(name) {
            let path = absolute_operand(cwd, name);
            let stream = budget.fuse_path_options(&path).and_then(|resolution| {
                run_fuse_future(FuseOutputStream::open(fs, &crate::vfs::stream_string_to_bytes(&path),
                    OpenFuseOutputOptions { resolution, mode: Some(mode), ..Default::default() }))
            })
                .map_err(|err| {
                    format!(
                        "sed: couldn't open file {name}: {}\n",
                        super::coreutils::file_error_reason(&err)
                    )
                })?;
            files.insert(
                name.clone(),
                SedFile {
                    stream,
                    budget,
                    pending: Vec::new(),
                    unterminated: false,
                    unbuffered,
                },
            );
        }
    }
    Ok(())
}

struct SedReadFile<'a> {
    next: crate::vfs::ChunkReader<'a>,
    chunk: Vec<u8>,
    offset: usize,
}

struct SedQueue<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    pending: Vec<SedAppend>,
    file_bytes: usize,
    read_files: BTreeMap<String, Option<SedReadFile<'a>>>,
}

impl SedQueue<'_> {
    fn read_record(&mut self, path: &str, delimiter: char) -> Result<(), String> {
        if !self.read_files.contains_key(path) {
            let file = match super::coreutils::open_record_input(path, "/", self.fs, self.budget, false, 65536) {
                Ok(next) => Some(SedReadFile { next, chunk: Vec::new(), offset: 0 }),
                Err(error) if ["ENOENT:", "EACCES:", "EPERM:", "EISDIR:", "ENOTDIR:"]
                    .iter().any(|code| error.starts_with(code)) => None,
                Err(error) => return Err(error),
            };
            self.read_files.insert(path.to_owned(), file);
        }
        let Some(file) = self.read_files.get_mut(path).unwrap() else {
            return Ok(());
        };
        let mut record = Vec::new();
        loop {
            if file.offset == file.chunk.len() {
                (file.next)(&mut file.chunk)?;
                file.offset = 0;
                if file.chunk.is_empty() {
                    break;
                }
            }
            let rest = &file.chunk[file.offset..];
            let end = rest.iter().position(|&byte| byte == delimiter as u8);
            let len = end.map_or(rest.len(), |n| n + 1);
            if len > self.budget.remaining_output_bytes().saturating_sub(self.file_bytes) {
                return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes", self.budget.limits.max_output_bytes,
                )));
            }
            self.file_bytes += len;
            record.extend_from_slice(&rest[..len]);
            file.offset += len;
            if end.is_some() {
                break;
            }
        }
        if !record.is_empty() {
            self.pending.push(SedAppend::Record(crate::vfs::bytes_to_stream_string(&record)));
        }
        Ok(())
    }

    fn flush(&mut self, out: &mut SedBuffer, delimiter: char) -> Result<(), String> {
        if !self.pending.is_empty() {
            out.finish_record(delimiter);
        }
        for item in self.pending.drain(..) {
            match item {
                SedAppend::Record(record) => out.text.push_str(&record),
                SedAppend::Text(text) => {
                    out.text.push_str(&text);
                    out.text.push('\n');
                }
                SedAppend::File(path) => {
                    let limit = self.budget.remaining_output_bytes();
                    let result = (|| {
                        let mut next = super::coreutils::open_record_input(&path, "/", self.fs, self.budget, false, 65536)?;
                        let mut chunk = Vec::new();
                        loop {
                            next(&mut chunk)?;
                            if chunk.is_empty() { return Ok::<(), String>(()); }
                            if chunk.len() > limit.saturating_sub(self.file_bytes) {
                                return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                                    "maxOutputBytes", self.budget.limits.max_output_bytes,
                                )));
                            }
                            self.file_bytes += chunk.len();
                            out.text.push_str(&crate::vfs::bytes_to_stream_string(&chunk));
                        }
                    })();
                    if let Err(error) = result
                        && !["ENOENT:", "EACCES:", "EPERM:", "EISDIR:", "ENOTDIR:"]
                            .iter()
                            .any(|code| error.starts_with(code))
                    {
                        return Err(error);
                    }
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
struct SedCmd {
    addr1: Option<SedAddr>,
    addr2: Option<SedAddr>,
    negated: bool,
    op: SedOp,
    in_range: bool,
    range_start_line: usize,
    display: Option<String>,
}

struct SedTrace<'a> {
    enabled: bool,
    depth: usize,
    in_place: bool,
    stdout: String,
    budget: &'a ExecutionBudget,
}

impl SedTrace<'_> {
    fn write(&mut self, out: &mut SedBuffer, text: &str) -> Result<(), String> {
        self.budget.tick_iteration()?;
        let size = out
            .text
            .len()
            .saturating_add(self.stdout.len())
            .saturating_add(text.len());
        if size > self.budget.remaining_output_bytes() {
            return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                self.budget.limits.max_output_bytes,
            )));
        }
        if size > self.budget.limits.max_memory_bytes {
            return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxMemoryBytes",
                self.budget.limits.max_memory_bytes,
            )));
        }
        if self.in_place {
            self.stdout.push_str(text);
        } else {
            out.text.push_str(text);
        }
        Ok(())
    }

    fn program(
        &mut self,
        out: &mut SedBuffer,
        cmds: &[SedCmd],
        depth: usize,
    ) -> Result<(), String> {
        for cmd in cmds {
            self.write(
                out,
                &format!(
                    "{}{}\n",
                    "  ".repeat(depth),
                    cmd.display.as_deref().unwrap()
                ),
            )?;
            if let SedOp::Group(inner) = &cmd.op {
                self.program(out, inner, depth + 1)?;
                self.write(out, &format!("{}}}\n", "  ".repeat(depth)))?;
            }
        }
        Ok(())
    }
}

fn sed_debug_text(text: &str, regex: bool) -> String {
    use std::fmt::Write;
    let bytes = crate::vfs::stream_string_to_bytes(text);
    let mut result = String::new();
    let mut bytes = bytes.into_iter().peekable();
    while let Some(byte) = bytes.next() {
        if regex && byte == b'\\' && bytes.peek().is_some_and(|b| b"afnrtv\\".contains(b)) {
            result.push('\\');
            let next = bytes.next().unwrap();
            if next == b'\\' {
                result.push_str("\\\\");
            }
            result.push(char::from(next));
            continue;
        }
        match byte {
            7 => result.push_str("\\a"),
            12 => result.push_str("\\f"),
            b'\n' => result.push_str("\\n"),
            b'\r' => result.push_str("\\r"),
            b'\t' => result.push_str("\\t"),
            11 => result.push_str("\\v"),
            b'\\' => result.push_str("\\\\"),
            b'/' if regex => result.push_str("\\/"),
            32..=126 => result.push(char::from(byte)),
            // GNU's debug printer promotes a signed char before formatting octal.
            _ => write!(result, "\\o{:03o}", byte as i8 as i32 as u32).unwrap(),
        }
    }
    result
}

fn sed_debug_command(source: &str, rest: &str, op: &SedOp, addressed: bool, posix: bool) -> String {
    let mut display = String::new();
    let mut addresses = source[..source.len() - rest.len()].chars().peekable();
    while let Some(c) = addresses.next() {
        if c == '/' || c == '\\' {
            let delimiter = if c == '/' {
                '/'
            } else {
                addresses.next().unwrap()
            };
            let mut pattern = String::new();
            while let Some(c) = addresses.next() {
                if c == delimiter {
                    break;
                }
                if c == '\\' {
                    let next = addresses.next().unwrap();
                    if next != delimiter {
                        pattern.push(c);
                    }
                    pattern.push(next);
                } else {
                    pattern.push(c);
                }
            }
            display.push_str(&format!(
                "/{}/",
                sed_debug_text(
                    &normalize_sed_escapes(&pattern, false, posix).unwrap(),
                    true
                )
            ));
        } else if c.is_ascii_digit() {
            let mut number = String::from(c);
            while addresses.peek().is_some_and(char::is_ascii_digit) {
                number.push(addresses.next().unwrap());
            }
            display.push_str(&number.parse::<usize>().unwrap().to_string());
        } else if !c.is_whitespace() {
            display.push(c);
        }
    }
    if addressed {
        display.push(' ');
    }
    let kind = rest.chars().next().unwrap();
    display.push(kind);
    match op {
        SedOp::Substitute {
            repl,
            global,
            ignore_case,
            multiline,
            print_flag,
            nth,
            write_file,
            ..
        } => {
            let delimiter = rest.chars().nth(1).unwrap();
            let parts = split_sed_delim(&rest[1 + delimiter.len_utf8()..], delimiter).unwrap();
            display.push_str(&format!(
                "/{}/{repl}/",
                sed_debug_text(
                    &normalize_sed_escapes(&parts[0], false, posix).unwrap(),
                    true
                )
            ));
            if *ignore_case {
                display.push('i');
            }
            if *multiline {
                display.push('m');
            }
            if *global {
                display.push('g');
            }
            if *print_flag {
                display.push('p');
            }
            if let Some(n) = nth {
                display.push_str(&n.to_string());
            }
            if let Some(file) = write_file {
                display.push('w');
                display.push_str(file);
            }
        }
        SedOp::Branch(Some(label))
        | SedOp::BranchIfSubst(Some(label))
        | SedOp::BranchIfNotSubst(Some(label)) => {
            display.push(' ');
            display.push_str(label);
        }
        SedOp::Quit(Some(code)) | SedOp::QuitSilent(Some(code)) => {
            display.push_str(&format!(" {code}"));
        }
        SedOp::List(Some(width)) => display.push_str(&format!(" {width}")),
        SedOp::WriteFile { name, .. } => display.push_str(name),
        SedOp::Append(SedAppend::File(_)) | SedOp::ReadRecord(_) => {
            display.push(' ');
            display.push_str(rest[1..].trim());
        }
        SedOp::Append(SedAppend::Text(text)) | SedOp::Insert(text) | SedOp::Change(text) => {
            display.push('\\');
            if !text.is_empty() {
                display.push_str(text);
                display.push('\n');
            }
        }
        SedOp::Transliterate(from, to) => display.push_str(&format!(
            "/{}/{}/",
            from.iter().collect::<String>(),
            to.iter().collect::<String>()
        )),
        SedOp::TransliterateBytes(table) => {
            let (from, to): (Vec<_>, Vec<_>) = table
                .iter()
                .enumerate()
                .filter(|(from, to)| *from != usize::from(**to))
                .map(|(from, to)| (from as u8, *to))
                .unzip();
            display.push_str(&format!(
                "/{}/{}/",
                crate::vfs::bytes_to_stream_string(&from),
                crate::vfs::bytes_to_stream_string(&to)
            ));
        }
        _ => {}
    }
    display
}

fn sed_target<'a>(
    fs: &'a dyn FuseFileSystem, budget: &ExecutionBudget, path: &str, follow_symlinks: bool,
) -> Result<crate::vfs::fuse_runtime::FusePublicationTarget<'a>, String> {
    let mut resolution = budget.fuse_path_options(path)?;
    resolution.follow_final = follow_symlinks;
    let bytes = crate::vfs::stream_string_to_bytes(path);
    let target = crate::vfs::fuse_runtime::resolve_fuse_publication_target(fs, &bytes, &resolution)?;
    if !follow_symlinks && target.canonical_path != crate::vfs::stream_string_to_bytes(&resolve_posix_path("/", path)) {
        return Err("in-place editing requires directory ancestry".into());
    }
    Ok(target)
}

fn cmd_sed(
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let bytewise = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
        .is_none_or(|locale| matches!(locale.as_str(), "C" | "POSIX"));
    let mut debug = false;
    let mut unbuffered = false;
    let mut quiet = false;
    let mut extended = false;
    let mut posix = false;
    let mut separate = false;
    let mut null_data = false;
    let mut sandbox = false;
    let mut in_place = false;
    let mut follow_symlinks = false;
    let mut in_place_suffix = String::new();
    let mut line_length = 70usize;
    let mut scripts: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();

    let mut i = 0usize;
    let mut end_opts = false;
    while i < args.len() {
        let a = &args[i];
        if !end_opts && a == "--" {
            end_opts = true;
            i += 1;
            continue;
        }
        if !end_opts && a.starts_with('-') && a.len() > 1 {
            if a == "-n" || a == "--quiet" || a == "--silent" {
                quiet = true;
            } else if a == "-u" || a == "--unbuffered" {
                unbuffered = true;
            } else if a == "--binary" {
                // Virtual filesystem I/O already preserves bytes without text-mode translation.
            } else if a == "--debug" {
                debug = true;
            } else if a == "--posix" {
                posix = true;
            } else if a == "--sandbox" {
                sandbox = true;
            } else if a == "--follow-symlinks" {
                follow_symlinks = true;
            } else if a == "-E" || a == "-r" || a == "--regexp-extended" {
                extended = true;
            } else if a == "-s" || a == "--separate" {
                separate = true;
            } else if a == "-z" || a == "--null-data" {
                null_data = true;
            } else if a == "--in-place" {
                in_place = true;
            } else if let Some(suf) = a.strip_prefix("-i") {
                in_place = true;
                in_place_suffix = suf.to_string();
                if in_place_suffix.is_empty() && i + 1 < args.len() && args[i + 1].is_empty() {
                    i += 1;
                }
            } else if let Some(suf) = a.strip_prefix("--in-place=") {
                in_place = true;
                in_place_suffix = suf.to_string();
            } else if a == "-l" || a == "--line-length" {
                if i + 1 >= args.len() {
                    return err_out("sed: line length must be a nonnegative safe integer\n", 2);
                }
                i += 1;
                if args[i].is_empty() || !args[i].bytes().all(|b| b.is_ascii_digit()) {
                    return err_out("sed: line length must be a nonnegative safe integer\n", 2);
                }
                match args[i].parse::<u64>() {
                    Ok(v) if v <= 9_007_199_254_740_991 => {
                        line_length = v.min(usize::MAX as u64) as usize
                    }
                    _ => {
                        return err_out("sed: line length must be a nonnegative safe integer\n", 2);
                    }
                }
            } else if let Some(rest) = a
                .strip_prefix("-l")
                .or_else(|| a.strip_prefix("--line-length="))
            {
                if rest.is_empty() || !rest.bytes().all(|b| b.is_ascii_digit()) {
                    return err_out("sed: line length must be a nonnegative safe integer\n", 2);
                }
                match rest.parse::<u64>() {
                    Ok(v) if v <= 9_007_199_254_740_991 => {
                        line_length = v.min(usize::MAX as u64) as usize
                    }
                    _ => {
                        return err_out("sed: line length must be a nonnegative safe integer\n", 2);
                    }
                }
            } else if a == "-e" || a == "--expression" {
                if i + 1 < args.len() {
                    i += 1;
                    scripts.push(args[i].clone());
                } else {
                    return err_out(&format!("sed: {a} requires an argument\n"), 2);
                }
            } else if let Some(rest) = a
                .strip_prefix("-e")
                .or_else(|| a.strip_prefix("--expression="))
            {
                scripts.push(rest.to_string());
            } else if a == "-f" || a == "--file" {
                if i + 1 < args.len() {
                    i += 1;
                    let p = resolve_posix_path(cwd, &args[i]);
                    if let Ok(b) = super::collect_operand(fs, budget, &p) {
                        scripts.push(crate::vfs::bytes_to_stream_string(&b));
                    } else {
                        return err_out(
                            &format!("sed: ENOENT: no such file or directory, readFile '{p}'\n"),
                            4,
                        );
                    }
                } else {
                    return err_out(&format!("sed: {a} requires an argument\n"), 2);
                }
            } else if let Some(rest) = a.strip_prefix("-f").or_else(|| a.strip_prefix("--file=")) {
                let p = resolve_posix_path(cwd, rest);
                if let Ok(b) = super::collect_operand(fs, budget, &p) {
                    scripts.push(crate::vfs::bytes_to_stream_string(&b));
                } else {
                    return err_out(
                        &format!("sed: ENOENT: no such file or directory, readFile '{p}'\n"),
                        4,
                    );
                }
            } else if a.starts_with("--") {
                return err_out(&format!("sed: unsupported option '{a}'\n"), 2);
            } else {
                let chars: Vec<char> = a[1..].chars().collect();
                let mut p = 0usize;
                while p < chars.len() {
                    let ch = chars[p];
                    match ch {
                        'n' => quiet = true,
                        'u' => unbuffered = true,
                        'b' => {}
                        'i' => {
                            in_place = true;
                            in_place_suffix = chars[p + 1..].iter().collect();
                            break;
                        }
                        'E' | 'r' => extended = true,
                        's' => separate = true,
                        'z' => null_data = true,
                        'e' => {
                            let rest: String = chars[p + 1..].iter().collect();
                            if !rest.is_empty() {
                                scripts.push(rest);
                            } else if i + 1 < args.len() {
                                i += 1;
                                scripts.push(args[i].clone());
                            } else {
                                return err_out("sed: -e requires an argument\n", 2);
                            }
                            break;
                        }
                        'f' => {
                            let rest: String = chars[p + 1..].iter().collect();
                            let fname = if !rest.is_empty() {
                                rest
                            } else if i + 1 < args.len() {
                                i += 1;
                                args[i].clone()
                            } else {
                                return err_out("sed: -f requires an argument\n", 2);
                            };
                            let path = resolve_posix_path(cwd, &fname);
                            if let Ok(b) = super::collect_operand(fs, budget, &path) {
                                scripts.push(crate::vfs::bytes_to_stream_string(&b));
                            } else {
                                return err_out(
                                    &format!(
                                        "sed: ENOENT: no such file or directory, readFile '{path}'\n"
                                    ),
                                    4,
                                );
                            }
                            break;
                        }
                        'l' => {
                            let rest: String = chars[p + 1..].iter().collect();
                            let val_str = if !rest.is_empty() {
                                rest
                            } else if i + 1 < args.len() {
                                i += 1;
                                args[i].clone()
                            } else {
                                return err_out(
                                    "sed: line length must be a nonnegative safe integer\n",
                                    2,
                                );
                            };
                            if val_str.is_empty() || !val_str.bytes().all(|b| b.is_ascii_digit()) {
                                return err_out(
                                    "sed: line length must be a nonnegative safe integer\n",
                                    2,
                                );
                            }
                            match val_str.parse::<u64>() {
                                Ok(v) if v <= 9_007_199_254_740_991 => {
                                    line_length = v.min(usize::MAX as u64) as usize
                                }
                                _ => {
                                    return err_out(
                                        "sed: line length must be a nonnegative safe integer\n",
                                        2,
                                    );
                                }
                            }
                            break;
                        }
                        _ => return err_out(&format!("sed: unsupported option '-{ch}'\n"), 2),
                    }
                    p += 1;
                }
            }
            i += 1;
            continue;
        }
        files.push(a.clone());
        i += 1;
    }

    if scripts.is_empty() {
        if files.is_empty() {
            return err_out("sed: missing program\n", 2);
        }
        scripts.push(files.remove(0));
    }
    if scripts.first().is_some_and(|s| s.starts_with("#n")) {
        quiet = true;
    }
    if in_place {
        if files.is_empty() {
            return err_out("sed: in-place editing requires named files\n", 2);
        }
        if in_place_suffix.contains('\0') {
            return err_out("sed: backup suffix cannot contain NUL\n", 2);
        }
    }

    let combined_script = scripts.join("\n");
    let stmts = match split_sed_statements(&combined_script) {
        Ok(v) => v,
        Err(msg) => return err_out(&msg, 1),
    };
    let mut parsed_cmds = Vec::new();
    for part in stmts {
        match parse_sed_cmd(&part, extended, posix, sandbox, cwd, debug, bytewise) {
            Ok(Some(c)) => parsed_cmds.push(c),
            Ok(None) => {}
            Err(msg) => return err_out(&msg, 1),
        }
    }
    let mut labels = std::collections::BTreeSet::new();
    if let Err(msg) = collect_sed_labels(&parsed_cmds, &mut labels) {
        return err_out(&msg, 1);
    }
    if let Err(msg) = check_sed_branches(&parsed_cmds, &labels) {
        return err_out(&msg, 4);
    }

    let mut write_files = BTreeMap::new();
    let mode = 0o666
        & !env
            .get("\0umask")
            .and_then(|s| u32::from_str_radix(s, 8).ok())
            .unwrap_or(0o022);
    if let Err(msg) = open_sed_files(&parsed_cmds, fs, budget, cwd, mode, unbuffered, &mut write_files) {
        return err_out(&msg, 4);
    }

    let mut trace = SedTrace {
        enabled: debug,
        depth: 0,
        in_place,
        stdout: String::new(),
        budget,
    };
    let result = (|| {
        let mut initial = SedBuffer::default();
        if debug
            && let Err(error) = trace.write(&mut initial, "SED PROGRAM:\n")
                .and_then(|()| trace.program(&mut initial, &parsed_cmds, 1))
        {
            return err_out(&error, 2);
        }
        let mut queue = SedQueue {
            fs, budget,
            pending: Vec::new(),
            file_bytes: 0,
            read_files: BTreeMap::new(),
        };

        let mut stderr = String::new();
        if in_place && !files.is_empty() {
            let mut exit_code = 0;
            for f in &files {
                let full = resolve_posix_path(cwd, f);
                let operand = absolute_operand(cwd, f);
                if operand.split('/').any(|part| part == "..")
                    || operand != full && super::operand_stat(fs, budget, &operand, false).is_err()
                {
                    return err_out(&format!("sed: invalid in-place operand: {f}\n"), 1);
                }
                let target = match sed_target(fs, budget, &full, follow_symlinks) {
                    Ok(target) => target,
                    Err(e) if e.starts_with("ENOENT:") => {
                        stderr.push_str(&format!("sed: {e}, lstat '{full}'\n"));
                        continue;
                    }
                    Err(e) => return err_out(&format!("sed: {e}\n"), 1),
                };
                let Some(source) = target.entry.as_ref() else {
                    stderr.push_str(&format!("sed: ENOENT: no such file or directory, lstat '{full}'\n"));
                    continue;
                };
                // Read through the final link, but keep its own binding and revision
                // as the publication target for default in-place editing.
                let referent = if source.stat.metadata.kind == crate::vfs::VfsEntryKind::Symlink {
                    match budget.fuse_path_options(&full).and_then(|resolution| {
                        crate::vfs::fuse_runtime::resolve_fuse_path(
                            fs, &crate::vfs::stream_string_to_bytes(&full), &resolution,
                        )
                    }) {
                        Ok(referent) => Some(referent),
                        Err(e) => return err_out(&format!("sed: {e}\n"), 1),
                    }
                } else { None };
                let input = referent.as_ref().map_or(source, |referent| &referent.entry);
                if input.stat.metadata.kind != crate::vfs::VfsEntryKind::File {
                    return err_out("sed: in-place editing requires regular files and directory parents\n", 1);
                }
                let operation = crate::vfs::fuse::FuseOptions { cancel: Some(&budget.cancel_token), ..Default::default() };
                let bytes = match super::read_observed_file(fs, budget, input, &operation) {
                    Ok(bytes) => bytes,
                    Err(e) => return err_out(&format!("sed: {e}\n"), 1),
                };
                let backup = if in_place_suffix.is_empty() { None } else {
                    let canonical = crate::vfs::bytes_to_stream_string(&target.canonical_path);
                    let filename = if !follow_symlinks { f.as_str() }
                        else if f.starts_with('/') { canonical.as_str() }
                        else {
                            canonical.strip_prefix(&format!("{}/", cwd.trim_end_matches('/')))
                                .unwrap_or(&canonical)
                        };
                    let path = if in_place_suffix.contains('*') {
                        absolute_operand(cwd, &in_place_suffix.replace('*', filename))
                    } else {
                        format!("{canonical}{in_place_suffix}")
                    };
                    if path.split('/').any(|part| part == "..") {
                        return err_out(&format!("sed: invalid backup destination: {path}\n"), 4);
                    }
                    let backup = match sed_target(fs, budget, &path, false) {
                        Ok(target) => target,
                        Err(e) => return err_out(&format!("sed: {e}\n"), 4),
                    };
                    if let Some(entry) = &backup.entry {
                        if entry.stat.metadata.kind == crate::vfs::VfsEntryKind::Directory {
                            return err_out(&format!("sed: cannot rename {f}: Is a directory\n"), 4);
                        }
                        if entry.stat.metadata.kind != crate::vfs::VfsEntryKind::File
                            || entry.stat.revision.is_none()
                            || !matches!(fs.same_inode(input.ino, entry.ino, &operation), Ok(Some(false))) {
                            return err_out(&format!("sed: invalid backup destination: {path}\n"), 1);
                        }
                    }
                    Some(backup)
                };
                let content = crate::vfs::bytes_to_stream_string(&bytes);
                let mut cmds_copy = parsed_cmds.clone();
                let mut out = std::mem::take(&mut initial);
                let quit = match run_sed_on_inputs(
                    [(f.as_str(), std::borrow::Cow::Borrowed(content.as_str()))],
                    &mut cmds_copy,
                    quiet,
                    null_data,
                    bytewise,
                    line_length,
                    &mut write_files,
                    &mut queue,
                    &mut out,
                    &mut trace,
                ) {
                    Ok(result) => result,
                    Err(e) => return err_out(&e, 2),
                };
                let output = crate::vfs::stream_string_to_bytes(&out.text);
                use crate::vfs::fuse::{FuseMutationOptions, FusePublicationBackup, FusePublicationOptions};
                let options = FusePublicationOptions {
                    mutation: FuseMutationOptions { operation: operation.clone(), ancestors: &target.ancestors, ..Default::default() },
                    expected: source.stat.revision.clone(),
                    mode: Some(input.stat.metadata.mode & 0o7777),
                    backup: backup.as_ref().map(|b| FusePublicationBackup { rename: referent.is_some(),
                        mutation: FuseMutationOptions { operation: operation.clone(), ancestors: &b.ancestors, ..Default::default() },
                        parent: b.parent, name: b.name.clone(), expected: b.entry.as_ref().and_then(|e| e.stat.revision.clone()),
                    }),
                    ..Default::default()
                };
                let publication = budget.add_output_bytes(output.len()).and_then(|()| {
                    let published = run_fuse_future(fs.publish(target.parent, &target.name,
                        Box::new(super::FuseBytesSource::new(&output)), &options))?;
                    fs.forget(published.entry.ino, 1)
                });
                if let Err(e) = publication {
                    return err_out(&format!("sed: {e}\n"), 4);
                }
                // Publication has charged these bytes to the shared output budget.
                queue.file_bytes = 0;
                if let Some(code) = quit {
                    exit_code = code;
                    break;
                }
            }
            return BuiltinOutcome {
                stdout: std::mem::take(&mut trace.stdout),
                exit_code: if stderr.is_empty() { exit_code } else { 2 },
                stderr,
            };
        }

        if separate && !files.is_empty() {
            let mut out = std::mem::take(&mut initial);
            for f in &files {
                let content = if f == "-" {
                    stdin.to_string()
                } else {
                    let full = absolute_operand(cwd, f);
                    match super::collect_operand(fs, budget, &full) {
                        Ok(b) => crate::vfs::bytes_to_stream_string(&b),
                        Err(_) => {
                            stderr.push_str(&format!(
                                "sed: ENOENT: no such file or directory, readStream '{full}'\n"
                            ));
                            continue;
                        }
                    }
                };
                let mut cmds_copy = parsed_cmds.clone();
                let quit = match run_sed_on_inputs(
                    [(f.as_str(), std::borrow::Cow::Borrowed(content.as_str()))],
                    &mut cmds_copy,
                    quiet,
                    null_data,
                    bytewise,
                    line_length,
                    &mut write_files,
                    &mut queue,
                    &mut out,
                    &mut trace,
                ) {
                    Ok(result) => result,
                    Err(e) => return err_out(&e, 2),
                };
                if let Some(code) = quit {
                    return BuiltinOutcome {
                        stdout: out.text,
                        exit_code: if stderr.is_empty() { code } else { 2 },
                        stderr,
                    };
                }
            }
            return BuiltinOutcome {
                stdout: out.text,
                exit_code: if stderr.is_empty() { 0 } else { 2 },
                stderr,
            };
        }

        let mut stdin = stdin;
        if files.is_empty() {
            files.push("-".into());
        }
        let inputs = files.iter().filter_map(|f| {
            let content = if f == "-" {
                std::borrow::Cow::Borrowed(std::mem::take(&mut stdin))
            } else {
                let full = absolute_operand(cwd, f);
                match super::collect_operand(fs, budget, &full) {
                    Ok(b) => std::borrow::Cow::Owned(crate::vfs::bytes_to_stream_string(&b)),
                    Err(_) => {
                        stderr.push_str(&format!(
                            "sed: ENOENT: no such file or directory, readStream '{full}'\n"
                        ));
                        return None;
                    }
                }
            };
            Some((f.as_str(), content))
        });
        let mut out = std::mem::take(&mut initial);
        let quit = match run_sed_on_inputs(
            inputs,
            &mut parsed_cmds,
            quiet,
            null_data,
            bytewise,
            line_length,
            &mut write_files,
            &mut queue,
            &mut out,
            &mut trace,
        ) {
            Ok(result) => result,
            Err(e) => return err_out(&e, 2),
        };
        BuiltinOutcome {
            stdout: out.text,
            exit_code: if stderr.is_empty() { quit.unwrap_or(0) } else { 2 },
            stderr,
        }
    })();
    for (_, mut file) in write_files {
        let flushed = file.flush();
        if let Err(error) = run_fuse_future(file.stream.finish(flushed)) {
            return err_out(&error, 4);
        }
    }
    result
}

fn split_sed_statements(script: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = script.chars().collect();
    let mut idx = 0usize;
    let mut in_slash: Option<char> = None;
    let mut slash_count = 0usize;
    let mut in_addr_regex: Option<char> = None;
    let mut in_text_cmd = false;
    let mut brace_depth = 0i32;

    while idx < chars.len() {
        let c = chars[idx];
        if c == '#'
            && in_addr_regex.is_none()
            && in_slash.is_none()
            && !in_text_cmd
            && cur.trim().is_empty()
        {
            while idx < chars.len() && chars[idx] != '\n' {
                idx += 1;
            }
            continue;
        }
        if c == '\\'
            && idx + 1 < chars.len()
            && in_addr_regex.is_none()
            && in_slash.is_none()
            && !in_text_cmd
            && chars[idx + 1] != '\n'
            && {
                let ct = cur.trim();
                ct.is_empty() || ct.ends_with(',') || ct.ends_with('{')
            }
        {
            let delim = chars[idx + 1];
            in_addr_regex = Some(delim);
            cur.push('\\');
            cur.push(delim);
            idx += 2;
            continue;
        }
        if c == '\\' && idx + 1 < chars.len() {
            cur.push(c);
            cur.push(chars[idx + 1]);
            idx += 2;
            continue;
        }
        if c == '\n' {
            in_slash = None;
            in_addr_regex = None;
            in_text_cmd = false;
            if brace_depth == 0 {
                let t = cur.trim().to_string();
                if !t.is_empty() {
                    out.push(t);
                }
                cur.clear();
            } else {
                cur.push('\n');
            }
            idx += 1;
            continue;
        }
        if in_text_cmd {
            cur.push(c);
            idx += 1;
            continue;
        }
        if let Some(delim) = in_addr_regex {
            cur.push(c);
            if c == delim {
                in_addr_regex = None;
            }
            idx += 1;
            continue;
        }
        if let Some(delim) = in_slash {
            cur.push(c);
            if c == delim {
                slash_count += 1;
                if slash_count >= 2 {
                    in_slash = None;
                }
            }
            idx += 1;
            continue;
        }
        if c == '/' && {
            let ct = cur.trim();
            ct.is_empty() || ct.ends_with(',') || ct.ends_with('{')
        } {
            in_addr_regex = Some('/');
            cur.push(c);
            idx += 1;
            continue;
        }
        if matches!(c, 'a' | 'i' | 'c')
            && (idx + 1 >= chars.len() || chars[idx + 1] == '\\' || chars[idx + 1].is_whitespace())
        {
            let (_, _, _, rem, _) = parse_sed_addresses(&cur, false, false);
            if rem.trim().is_empty() {
                in_text_cmd = true;
                cur.push(c);
                idx += 1;
                continue;
            }
        }
        if (c == 's' || c == 'y')
            && idx + 1 < chars.len()
            && !chars[idx + 1].is_ascii_alphanumeric()
            && !chars[idx + 1].is_whitespace()
            && {
                let (_, _, _, rem, err) = parse_sed_addresses(&cur, false, false);
                err.is_none() && rem.trim().is_empty()
            }
        {
            let delim = chars[idx + 1];
            in_slash = Some(delim);
            slash_count = 0;
            cur.push(c);
            cur.push(delim);
            idx += 2;
            continue;
        }
        if c == '{' {
            brace_depth += 1;
        } else if c == '}' {
            if brace_depth == 0 {
                return Err("sed: unmatched '}'\n".to_string());
            }
            brace_depth -= 1;
            if brace_depth == 0 {
                let (_, _, _, after_addr, _) = parse_sed_addresses(&cur, false, false);
                if !after_addr.trim_start().starts_with('{') {
                    return Err("sed: unmatched '}'\n".to_string());
                }
                cur.push('}');
                let t = cur.trim().to_string();
                if !t.is_empty() {
                    out.push(t);
                }
                cur.clear();
                idx += 1;
                continue;
            }
        }
        if c == ';' && brace_depth == 0 {
            let t = cur.trim().to_string();
            if !t.is_empty() {
                out.push(t);
            }
            cur.clear();
            idx += 1;
            continue;
        }
        cur.push(c);
        idx += 1;
    }
    if brace_depth != 0 {
        return Err("sed: unclosed sed group\n".to_string());
    }
    let t = cur.trim().to_string();
    if !t.is_empty() {
        out.push(t);
    }
    Ok(out)
}

fn max_sed_repl_backref(repl: &str) -> usize {
    let chs: Vec<char> = repl.chars().collect();
    let mut k = 0usize;
    let mut max_ref = 0usize;
    while k < chs.len() {
        if chs[k] == '\\' && k + 1 < chs.len() {
            let nc = chs[k + 1];
            if nc.is_ascii_digit() && nc != '0' {
                max_ref = max_ref.max((nc as u8 - b'0') as usize);
            }
            k += 2;
        } else {
            k += 1;
        }
    }
    max_ref
}

fn collect_sed_labels(
    cmds: &[SedCmd],
    labels: &mut std::collections::BTreeSet<String>,
) -> Result<(), String> {
    for c in cmds {
        match &c.op {
            SedOp::Label(l) => {
                if l.is_empty() || !labels.insert(l.clone()) {
                    return Err("sed: empty or duplicate branch label\n".to_string());
                }
            }
            SedOp::Group(inner) => collect_sed_labels(inner, labels)?,
            _ => {}
        }
    }
    Ok(())
}

fn check_sed_branches(
    cmds: &[SedCmd],
    labels: &std::collections::BTreeSet<String>,
) -> Result<(), String> {
    for c in cmds {
        match &c.op {
            SedOp::Branch(Some(l))
            | SedOp::BranchIfSubst(Some(l))
            | SedOp::BranchIfNotSubst(Some(l)) => {
                if !labels.contains(l) {
                    return Err(format!("sed: undefined branch label '{l}'\n"));
                }
            }
            SedOp::Group(inner) => check_sed_branches(inner, labels)?,
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn sed_collating_char(
    kind: char,
    chars: &mut impl Iterator<Item = char>,
) -> Result<char, &'static str> {
    // The admitted C-locale profile has single ASCII elements, no locale expansion.
    let c = chars
        .next()
        .filter(char::is_ascii)
        .ok_or("invalid collation character")?;
    if chars.next() != Some(kind) || chars.next() != Some(']') {
        return Err("invalid collation character");
    }
    Ok(c)
}

fn sed_bracket_char(chars: &mut std::str::Chars<'_>, shorthands: bool) -> Result<char, &'static str> {
    let c = chars.next().ok_or("unterminated bracket expression")?;
    if c == '[' && let Some(kind @ ('.' | '=')) = chars.clone().next() {
        chars.next();
        return sed_collating_char(kind, chars);
    }
    if c != '\\' {
        return Ok(c);
    }
    let decoded = match chars.clone().next() {
        Some(c @ ('d' | 'D' | 'w' | 'W' | 's' | 'S')) if !shorthands => c,
        Some('n') => '\n',
        Some('t') => '\t',
        Some('r') => '\r',
        Some('f') => '\x0c',
        Some('v') => '\x0b',
        Some('a') => '\x07',
        Some('\\') => '\\',
        _ => return Ok('\\'),
    };
    chars.next();
    Ok(decoded)
}

#[derive(Clone, Copy, PartialEq)]
pub(super) enum PatternSyntax {
    Basic,
    Extended,
    GnuBasic,
}

pub(super) fn sed_pattern(
    source: &str,
    syntax: PatternSyntax,
    bracket_shorthands: bool,
    posix: bool,
) -> Result<(String, usize), String> {
    let extended = syntax == PatternSyntax::Extended;
    let mut out = String::with_capacity(source.len());
    let mut chars = source.chars();
    let (mut groups, mut depth) = (0, 0usize);
    let mut repeatable = false;
    let mut interval = false;
    while let Some(mut c) = chars.next() {
        if c == '[' {
            repeatable = true;
            interval = false;
            let start = chars.as_str();
            let mut first = true;
            if start.starts_with('^') {
                chars.next();
            }
            loop {
                let rest = chars.as_str();
                if !first && let Some(tail) = rest.strip_prefix(']') {
                    chars = tail.chars();
                    break;
                }
                first = false;
                if let Some(class) = rest.strip_prefix("[:") {
                    let (name, tail) = class.split_once(":]").unwrap_or(("", ""));
                    if super::search::posix_class_ranges(name).is_none() {
                        return Err(format!("unsupported character class '{name}'"));
                    }
                    chars = tail.chars();
                    continue;
                }
                let shorthand = |s: &str| {
                    matches!(
                        s.as_bytes(),
                        [b'\\', b'd' | b'D' | b'w' | b'W' | b's' | b'S', ..]
                    )
                };
                if bracket_shorthands && shorthand(rest) {
                    chars = rest[2..].chars();
                    if chars.as_str().starts_with('-') && !chars.as_str().starts_with("-]") {
                        return Err("character class cannot be a range endpoint".into());
                    }
                    continue;
                }
                let low = sed_bracket_char(&mut chars, bracket_shorthands)?;
                if let Some(tail) = chars.as_str().strip_prefix('-')
                    && !tail.is_empty()
                    && !tail.starts_with(']')
                {
                    if rest.starts_with("[=")
                        || tail.starts_with("[=")
                        || bracket_shorthands && shorthand(tail)
                    {
                        return Err("character class cannot be a range endpoint".into());
                    }
                    chars = tail.chars();
                    let high = sed_bracket_char(&mut chars, bracket_shorthands)?;
                    if low
                        .encode_utf16(&mut [0; 2])
                        .iter()
                        .cmp(high.encode_utf16(&mut [0; 2]).iter())
                        .is_gt()
                    {
                        return Err("reversed character range".into());
                    }
                }
            }
            out.push('[');
            let mut bracket = start[..start.len() - chars.as_str().len()].chars();
            while let Some(c) = bracket.next() {
                if c == '\\' && let Some(escaped) = bracket.next() {
                    if bracket_shorthands || !"dDwWsS".contains(escaped) {
                        out.push(c);
                    }
                    out.push(escaped);
                } else {
                    out.push(c);
                }
            }
            continue;
        }
        let escaped = c == '\\';
        if escaped {
            c = chars
                .next()
                .ok_or("trailing backslash in regular expression")?;
        }
        if posix && escaped
            && ((!extended && "+?|".contains(c)) || "bB<>wWsS`'".contains(c))
        {
            out.extend(['[', c, ']']);
            repeatable = true;
            interval = false;
            continue;
        }
        // GNU sed BRE rejects a star applied directly to a repetition, but permits
        // other compositions, grouped repetitions and stars on literal stars.
        let operator = escaped != extended;
        let repetition = c == '*' && !escaped && repeatable
            || operator && (matches!(c, '+' | '?') && repeatable || c == '}' && interval);
        if syntax == PatternSyntax::Basic && repetition && chars.as_str().starts_with('*') {
            return Err("invalid repetition in basic regular expression".into());
        }
        interval = if operator && c == '{' {
            repeatable
        } else {
            interval && (c.is_ascii_digit() || c == ',')
        };
        repeatable = !(operator && matches!(c, '(' | '|')
            || !escaped && c == '^' && !repeatable);
        if "()|+?{}".contains(c) {
            if extended == escaped {
                // Quote literal operators as single-character classes: the search matcher
                // also accepts escaped BRE operators when given an unqualified pattern.
                out.extend(['[', c, ']']);
                continue;
            }
            if c == '(' {
                depth += 1;
                if let Some(tail) = chars.as_str().strip_prefix("?:") {
                    out.push_str("(?:");
                    chars = tail.chars();
                    continue;
                }
                groups += 1;
            } else if c == ')' {
                depth = depth
                    .checked_sub(1)
                    .ok_or("unmatched ')' in regular expression")?;
            }
        } else if escaped {
            out.push('\\');
        }
        out.push(c);
    }
    if depth != 0 {
        return Err("unmatched '(' in regular expression".into());
    }
    Ok((out, groups))
}

fn parse_sed_cmd(
    stmt: &str,
    extended: bool,
    posix: bool,
    sandbox: bool,
    cwd: &str,
    debug: bool,
    bytewise: bool,
) -> Result<Option<SedCmd>, String> {
    let s = stmt.trim();
    if s.is_empty() || s.starts_with('#') {
        return Ok(None);
    }
    if let Some(lbl) = s.strip_prefix(':') {
        let label_name = lbl.trim().to_string();
        if label_name.is_empty() {
            return Err("sed: empty branch label\n".to_string());
        }
        return Ok(Some(SedCmd {
            addr1: None,
            addr2: None,
            negated: false,
            op: SedOp::Label(label_name),
            in_range: false,
            range_start_line: 0,
            display: debug.then(|| s.to_string()),
        }));
    }
    let (addr1, addr2, negated, rest, addr_err) = parse_sed_addresses(s, extended, posix);
    if let Some(ae) = addr_err {
        return Err(ae);
    }
    let rest = rest.trim();
    if rest.is_empty() {
        if addr1.is_some() || negated {
            return Err("sed: missing sed command\n".to_string());
        }
        return Ok(None);
    }
    let first = rest.chars().next().unwrap();
    if posix {
        if matches!(first, 'Q' | 'T' | 'z' | 'F' | 'W' | 'R') {
            return Err(format!("sed: unsupported sed command '{first}' in POSIX mode\n"));
        }
        if [&addr1, &addr2].into_iter().any(|addr| matches!(addr,
            Some(SedAddr::Line(0) | SedAddr::Step(_, _) | SedAddr::RelPlus(_) | SedAddr::RelStep(_))
        )) {
            return Err("sed: GNU addresses are not allowed in POSIX mode\n".into());
        }
        if addr2.is_some() && matches!(first, 'a' | 'i' | 'l' | '=' | 'r') {
            return Err(format!("sed: '{first}' accepts at most one address in POSIX mode\n"));
        }
        if matches!(first, 'a' | 'i' | 'c') && !rest[1..].trim_start().starts_with('\\') {
            return Err("sed: text command requires a backslash in POSIX mode\n".into());
        }
        if matches!(first, 'q' | 'l') && !rest[1..].split('#').next().unwrap().trim().is_empty() {
            return Err(format!("sed: unexpected text after '{first}' command in POSIX mode\n"));
        }
    }
    if sandbox && matches!(first, 'e' | 'r' | 'R' | 'w' | 'W') {
        return Err("sed: e/r/w commands disabled in sandbox mode\n".into());
    }
    let op = match first {
        'v' if !posix => {
            let argument = rest[1..].trim_start();
            let end = argument
                .find(|c: char| c.is_ascii_whitespace() || c == '#')
                .unwrap_or(argument.len());
            let version = if end == 0 {
                b"4.0"
            } else {
                &argument.as_bytes()[..end]
            };
            let supported = b"4.9";
            let mut index = 0;
            while index < version.len() || index < supported.len() {
                let required = version.get(index);
                let current = supported.get(index);
                let comparison = if required.is_some_and(u8::is_ascii_digit)
                    && current.is_some_and(u8::is_ascii_digit)
                {
                    // GNU orders zero-prefixed digit runs below the nonzero runs in 4.9.
                    // Compare lengths and bytes without bounded integer conversion.
                    if required == Some(&b'0') {
                        break;
                    }
                    let required_end = index
                        + version[index..].iter().take_while(|b| b.is_ascii_digit()).count();
                    let current_end = index
                        + supported[index..].iter().take_while(|b| b.is_ascii_digit()).count();
                    let comparison = required_end.cmp(&current_end).then_with(|| {
                        version[index..required_end].cmp(&supported[index..current_end])
                    });
                    index = required_end;
                    comparison
                } else {
                    index += 1;
                    required.cmp(&current)
                };
                if comparison.is_gt() {
                    return Err("sed: expected newer version of sed\n".into());
                }
                if comparison.is_lt() {
                    break;
                }
            }
            // A version requirement is checked during compilation, regardless of addresses.
            return parse_sed_cmd(&argument[end..], extended, posix, sandbox, cwd, debug, bytewise);
        }
        'd' => {
            if !rest[1..].trim().is_empty() && !rest[1..].trim().starts_with('#') {
                return Err("sed: unexpected text after 'd' command\n".to_string());
            }
            SedOp::Delete
        }
        'D' => SedOp::DeleteFirstLine,
        'p' => SedOp::Print,
        'P' => SedOp::PrintFirstLine,
        'q' | 'Q' => {
            if addr2.is_some() {
                return Err("sed: quit accepts at most one address\n".to_string());
            }
            let code_str = rest[1..].trim();
            let code = if code_str.is_empty() {
                None
            } else {
                if !code_str.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("sed: invalid quit status\n".to_string());
                }
                let status = code_str.bytes().fold(0i32, |status, b| {
                    status.wrapping_mul(10).wrapping_add(i32::from(b - b'0'))
                });
                (status != -1).then_some(status)
            };
            if first == 'q' {
                SedOp::Quit(code)
            } else {
                SedOp::QuitSilent(code)
            }
        }
        'z' => SedOp::Zap,
        'F' => SedOp::Filename,
        'l' => {
            let digits = rest[1..].split('#').next().unwrap().trim();
            if !digits.bytes().all(|b| b.is_ascii_digit()) {
                return Err("sed: unexpected text after 'l' command\n".into());
            }
            let width = digits.bytes().fold(0u32, |w, b| {
                w.wrapping_mul(10).wrapping_add(u32::from(b - b'0'))
            });
            SedOp::List((!digits.is_empty() && width != u32::MAX).then_some(width))
        }
        '=' => SedOp::LineNumber,
        'h' => SedOp::HoldCopy,
        'H' => SedOp::HoldAppend,
        'g' => SedOp::GetCopy,
        'G' => SedOp::GetAppend,
        'x' => SedOp::Exchange,
        'n' => SedOp::Next,
        'N' => SedOp::NextAppend,
        ':' => {
            if addr1.is_some() || negated {
                return Err("sed: labels cannot have addresses\n".to_string());
            }
            let lbl = rest[1..].trim().to_string();
            if lbl.is_empty() {
                return Err("sed: empty branch label\n".to_string());
            }
            SedOp::Label(lbl)
        }
        'b' => {
            let target = rest[1..].trim();
            SedOp::Branch(if target.is_empty() {
                None
            } else {
                Some(target.to_string())
            })
        }
        't' => {
            let target = rest[1..].trim();
            SedOp::BranchIfSubst(if target.is_empty() {
                None
            } else {
                Some(target.to_string())
            })
        }
        'T' => {
            let target = rest[1..].trim();
            SedOp::BranchIfNotSubst(if target.is_empty() {
                None
            } else {
                Some(target.to_string())
            })
        }
        'w' | 'W' => {
            let wf = rest[1..].trim().to_string();
            if wf.is_empty() {
                return Err(format!("sed: {first} command requires a filename\n"));
            }
            SedOp::WriteFile { name: wf, first: first == 'W' }
        }
        'r' | 'R' => {
            let rf = rest[1..].trim();
            if rf.is_empty() {
                return Err(format!("sed: {first} command requires a filename\n"));
            }
            let path = absolute_operand(cwd, rf);
            if first == 'R' {
                SedOp::ReadRecord(path)
            } else {
                SedOp::Append(SedAppend::File(path))
            }
        }
        '{' => {
            let Some(inner) = rest
                .strip_prefix('{')
                .and_then(|r| r.trim_end().strip_suffix('}'))
            else {
                return Err("sed: unclosed sed group\n".to_string());
            };
            let mut sub_cmds = Vec::new();
            for part in split_sed_statements(inner)? {
                if let Some(c) = parse_sed_cmd(&part, extended, posix, sandbox, cwd, debug, bytewise)? {
                    sub_cmds.push(c);
                }
            }
            SedOp::Group(sub_cmds)
        }
        '}' => {
            return Err("sed: unmatched '}'\n".to_string());
        }
        'a' => {
            let text = rest[1..].trim_start_matches('\\').trim_start();
            SedOp::Append(SedAppend::Text(unescape_sed_text(text)))
        }
        'i' => {
            let text = rest[1..].trim_start_matches('\\').trim_start();
            SedOp::Insert(unescape_sed_text(text))
        }
        'c' => {
            let text = rest[1..].trim_start_matches('\\').trim_start();
            SedOp::Change(unescape_sed_text(text))
        }
        'y' => {
            let chars: Vec<char> = rest.chars().collect();
            if chars.len() < 4 {
                return Err("sed: invalid y command\n".to_string());
            }
            let delim = chars[1];
            let delim_len = delim.len_utf8();
            let Some(parts) = split_sed_delim(&rest[1 + delim_len..], delim) else {
                return Err("sed: unterminated y command\n".to_string());
            };
            if parts.len() < 3 || !parts[2].trim().is_empty() {
                return Err("sed: invalid y command\n".to_string());
            }
            let src = unescape_sed_text(&parts[0]);
            let dst = unescape_sed_text(&parts[1]);
            if bytewise {
                let src = crate::vfs::stream_string_to_bytes(&src);
                let dst = crate::vfs::stream_string_to_bytes(&dst);
                if src.len() != dst.len() {
                    return Err("sed: translation sets have different lengths\n".to_string());
                }
                let mut table = Box::new(std::array::from_fn(|i| i as u8));
                for (from, to) in src.into_iter().zip(dst) {
                    table[usize::from(from)] = to;
                }
                SedOp::TransliterateBytes(table)
            } else {
                let src_chars: Vec<char> = src.chars().collect();
                let dst_chars: Vec<char> = dst.chars().collect();
                if src_chars.len() != dst_chars.len() {
                    return Err("sed: translation sets have different lengths\n".to_string());
                }
                SedOp::Transliterate(src_chars, dst_chars)
            }
        }
        's' => {
            let chars: Vec<char> = rest.chars().collect();
            if chars.len() < 4 {
                return Err("sed: invalid s command\n".to_string());
            }
            let delim = chars[1];
            if delim == '\\' || delim == '\n' {
                return Err("sed: invalid substitution delimiter\n".to_string());
            }
            let delim_len = delim.len_utf8();
            let Some(parts) = split_sed_delim(&rest[1 + delim_len..], delim) else {
                return Err("sed: unterminated substitution\n".to_string());
            };
            if parts.len() < 3 {
                return Err("sed: unterminated substitution\n".to_string());
            }
            let pattern = normalize_sed_escapes(&parts[0], false, posix).map_err(|e| format!("sed: {e}\n"))?;
            let syntax = if extended { PatternSyntax::Extended } else { PatternSyntax::Basic };
            let (pat, groups) = sed_pattern(&pattern, syntax, extended && !posix, posix)
                .map_err(|e| format!("sed: {e}\n"))?;
            let repl = normalize_sed_escapes(&parts[1], true, posix).map_err(|e| format!("sed: {e}\n"))?;
            if !pat.is_empty() && max_sed_repl_backref(&repl) > groups {
                return Err("sed: replacement references an undefined capture group\n".to_string());
            }
            let flags = parts.get(2).cloned().unwrap_or_default();
            let mut global = false;
            let mut ignore_case = false;
            let mut multiline = false;
            let mut print_flag = false;
            let mut nth = None;
            let mut write_file = None;
            let flag_chars: Vec<(usize, char)> = flags.char_indices().collect();
            let mut fi = 0usize;
            while fi < flag_chars.len() {
                let (f_idx, ch) = flag_chars[fi];
                match ch {
                    ' ' | '\t' => {}
                    '#' => break,
                    'g' => global = true,
                    'i' | 'I' if !posix => ignore_case = true,
                    'm' | 'M' if !posix => multiline = true,
                    'p' => print_flag = true,
                    'e' | 'w' if sandbox => {
                        return Err("sed: e/r/w commands disabled in sandbox mode\n".into());
                    }
                    '1'..='9' => {
                        if nth.is_some() {
                            return Err("sed: multiple number options to 's' command\n".to_string());
                        }
                        let mut num_str = String::from(ch);
                        while fi + 1 < flag_chars.len() && flag_chars[fi + 1].1.is_ascii_digit() {
                            fi += 1;
                            num_str.push(flag_chars[fi].1);
                        }
                        match num_str.parse::<usize>() {
                            Ok(v) if v > 0 => nth = Some(v),
                            _ => return Err("sed: invalid substitution occurrence\n".to_string()),
                        }
                    }
                    'w' => {
                        let wf = flags[f_idx + 1..].trim();
                        if !wf.is_empty() {
                            write_file = Some(wf.to_string());
                        } else {
                            return Err("sed: w flag requires a filename\n".to_string());
                        }
                        break;
                    }
                    other => return Err(format!("sed: unsupported substitution flag '{other}'\n")),
                }
                fi += 1;
            }
            if pat.is_empty() && (ignore_case || multiline) {
                return Err("sed: flags on an empty regex are not supported\n".to_string());
            }
            if !pat.is_empty() && ignore_case {
                ZeroRegex::sed(&pat, true, None, false).map_err(|error| format!("sed: {error}\n"))?;
            }
            SedOp::Substitute {
                pat,
                repl,
                global,
                ignore_case,
                multiline,
                print_flag,
                nth,
                write_file,
            }
        }
        other => return Err(format!("sed: unsupported sed command '{other}'\n")),
    };

    let display = debug.then(|| sed_debug_command(s, rest, &op, addr1.is_some(), posix));
    Ok(Some(SedCmd {
        addr1,
        addr2,
        negated,
        op,
        in_range: false,
        range_start_line: 0,
        display,
    }))
}

fn unescape_sed_text(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('a') => out.push('\x07'),
                Some('b') => out.push('\x08'),
                Some('f') => out.push('\x0c'),
                Some('v') => out.push('\x0b'),
                Some('x') => {
                    let mut hex = String::new();
                    for _ in 0..2 {
                        if let Some(&hc) = chars.peek()
                            && hc.is_ascii_hexdigit()
                        {
                            hex.push(chars.next().unwrap());
                        } else {
                            break;
                        }
                    }
                    if let Ok(code) = u8::from_str_radix(&hex, 16) {
                        out.push(code as char);
                    } else {
                        out.push('x');
                        out.push_str(&hex);
                    }
                }
                Some(d @ '0'..='7') => {
                    let mut oct = String::from(d);
                    for _ in 0..2 {
                        if let Some(&oc) = chars.peek()
                            && ('0'..='7').contains(&oc)
                        {
                            oct.push(chars.next().unwrap());
                        } else {
                            break;
                        }
                    }
                    if let Ok(code) = u8::from_str_radix(&oct, 8) {
                        out.push(code as char);
                    } else {
                        out.push_str(&oct);
                    }
                }
                Some(other) => out.push(other),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn normalize_sed_escapes(s: &str, replacement: bool, posix: bool) -> Result<String, String> {
    // Decode bytes together so adjacent numeric escapes can form UTF-8, while
    // invalid bytes retain the shell's reversible stream representation.
    let bytes = crate::vfs::stream_string_to_bytes(s);
    let mut input = bytes.into_iter().peekable();
    let mut out = Vec::with_capacity(s.len());
    while let Some(c) = input.next() {
        if c != b'\\' {
            out.push(c);
            continue;
        }
        let Some(escaped) = input.next() else {
            out.push(c);
            break;
        };
        let decoded = match escaped {
            b'a' => 7,
            b'f' => 12,
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            b'v' => 11,
            b'c' => match input.next() {
                Some(c) => {
                    if c == b'\\' && input.next() != Some(b'\\') {
                        return Err("recursive escaping after \\c not allowed".into());
                    }
                    c.to_ascii_uppercase() ^ 64
                }
                None => b'\\',
            },
            b'x' | b'o' | b'd' => {
                let radix = match escaped {
                    b'x' => 16,
                    b'o' => 8,
                    _ => 10,
                };
                let mut value = 0u8;
                let mut digits = 0;
                while digits < if radix == 16 { 2 } else { 3 } {
                    let Some(digit) = input.peek().and_then(|&c| char::from(c).to_digit(radix))
                    else {
                        break;
                    };
                    input.next();
                    value = value.wrapping_mul(radix as u8).wrapping_add(digit as u8);
                    digits += 1;
                }
                if digits == 0 {
                    escaped
                } else {
                    value
                }
            }
            _ => {
                if !replacement
                    || matches!(escaped, b'0'..=b'9' | b'&' | b'\\')
                    || !posix && matches!(escaped, b'U' | b'L' | b'E' | b'u' | b'l')
                {
                    out.push(b'\\');
                }
                out.push(escaped);
                continue;
            }
        };
        // Decoded regex operators remain operators; decoded replacement
        // metacharacters are literal, never captures or whole-match expansions.
        if replacement && matches!(decoded, b'&' | b'\\') {
            out.push(b'\\');
        }
        out.push(decoded);
    }
    Ok(crate::vfs::bytes_to_stream_string(&out))
}

fn split_sed_delim(s: &str, delim: char) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(&nc) = chars.peek() {
                if nc == delim {
                    cur.push(delim);
                    chars.next();
                    continue;
                }
            }
            cur.push(c);
            if let Some(nc) = chars.next() {
                cur.push(nc);
            }
            continue;
        }
        if c == delim {
            parts.push(std::mem::take(&mut cur));
            if parts.len() == 2 {
                let tail: String = chars.collect();
                parts.push(tail);
                return Some(parts);
            }
            continue;
        }
        cur.push(c);
    }
    parts.push(cur);
    Some(parts)
}

fn parse_sed_addresses(
    s: &str,
    extended: bool,
    posix: bool,
) -> (Option<SedAddr>, Option<SedAddr>, bool, &str, Option<String>) {
    let (a1, rest1, err1) = parse_one_sed_addr(s.trim_start(), extended, posix);
    if let Some(e) = err1 {
        return (None, None, false, s, Some(e));
    }
    let mut rest = rest1.trim_start();
    let mut a2 = None;
    if a1.is_some() && rest.starts_with(',') {
        let (parsed_a2, rest2, err2) = parse_one_sed_addr(rest[1..].trim_start(), extended, posix);
        if let Some(e) = err2 {
            return (None, None, false, s, Some(e));
        }
        if parsed_a2.is_none() {
            return (
                None,
                None,
                false,
                s,
                Some("sed: invalid address range\n".to_string()),
            );
        }
        a2 = parsed_a2;
        rest = rest2.trim_start();
    }
    if matches!(a1, Some(SedAddr::Line(0))) && !matches!(a2, Some(SedAddr::Regex(_, _))) {
        return (
            None,
            None,
            false,
            s,
            Some("sed: zero address requires a 0,/regex/ range\n".to_string()),
        );
    }
    if matches!(a2, Some(SedAddr::Line(0))) {
        return (
            None,
            None,
            false,
            s,
            Some("sed: zero address requires a 0,/regex/ range\n".to_string()),
        );
    }
    let negated = if rest.starts_with('!') {
        rest = rest[1..].trim_start();
        true
    } else {
        false
    };
    (a1, a2, negated, rest, None)
}

fn parse_one_sed_addr(s: &str, extended: bool, posix: bool) -> (Option<SedAddr>, &str, Option<String>) {
    if let Some(rest) = s.strip_prefix('$') {
        return (Some(SedAddr::Last), rest, None);
    }
    if let Some(rest) = s.strip_prefix('+') {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<usize>() {
            return (Some(SedAddr::RelPlus(n)), &rest[digits.len()..], None);
        }
    }
    if let Some(rest) = s.strip_prefix('~') {
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(n) = digits.parse::<usize>() {
            return (Some(SedAddr::RelStep(n)), &rest[digits.len()..], None);
        }
    }
    let delim_and_rest = if let Some(rest) = s.strip_prefix('/') {
        Some(('/', rest))
    } else if let Some(after_bs) = s.strip_prefix('\\') {
        let mut chs = after_bs.chars();
        if let Some(d) = chs.next()
            && d != '\n'
        {
            Some((d, &after_bs[d.len_utf8()..]))
        } else {
            None
        }
    } else {
        None
    };
    if let Some((delim, rest)) = delim_and_rest {
        let mut pat = String::new();
        let mut idx = 0usize;
        let chars: Vec<char> = rest.chars().collect();
        while idx < chars.len() {
            if chars[idx] == '\\' && idx + 1 < chars.len() {
                if chars[idx + 1] == delim {
                    pat.push(delim);
                } else {
                    pat.push(chars[idx]);
                    pat.push(chars[idx + 1]);
                }
                idx += 2;
                continue;
            }
            if chars[idx] == delim {
                let byte_offset: usize = chars[..=idx].iter().map(|c| c.len_utf8()).sum();
                let after_delim = &rest[byte_offset..];
                let (ic, final_rest) = if let Some(r) = after_delim.strip_prefix('I')
                    && !posix
                {
                    (true, r)
                } else {
                    (false, after_delim)
                };
                if pat.is_empty() && ic {
                    return (
                        None,
                        s,
                        Some("sed: flags on an empty regex are not supported\n".to_string()),
                    );
                }
                let syntax = if extended { PatternSyntax::Extended } else { PatternSyntax::Basic };
                let conv = match normalize_sed_escapes(&pat, false, posix)
                    .and_then(|pat| sed_pattern(&pat, syntax, extended && !posix, posix))
                {
                    Ok((p, _)) => p,
                    Err(e) => return (None, s, Some(format!("sed: {e}\n"))),
                };
                if !conv.is_empty() && ic {
                    if let Err(error) = ZeroRegex::sed(&conv, true, None, false) {
                        return (None, s, Some(format!("sed: {error}\n")));
                    }
                }
                return (Some(SedAddr::Regex(conv, ic)), final_rest, None);
            }
            pat.push(chars[idx]);
            idx += 1;
        }
        return (
            None,
            s,
            Some("sed: unterminated address regex\n".to_string()),
        );
    }
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    if !digits.is_empty()
        && let Ok(n) = digits.parse::<usize>()
    {
        let after_n = &s[digits.len()..];
        if let Some(after_tilde) = after_n.strip_prefix('~') {
            let step_digits: String = after_tilde
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(step) = step_digits.parse::<usize>() {
                return (
                    Some(SedAddr::Step(n, step)),
                    &after_tilde[step_digits.len()..],
                    None,
                );
            }
        }
        return (Some(SedAddr::Line(n)), after_n, None);
    }
    (None, s, None)
}

fn addr_matches(
    addr: &SedAddr,
    line_num: usize,
    is_last: &mut impl FnMut() -> bool,
    line: &str,
    last_regex: &mut Option<(String, bool, Option<char>)>,
    bytewise: bool,
) -> Result<bool, String> {
    match addr {
        SedAddr::Line(n) => Ok(line_num == *n),
        SedAddr::Step(first, step) => {
            let matched = if *step == 0 {
                line_num == *first
            } else if *first == 0 {
                line_num.is_multiple_of(*step)
            } else {
                line_num >= *first && (line_num - *first).is_multiple_of(*step)
            };
            Ok(matched)
        }
        SedAddr::RelPlus(_) | SedAddr::RelStep(_) => Ok(false),
        SedAddr::Last => Ok(is_last()),
        SedAddr::Regex(pat, ic) => {
            let (eff_pat, eff_ic, eff_multiline) = if pat.is_empty() {
                match last_regex.clone() {
                    Some(prev) => prev,
                    None => return Err("sed: no previous regular expression\n".to_string()),
                }
            } else {
                let pair = (pat.clone(), *ic, None);
                *last_regex = Some(pair.clone());
                pair
            };
            let unescaped = eff_pat.replace("\\n", "\n");
            ZeroRegex::sed(&unescaped, eff_ic, eff_multiline, bytewise)
                .map(|rx| rx.scan(&crate::vfs::stream_string_to_bytes(line), false, |_, _, _| false))
                .map_err(|error| format!("sed: {error}\n"))
        }
    }
}

enum SedFlow {
    Continue,
    Delete,
    RestartCycle,
    EndInput,
    Quit(Option<i32>, bool),
    Branch(Option<String>),
}

#[allow(clippy::too_many_arguments)]
fn exec_sed_cmds<'a>(
    cmds: &mut [SedCmd],
    records: &mut std::iter::Peekable<impl Iterator<Item = (&'a str, SedBuffer)>>,
    filename: &mut &'a str,
    line_idx: &mut usize,
    pattern_space: &mut SedBuffer,
    hold_space: &mut SedBuffer,
    subst_made: &mut bool,
    out: &mut SedBuffer,
    queue: &mut SedQueue,
    write_files: &mut BTreeMap<String, SedFile<'_>>,
    _quiet: bool,
    rec_term: char,
    line_length: usize,
    last_regex: &mut Option<(String, bool, Option<char>)>,
    bytewise: bool,
    trace: &mut SedTrace,
) -> Result<SedFlow, String> {
    let mut pc = 0usize;
    let mut branch_guard = 0usize;

    while pc < cmds.len() {
        let line_num = *line_idx + 1;
        // Only a reached $ address may look ahead into later operands.
        let mut is_last = || records.peek().is_none();
        let cmd = &mut cmds[pc];
        if trace.enabled {
            trace.write(
                out,
                &format!(
                    "COMMAND: {}{}\n",
                    "  ".repeat(trace.depth),
                    cmd.display.as_deref().unwrap()
                ),
            )?;
            if matches!(cmd.op, SedOp::Group(_)) {
                trace.depth += 1;
            }
        }
        if let SedOp::Label(_) = &cmd.op {
            pc += 1;
            continue;
        }
        let matched = match (&cmd.addr1, &cmd.addr2) {
            (None, _) => true,
            (Some(a1), None) => addr_matches(
                a1,
                line_num,
                &mut is_last,
                &pattern_space.text,
                last_regex,
                bytewise,
            )?,
            (Some(a1), Some(a2)) => {
                if !cmd.in_range {
                    let start_matched = match a1 {
                        SedAddr::Line(0) => line_num == 1 && cmd.range_start_line == 0,
                        other => addr_matches(
                            other,
                            line_num,
                            &mut is_last,
                            &pattern_space.text,
                            last_regex,
                            bytewise,
                        )?,
                    };
                    if start_matched {
                        let end_same = match a2 {
                            SedAddr::Line(n) => *n <= line_num,
                            SedAddr::Last => is_last(),
                            SedAddr::RelPlus(0) | SedAddr::RelStep(0) => true,
                            other => {
                                if matches!(a1, SedAddr::Line(0)) {
                                    addr_matches(
                                        other,
                                        line_num,
                                        &mut is_last,
                                        &pattern_space.text,
                                        last_regex,
                                        bytewise,
                                    )?
                                } else {
                                    false
                                }
                            }
                        };
                        if !end_same {
                            cmd.in_range = true;
                        }
                        cmd.range_start_line = line_num;
                        true
                    } else {
                        false
                    }
                } else {
                    let end_hit = match a2 {
                        SedAddr::RelPlus(n) => line_num >= cmd.range_start_line + *n,
                        SedAddr::RelStep(step) => {
                            *step == 0
                                || (line_num > cmd.range_start_line
                                    && line_num.is_multiple_of(*step))
                        }
                        other => addr_matches(
                            other,
                            line_num,
                            &mut is_last,
                            &pattern_space.text,
                            last_regex,
                            bytewise,
                        )?,
                    };
                    if end_hit {
                        cmd.in_range = false;
                    }
                    true
                }
            }
        };
        let active = if cmd.negated { !matched } else { matched };
        if !active {
            if trace.enabled && matches!(cmd.op, SedOp::Group(_)) {
                trace.depth = trace.depth.saturating_sub(1);
                trace.write(out, &format!("COMMAND: {}}}\n", "  ".repeat(trace.depth)))?;
            }
            pc += 1;
            continue;
        }

        let still_in_range = cmd.in_range;
        let mut branch_target: Option<Option<String>> = None;
        match &mut cmd.op {
            SedOp::Label(_) => {}
            SedOp::Delete => return Ok(SedFlow::Delete),
            SedOp::DeleteFirstLine => {
                if let Some(nl_pos) = pattern_space.text.find(rec_term) {
                    pattern_space.text.drain(..=nl_pos);
                    if trace.enabled {
                        trace.write(
                            out,
                            &format!("PATTERN: {}\n", sed_debug_text(&pattern_space.text, false)),
                        )?;
                    }
                    return Ok(SedFlow::RestartCycle);
                }
                return Ok(SedFlow::Delete);
            }
            SedOp::Print => {
                out.write_record(&pattern_space.text, pattern_space.unterminated, rec_term);
            }
            SedOp::PrintFirstLine => {
                let first = pattern_space.text.split_once(rec_term);
                out.write_record(
                    first.map_or(&pattern_space.text, |(line, _)| line),
                    first.is_none() && pattern_space.unterminated,
                    rec_term,
                );
            }
            SedOp::Quit(code) => return Ok(SedFlow::Quit(*code, false)),
            SedOp::QuitSilent(code) => return Ok(SedFlow::Quit(*code, true)),
            SedOp::Zap => {
                pattern_space.text.clear();
            }
            SedOp::Filename => {
                out.write_record(filename, false, rec_term);
            }
            SedOp::List(width) => {
                use std::fmt::Write;
                out.finish_record(rec_term);
                let width = width.map_or(line_length, |n| n as usize);
                let mut column = 0;
                for byte in crate::vfs::stream_string_to_bytes(&pattern_space.text) {
                    let escaped = match byte {
                        7 => "\\a",
                        8 => "\\b",
                        12 => "\\f",
                        b'\n' => "\\n",
                        b'\r' => "\\r",
                        b'\t' => "\\t",
                        11 => "\\v",
                        b'\\' => "\\\\",
                        _ => "",
                    };
                    let printable = (32..127).contains(&byte);
                    let len = if !escaped.is_empty() {
                        2
                    } else if printable {
                        1
                    } else {
                        4
                    };
                    if width > 0 && column + len >= width {
                        out.text.push('\\');
                        out.text.push(rec_term);
                        column = 0;
                    }
                    if !escaped.is_empty() {
                        out.text.push_str(escaped);
                    } else if printable {
                        out.text.push(char::from(byte));
                    } else {
                        write!(out.text, "\\{byte:03o}").unwrap();
                    }
                    column += len;
                }
                out.text.push('$');
                out.text.push(rec_term);
            }
            SedOp::LineNumber => {
                out.write_record(&line_num.to_string(), false, rec_term);
            }
            SedOp::HoldCopy => {
                *hold_space = pattern_space.clone();
            }
            SedOp::HoldAppend => {
                hold_space.text.push(rec_term);
                hold_space.text.push_str(&pattern_space.text);
                hold_space.unterminated = pattern_space.unterminated;
            }
            SedOp::GetCopy => {
                *pattern_space = hold_space.clone();
            }
            SedOp::GetAppend => {
                pattern_space.text.push(rec_term);
                pattern_space.text.push_str(&hold_space.text);
                pattern_space.unterminated = hold_space.unterminated;
            }
            SedOp::Exchange => {
                std::mem::swap(pattern_space, hold_space);
            }
            SedOp::Next => {
                if !_quiet {
                    out.write_record(&pattern_space.text, pattern_space.unterminated, rec_term);
                }
                queue.flush(out, rec_term)?;
                if let Some((name, record)) = records.next() {
                    *line_idx += 1;
                    *filename = name;
                    *pattern_space = record;
                    *subst_made = false;
                } else {
                    if trace.enabled {
                        trace.write(out, "END-OF-CYCLE:\n")?;
                    }
                    return Ok(SedFlow::EndInput);
                }
            }
            SedOp::NextAppend => {
                if records.peek().is_some() {
                    queue.flush(out, rec_term)?;
                    let (name, record) = records.next().unwrap();
                    *line_idx += 1;
                    *filename = name;
                    pattern_space.text.push(rec_term);
                    pattern_space.text.push_str(&record.text);
                    pattern_space.unterminated = record.unterminated;
                    *subst_made = false;
                } else {
                    return Ok(SedFlow::Branch(None));
                }
            }
            SedOp::Branch(lbl) => {
                branch_target = Some(lbl.clone());
            }
            SedOp::BranchIfSubst(lbl) => {
                if *subst_made {
                    *subst_made = false;
                    branch_target = Some(lbl.clone());
                }
            }
            SedOp::BranchIfNotSubst(lbl) => {
                let did_not_subst = !*subst_made;
                *subst_made = false;
                if did_not_subst {
                    branch_target = Some(lbl.clone());
                }
            }
            SedOp::WriteFile { name, first } => {
                let first_record = first.then(|| pattern_space.text.split_once(rec_term)).flatten();
                let text = first_record.map_or(pattern_space.text.as_str(), |(record, _)| record);
                let unterminated = first_record.is_none() && pattern_space.unterminated;
                write_files
                    .get_mut(name)
                    .unwrap()
                    .write(text, unterminated, rec_term)?;
            }
            SedOp::Group(inner) => {
                match exec_sed_cmds(
                    inner,
                    records,
                    filename,
                    line_idx,
                    pattern_space,
                    hold_space,
                    subst_made,
                    out,
                    queue,
                    write_files,
                    _quiet,
                    rec_term,
                    line_length,
                    last_regex,
                    bytewise,
                    trace,
                )? {
                    SedFlow::Continue => {}
                    SedFlow::Branch(lbl) => {
                        branch_target = Some(lbl);
                    }
                    other => return Ok(other),
                }
            }
            SedOp::Insert(text) => {
                out.write_record(text, false, rec_term);
            }
            SedOp::Append(item) => queue.pending.push(item.clone()),
            SedOp::ReadRecord(path) => {
                queue.read_record(path, rec_term)?;
            }
            SedOp::Change(text) => {
                if cmd.addr2.is_none() || !still_in_range || cmd.negated {
                    out.write_record(text, false, rec_term);
                }
                return Ok(SedFlow::Delete);
            }
            SedOp::TransliterateBytes(table) => {
                let mut bytes = crate::vfs::stream_string_to_bytes(&pattern_space.text);
                for byte in &mut bytes {
                    *byte = table[usize::from(*byte)];
                }
                pattern_space.text = crate::vfs::bytes_to_stream_string(&bytes);
            }
            SedOp::Transliterate(src, dst) => {
                pattern_space.text = pattern_space
                    .text
                    .chars()
                    .map(|c| {
                        src.iter()
                            .position(|&sc| sc == c)
                            .and_then(|p| dst.get(p).copied())
                            .unwrap_or(c)
                    })
                    .collect();
            }
            SedOp::Substitute {
                pat,
                repl,
                global,
                ignore_case,
                multiline,
                print_flag,
                nth,
                write_file,
            } => {
                let (eff_pat, eff_ic, eff_multiline) = if pat.is_empty() {
                    match last_regex.clone() {
                        Some(prev) => prev,
                        None => {
                            return Err("sed: no previous regular expression\n".to_string());
                        }
                    }
                } else {
                    let pair = (pat.clone(), *ignore_case, multiline.then_some(rec_term));
                    *last_regex = Some(pair.clone());
                    pair
                };
                let rx = match ZeroRegex::sed(&eff_pat, eff_ic, eff_multiline, bytewise) {
                    Ok(rx) => rx,
                    Err(error) => return Err(format!("sed: {error}\n")),
                };
                if trace.enabled {
                    let bytes = crate::vfs::stream_string_to_bytes(&pattern_space.text);
                    let mut error: Result<(), String> = Ok(());
                    rx.scan(&bytes, true, |start, end, caps| {
                        error = (|| {
                            trace.write(out, "MATCHED REGEX REGISTERS\n")?;
                            for (index, span) in std::iter::once(Some((start, end)))
                                .chain(caps.iter().copied())
                                .enumerate()
                            {
                                if let Some((start, end)) = span {
                                    let matched =
                                        crate::vfs::bytes_to_stream_string(&bytes[start..end]);
                                    trace.write(
                                        out,
                                        &format!("  regex[{index}] = {start}-{end} '{matched}'\n"),
                                    )?;
                                }
                            }
                            Ok(())
                        })();
                        false
                    });
                    error?;
                }
                let (new_text, count) = rx.replace_count(&pattern_space.text, repl, *global, *nth);
                pattern_space.text = new_text;
                if count > 0 {
                    *subst_made = true;
                    if *print_flag {
                        out.write_record(&pattern_space.text, pattern_space.unterminated, rec_term);
                    }
                    if let Some(wf) = write_file {
                        write_files
                            .get_mut(wf)
                            .unwrap()
                            .write(&pattern_space.text, pattern_space.unterminated, rec_term)?;
                    }
                }
            }
        }

        if trace.enabled {
            if matches!(
                cmd.op,
                SedOp::Substitute { .. }
                    | SedOp::Next
                    | SedOp::NextAppend
                    | SedOp::Exchange
                    | SedOp::Zap
                    | SedOp::Transliterate(..)
                    | SedOp::TransliterateBytes(_)
                    | SedOp::GetAppend
            ) {
                trace.write(
                    out,
                    &format!("PATTERN: {}\n", sed_debug_text(&pattern_space.text, false)),
                )?;
            }
            if matches!(
                cmd.op,
                SedOp::HoldCopy | SedOp::HoldAppend | SedOp::GetCopy | SedOp::Exchange
            ) {
                trace.write(
                    out,
                    &format!("HOLD:    {}\n", sed_debug_text(&hold_space.text, false)),
                )?;
            }
            if matches!(cmd.op, SedOp::Group(_)) && branch_target.is_none() {
                trace.depth = trace.depth.saturating_sub(1);
                trace.write(out, &format!("COMMAND: {}}}\n", "  ".repeat(trace.depth)))?;
            }
        }
        if let Some(target_opt) = branch_target {
            branch_guard += 1;
            if branch_guard > 1000 {
                return Ok(SedFlow::Continue);
            }
            if let Some(lbl) = target_opt {
                if let Some(pos) = cmds
                    .iter()
                    .position(|c| matches!(&c.op, SedOp::Label(l) if *l == lbl))
                {
                    pc = pos;
                    continue;
                }
                return Ok(SedFlow::Branch(Some(lbl)));
            } else {
                return Ok(SedFlow::Branch(None));
            }
        }

        pc += 1;
    }
    Ok(SedFlow::Continue)
}

#[allow(clippy::too_many_arguments)]
fn run_sed_on_inputs<'a>(
    inputs: impl IntoIterator<Item = (&'a str, std::borrow::Cow<'a, str>)>,
    cmds: &mut [SedCmd],
    quiet: bool,
    null_data: bool,
    bytewise: bool,
    line_length: usize,
    write_files: &mut BTreeMap<String, SedFile<'_>>,
    queue: &mut SedQueue,
    out: &mut SedBuffer,
    trace: &mut SedTrace,
) -> Result<Option<i32>, String> {
    queue.read_files.clear();
    let rec_term = if null_data { '\0' } else { '\n' };
    let mut inputs = inputs.into_iter();
    let mut current = ("", std::borrow::Cow::Borrowed(""));
    let mut offset = 0;
    let mut records = std::iter::from_fn(move || loop {
        if offset == current.1.len() {
            current = inputs.next()?;
            offset = 0;
            continue;
        }
        let rest = &current.1[offset..];
        let (line, unterminated) = match rest.split_once(rec_term) {
            Some((line, _)) => (line, false),
            None => (rest, true),
        };
        offset += line.len() + usize::from(!unterminated);
        return Some((current.0, SedBuffer {
            text: line.to_string(),
            unterminated,
        }));
    }).peekable();
    let mut hold_space = SedBuffer::default();
    let mut line_idx = 0usize;
    let mut last_regex: Option<(String, bool, Option<char>)> = None;

    while let Some((mut filename, mut pattern_space)) = records.next() {
        if trace.enabled {
            let name = if filename == "-" {
                "STDIN"
            } else {
                filename
            };
            trace.write(
                out,
                &format!(
                    "INPUT:   '{name}' line {}\nPATTERN: {}\n",
                    line_idx + 1,
                    sed_debug_text(&pattern_space.text, false)
                ),
            )?;
        }
        let mut deleted = false;
        let mut quit = None;
        let mut subst_made = false;
        let mut restart_guard = 0usize;

        loop {
            match exec_sed_cmds(
                cmds,
                &mut records,
                &mut filename,
                &mut line_idx,
                &mut pattern_space,
                &mut hold_space,
                &mut subst_made,
                out,
                queue,
                write_files,
                quiet,
                rec_term,
                line_length,
                &mut last_regex,
                bytewise,
                trace,
            )? {
                SedFlow::EndInput => return Ok(None),
                SedFlow::Delete => {
                    deleted = true;
                    break;
                }
                SedFlow::RestartCycle => {
                    restart_guard += 1;
                    if restart_guard > 1000 {
                        break;
                    }
                    continue;
                }
                SedFlow::Quit(code, silent) => {
                    quit = Some(code.unwrap_or(0) & 255);
                    if silent {
                        return Ok(quit);
                    }
                    break;
                }
                SedFlow::Continue | SedFlow::Branch(_) => break,
            }
        }

        if trace.enabled && quit.is_none() {
            trace.write(out, "END-OF-CYCLE:\n")?;
        }
        if !deleted && !quiet {
            out.write_record(&pattern_space.text, pattern_space.unterminated, rec_term);
        }
        queue.flush(out, rec_term)?;
        if quit.is_some() {
            out.finish_record(rec_term);
            return Ok(quit);
        }
        line_idx += 1;
    }

    Ok(None)
}

#[derive(Clone, Debug)]
enum AwkCond {
    Begin,
    End,
    BeginFile,
    EndFile,
    Constant(bool),
    Expr(String),
    Range(String, String),
}

#[derive(Clone, Debug)]
struct AwkRule {
    cond: AwkCond,
    body: Vec<String>,
    in_range: bool,
}

type AwkFuncMap = BTreeMap<String, (Vec<String>, String)>;

struct AwkOutput<'a> {
    pending: String,
    send: &'a mut dyn FnMut(u32, &str) -> bool,
}

impl AwkOutput<'_> {
    fn flush(&mut self) -> bool {
        let ok = self.pending.is_empty() || (self.send)(1, &self.pending);
        self.pending.clear();
        ok
    }
}

mod awk_time;

enum AwkFieldMode {
    Separator,
    Widths(Vec<awk_float::fields::FieldWidth>),
    Pattern(String),
}

struct AwkState<'a> {
    timezone: String,
    vars: BTreeMap<String, Scalar>,
    arrays: BTreeMap<String, BTreeMap<String, Scalar>>,
    funcs: AwkFuncMap,
    ordchr: bool,
    traditional: bool,
    fields: Vec<Scalar>,
    field_mode: AwkFieldMode,
    line: String,
    record_value: Option<Scalar>,
    nr: i64,
    fnr: i64,
    fs: String,
    rs: String,
    ofs: String,
    ors: String,
    ofmt: String,
    convfmt: String,
    output: AwkOutput<'a>,
    next_requested: bool,
    nextfile_requested: bool,
    break_requested: bool,
    continue_requested: bool,
    return_val: Option<Scalar>,
    exit_requested: bool,
    exit_status: i32,
    runtime_err: Option<String>,
    rng_state: u32,
    cwd: String,
    vfs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    getline_files: BTreeMap<String, awk_input::Reader<'a>>,
    stdin: super::CommandInput<'a>,
    reader: Option<awk_input::Reader<'a>>,
    file_rules: Vec<AwkRule>,
    file_hook: Option<&'static str>,
    argument: usize,
    saw_file: bool,
    operand_assignments: bool,
    error_status: i32,
    redirects: BTreeMap<String, FuseOutputStream<'a, 'a>>,
    create_mode: u32,
}

impl<'a> AwkState<'a> {
    fn new(
        funcs: AwkFuncMap,
        cwd: &str,
        vfs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
        stdin: super::CommandInput<'a>,
        output: AwkOutput<'a>,
        create_mode: u32,
    ) -> Self {
        Self {
            vars: BTreeMap::from([
                ("SUBSEP".into(), Scalar::Text("\x1c".into())),
                ("FPAT".into(), Scalar::Text("[^[:space:]]+".into())),
            ]),
            record_value: None,
            timezone: String::new(),
            arrays: BTreeMap::new(),
            funcs,
            ordchr: false,
            traditional: false,
            fields: Vec::new(),
            field_mode: AwkFieldMode::Separator,
            line: String::new(),
            nr: 0,
            fnr: 0,
            fs: " ".into(),
            rs: "\n".into(),
            ofs: " ".into(),
            ors: "\n".into(),
            ofmt: "%.6g".into(),
            convfmt: "%.6g".into(),
            output,
            next_requested: false,
            nextfile_requested: false,
            break_requested: false,
            continue_requested: false,
            return_val: None,
            exit_requested: false,
            exit_status: 0,
            runtime_err: None,
            rng_state: 1,
            cwd: cwd.to_string(),
            vfs,
            budget,
            getline_files: BTreeMap::new(),
            stdin,
            reader: None,
            file_rules: Vec::new(),
            file_hook: None,
            argument: 1,
            saw_file: false,
            operand_assignments: true,
            error_status: 2,
            redirects: Default::default(),
            create_mode,
        }
    }

    fn print(&mut self, text: &str) {
        if self.runtime_err.is_some() {
            return;
        }
        self.output.pending.push_str(text);
        if self.output.pending.len() >= 16384
            && crate::vfs::stream_byte_len(&self.output.pending) >= 16384
            && !self.output.flush()
        {
            self.runtime_err = Some(String::new());
        }
    }

    fn formatted(&mut self, result: Result<String, (i32, &str)>) -> String {
        result.unwrap_or_else(|(status, message)| {
            if self.runtime_err.is_none() {
                self.runtime_err = Some(format!("awk: {message}\n"));
                self.error_status = status;
            }
            String::new()
        })
    }

    fn arithmetic(&mut self, op: u8, left: f64, right: f64) -> Scalar {
        if self.runtime_err.is_none() {
            if matches!(op, b'/' | b'%') && right == 0.0 {
                self.runtime_err = Some("awk: division by zero\n".into());
            } else {
                return Scalar::Number(awk_float::arithmetic(op, left, right));
            }
        }
        Scalar::Unset
    }

    fn finish(mut self) -> BuiltinOutcome {
        for (_, stream) in self.redirects {
            if let Err(error) = run_fuse_future(stream.finish(Ok(()))) {
                self.runtime_err.get_or_insert_with(|| format!("awk: {error}\n"));
                self.error_status = 1;
            }
        }
        BuiltinOutcome {
            stdout: self.output.pending,
            exit_code: if self.runtime_err.is_some() {
                self.error_status
            } else {
                self.exit_status.rem_euclid(256)
            },
            stderr: self.runtime_err.unwrap_or_default(),
        }
    }

    fn read_getline_from_stream(&mut self, into_var: Option<&str>) -> Scalar {
        let target = into_var.and_then(|name| AwkTarget::resolve(name, self));
        if self.runtime_err.is_some() {
            return Scalar::Unset;
        }
        if let Some(target) = &target {
            target.get(self);
        }
        if let Some(l) = self.read_main() {
            if let Some(target) = target {
                target.set(Scalar::input(l), self);
            } else {
                self.set_line(&l);
            }
            Scalar::Number(1.0)
        } else {
            Scalar::Number(0.0)
        }
    }

    fn write_redirect(&mut self, raw_path: &str, append: bool, data: &str) {
        if self.runtime_err.is_some() {
            return;
        }
        if raw_path == "/dev/stdout" {
            self.print(data);
            return;
        }
        if !self.output.flush() {
            self.runtime_err = Some(String::new());
            return;
        }
        if raw_path == "/dev/stderr" {
            if !(self.output.send)(2, data) {
                self.runtime_err = Some(String::new());
            }
            return;
        }
        if raw_path.is_empty() || raw_path.contains('\0') {
            self.runtime_err = Some(if raw_path.is_empty() {
                "awk: ENOENT: no such file or directory ''\n".into()
            } else {
                format!(
                    "awk: EINVAL: invalid argument '{}'\n",
                    raw_path.replace('\0', "\\000")
                )
            });
            self.error_status = 1;
            return;
        }
        let full = absolute_operand(&self.cwd, raw_path);
        let bytes = crate::vfs::stream_string_to_bytes(data);
        let open = self.redirects.contains_key(&full);
        let result = (|| {
            self.budget.add_output_bytes(bytes.len())?;
            let stream = match self.redirects.entry(full.clone()) {
                std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                std::collections::btree_map::Entry::Vacant(entry) => {
                    let options = OpenFuseOutputOptions {
                        flag: if append { FuseCreateFlag::Append } else { FuseCreateFlag::Write },
                        mode: Some(self.create_mode),
                        resolution: self.budget.fuse_path_options(&full)?,
                        ..Default::default()
                    };
                    entry.insert(run_fuse_future(FuseOutputStream::open(
                        self.vfs, &crate::vfs::stream_string_to_bytes(&full), options,
                    ))?)
                }
            };
            stream.push(&bytes)
        })();
        match result {
            Ok(()) => {}
            Err(e) => {
                let message = if full == "/" && e.starts_with("EISDIR:") {
                    "EISDIR: illegal operation on a directory '/'".into()
                } else {
                    super::coreutils::stream_file_error(
                        e,
                        if open { "appendFile" } else { "writeFile" },
                        &full,
                    )
                };
                self.runtime_err = Some(format!("awk: {message}\n"));
                self.error_status = 1;
            }
        }
    }

    fn field_separator_spans(&self, pattern: &str, text: &str) -> Result<Vec<(usize, usize)>, String> {
        let memory = self.budget.alloc_guard.scope();
        let mut spans = Vec::new();
        ZeroRegex::awk(pattern, self.vars.get("IGNORECASE").is_some_and(Scalar::truth)).scan_bounded(
            text.as_bytes(),
            false,
            |bytes| {
                self.budget.tick_iteration()
                    .and_then(|()| memory.reserve(bytes))
                    .map_err(|error| self.budget.record_exceeded(error))
                    .ok()
            },
            |start, end, _| {
                if let Err(error) = memory.reserve(std::mem::size_of::<(usize, usize)>()) {
                    self.budget.record_exceeded(error);
                    return false;
                }
                spans.push((start, end));
                true
            },
        );
        self.budget.check_exceeded()?;
        Ok(spans)
    }

    fn set_line(&mut self, line: &str) {
        self.line = line.to_string();
        self.record_value = None;
        let fields = if line.is_empty() {
            Vec::new()
        } else if let AwkFieldMode::Pattern(pattern) = &self.field_mode {
            match awk_fpat::split(
                pattern,
                line,
                self.vars.get("IGNORECASE").is_some_and(Scalar::truth),
                self.budget,
            ) {
                Ok(fields) => fields,
                Err(error) => {
                    self.runtime_err = Some(format!("awk: {error}\n"));
                    Vec::new()
                }
            }
        } else if let AwkFieldMode::Widths(widths) = &self.field_mode {
            let bytes = crate::vfs::stream_string_to_bytes(line);
            let mut offset = 0;
            widths.iter()
                .map_while(|width| width.range(&mut offset, bytes.len()))
                .map(|range| crate::vfs::bytes_to_stream_string(&bytes[range]))
                .collect()
        } else if self.fs == " " {
            line.split([' ', '\t', '\n'])
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect()
        } else if self.fs.is_empty() {
            awk_byte_fields(line)
        } else if self.fs.len() == 1 {
            let separator = self.fs.chars().next().unwrap();
            line.split(|c| c == separator || (self.rs.is_empty() && c == '\n'))
                .map(str::to_owned)
                .collect()
        } else {
            let spans = match self.field_separator_spans(&self.fs, line) {
                Ok(spans) => spans,
                Err(error) => {
                    self.runtime_err = Some(error);
                    return;
                }
            };
            if spans.is_empty() {
                vec![line.to_string()]
            } else {
                let mut parts = Vec::new();
                let mut last = 0usize;
                for (s, e) in spans {
                    if s >= last {
                        parts.push(line[last..s].to_string());
                        last = e;
                    }
                }
                parts.push(line[last..].to_string());
                parts
            }
        };
        self.fields = fields.into_iter().map(Scalar::input).collect();
    }

    fn rebuild_line_from_fields(&mut self) {
        let parts = self
            .fields
            .iter()
            .map(|v| v.text(Some(&self.convfmt)))
            .collect::<Result<Vec<_>, _>>();
        self.line = self.formatted(parts.map(|parts| parts.join(&self.ofs)));
        self.record_value = Some(Scalar::Text(self.line.clone()));
    }

    fn get_var(&self, name: &str) -> Scalar {
        match name {
            "NF" => Scalar::Number(self.fields.len() as f64),
            "NR" => self.vars.get(name).cloned().unwrap_or(Scalar::Number(self.nr as f64)),
            "FNR" => self.vars.get(name).cloned().unwrap_or(Scalar::Number(self.fnr as f64)),
            "FS" => Scalar::Text(self.fs.clone()),
            "RS" => Scalar::Text(self.rs.clone()),
            "OFS" => Scalar::Text(self.ofs.clone()),
            "ORS" => Scalar::Text(self.ors.clone()),
            "OFMT" => Scalar::Text(self.ofmt.clone()),
            "CONVFMT" => Scalar::Text(self.convfmt.clone()),
            _ => self.vars.get(name).cloned().unwrap_or_default(),
        }
    }

    fn set_var(&mut self, name: &str, val: Scalar) {
        match name {
            "NR" | "FNR" => {
                let original = val.number();
                let coerced = awk_float::counter(original);
                let value = if original == coerced as f64 { val } else { Scalar::Number(coerced as f64) };
                if name == "NR" { self.nr = coerced; } else { self.fnr = coerced; }
                self.vars.insert(name.to_string(), value);
            }
            "FS" => {
                self.fs = self.formatted(val.text(Some(&self.convfmt)));
                self.field_mode = AwkFieldMode::Separator;
            }
            "FPAT" => {
                let pattern = self.formatted(val.text(Some(&self.convfmt)));
                self.field_mode = AwkFieldMode::Pattern(pattern);
                self.vars.insert(name.to_string(), val);
            }
            "FIELDWIDTHS" => {
                let specification = self.formatted(val.text(Some(&self.convfmt)));
                let bytes = crate::vfs::stream_string_to_bytes(&specification);
                let mut widths = Vec::new();
                let mut offset = 0;
                loop {
                    match awk_float::fields::scan_width(&bytes, &mut offset) {
                        Ok(Some(width)) => {
                            if widths.try_reserve(1).is_err() {
                                self.runtime_err = Some("awk: excessive FIELDWIDTHS value\n".into());
                                return;
                            }
                            widths.push(width);
                        }
                        Ok(None) => break,
                        Err(message) => {
                            self.runtime_err = Some(format!("awk: {message}\n"));
                            return;
                        }
                    }
                }
                self.field_mode = AwkFieldMode::Widths(widths);
                self.vars.insert(name.to_string(), val);
            }
            "RS" => self.rs = self.formatted(val.text(Some(&self.convfmt))),
            "OFS" => self.ofs = self.formatted(val.text(Some(&self.convfmt))),
            "ORS" => self.ors = self.formatted(val.text(Some(&self.convfmt))),
            "OFMT" => self.ofmt = self.formatted(val.text(Some(&self.convfmt))),
            "CONVFMT" => self.convfmt = self.formatted(val.text(Some(&self.convfmt))),
            "NF" => {
                let n = val.number().trunc();
                if !(0.0..=9_007_199_254_740_991.0).contains(&n)
                    || n > usize::MAX as f64
                    || self
                        .fields
                        .try_reserve((n as usize).saturating_sub(self.fields.len()))
                        .is_err()
                {
                    self.runtime_err = Some("awk: invalid or excessive NF\n".into());
                    return;
                }
                let new_nf = n as usize;
                self.fields.resize(new_nf, Scalar::Text(String::new()));
                self.rebuild_line_from_fields();
            }
            _ => {
                self.vars.insert(name.to_string(), val);
            }
        }
    }

    fn field_index(&mut self, expr: &str) -> Option<usize> {
        let n = eval_awk_value(expr, self).number().trunc();
        if self.runtime_err.is_some() {
            return None;
        }
        if !(0.0..=9_007_199_254_740_991.0).contains(&n) {
            self.runtime_err = Some("awk: invalid or excessive field index\n".into());
            return None;
        }
        Some(n as usize)
    }

    fn get_field(&self, idx: usize) -> Scalar {
        if idx == 0 {
            self.record_value
                .clone()
                .unwrap_or_else(|| Scalar::input(self.line.clone()))
        } else {
            self.fields
                .get(idx - 1)
                .cloned()
                .unwrap_or_else(|| Scalar::Text(String::new()))
        }
    }

    fn set_field(&mut self, idx: usize, val: Scalar) {
        if idx == 0 {
            let line = self.formatted(val.text(Some(&self.convfmt)));
            self.set_line(&line);
            self.record_value = Some(val);
        } else {
            if idx > self.fields.len() {
                if self.fields.try_reserve(idx - self.fields.len()).is_err() {
                    self.runtime_err = Some("awk: invalid or excessive field index\n".into());
                    return;
                }
                self.fields.resize(idx, Scalar::Text(String::new()));
            }
            self.fields[idx - 1] = val;
            self.rebuild_line_from_fields();
        }
    }
}

fn is_valid_awk_ident(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

pub(super) fn cmd_awk(
    args: &[String],
    stdin: super::CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut super::CommandWriter,
) -> BuiltinOutcome {
    let mut result = ok_out("");
    let tail = run_awk(
        args,
        stdin,
        cwd,
        env,
        fs,
        budget,
        AwkOutput {
            pending: String::new(),
            send: &mut |fd, s| write(fd, s, &mut result),
        },
    );
    if result.exit_code == 0
        && write(1, &tail.stdout, &mut result)
        && write(2, &tail.stderr, &mut result)
    {
        result.exit_code = tail.exit_code;
    }
    result
}

fn run_awk<'a>(
    args: &[String],
    stdin: super::CommandInput<'a>,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    output: AwkOutput<'a>,
) -> BuiltinOutcome {
    let mut assignments = Vec::new();
    let mut program_parts: Vec<String> = Vec::new();
    let mut saw_explicit_prog = false;
    let mut ordchr = false;
    let mut traditional = false;
    let mut posix = false;
    let mut saw_prog_file = false;
    let mut debug_file: Option<String> = None;
    let mut operand_assignments = true;
    let mut positionals: Vec<String> = Vec::new();
    let mut end_of_opts = false;

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !end_of_opts && a == "--" {
            end_of_opts = true;
            i += 1;
            continue;
        }
        if !end_of_opts && (a == "-" || !a.starts_with('-')) {
            end_of_opts = true;
            positionals.push(a.clone());
            i += 1;
            continue;
        }
        if !end_of_opts && (a == "--help" || a == "-h") {
            return ok_out(
                "Usage: awk [options] 'program' [file ...]\n  -F, --field-separator FS  Set the field separator\n  -v NAME=value            Assign a variable\n  -f, --file FILE           Read the program from a file\n  -e, --source PROGRAM      Add program text\n  -h, --help                Show this help\n",
            );
        }
        if !end_of_opts
            && (a == "--characters-as-bytes"
                || a == "-b"
                || a == "--gen-pot"
                || a == "-g"
                || a == "-I"
                || a == "--trace")
        {
            i += 1;
            continue;
        }
        if !end_of_opts && (a == "--posix" || a == "-P") {
            posix = true;
            i += 1;
            continue;
        }
        if !end_of_opts && (a == "--traditional" || a == "-c") {
            traditional = true;
            i += 1;
            continue;
        }
        if !end_of_opts && (a == "-D" || a == "--debug") {
            return err_out(
                "awk: debugging requires an explicit VFS command file; interactive debugging is unavailable\n",
                2,
            );
        }
        if !end_of_opts
            && let Some(rest) = a.strip_prefix("-D").or_else(|| a.strip_prefix("--debug="))
        {
            if rest.is_empty() {
                return err_out(
                    "awk: debugging requires an explicit VFS command file; interactive debugging is unavailable\n",
                    2,
                );
            }
            debug_file = Some(rest.to_string());
            i += 1;
            continue;
        }
        if !end_of_opts
            && (a == "-d"
                || a == "--dump-variables"
                || a.starts_with("-d")
                || a.starts_with("--dump-variables=")
                || a == "-p"
                || a == "--profile"
                || a.starts_with("-p")
                || a.starts_with("--profile=")
                || a == "-o"
                || a == "--pretty-print"
                || a.starts_with("-o")
                || a.starts_with("--pretty-print="))
        {
            i += 1;
            continue;
        }
        if !end_of_opts && a == "-F" {
            if i + 1 >= args.len() {
                return err_out("awk: -F requires an argument\n", 2);
            }
            i += 1;
            assignments.push(("FS".to_string(), decode_awk_string(&args[i])));
        } else if !end_of_opts
            && let Some(rest) = a
                .strip_prefix("-F")
                .or_else(|| a.strip_prefix("--field-separator="))
        {
            assignments.push(("FS".to_string(), decode_awk_string(rest)));
        } else if !end_of_opts && a == "--field-separator" {
            if i + 1 >= args.len() {
                return err_out("awk: --field-separator requires an argument\n", 2);
            }
            i += 1;
            assignments.push(("FS".to_string(), decode_awk_string(&args[i])));
        } else if !end_of_opts && (a == "-v" || a == "--assign") {
            if i + 1 >= args.len() {
                return err_out(&format!("awk: {a} requires an argument\n"), 2);
            }
            i += 1;
            if let Some((k, v)) = args[i].split_once('=') {
                if !is_valid_awk_ident(k) {
                    return err_out("awk: -v requires a NAME=value assignment\n", 2);
                }
                assignments.push((k.to_string(), decode_awk_string(v)));
            } else {
                return err_out("awk: -v requires a NAME=value assignment\n", 2);
            }
        } else if !end_of_opts
            && let Some(rest) = a.strip_prefix("-v").or_else(|| a.strip_prefix("--assign="))
        {
            if let Some((k, v)) = rest.split_once('=') {
                if !is_valid_awk_ident(k) {
                    return err_out("awk: -v requires a NAME=value assignment\n", 2);
                }
                assignments.push((k.to_string(), decode_awk_string(v)));
            } else {
                return err_out("awk: -v requires a NAME=value assignment\n", 2);
            }
        } else if !end_of_opts && (a == "-e" || a == "--source") {
            if i + 1 >= args.len() {
                return err_out(&format!("awk: {a} requires an argument\n"), 2);
            }
            i += 1;
            saw_explicit_prog = true;
            program_parts.push(args[i].clone());
        } else if !end_of_opts
            && let Some(rest) = a.strip_prefix("-e").or_else(|| a.strip_prefix("--source="))
        {
            saw_explicit_prog = true;
            program_parts.push(rest.to_string());
        } else if !end_of_opts
            && (a == "-f"
                || a == "--file"
                || a == "-i"
                || a == "--include"
                || a == "-E"
                || a == "--exec")
        {
            let is_prog_file = a == "-f" || a == "--file" || a == "-E" || a == "--exec";
            let is_exec = a == "-E" || a == "--exec";
            if i + 1 >= args.len() {
                return err_out(&format!("awk: {a} requires an argument\n"), 2);
            }
            i += 1;
            let p = absolute_operand(cwd, &args[i]);
            match super::collect_operand(fs, budget, &p) {
                Ok(b) => {
                    if is_prog_file {
                        saw_explicit_prog = true;
                        saw_prog_file = true;
                    }
                    program_parts.push(crate::vfs::bytes_to_stream_string(&b));
                }
                Err(_) => {
                    return err_out(
                        &format!("awk: ENOENT: no such file or directory, readFile '{p}'\n"),
                        1,
                    );
                }
            }
            if is_exec {
                operand_assignments = false;
                end_of_opts = true;
            }
        } else if !end_of_opts
            && let Some(rest) = a
                .strip_prefix("-f")
                .or_else(|| a.strip_prefix("--file="))
                .or_else(|| a.strip_prefix("-E"))
                .or_else(|| a.strip_prefix("--exec="))
        {
            let is_exec = a.starts_with("-E") || a.starts_with("--exec=");
            let p = absolute_operand(cwd, rest);
            match super::collect_operand(fs, budget, &p) {
                Ok(b) => {
                    saw_explicit_prog = true;
                    saw_prog_file = true;
                    program_parts.push(crate::vfs::bytes_to_stream_string(&b));
                }
                Err(_) => {
                    return err_out(
                        &format!("awk: ENOENT: no such file or directory, readFile '{p}'\n"),
                        1,
                    );
                }
            }
            if is_exec {
                operand_assignments = false;
                end_of_opts = true;
            }
        } else if !end_of_opts
            && let Some(rest) = a
                .strip_prefix("-i")
                .or_else(|| a.strip_prefix("--include="))
        {
            let p = absolute_operand(cwd, rest);
            match super::collect_operand(fs, budget, &p) {
                Ok(b) => {
                    program_parts.push(crate::vfs::bytes_to_stream_string(&b));
                }
                Err(_) => {
                    return err_out(
                        &format!("awk: ENOENT: no such file or directory, readFile '{p}'\n"),
                        1,
                    );
                }
            }
        } else if !end_of_opts && (a == "-l" || a == "--load") {
            if i + 1 >= args.len() {
                return err_out(&format!("awk: {a} requires an argument\n"), 2);
            }
            i += 1;
            let ext = &args[i];
            let base = ext.rsplit('/').next().unwrap_or(ext.as_str());
            if base != "ordchr" && base != "ordchr.so" {
                return err_out(&format!("awk: unsupported awk extension '{ext}'\n"), 2);
            }
            ordchr = true;
        } else if !end_of_opts
            && let Some(ext) = a.strip_prefix("-l").or_else(|| a.strip_prefix("--load="))
        {
            let base = ext.rsplit('/').next().unwrap_or(ext);
            if base != "ordchr" && base != "ordchr.so" {
                return err_out(&format!("awk: unsupported awk extension '{ext}'\n"), 2);
            }
            ordchr = true;
        } else if !end_of_opts && a.starts_with('-') && a != "-" {
            return err_out(&format!("awk: unsupported awk option '{a}'\n"), 2);
        } else {
            positionals.push(a.clone());
        }
        i += 1;
    }

    let files: Vec<String> = if saw_explicit_prog {
        positionals
    } else if let Some((first, rest)) = positionals.split_first() {
        program_parts.push(first.clone());
        rest.to_vec()
    } else {
        Vec::new()
    };

    if program_parts.is_empty() {
        return err_out("awk: missing awk program\n", 2);
    }
    let prog_str = program_parts.join("\n");

    let (mut rules, funcs) = match awk_source::parse_rules(&prog_str, ordchr, posix) {
        Ok(program) => program,
        Err(e) => return err_out(&format!("awk: {e}\n"), 2),
    };
    if let Some(ref dbg) = debug_file {
        if !saw_prog_file {
            return err_out("awk: debugging requires a program supplied with -f\n", 2);
        }
        let dbg_path = absolute_operand(cwd, dbg);
        let dbg_bytes = match super::collect_operand(fs, budget, &dbg_path) {
            Ok(b) => b,
            Err(_) => {
                return err_out(
                    &format!("awk: ENOENT: no such file or directory, readFile '{dbg_path}'\n"),
                    1,
                );
            }
        };
        let dbg_text = String::from_utf8_lossy(&dbg_bytes);
        let mut should_run = false;
        for line in dbg_text.split('\n') {
            let action = line.trim();
            if action.is_empty() || action.starts_with('#') {
                continue;
            }
            if action == "quit" || action == "q" {
                break;
            }
            if action == "run" || action == "r" {
                if should_run {
                    return err_out("awk: batch debugging supports a single run\n", 2);
                }
                should_run = true;
            } else {
                return err_out(
                    &format!(
                        "awk: unsupported batch debugger command '{action}'; supported commands are run and quit\n"
                    ),
                    2,
                );
            }
        }
        if !should_run {
            return ok_out("");
        }
    }
    let mode = 0o666
        & !env
            .get("\0umask")
            .and_then(|s| u32::from_str_radix(s, 8).ok())
            .unwrap_or(0o022);
    let mut state = AwkState::new(funcs, cwd, fs, budget, stdin, output, mode);
    state.file_rules = rules
        .extract_if(.., |r| matches!(r.cond, AwkCond::BeginFile | AwkCond::EndFile))
        .collect();
    state.ordchr = ordchr;
    state.traditional = traditional;
    for (name, value) in assignments {
        state.set_var(&name, Scalar::input(value));
        if state.runtime_err.is_some() {
            return state.finish();
        }
    }
    state.set_var("FNR", Scalar::Number(0.0));
    state.timezone = env.get("TZ").cloned().unwrap_or_default();
    state.operand_assignments = operand_assignments;
    state.arrays.insert(
        "ENVIRON".to_string(),
        env.iter()
            .filter(|(k, _)| !k.starts_with('\0'))
            .map(|(k, v)| (k.clone(), Scalar::input(v.clone())))
            .collect(),
    );
    state.set_var("ARGC", Scalar::Number((files.len() + 1) as f64));
    let mut argv_map = BTreeMap::new();
    argv_map.insert("0".to_string(), Scalar::Text("awk".into()));
    for (idx, f) in files.iter().enumerate() {
        argv_map.insert((idx + 1).to_string(), Scalar::input(f.clone()));
    }
    state.arrays.insert("ARGV".to_string(), argv_map);

    for r in &rules {
        if matches!(r.cond, AwkCond::Begin) {
            exec_awk_statements(&r.body, &mut state);
            if state.runtime_err.is_some() {
                return state.finish();
            }
            if state.exit_requested {
                break;
            }
        }
    }

    let needs_input = !state.exit_requested
        && (!state.file_rules.is_empty()
            || rules.iter().any(|r| !matches!(r.cond, AwkCond::Begin)));

    if needs_input {
        'input_loop: while let Some(line) = state.read_main() {
            state.set_line(&line);
            state.next_requested = false;

            for r in &mut rules {
                match &r.cond {
                    AwkCond::Begin | AwkCond::End | AwkCond::BeginFile | AwkCond::EndFile
                    | AwkCond::Constant(false) => continue,
                    AwkCond::Constant(true) => {
                        exec_awk_statements(&r.body, &mut state);
                    }
                    AwkCond::Expr(expr) => {
                        if eval_awk_cond(expr, &mut state) {
                            exec_awk_statements(&r.body, &mut state);
                        }
                    }
                    AwkCond::Range(start_e, end_e) => {
                        if r.in_range || eval_awk_cond(start_e, &mut state) {
                            r.in_range = !eval_awk_cond(end_e, &mut state);
                            exec_awk_statements(&r.body, &mut state);
                        }
                    }
                }
                if state.runtime_err.is_some() {
                    return state.finish();
                }
                if state.exit_requested {
                    break 'input_loop;
                }
                if state.nextfile_requested || state.next_requested {
                    break;
                }
            }
            if state.runtime_err.is_some() {
                return state.finish();
            }
        }
        if state.runtime_err.is_some() {
            return state.finish();
        }
    }

    state.next_requested = false;
    state.nextfile_requested = false;
    state.exit_requested = false;
    for r in &rules {
        if matches!(r.cond, AwkCond::End) {
            exec_awk_statements(&r.body, &mut state);
            if state.runtime_err.is_some() {
                return state.finish();
            }
            if state.exit_requested {
                break;
            }
        }
    }

    state.finish()
}

fn eval_awk_cond(expr: &str, state: &mut AwkState) -> bool {
    let e = expr.trim();
    if e.is_empty() {
        return true;
    }
    if is_single_awk_regex_literal(e) {
        let pat = e[1..e.len() - 1].replace("\\/", "/");
        return ZeroRegex::awk(&pat, state.vars.get("IGNORECASE").is_some_and(Scalar::truth))
            .is_match(&state.line);
    }
    eval_awk_value(e, state).truth()
}

fn awk_byte_fields(text: &str) -> Vec<String> {
    crate::vfs::stream_string_to_bytes(text)
        .chunks(1)
        .map(crate::vfs::bytes_to_stream_string)
        .collect()
}

fn awk_prev_allows_regex(prefix: &str) -> bool {
    matches!(
        prefix.trim_end().chars().last(),
        None | Some('(' | ',' | '~' | '!' | '=' | ';' | '{' | '|' | '&' | '?' | ':')
    )
}

fn awk_chars_allow_regex(chars: &[char], idx: usize) -> bool {
    let prev = chars[..idx]
        .iter()
        .rev()
        .find(|c| !c.is_whitespace())
        .copied();
    matches!(
        prev,
        None | Some('(' | ',' | '~' | '!' | '=' | ';' | '{' | '|' | '&' | '?' | ':')
    )
}

fn split_awk_statements(block: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = block.chars().collect();
    let mut idx = 0usize;
    let mut quote = false;
    let mut in_rx = false;
    let mut paren = 0i32;
    let mut brace = 0i32;

    while idx < chars.len() {
        let c = chars[idx];
        if c == '\\' && idx + 1 < chars.len() {
            cur.push(c);
            cur.push(chars[idx + 1]);
            idx += 2;
            continue;
        }
        if c == '"' && !in_rx {
            quote = !quote;
            cur.push(c);
            idx += 1;
            continue;
        }
        if !quote && c == '/' {
            if in_rx {
                in_rx = false;
                cur.push(c);
                idx += 1;
                continue;
            } else if awk_prev_allows_regex(&cur) {
                in_rx = true;
                cur.push(c);
                idx += 1;
                continue;
            }
        }
        if c == '\n' {
            in_rx = false;
        }
        if !quote && !in_rx {
            match c {
                '(' => paren += 1,
                ')' => paren -= 1,
                '{' => brace += 1,
                '}' => {
                    brace -= 1;
                    cur.push(c);
                    if brace == 0 && paren == 0 {
                        let rest: String = chars[idx + 1..].iter().collect();
                        let cur_ts = cur.trim_start();
                        if rest.trim_start().starts_with("else") && cur_ts.starts_with("if") {
                            idx += 1;
                            continue;
                        }
                        if rest.trim_start().starts_with("while")
                            && (cur_ts.starts_with("do ")
                                || cur_ts.starts_with("do\t")
                                || cur_ts.starts_with("do\n")
                                || cur_ts.starts_with("do{"))
                        {
                            idx += 1;
                            continue;
                        }
                        let t = cur.trim().to_string();
                        if !t.is_empty() {
                            out.push(t);
                        }
                        cur.clear();
                    }
                    idx += 1;
                    continue;
                }
                ';' | '\n' if paren == 0 && brace == 0 => {
                    if c == '\n' && cur.trim_end().ends_with([',', '|', '&', '?', ':']) {
                        cur.push(' ');
                        idx += 1;
                        continue;
                    }
                    let rest: String = chars[idx + 1..].iter().collect();
                    let rest_after_sep = rest.trim_start_matches([' ', '\t', '\n', '\r', ';']);
                    if (rest_after_sep == "else"
                        || rest_after_sep.starts_with("else ")
                        || rest_after_sep.starts_with("else\t")
                        || rest_after_sep.starts_with("else\n")
                        || rest_after_sep.starts_with("else{"))
                        && cur.trim_start().starts_with("if")
                    {
                        let cur_trimmed = cur.trim_end();
                        if !cur_trimmed.ends_with(';') && !cur_trimmed.ends_with('}') {
                            cur.push(';');
                        } else {
                            cur.push(' ');
                        }
                        idx += 1;
                        continue;
                    }
                    let t = cur.trim().to_string();
                    if !t.is_empty() {
                        out.push(t);
                    }
                    cur.clear();
                    idx += 1;
                    continue;
                }
                _ => {}
            }
        }
        cur.push(c);
        idx += 1;
    }
    let t = cur.trim().to_string();
    if !t.is_empty() {
        out.push(t);
    }
    out
}

fn eval_awk_array_key(key_expr: &str, state: &mut AwkState) -> String {
    let inner = awk_ungroup(key_expr);
    if !inner.contains(',') {
        return eval_awk_text(inner, state);
    }
    let parts = split_awk_top_args(inner);
    if parts.len() <= 1 {
        eval_awk_text(inner, state)
    } else {
        let subsep = state.formatted(state.get_var("SUBSEP").text(Some(&state.convfmt)));
        let vals: Vec<String> = parts.iter().map(|p| eval_awk_text(p, state)).collect();
        vals.join(&subsep)
    }
}

fn is_awk_outer_braces(s: &str) -> bool {
    if !s.starts_with('{') || !s.ends_with('}') {
        return false;
    }
    let chars: Vec<char> = s.chars().collect();
    let mut depth = 0i32;
    let mut quote = false;
    let mut idx = 0usize;
    while idx < chars.len() {
        let c = chars[idx];
        if c == '\\' && idx + 1 < chars.len() {
            idx += 2;
            continue;
        }
        if c == '"' {
            quote = !quote;
        } else if !quote {
            if c == '{' {
                depth += 1;
            } else if c == '}' {
                depth -= 1;
                if depth == 0 && idx + 1 < chars.len() {
                    return false;
                }
            }
        }
        idx += 1;
    }
    depth == 0
}

fn split_awk_top_else(s: &str) -> Option<(&str, &str)> {
    let bytes = s.as_bytes();
    let mut paren = 0i32;
    let mut brace = 0i32;
    let mut quote = false;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if b == b'"' {
            quote = !quote;
            i += 1;
            continue;
        }
        if !quote {
            match b {
                b'(' => paren += 1,
                b')' => paren -= 1,
                b'{' => brace += 1,
                b'}' => brace -= 1,
                b'e' if paren == 0
                    && brace == 0
                    && i + 4 <= bytes.len()
                    && &bytes[i..i + 4] == b"else" =>
                {
                    let prev_ok = i == 0
                        || matches!(bytes[i - 1], b' ' | b'\t' | b'\n' | b'\r' | b';' | b'}');
                    let next_ok = i + 4 == bytes.len()
                        || matches!(bytes[i + 4], b' ' | b'\t' | b'\n' | b'\r' | b'{');
                    if prev_ok && next_ok {
                        return Some((&s[..i], &s[i + 4..]));
                    }
                }
                _ => {}
            }
        }
        i += 1;
    }
    None
}

fn is_awk_outer_parens(s: &str) -> bool {
    s.starts_with('(')
        && s.ends_with(')')
        && split_awk_binary_once(s, ")").is_some_and(|(_, rest)| rest.is_empty())
}

fn awk_ungroup(mut expr: &str) -> &str {
    expr = expr.trim();
    while is_awk_outer_parens(expr) {
        expr = expr[1..expr.len() - 1].trim();
    }
    expr
}

fn exec_awk_block(block: &str, state: &mut AwkState) {
    exec_awk_statements(&split_awk_statements(block), state);
}

fn exec_awk_statements(stmts: &[String], state: &mut AwkState) {
    let mut idx = 0usize;
    while idx < stmts.len() {
        if state.next_requested
            || state.nextfile_requested
            || state.break_requested
            || state.continue_requested
            || state.return_val.is_some()
            || state.exit_requested
            || state.runtime_err.is_some()
        {
            return;
        }
        let stmt = stmts[idx].trim();
        if stmt.is_empty() {
            idx += 1;
            continue;
        }
        if stmt == "next" {
            if let Some(hook) = state.file_hook {
                state.runtime_err = Some(format!("awk: next is invalid in {hook}\n"));
                return;
            }
            state.next_requested = true;
            return;
        }
        if stmt == "nextfile" {
            if state.file_hook == Some("ENDFILE") {
                state.runtime_err = Some("awk: nextfile is invalid in ENDFILE\n".into());
                return;
            }
            state.nextfile_requested = true;
            state.next_requested = true;
            return;
        }
        if stmt == "break" {
            state.break_requested = true;
            return;
        }
        if stmt == "continue" {
            state.continue_requested = true;
            return;
        }
        if let Some(del_rest) = stmt.strip_prefix("delete ") {
            let target = del_rest.trim();
            if let Some(open) = target.find('[')
                && target.ends_with(']')
            {
                let arr_name = target[..open].trim();
                let key = eval_awk_array_key(&target[open + 1..target.len() - 1], state);
                if let Some(map) = state.arrays.get_mut(arr_name) {
                    map.remove(&key);
                }
            } else {
                state.arrays.entry(target.to_owned()).or_default().clear();
            }
            idx += 1;
            continue;
        }
        if stmt == "return" || stmt.starts_with("return ") || stmt.starts_with("return(") {
            let rest = stmt.strip_prefix("return").unwrap_or("").trim();
            let val = eval_awk_value(rest, state);
            state.return_val = Some(val);
            return;
        }
        if stmt == "exit" || stmt.starts_with("exit ") || stmt.starts_with("exit(") {
            let code_str = stmt.strip_prefix("exit").unwrap_or("").trim();
            if !code_str.is_empty() {
                state.exit_status = eval_awk_value(code_str, state).number() as i32;
            }
            state.exit_requested = true;
            return;
        }
        if stmt.starts_with("if") && (stmt[2..].starts_with(' ') || stmt[2..].starts_with('(')) {
            exec_awk_if(stmt, state);
            idx += 1;
            continue;
        }
        if stmt.starts_with("for") && (stmt[3..].starts_with(' ') || stmt[3..].starts_with('(')) {
            exec_awk_for(stmt, state);
            idx += 1;
            continue;
        }
        if stmt.starts_with("while") && (stmt[5..].starts_with(' ') || stmt[5..].starts_with('(')) {
            exec_awk_while(stmt, state);
            idx += 1;
            continue;
        }
        if stmt.starts_with("do")
            && (stmt[2..].starts_with(' ')
                || stmt[2..].starts_with('\t')
                || stmt[2..].starts_with('\n')
                || stmt[2..].starts_with('{'))
        {
            exec_awk_do_while(stmt, state);
            idx += 1;
            continue;
        }
        if let Some(rest) = stmt
            .strip_prefix("print")
            .filter(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'))
        {
            let rest = rest.trim();
            let (expr_part, redir) = split_awk_redirection(rest);
            let expr_trim = expr_part.trim();
            let mut line_out = String::new();
            if expr_trim.is_empty() {
                line_out.push_str(&state.line);
                line_out.push_str(&state.ors);
            } else {
                let args = split_awk_top_args(awk_ungroup(expr_trim));
                let mut vals = Vec::with_capacity(args.len());
                for a in &args {
                    let value = eval_awk_value(a, state);
                    vals.push(state.formatted(value.text(Some(&state.ofmt))));
                }
                line_out.push_str(&vals.join(&state.ofs));
                line_out.push_str(&state.ors);
            }
            if let Some((append, target_expr)) = redir {
                let target_path = eval_awk_text(target_expr, state);
                state.write_redirect(&target_path, append, &line_out);
            } else {
                state.print(&line_out);
            }
            idx += 1;
            continue;
        }
        if stmt.starts_with("printf ") || stmt.starts_with("printf(") {
            let rest = stmt.strip_prefix("printf").unwrap_or("").trim();
            let (expr_part, redir) = split_awk_redirection(rest);
            let args = split_awk_top_args(awk_ungroup(expr_part));
            if !args.is_empty() {
                let fmt_str = eval_awk_text(&args[0], state);
                let vals: Vec<_> = args[1..].iter().map(|a| eval_awk_value(a, state)).collect();
                let formatted =
                    state.formatted(format_awk_printf(&fmt_str, &vals, Some(&state.convfmt)));
                if let Some((append, target_expr)) = redir {
                    let target_path = eval_awk_text(target_expr, state);
                    state.write_redirect(&target_path, append, &formatted);
                } else {
                    state.print(&formatted);
                }
            }
            idx += 1;
            continue;
        }

        let _ = eval_awk_value(stmt, state);
        idx += 1;
    }
}

fn extract_paren_and_body(stmt: &str, keyword: &str) -> Option<(String, String, Option<String>)> {
    let rest = stmt.strip_prefix(keyword)?.trim_start();
    if !rest.starts_with('(') {
        return None;
    }
    let chars: Vec<char> = rest.chars().collect();
    let mut depth = 0i32;
    let mut q = false;
    let mut close_idx = None;
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            i += 2;
            continue;
        }
        if chars[i] == '"' {
            q = !q;
        } else if !q {
            if chars[i] == '(' {
                depth += 1;
            } else if chars[i] == ')' {
                depth -= 1;
                if depth == 0 {
                    close_idx = Some(i);
                    break;
                }
            }
        }
        i += 1;
    }
    let c_idx = close_idx?;
    let cond: String = chars[1..c_idx].iter().collect();
    let after: String = chars[c_idx + 1..].iter().collect();
    let after_trim = after.trim();

    if after_trim.starts_with('{') {
        let b_chars: Vec<char> = after_trim.chars().collect();
        let mut b_depth = 0i32;
        let mut bq = false;
        let mut b_close = None;
        let mut bi = 0usize;
        while bi < b_chars.len() {
            if b_chars[bi] == '\\' && bi + 1 < b_chars.len() {
                bi += 2;
                continue;
            }
            if b_chars[bi] == '"' {
                bq = !bq;
            } else if !bq {
                if b_chars[bi] == '{' {
                    b_depth += 1;
                } else if b_chars[bi] == '}' {
                    b_depth -= 1;
                    if b_depth == 0 {
                        b_close = Some(bi);
                        break;
                    }
                }
            }
            bi += 1;
        }
        if let Some(bc) = b_close {
            let body: String = b_chars[1..bc].iter().collect();
            let rem: String = b_chars[bc + 1..].iter().collect();
            let rem_trim = rem.trim().trim_start_matches(';').trim();
            let else_part = if let Some(el) = rem_trim.strip_prefix("else") {
                let el_t = el.trim();
                let el_body = if is_awk_outer_braces(el_t) {
                    el_t[1..el_t.len() - 1].to_string()
                } else {
                    el_t.to_string()
                };
                Some(el_body)
            } else {
                None
            };
            return Some((cond, body, else_part));
        }
    }
    if let Some((then_p, else_p)) = split_awk_top_else(after_trim) {
        let el_t = else_p.trim();
        let el_body = if is_awk_outer_braces(el_t) {
            el_t[1..el_t.len() - 1].to_string()
        } else {
            el_t.to_string()
        };
        return Some((
            cond,
            then_p.trim().trim_end_matches(';').trim().to_string(),
            Some(el_body),
        ));
    }
    Some((cond, after_trim.to_string(), None))
}

fn exec_awk_if(stmt: &str, state: &mut AwkState) {
    if let Some((cond, then_body, else_body)) = extract_paren_and_body(stmt, "if") {
        if eval_awk_cond(&cond, state) {
            exec_awk_block(&then_body, state);
        } else if let Some(eb) = else_body {
            exec_awk_block(&eb, state);
        }
    }
}

fn exec_awk_while(stmt: &str, state: &mut AwkState) {
    if let Some((cond, body, _)) = extract_paren_and_body(stmt, "while") {
        let mut guard = 0usize;
        while eval_awk_cond(&cond, state) && guard < 50_000 {
            exec_awk_block(&body, state);
            if state.break_requested {
                state.break_requested = false;
                break;
            }
            if state.continue_requested {
                state.continue_requested = false;
            }
            if state.next_requested
                || state.nextfile_requested
                || state.return_val.is_some()
                || state.exit_requested
                || state.runtime_err.is_some()
            {
                break;
            }
            guard += 1;
        }
    }
}

fn exec_awk_do_while(stmt: &str, state: &mut AwkState) {
    let rest = stmt.strip_prefix("do").unwrap_or("").trim();
    let (body, after_body) = if rest.starts_with('{') {
        let b_chars: Vec<char> = rest.chars().collect();
        let mut b_depth = 0i32;
        let mut bq = false;
        let mut b_close = None;
        let mut bi = 0usize;
        while bi < b_chars.len() {
            if b_chars[bi] == '\\' && bi + 1 < b_chars.len() {
                bi += 2;
                continue;
            }
            if b_chars[bi] == '"' {
                bq = !bq;
            } else if !bq {
                if b_chars[bi] == '{' {
                    b_depth += 1;
                } else if b_chars[bi] == '}' {
                    b_depth -= 1;
                    if b_depth == 0 {
                        b_close = Some(bi);
                        break;
                    }
                }
            }
            bi += 1;
        }
        let Some(bc) = b_close else { return };
        let b: String = b_chars[1..bc].iter().collect();
        let rem: String = b_chars[bc + 1..].iter().collect();
        (b, rem)
    } else {
        return;
    };
    let rem_trim = after_body.trim();
    let Some(while_rest) = rem_trim.strip_prefix("while") else {
        return;
    };
    let cond_raw = while_rest.trim().trim_end_matches(';').trim();
    let cond =
        if cond_raw.starts_with('(') && cond_raw.ends_with(')') && is_awk_outer_parens(cond_raw) {
            &cond_raw[1..cond_raw.len() - 1]
        } else {
            cond_raw
        };
    let mut guard = 0usize;
    loop {
        exec_awk_block(&body, state);
        if state.break_requested {
            state.break_requested = false;
            break;
        }
        if state.continue_requested {
            state.continue_requested = false;
        }
        if state.next_requested
            || state.nextfile_requested
            || state.return_val.is_some()
            || state.exit_requested
            || state.runtime_err.is_some()
        {
            break;
        }
        guard += 1;
        if guard >= 50_000 || !eval_awk_cond(cond, state) {
            break;
        }
    }
}

fn exec_awk_for(stmt: &str, state: &mut AwkState) {
    if let Some((header, body, _)) = extract_paren_and_body(stmt, "for") {
        if let Some((var, arr)) = header.split_once(" in ") {
            let var_name = var.trim().to_string();
            let arr_name = arr.trim().to_string();
            let mut keys: Vec<String> = state
                .arrays
                .get(&arr_name)
                .map(|m| m.keys().cloned().collect())
                .unwrap_or_default();
            if matches!(
                state.arrays.get("PROCINFO").and_then(|m| m.get("sorted_in")),
                Some(Scalar::Text(order)) if order == "@ind_str_desc"
            ) {
                // The map already supplies ascending string order.
                keys.reverse();
            }
            for k in keys {
                state.set_var(&var_name, Scalar::Text(k));
                exec_awk_block(&body, state);
                if state.break_requested {
                    state.break_requested = false;
                    break;
                }
                if state.continue_requested {
                    state.continue_requested = false;
                }
                if state.next_requested
                    || state.nextfile_requested
                    || state.return_val.is_some()
                    || state.exit_requested
                    || state.runtime_err.is_some()
                {
                    break;
                }
            }
        } else {
            let parts: Vec<&str> = header.split(';').collect();
            if parts.len() == 3 {
                let _ = eval_awk_value(parts[0], state);
                let mut guard = 0usize;
                while eval_awk_cond(parts[1], state) && guard < 50_000 {
                    exec_awk_block(&body, state);
                    if state.break_requested {
                        state.break_requested = false;
                        break;
                    }
                    if state.continue_requested {
                        state.continue_requested = false;
                    }
                    if state.next_requested
                        || state.nextfile_requested
                        || state.return_val.is_some()
                        || state.exit_requested
                        || state.runtime_err.is_some()
                    {
                        break;
                    }
                    let _ = eval_awk_value(parts[2], state);
                    guard += 1;
                }
            }
        }
    }
}

fn split_awk_top_args(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote = false;
    let mut in_rx = false;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            cur.push(c);
            if let Some(nc) = chars.next() {
                cur.push(nc);
            }
            continue;
        }
        if c == '"' && !in_rx {
            quote = !quote;
            cur.push(c);
            continue;
        }
        if !quote && c == '/' {
            if in_rx {
                in_rx = false;
                cur.push(c);
                continue;
            } else if awk_prev_allows_regex(&cur) {
                in_rx = true;
                cur.push(c);
                continue;
            }
        }
        if !quote && !in_rx {
            match c {
                '(' => paren += 1,
                ')' => paren -= 1,
                '[' => bracket += 1,
                ']' => bracket -= 1,
                ',' if paren == 0 && bracket == 0 => {
                    out.push(cur.trim().to_string());
                    cur.clear();
                    continue;
                }
                _ => {}
            }
        }
        cur.push(c);
    }
    let t = cur.trim().to_string();
    if !t.is_empty() {
        out.push(t);
    }
    out
}

fn decode_awk_string(source: &str) -> String {
    crate::vfs::bytes_to_stream_string(&awk_float::decode_string(&crate::vfs::stream_string_to_bytes(source)))
}

fn is_single_awk_string_literal(s: &str) -> bool {
    if !s.starts_with('"') || !s.ends_with('"') || s.len() < 2 {
        return false;
    }
    let inner = &s[1..s.len() - 1];
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            let _ = chars.next();
        } else if c == '"' {
            return false;
        }
    }
    true
}

fn is_single_awk_regex_literal(s: &str) -> bool {
    if !s.starts_with('/') || !s.ends_with('/') || s.len() < 2 {
        return false;
    }
    let inner = &s[1..s.len() - 1];
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            let _ = chars.next();
        } else if c == '/' {
            return false;
        }
    }
    true
}

fn eval_awk_text(expr: &str, state: &mut AwkState) -> String {
    let value = eval_awk_value(expr, state);
    state.formatted(value.text(Some(&state.convfmt)))
}

fn eval_awk_value(expr: &str, state: &mut AwkState) -> Scalar {
    if state.runtime_err.is_some() {
        return Scalar::Unset;
    }
    let s = expr.trim();
    if s.is_empty() {
        return Scalar::Unset;
    }
    if s.starts_with(|c: char| c.is_ascii_digit() || c == '.')
        && let Ok(n) = s.parse::<f64>()
    {
        return Scalar::Number(n);
    }
    if is_valid_awk_ident(s) && s != "getline" {
        return AwkTarget::Variable(s).get(state);
    }
    if let Some(field) = s.strip_prefix('$')
        && !field.is_empty()
        && (field.bytes().all(|b| b.is_ascii_digit()) || is_valid_awk_ident(field))
    {
        return state
            .field_index(field)
            .map_or(Scalar::Unset, |idx| state.get_field(idx));
    }
    if is_single_awk_string_literal(s) {
        return Scalar::Text(decode_awk_string(&s[1..s.len() - 1]));
    }
    if is_single_awk_regex_literal(s) {
        let pat = s[1..s.len() - 1].replace("\\/", "/");
        let matched = ZeroRegex::awk(&pat, state.vars.get("IGNORECASE").is_some_and(Scalar::truth))
            .is_match(&state.line);
        return Scalar::Number(f64::from(matched));
    }

    if is_awk_outer_parens(s) {
        let inner = awk_ungroup(&s[1..s.len() - 1]);
        if split_awk_binary_once(inner, ",").is_some() {
            state.runtime_err =
                Some("awk: tuple is only valid as an array membership key\n".into());
            return Scalar::Unset;
        }
        return eval_awk_value(inner, state);
    }

    for op in ["+=", "-=", "*=", "/=", "%=", "^=", "="] {
        if let Some((lhs, rhs)) = split_awk_binary_once(s, op) {
            if op == "="
                && (lhs.ends_with('!')
                    || lhs.ends_with('<')
                    || lhs.ends_with('>')
                    || lhs.ends_with('='))
            {
                continue;
            }
            let Some(target) = AwkTarget::resolve(lhs, state) else {
                return Scalar::Unset;
            };
            let rval = eval_awk_value(rhs, state);
            let final_val = if op == "=" {
                rval
            } else {
                let previous = target.get(state).number();
                state.arithmetic(op.as_bytes()[0], previous, rval.number())
            };
            if state.runtime_err.is_none() {
                target.set(final_val.clone(), state);
            }
            return final_val;
        }
    }

    if let Some((cond_part, branches)) = split_awk_binary_once(s, "?") {
        if let Some((t_branch, f_branch)) = split_awk_binary_once(branches, ":") {
            return if eval_awk_cond(cond_part, state) {
                eval_awk_value(t_branch, state)
            } else {
                eval_awk_value(f_branch, state)
            };
        }
    }

    if let Some((a, b)) = split_awk_binary_once(s, "||") {
        return Scalar::Number(f64::from(
            eval_awk_cond(a, state) || eval_awk_cond(b, state),
        ));
    }
    if let Some((a, b)) = split_awk_binary_once(s, "&&") {
        return Scalar::Number(f64::from(
            eval_awk_cond(a, state) && eval_awk_cond(b, state),
        ));
    }

    if let Some(gl_rest) = s.strip_prefix("getline")
        && (gl_rest.is_empty() || gl_rest.starts_with(' ') || gl_rest.starts_with('<'))
    {
        if let Some((var_part, file_expr)) = gl_rest.split_once('<') {
            let path = eval_awk_text(file_expr.trim(), state);
            let var_name = var_part.trim();
            return state.read_getline_from_file(
                &path,
                if var_name.is_empty() {
                    None
                } else {
                    Some(var_name)
                },
            );
        }
        let var_name = gl_rest.trim();
        return state.read_getline_from_stream(if var_name.is_empty() {
            None
        } else {
            Some(var_name)
        });
    }

    for cmp_op in ["==", "!=", "<=", ">=", "!~", "~", "<", ">"] {
        if let Some((lhs, rhs)) = split_awk_binary_once(s, cmp_op) {
            let lv = eval_awk_value(lhs, state);
            if cmp_op == "~" || cmp_op == "!~" {
                let raw_pat = rhs.trim();
                let pat_owned =
                    if raw_pat.starts_with('/') && raw_pat.ends_with('/') && raw_pat.len() >= 2 {
                        raw_pat[1..raw_pat.len() - 1].replace("\\/", "/")
                    } else {
                        eval_awk_text(raw_pat, state)
                    };
                let subject = state.formatted(lv.text(Some(&state.convfmt)));
                let matched = ZeroRegex::awk(
                    &pat_owned,
                    state.vars.get("IGNORECASE").is_some_and(Scalar::truth),
                )
                .is_match(&subject);
                let ok = if cmp_op == "~" { matched } else { !matched };
                return Scalar::Number(f64::from(ok));
            }
            let rv = eval_awk_value(rhs, state);
            let ignore_case = state.vars.get("IGNORECASE").is_some_and(Scalar::truth);
            let cmp = match lv.compare(&rv, &state.convfmt, ignore_case) {
                Ok(cmp) => cmp,
                Err(e) => {
                    state.formatted(Err(e));
                    return Scalar::Unset;
                }
            };
            let ok = match cmp_op {
                "==" => cmp == Some(std::cmp::Ordering::Equal),
                "!=" => cmp != Some(std::cmp::Ordering::Equal),
                "<=" => matches!(cmp, Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal)),
                ">=" => matches!(cmp, Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal)),
                "<" => cmp == Some(std::cmp::Ordering::Less),
                ">" => cmp == Some(std::cmp::Ordering::Greater),
                _ => false,
            };
            return Scalar::Number(f64::from(ok));
        }
    }

    if let Some((lhs, rhs)) = split_awk_binary_once(s, " in ") {
        let key = eval_awk_array_key(lhs, state);
        let arr_name = rhs.trim();
        let present = state
            .arrays
            .get(arr_name)
            .is_some_and(|m| m.contains_key(&key));
        return Scalar::Number(f64::from(present));
    }

    if let Some(parts) = split_awk_concat(s) {
        let mut joined = String::new();
        for p in parts {
            joined.push_str(&eval_awk_text(&p, state));
        }
        return Scalar::Text(joined);
    }

    if let Some((lhs, op, rhs)) = split_awk_arithmetic(s) {
        let left = eval_awk_value(lhs, state).number();
        let right = eval_awk_value(rhs, state).number();
        return state.arithmetic(op, left, right);
    }

    for (op, delta) in [("++", 1.0), ("--", -1.0)] {
        let (var, postfix) = if let Some(v) = s.strip_suffix(op) {
            (v, true)
        } else if let Some(v) = s.strip_prefix(op) {
            (v, false)
        } else {
            continue;
        };
        let Some(target) = AwkTarget::resolve(var, state) else {
            return Scalar::Unset;
        };
        let previous = target.get(state).number();
        let next = previous + delta;
        target.set(Scalar::Number(next), state);
        return Scalar::Number(if postfix { previous } else { next });
    }

    if let Some(inner) = s.strip_prefix('!') {
        return Scalar::Number(f64::from(!eval_awk_value(inner, state).truth()));
    }
    if let Some(inner) = s.strip_prefix(['+', '-']) {
        let n = eval_awk_value(inner, state).number();
        return Scalar::Number(if s.starts_with('-') { -n } else { n });
    }

    if let Some(func_res) = try_eval_awk_func(s, state) {
        return func_res;
    }

    if let Some(field_expr) = s.strip_prefix('$') {
        return state
            .field_index(field_expr)
            .map_or(Scalar::Unset, |idx| state.get_field(idx));
    }

    if s.ends_with(']')
        && s.contains('[')
        && let Some(target) = AwkTarget::resolve(s, state)
    {
        return target.get(state);
    }

    state.get_var(s)
}

enum AwkTarget<'a> {
    Variable(&'a str),
    Field(usize),
    Element(&'a str, String),
}

impl<'a> AwkTarget<'a> {
    fn resolve(expr: &'a str, state: &mut AwkState) -> Option<Self> {
        let expr = awk_ungroup(expr);
        if let Some(index) = expr.strip_prefix('$') {
            return state.field_index(index).map(Self::Field);
        }
        if let Some((name, subscript)) = expr.strip_suffix(']').and_then(|s| s.split_once('[')) {
            let key = eval_awk_array_key(subscript, state);
            return state
                .runtime_err
                .is_none()
                .then_some(Self::Element(name.trim(), key));
        }
        Some(Self::Variable(expr))
    }

    fn get(&self, state: &mut AwkState) -> Scalar {
        match self {
            Self::Variable(name) => {
                let value = state.get_var(name);
                if matches!(value, Scalar::Untyped) {
                    state.set_var(name, Scalar::Unset);
                    Scalar::Unset
                } else {
                    value
                }
            }
            Self::Field(index) => state.get_field(*index),
            Self::Element(name, key) => {
                if let Some(value) = state.arrays.get(*name).and_then(|map| map.get(key)) {
                    return value.clone();
                }
                state
                    .arrays
                    .entry((*name).to_owned())
                    .or_default()
                    .insert(key.clone(), Scalar::Untyped);
                Scalar::Untyped
            }
        }
    }

    fn set(self, value: Scalar, state: &mut AwkState) {
        match self {
            Self::Variable(name) => state.set_var(name, value),
            Self::Field(index) => state.set_field(index, value),
            Self::Element(name, key) => {
                state
                    .arrays
                    .entry(name.to_owned())
                    .or_default()
                    .insert(key, value);
            }
        }
    }
}

fn try_eval_awk_func(s: &str, state: &mut AwkState) -> Option<Scalar> {
    let open = s.find('(')?;
    if !s.ends_with(')') {
        return None;
    }
    let fn_name = s[..open].trim();
    if !fn_name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return None;
    }
    if !state.funcs.contains_key(fn_name) && awk_source::builtin(fn_name, state.ordchr).is_none() {
        state.runtime_err = Some(format!("awk: unsupported function '{fn_name}'\n"));
        return Some(Scalar::Unset);
    }
    let args_str = &s[open + 1..s.len() - 1];
    let args = split_awk_top_args(args_str);

    match fn_name {
        "typeof" => {
            let arg = args.first()?.trim();
            if state.arrays.contains_key(arg) {
                return Some(Scalar::Text("array".into()));
            }
            // A bare variable is inspected without resolving it as a scalar.
            let value = if is_valid_awk_ident(arg) {
                state.get_var(arg)
            } else {
                eval_awk_value(arg, state)
            };
            let kind = match value {
                Scalar::Untyped => "untyped",
                Scalar::Unset => "unassigned",
                Scalar::Number(_) => "number",
                Scalar::Text(_) => "string",
                Scalar::NumericText(_, _) => "strnum",
            };
            Some(Scalar::Text(kind.into()))
        }
        "strftime" | "mktime" => {
            let values: Vec<_> = args.iter().map(|arg| eval_awk_value(arg, state)).collect();
            let result = awk_time::evaluate(fn_name, &values, state);
            Some(result.unwrap_or_else(|| {
                if state.runtime_err.is_none() {
                    state.error_status = 1;
                    state.runtime_err = Some("awk: internal error\n".into());
                }
                Scalar::Unset
            }))
        }
        "systime" => Some(Scalar::Number((crate::vfs::now_ms() / 1000.0).floor())),
        "isarray" => {
            let arg = args.first()?.trim();
            if state.arrays.contains_key(arg) {
                return Some(Scalar::Number(1.0));
            }
            if !is_valid_awk_ident(arg) {
                eval_awk_value(arg, state);
            }
            Some(Scalar::Number(0.0))
        }
        "length" => {
            if let Some(first) = args.first() {
                let trimmed = first.trim();
                if let Some(arr) = state.arrays.get(trimmed) {
                    return Some(Scalar::Number(arr.len() as f64));
                }
            }
            let target = if args.is_empty() {
                state.line.clone()
            } else {
                eval_awk_text(&args[0], state)
            };
            Some(Scalar::Number(crate::vfs::stream_byte_len(&target) as f64))
        }
        "tolower" => {
            let t = args
                .first()
                .map(|a| eval_awk_text(a, state))
                .unwrap_or_default();
            Some(Scalar::Text(t.to_ascii_lowercase()))
        }
        "toupper" => {
            let t = args
                .first()
                .map(|a| eval_awk_text(a, state))
                .unwrap_or_default();
            Some(Scalar::Text(t.to_ascii_uppercase()))
        }
        "substr" => {
            if args.len() < 2 {
                return Some(Scalar::Text(String::new()));
            }
            let text = eval_awk_text(&args[0], state);
            let start = (eval_awk_value(&args[1], state).number() as usize).saturating_sub(1);
            let bytes = crate::vfs::stream_string_to_bytes(&text);
            if start >= bytes.len() {
                return Some(Scalar::Text(String::new()));
            }
            if args.len() >= 3 {
                let len = eval_awk_value(&args[2], state).number() as usize;
                let end = start.saturating_add(len).min(bytes.len());
                Some(Scalar::Text(crate::vfs::bytes_to_stream_string(
                    &bytes[start..end],
                )))
            } else {
                Some(Scalar::Text(crate::vfs::bytes_to_stream_string(
                    &bytes[start..],
                )))
            }
        }
        "index" => {
            if args.len() < 2 {
                return Some(Scalar::Number(0.0));
            }
            let hay = eval_awk_text(&args[0], state);
            let needle = eval_awk_text(&args[1], state);
            if needle.is_empty() {
                return Some(Scalar::Number(1.0));
            }
            let needle = crate::vfs::stream_string_to_bytes(&needle);
            match crate::vfs::stream_string_to_bytes(&hay)
                .windows(needle.len())
                .position(|s| s == needle)
            {
                Some(byte_idx) => Some(Scalar::Number((byte_idx + 1) as f64)),
                None => Some(Scalar::Number(0.0)),
            }
        }
        "match" => {
            if args.len() < 2 {
                state.set_var("RSTART", Scalar::Number(0.0));
                state.set_var("RLENGTH", Scalar::Number(-1.0));
                return Some(Scalar::Number(0.0));
            }
            let hay = eval_awk_text(&args[0], state);
            let raw_pat = args[1].trim();
            let pat = if raw_pat.starts_with('/') && raw_pat.ends_with('/') && raw_pat.len() >= 2 {
                raw_pat[1..raw_pat.len() - 1].to_string()
            } else {
                eval_awk_text(raw_pat, state)
            };
            if let Some(arr_arg) = args.get(2) {
                state
                    .arrays
                    .entry(arr_arg.trim().to_string())
                    .or_default()
                    .clear();
            }
            let mut position = 0;
            let mut length = -1;
            let array = args.get(2).map(|name| name.trim());
            ZeroRegex::awk(&pat, false).scan(hay.as_bytes(), array.is_some(), |start, end, caps| {
                position = crate::vfs::stream_byte_len(&hay[..start]) + 1;
                length = crate::vfs::stream_byte_len(&hay[start..end]) as isize;
                if let Some(name) = array {
                    let subsep = state.formatted(state.get_var("SUBSEP").text(Some(&state.convfmt)));
                    let memory = state.budget.alloc_guard.scope();
                    let map = state.arrays.entry(name.to_owned()).or_default();
                    for (i, cap) in std::iter::once(Some((start, end)))
                        .chain(caps.iter().copied())
                        .enumerate()
                    {
                        if let Some((lo, hi)) = cap {
                            let index = i.to_string();
                            // Admit captured text, three keys and conservative map storage
                            // before copying an arbitrarily long SUBSEP into metadata keys.
                            let bytes = (hi - lo)
                                .saturating_add(subsep.len().saturating_mul(2))
                                .saturating_add(3 * index.len() + "start".len() + "length".len())
                                .saturating_add(6 * std::mem::size_of::<(String, Scalar)>());
                            if let Err(error) = state.budget.tick_loop().and_then(|()| {
                                memory.reserve(bytes).map_err(|error| state.budget.record_exceeded(error))
                            }) {
                                state.runtime_err = Some(error);
                                return false;
                            }
                            map.insert(index, Scalar::Text(hay[lo..hi].to_owned()));
                            map.insert(
                                format!("{i}{subsep}start"),
                                Scalar::Number((crate::vfs::stream_byte_len(&hay[..lo]) + 1) as f64),
                            );
                            map.insert(
                                format!("{i}{subsep}length"),
                                Scalar::Number(crate::vfs::stream_byte_len(&hay[lo..hi]) as f64),
                            );
                        }
                    }
                }
                false
            });
            state.set_var("RSTART", Scalar::Number(position as f64));
            state.set_var("RLENGTH", Scalar::Number(length as f64));
            Some(Scalar::Number(position as f64))
        }
        "patsplit" => Some(awk_patsplit::evaluate(&args, state).unwrap_or_else(|error| {
            state.runtime_err = Some(format!("awk: {error}\n"));
            Scalar::Unset
        })),
        "split" => {
            if args.len() < 2 {
                return Some(Scalar::Number(0.0));
            }
            let text = eval_awk_text(&args[0], state);
            let arr_name = args[1].trim().to_string();
            let raw_sep = args.get(2).map(|a| a.trim()).unwrap_or("");
            let (sep, is_rx) =
                if raw_sep.starts_with('/') && raw_sep.ends_with('/') && raw_sep.len() >= 2 {
                    (raw_sep[1..raw_sep.len() - 1].to_string(), true)
                } else if args.len() >= 3 {
                    let v = eval_awk_text(&args[2], state);
                    let rx = v.len() > 1;
                    (v, rx)
                } else {
                    let v = state.fs.clone();
                    let rx = v.len() > 1;
                    (v, rx)
                };
            let (parts, seps): (Vec<String>, Vec<String>) = if text.is_empty() {
                (Vec::new(), Vec::new())
            } else if sep.is_empty() {
                (awk_byte_fields(&text), Vec::new())
            } else if !is_rx && sep == " " {
                let mut p_vec = Vec::new();
                let mut s_vec = Vec::new();
                let trimmed = text.trim_matches([' ', '\t', '\n']);
                if !trimmed.is_empty() {
                    let mut cur_tok = String::new();
                    let mut cur_sep = String::new();
                    let mut in_ws = false;
                    for ch in trimmed.chars() {
                        if matches!(ch, ' ' | '\t' | '\n') {
                            if !in_ws {
                                p_vec.push(std::mem::take(&mut cur_tok));
                                in_ws = true;
                            }
                            cur_sep.push(ch);
                        } else {
                            if in_ws {
                                s_vec.push(std::mem::take(&mut cur_sep));
                                in_ws = false;
                            }
                            cur_tok.push(ch);
                        }
                    }
                    p_vec.push(cur_tok);
                }
                (p_vec, s_vec)
            } else if is_rx {
                let spans = match state.field_separator_spans(&sep, &text) {
                    Ok(spans) => spans,
                    Err(error) => {
                        state.runtime_err = Some(error);
                        return Some(Scalar::Unset);
                    }
                };
                let mut res = Vec::new();
                let mut sep_res = Vec::new();
                let mut last = 0usize;
                for (st, en) in spans {
                    if st >= last && en > st {
                        res.push(text[last..st].to_string());
                        sep_res.push(text[st..en].to_string());
                        last = en;
                    }
                }
                res.push(text[last..].to_string());
                (res, sep_res)
            } else {
                let p_vec: Vec<String> = text.split(&sep).map(|p| p.to_string()).collect();
                let s_vec = if p_vec.len() > 1 {
                    vec![sep.clone(); p_vec.len() - 1]
                } else {
                    Vec::new()
                };
                (p_vec, s_vec)
            };
            let map = state.arrays.entry(arr_name).or_default();
            map.clear();
            for (i, p) in parts.iter().enumerate() {
                map.insert((i + 1).to_string(), Scalar::input(p.clone()));
            }
            if let Some(seps_arg) = args.get(3) {
                let seps_name = seps_arg.trim().to_string();
                let seps_map = state.arrays.entry(seps_name).or_default();
                seps_map.clear();
                for (i, s) in seps.iter().enumerate() {
                    seps_map.insert((i + 1).to_string(), Scalar::Text(s.clone()));
                }
            }
            Some(Scalar::Number(parts.len() as f64))
        }
        "gensub" => {
            if args.len() < 3 {
                return Some(Scalar::Text(String::new()));
            }
            let raw_pat = args[0].trim();
            let pat = if raw_pat.starts_with('/') && raw_pat.ends_with('/') && raw_pat.len() >= 2 {
                raw_pat[1..raw_pat.len() - 1].to_string()
            } else {
                eval_awk_text(raw_pat, state)
            };
            let repl = eval_awk_text(&args[1], state);
            let how = eval_awk_text(&args[2], state);
            let target = args
                .get(3)
                .map(|a| eval_awk_text(a, state))
                .unwrap_or_else(|| state.line.clone());
            let global = how.starts_with('g') || how.starts_with('G');
            let nth = if global {
                None
            } else {
                Some((awk_float::parse_number(&how).0 as isize).max(1) as usize)
            };
            let (updated, _) = ZeroRegex::awk(&pat, false).replace_count(&target, &repl, global, nth);
            Some(Scalar::Text(updated))
        }
        "strtonum" => {
            let value = args.first().map(|arg| eval_awk_value(arg, state)).unwrap_or_default();
            Some(Scalar::Number(match value {
                Scalar::Text(text) => safe_bash_command_awk::strtonum(&text),
                other => other.number(),
            }))
        }
        "asort" | "asorti" => {
            if args.is_empty() {
                return Some(Scalar::Number(0.0));
            }
            let order = args.get(2).map(|arg| eval_awk_text(arg, state)).unwrap_or_default();
            if state.runtime_err.is_some() {
                return Some(Scalar::Unset);
            }
            let numeric_indices = match order.as_str() {
                "" | "@ind_str_asc" => false,
                "@ind_num_asc" => true,
                _ => {
                    state.runtime_err = Some(format!("awk: unsupported asorti ordering '{order}'\n"));
                    return Some(Scalar::Unset);
                }
            };
            let src_name = args[0].trim().to_string();
            let dst_name = args
                .get(1)
                .map(|a| a.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| src_name.clone());
            let memory = state.budget.alloc_guard.scope();
            if numeric_indices && let Some(source) = state.arrays.get(&src_name) {
                // Admit the copied keys and the stable sort's temporary storage
                // before allocating either; the source and key strings stay intact.
                for key in source.keys() {
                    let result = state.budget.tick_loop().and_then(|()| {
                        memory.reserve(key.len().saturating_add(2 * std::mem::size_of::<Scalar>()))
                            .map_err(|error| state.budget.record_exceeded(error))
                    });
                    if let Err(error) = result {
                        state.runtime_err = Some(error);
                        return Some(Scalar::Unset);
                    }
                }
            }
            let mut items: Vec<Scalar> = state
                .arrays
                .get(&src_name)
                .map(|m| {
                    if fn_name == "asorti" {
                        m.keys().cloned().map(Scalar::Text).collect()
                    } else {
                        m.values().cloned().collect()
                    }
                })
                .unwrap_or_default();
            items.sort_by(|a, b| match (a, b) {
                (Scalar::Text(a), Scalar::Text(b)) if numeric_indices => {
                    let (left, right) = (awk_float::parse_number(a).0, awk_float::parse_number(b).0);
                    left.is_nan().cmp(&right.is_nan())
                        .then_with(|| left.partial_cmp(&right).unwrap_or(std::cmp::Ordering::Equal))
                        .then_with(|| a.cmp(b))
                }
                (Scalar::Text(a), Scalar::Text(b)) => a.cmp(b),
                (Scalar::Text(_), _) => std::cmp::Ordering::Greater,
                (_, Scalar::Text(_)) => std::cmp::Ordering::Less,
                _ => a
                    .number()
                    .partial_cmp(&b.number())
                    .unwrap_or(std::cmp::Ordering::Equal),
            });
            let n = items.len();
            let dst = state.arrays.entry(dst_name).or_default();
            dst.clear();
            for (i, item) in items.into_iter().enumerate() {
                dst.insert((i + 1).to_string(), item);
            }
            Some(Scalar::Number(n as f64))
        }
        "and" | "or" | "xor" | "compl" | "lshift" | "rshift" => {
            let operands: Vec<_> = args.iter().map(|arg| eval_awk_value(arg, state).number()).collect();
            Some(if let Some(value) = awk_float::bitwise(fn_name.as_bytes()[0], &operands) {
                Scalar::Number(value)
            } else {
                if state.runtime_err.is_none() {
                    state.runtime_err = Some(format!("awk: invalid argument in '{fn_name}'\n"));
                }
                Scalar::Unset
            })
        }
        "sub" | "gsub" => {
            if args.len() < 2 {
                return Some(Scalar::Number(0.0));
            }
            let raw_pat = args[0].trim();
            let pat = if raw_pat.starts_with('/') && raw_pat.ends_with('/') && raw_pat.len() >= 2 {
                raw_pat[1..raw_pat.len() - 1].replace("\\/", "/")
            } else {
                eval_awk_text(raw_pat, state)
            };
            let repl = eval_awk_text(&args[1], state);
            let target_lval = args.get(2).map(|s| s.as_str()).unwrap_or("$0");
            let Some(target) = AwkTarget::resolve(target_lval, state) else {
                return Some(Scalar::Unset);
            };
            let value = target.get(state);
            let current = state.formatted(value.text(Some(&state.convfmt)));
            let (updated, count) =
                ZeroRegex::awk(&pat, false).replace_count(&current, &repl, fn_name == "gsub", None);
            if count != 0 {
                target.set(Scalar::Text(updated), state);
            }
            Some(Scalar::Number(count as f64))
        }
        "int" => {
            let n = args
                .first()
                .map(|a| eval_awk_value(a, state).number())
                .unwrap_or(0.0);
            Some(Scalar::Number(n.trunc()))
        }
        "sqrt" | "sin" | "cos" | "atan2" | "exp" | "log" => {
            let n = args
                .first()
                .map(|a| eval_awk_value(a, state).number())
                .unwrap_or(0.0);
            let value = match fn_name {
                "sqrt" => n.sqrt(),
                "sin" => n.sin(),
                "cos" => n.cos(),
                "exp" => n.exp(),
                "log" => n.ln(),
                _ => n.atan2(
                    args.get(1)
                        .map(|a| eval_awk_value(a, state).number())
                        .unwrap_or(0.0),
                ),
            };
            Some(Scalar::Number(value))
        }
        "srand" => {
            let old_seed = state.rng_state;
            let new_seed = if let Some(first) = args.first() {
                eval_awk_value(first, state).number() as i64 as u32
            } else {
                1
            };
            state.rng_state = if new_seed == 0 { 1 } else { new_seed };
            Some(Scalar::Number(old_seed as f64))
        }
        "rand" => {
            state.rng_state = state
                .rng_state
                .wrapping_mul(1664525)
                .wrapping_add(1013904223);
            let val = (state.rng_state as f64) / 4294967296.0;
            Some(Scalar::Number(val))
        }
        "fflush" => {
            let name = args
                .first()
                .map(|a| eval_awk_text(a, state))
                .unwrap_or_default();
            if (name.is_empty() || name == "/dev/stdout") && !state.output.flush() {
                state.runtime_err = Some(String::new());
                return Some(Scalar::Number(-1.0));
            }
            let result = if name.is_empty() {
                state.redirects.values_mut().try_for_each(FuseOutputStream::flush)
            } else if name == "/dev/stdout" || name == "/dev/stderr" {
                Ok(())
            } else if let Some(stream) = state.redirects.get_mut(&absolute_operand(&state.cwd, &name)) {
                stream.flush()
            } else {
                return Some(Scalar::Number(-1.0));
            };
            if let Err(error) = result {
                state.set_var("ERRNO", Scalar::Text(error));
                return Some(Scalar::Number(-1.0));
            }
            Some(Scalar::Number(0.0))
        }
        "close" => {
            if let Some(arg) = args.first() {
                let path = eval_awk_text(arg, state);
                let full = absolute_operand(&state.cwd, &path);
                let input = state.getline_files.remove(&full).is_some();
                if let Some(output) = state.redirects.remove(&full) {
                    let result = run_fuse_future(output.finish(Ok(())));
                    return Some(Scalar::Number(if result.is_ok() { 0.0 } else { -1.0 }));
                }
                if input {
                    return Some(Scalar::Number(0.0));
                }
            }
            Some(Scalar::Number(-1.0))
        }
        "ord" if !state.funcs.contains_key("ord") => {
            let s = eval_awk_text(args.first()?, state);
            let byte = s.chars().next().map_or(0, |c| {
                if crate::vfs::is_stream_byte(c) {
                    c as u32 as u8
                } else {
                    s.as_bytes()[0]
                }
            });
            Some(Scalar::Number(f64::from(byte)))
        }
        "chr" if !state.funcs.contains_key("chr") => {
            let n = eval_awk_value(args.first()?, state).number();
            if !n.is_finite() {
                state.runtime_err = Some("awk: invalid numeric argument in 'chr'\n".into());
                return Some(Scalar::Unset);
            }
            let byte = n.trunc().rem_euclid(256.0) as u8;
            Some(Scalar::Text(crate::vfs::bytes_to_stream_string(&[byte])))
        }
        "sprintf" => {
            if args.is_empty() {
                return Some(Scalar::Text(String::new()));
            }
            let fmt_str = eval_awk_text(&args[0], state);
            let vals: Vec<_> = args[1..].iter().map(|a| eval_awk_value(a, state)).collect();
            Some(Scalar::Text(state.formatted(format_awk_printf(
                &fmt_str,
                &vals,
                Some(&state.convfmt),
            ))))
        }
        _ => {
            if let Some((params, body)) = state.funcs.get(fn_name).cloned() {
                let caller_idents: Vec<Option<String>> = (0..params.len())
                    .map(|idx| {
                        args.get(idx)
                            .map(|a| a.trim())
                            .filter(|s| {
                                !s.is_empty()
                                    && s.chars()
                                        .next()
                                        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
                                    && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                            })
                            .map(|s| s.to_string())
                    })
                    .collect();
                let passed_arrays: Vec<Option<BTreeMap<String, Scalar>>> = caller_idents
                    .iter()
                    .map(|ci_opt| ci_opt.as_ref().and_then(|ci| state.arrays.get(ci).cloned()))
                    .collect();
                let arg_vals: Vec<_> = args.iter().map(|a| eval_awk_value(a, state)).collect();
                let mut saved_vars: Vec<(String, Option<Scalar>)> = Vec::new();
                let mut saved_arrays: Vec<(String, Option<BTreeMap<String, Scalar>>)> = Vec::new();
                for (idx, p) in params.iter().enumerate() {
                    saved_vars.push((p.clone(), state.vars.get(p).cloned()));
                    saved_arrays.push((p.clone(), state.arrays.remove(p)));
                    if let Some(Some(arr)) = passed_arrays.get(idx) {
                        state.arrays.insert(p.clone(), arr.clone());
                    }
                    let val = arg_vals.get(idx).cloned().unwrap_or_default();
                    state.vars.insert(p.clone(), val);
                }
                let prev_ret = state.return_val.take();
                exec_awk_block(&body, state);
                let ret = state.return_val.take().unwrap_or_default();
                state.return_val = prev_ret;
                let mut writeback_arrays: Vec<(String, BTreeMap<String, Scalar>)> = Vec::new();
                for (idx, p) in params.iter().enumerate() {
                    if let Some(Some(ci)) = caller_idents.get(idx)
                        && let Some(mod_arr) = state.arrays.remove(p)
                    {
                        writeback_arrays.push((ci.clone(), mod_arr));
                    }
                }
                for (p, old_v) in saved_vars {
                    if let Some(v) = old_v {
                        state.vars.insert(p, v);
                    } else {
                        state.vars.remove(&p);
                    }
                }
                for (p, old_a) in saved_arrays {
                    if let Some(a) = old_a {
                        state.arrays.insert(p, a);
                    } else {
                        state.arrays.remove(&p);
                    }
                }
                for (ci, mod_arr) in writeback_arrays {
                    state.arrays.insert(ci, mod_arr);
                }
                return Some(ret);
            }
            None
        }
    }
}

fn split_awk_redirection(s: &str) -> (&str, Option<(bool, &str)>) {
    if let Some((lhs, rhs)) = split_awk_binary_once(s, ">>") {
        return (lhs, Some((true, rhs.trim())));
    }
    if let Some((lhs, rhs)) = split_awk_binary_once(s, ">") {
        return (lhs, Some((false, rhs.trim())));
    }
    (s, None)
}

fn split_awk_binary_once<'a>(s: &'a str, op: &str) -> Option<(&'a str, &'a str)> {
    if !s.contains(op) {
        return None;
    }
    let bytes = s.as_bytes();
    let mut quote = false;
    let mut in_rx = false;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut i = 0usize;

    while i + op.len() <= bytes.len() {
        let c = bytes[i];
        if c == b'\\' {
            i += 2;
            continue;
        }
        if c == b'"' && !in_rx {
            quote = !quote;
            i += 1;
            continue;
        }
        if !quote && c == b'/' {
            if in_rx {
                in_rx = false;
                i += 1;
                continue;
            } else if awk_prev_allows_regex(&s[..i]) {
                in_rx = true;
                i += 1;
                continue;
            }
        }
        if !quote && !in_rx {
            match c {
                b'(' => paren += 1,
                b')' => paren -= 1,
                b'[' => bracket += 1,
                b']' => bracket -= 1,
                _ => {}
            }
            if paren == 0 && bracket == 0 && &bytes[i..i + op.len()] == op.as_bytes() {
                if op == "=" && i + 1 < bytes.len() && bytes[i + 1] == b'=' {
                    i += 2;
                    continue;
                }
                return Some((&s[..i], &s[i + op.len()..]));
            }
        }
        i += 1;
    }
    None
}

fn split_awk_arithmetic(s: &str) -> Option<(&str, u8, &str)> {
    let bytes = s.as_bytes();
    let mut at = 0;
    let mut depth = 0usize;
    let mut operand = false;
    let mut split = None;
    let mut rank = u8::MAX;
    while at < bytes.len() {
        let c = bytes[at];
        if c == b'"' || c == b'/' && !operand {
            at += 1;
            while at < bytes.len() {
                let ch = bytes[at];
                at += 1;
                if ch == c {
                    break;
                }
                if ch == b'\\' {
                    at += 1;
                }
            }
            operand = true;
            continue;
        }
        match c {
            b'0'..=b'9' | b'.' => {
                at += awk_decimal_len(&bytes[at..]).max(1);
                operand = true;
                continue;
            }
            b'a'..=b'z' | b'A'..=b'Z' | b'_' => {
                at += 1;
                while at < bytes.len() && (bytes[at].is_ascii_alphanumeric() || bytes[at] == b'_') {
                    at += 1;
                }
                operand = true;
                continue;
            }
            b'(' | b'[' => {
                depth += 1;
                operand = false;
            }
            b')' | b']' => {
                depth = depth.saturating_sub(1);
                operand = true;
            }
            b'+' | b'-' if bytes.get(at + 1) == Some(&c) => {
                at += 1;
            }
            b'+' | b'-' | b'*' | b'/' | b'%' | b'^' => {
                let priority = match c {
                    b'+' | b'-' => 1,
                    b'^' => 3,
                    _ => 2,
                };
                if depth == 0 && operand && (priority < rank || priority == rank && c != b'^') {
                    rank = priority;
                    split = Some(at);
                }
                operand = false;
            }
            _ if c.is_ascii_whitespace() => {}
            _ => operand = false,
        }
        at += 1;
    }
    // A leading unary operator encloses exponentiation, but binds before multiplication.
    if rank == 3 && s.starts_with(['+', '-', '!']) && !s.starts_with("++") && !s.starts_with("--") {
        return None;
    }
    split.map(|i| (&s[..i], bytes[i], &s[i + 1..]))
}

fn split_awk_concat(s: &str) -> Option<Vec<String>> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = s.chars().collect();
    let mut quote = false;
    let mut in_rx = false;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut i = 0usize;

    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() {
            cur.push(c);
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if c == '"' && !in_rx {
            if !quote && !cur.trim().is_empty() && paren == 0 && bracket == 0 {
                parts.push(std::mem::take(&mut cur));
            }
            quote = !quote;
            cur.push(c);
            if !quote && paren == 0 && bracket == 0 {
                parts.push(std::mem::take(&mut cur));
            }
            i += 1;
            continue;
        }
        if !quote && c == '/' {
            if in_rx {
                in_rx = false;
                cur.push(c);
                i += 1;
                continue;
            } else if awk_chars_allow_regex(&chars, i) {
                in_rx = true;
                cur.push(c);
                i += 1;
                continue;
            }
        }
        if !quote && !in_rx {
            match c {
                '(' => paren += 1,
                ')' => paren -= 1,
                '[' => bracket += 1,
                ']' => bracket -= 1,
                ' ' | '\t' if paren == 0 && bracket == 0 => {
                    if !cur.trim().is_empty() {
                        parts.push(std::mem::take(&mut cur));
                    }
                    i += 1;
                    continue;
                }
                _ => {}
            }
        }
        cur.push(c);
        i += 1;
    }
    if !cur.trim().is_empty() {
        parts.push(cur.trim().to_string());
    }
    let is_arith_op_end = |tok: &str| -> bool {
        let t = tok.trim();
        !t.ends_with("++")
            && !t.ends_with("--")
            && (t.ends_with(['+', '-', '*', '/', '%', '^', '$']) || t == "!")
    };
    let is_arith_op_start = |tok: &str| -> bool {
        let t = tok.trim();
        !t.starts_with("++")
            && !t.starts_with("--")
            && t.starts_with(['+', '-', '*', '/', '%', '^'])
    };
    let mut merged: Vec<String> = Vec::new();
    for p in parts {
        if let Some(last) = merged.last_mut()
            && (is_arith_op_end(last) || is_arith_op_start(&p))
        {
            last.push(' ');
            last.push_str(&p);
        } else {
            merged.push(p);
        }
    }
    if merged.len() > 1 { Some(merged) } else { None }
}

fn format_awk_printf(
    fmt_str: &str,
    vals: &[Scalar],
    convfmt: Option<&str>,
) -> Result<String, (i32, &'static str)> {
    let mut out = String::new();
    let mut i = 0usize;
    let mut arg_idx = 0usize;
    let mut positional = None;
    let mut take = |position: Option<u64>| {
        let value = match position {
            Some(position) => usize::try_from(position - 1).ok().and_then(|index| vals.get(index)),
            None => {
                let value = vals.get(arg_idx);
                arg_idx += 1;
                value
            }
        };
        value.ok_or((2, "not enough arguments for format"))
    };
    while let Some(relative) = fmt_str[i..].find('%') {
        let start = i + relative;
        out.push_str(&fmt_str[i..start]);
        i = start;
        if fmt_str.as_bytes().get(i + 1) == Some(&b'%') {
            out.push('%');
            i += 2;
            continue;
        }
        let field = awk_float::scan_format(fmt_str.as_bytes(), i).map_err(|error| (2, match error {
            awk_float::FormatError::Unsupported => "unsupported format",
            awk_float::FormatError::Excessive => "excessive format width or precision",
        }))?;
        let indexed = field.position.is_some();
        if positional.is_some_and(|previous| previous != indexed)
            || indexed && (matches!(field.width, awk_float::FormatAmount::Argument)
                || matches!(field.precision, Some(awk_float::FormatAmount::Argument))) {
            return Err((2, "must use positional arguments on all formats or none"));
        }
        positional = Some(indexed);
        i = field.end;
        let mut flags = field.flags.to_owned();
        let mut amount = |spec| -> Result<f64, (i32, &'static str)> {
            Ok(match spec {
                awk_float::FormatAmount::Literal(value) => value as f64,
                awk_float::FormatAmount::Argument => take(None)?.number().trunc(),
                awk_float::FormatAmount::Positioned(position) => take(Some(position))?.number().trunc(),
            })
        };
        let mut width = amount(field.width)?;
        let mut prec = field.precision.map(&mut amount).transpose()?;
        if width < 0.0 { flags.push('-'); width = -width; }
        if prec.is_some_and(|value| value < 0.0) { prec = None; }
        if !width.is_finite() || width > 9_007_199_254_740_991.0
            || prec.is_some_and(|value| !value.is_finite() || value > 9_007_199_254_740_991.0) {
            return Err((2, "excessive format width or precision"));
        }
        let width = width as usize;
        let prec = prec.map(|value| value as usize);
        let conv = field.conversion as char;
        let val = take(field.position)?;
        if matches!(conv, 'd' | 'i' | 'u' | 'x' | 'X' | 'o' | 'f' | 'F' | 'e' | 'E' | 'g' | 'G' | 'a' | 'A') {
            out.push_str(&awk_float::format_number(val.number(), conv, prec, &flags, width, |_| true)
                .map_err(|message| (2, message))?);
            continue;
        }
        let body = match conv {
            'c' => {
                let byte = match val {
                    Scalar::Text(s) => crate::vfs::stream_string_to_bytes(s)
                        .first()
                        .copied()
                        .unwrap_or(0),
                    v => (v.number().trunc() % 256.0) as i32 as u8,
                };
                crate::vfs::bytes_to_stream_string(&[byte])
            }
            _ => {
                let val = val.text(convfmt)?;
                if let Some(p) = prec
                    && p < crate::vfs::stream_byte_len(&val)
                {
                    let bytes = crate::vfs::stream_string_to_bytes(&val);
                    crate::vfs::bytes_to_stream_string(&bytes[..p])
                } else {
                    val
                }
            }
        };
        let padding = width.saturating_sub(crate::vfs::stream_byte_len(&body));
        if !flags.contains('-') { out.push_str(&" ".repeat(padding)); }
        out.push_str(&body);
        if flags.contains('-') { out.push_str(&" ".repeat(padding)); }
    }
    out.push_str(&fmt_str[i..]);
    Ok(out)
}

fn directory_names(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, path: &str) -> Result<Vec<String>, String> {
    let options = crate::vfs::fuse_runtime::FuseReadDirectoryOptions {
        resolution: budget.fuse_path_options(path)?,
        max_bytes: Some(budget.limits.max_memory_bytes),
        ..Default::default()
    };
    crate::vfs::fuse_runtime::iterate_fuse_directory(fs, &crate::vfs::stream_string_to_bytes(path), &options)?
        .map(|entry| entry.map(|e| crate::vfs::bytes_to_stream_string(&e.name)))
        .collect()
}

fn read_link_operand(fs: &dyn FuseFileSystem, budget: &ExecutionBudget, path: &str) -> Result<Vec<u8>, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = false;
    let mut entry = crate::vfs::fuse_runtime::resolve_fuse_path(fs, &crate::vfs::stream_string_to_bytes(path), &options)?;
    let link = fs.readlink(entry.entry.ino, &options.operation);
    let release = entry.forget();
    link.and_then(|bytes| release.map(|()| bytes))
}

fn collect_rel_files(root: &str, rel_prefix: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget, out: &mut Vec<String>) {
    let mut entries = directory_names(fs, budget, root).unwrap_or_default();
    entries.sort();
    for name in entries {
        let full = if root == "/" {
            format!("/{name}")
        } else {
            format!("{root}/{name}")
        };
        let rel = if rel_prefix.is_empty() {
            name.clone()
        } else {
            format!("{rel_prefix}/{name}")
        };
        if super::operand_stat(fs, budget, &full, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            collect_rel_files(&full, &rel, fs, budget, out);
        } else {
            out.push(rel);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DiffFormat {
    Normal,
    Unified,
    Context,
    Ed,
    ForwardEd,
    Rcs,
    SideBySide,
    Ifdef,
    CustomLines,
}

#[derive(Clone, Default)]
struct DiffOpts {
    format: Option<DiffFormat>,
    ctx_lines: Option<usize>,
    new_file: bool,
    unidir_new_file: bool,
    recursive: bool,
    brief: bool,
    report_identical: bool,
    ignore_case: bool,
    ignore_all_space: bool,
    ignore_space_change: bool,
    ignore_tab_expansion: bool,
    ignore_trailing_space: bool,
    ignore_blank_lines: bool,
    strip_trailing_cr: bool,
    text: bool,
    ignore_file_name_case: bool,
    expand_tabs: bool,
    initial_tab: bool,
    left_column: bool,
    suppress_common: bool,
    no_deref: bool,
    show_c_func: bool,
    show_func_regexes: Vec<String>,
    width: usize,
    ifdef_macro: String,
    old_line_format: Option<String>,
    new_line_format: Option<String>,
    unchanged_line_format: Option<String>,
    labels: Vec<String>,
    ignore_regexes: Vec<String>,
    excludes: Vec<String>,
    starting_file: Option<String>,
    option_args: Vec<String>,
}

fn diff_glob_matches(pat: &str, name: &str) -> bool {
    if pat == name {
        return true;
    }
    if let Some(suf) = pat.strip_prefix('*') {
        return name.ends_with(suf);
    }
    if let Some(pre) = pat.strip_suffix('*') {
        return name.starts_with(pre);
    }
    false
}

fn expand_tabs_line(line: &str) -> String {
    let mut column = 0usize;
    let mut result = String::new();
    for ch in line.chars() {
        if ch == '\t' {
            let count = 8 - (column % 8);
            result.extend(std::iter::repeat_n(' ', count));
            column += count;
        } else {
            result.push(ch);
            if ch == '\r' {
                column = 0;
            } else if ch == '\x08' {
                column = column.saturating_sub(1);
            } else {
                column += 1;
            }
        }
    }
    result
}

fn sbs_clipped(line: &str, width: usize, expand: bool) -> (String, usize) {
    let mut column = 0usize;
    let mut text = String::new();
    for ch in line.chars() {
        if ch == '\n' {
            break;
        }
        let next = if ch == '\t' {
            column + 8 - (column % 8)
        } else {
            column + 1
        };
        if next > width {
            break;
        }
        if ch == '\t' && expand {
            text.extend(std::iter::repeat_n(' ', next - column));
        } else {
            text.push(ch);
        }
        column = next;
    }
    (text, column)
}

fn sbs_padding(mut column: usize, target: usize, expand: bool) -> String {
    let mut result = String::new();
    if !expand {
        while column + 8 - (column % 8) <= target {
            result.push('\t');
            column += 8 - (column % 8);
        }
    }
    if target > column {
        result.extend(std::iter::repeat_n(' ', target - column));
    }
    result
}

fn quote_diff_arg(argument: &str) -> String {
    let mut needs_quotes = argument.is_empty() || argument.starts_with('~');
    let mut double_quotes = argument.contains('\'');
    for ch in argument.chars() {
        if " \t\n\r!\"$&'()*;<=>?[\\^`|".contains(ch) {
            needs_quotes = true;
        }
        if !" %'+,-./0123456789:@ABCDEFGHIJKLMNOPQRSTUVWXYZ]_abcdefghijklmnopqrstuvwxyz"
            .contains(ch)
        {
            double_quotes = false;
        }
    }
    if !needs_quotes {
        return argument.to_string();
    }
    if double_quotes {
        return format!("\"{argument}\"");
    }
    format!("'{}'", argument.replace('\'', "'\\''"))
}

fn split_diff_lines(text: &str) -> Vec<(&str, bool)> {
    if text.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    for (idx, b) in text.bytes().enumerate() {
        if b == b'\n' {
            out.push((&text[start..idx], true));
            start = idx + 1;
        }
    }
    if start < text.len() {
        out.push((&text[start..], false));
    }
    out
}

struct DiffChange {
    kind: char,
    old_idx: Option<usize>,
    new_idx: Option<usize>,
    ignored: bool,
}

#[allow(clippy::too_many_arguments)]
fn diff_two_texts(
    label_a: &str,
    label_b: &str,
    text_a: &str,
    text_b: &str,
    opts: &DiffOpts,
) -> (String, bool) {
    let format = opts
        .format
        .unwrap_or(if !opts.show_func_regexes.is_empty() || opts.show_c_func {
            DiffFormat::Context
        } else {
            DiffFormat::Normal
        });
    let brief = opts.brief;
    let ed_script = matches!(format, DiffFormat::Ed | DiffFormat::ForwardEd);
    let report_identical = opts.report_identical;
    let ignore_case = opts.ignore_case;
    let ignore_blank_lines = opts.ignore_blank_lines;

    let owned_a;
    let owned_b;
    let eff_a = if opts.strip_trailing_cr && text_a.contains("\r\n") {
        owned_a = text_a.replace("\r\n", "\n");
        owned_a.as_str()
    } else {
        text_a
    };
    let eff_b = if opts.strip_trailing_cr && text_b.contains("\r\n") {
        owned_b = text_b.replace("\r\n", "\n");
        owned_b.as_str()
    } else {
        text_b
    };

    let ws_ignores_eof_nl = opts.ignore_all_space
        || opts.ignore_space_change
        || opts.ignore_trailing_space
        || opts.ignore_tab_expansion;

    let norm_line = |l: &str, has_nl: bool| -> String {
        let mut s = if opts.ignore_tab_expansion {
            expand_tabs_line(l)
        } else {
            l.to_string()
        };
        if opts.ignore_all_space {
            s.retain(|c| !matches!(c, ' ' | '\t' | '\x0b' | '\x0c' | '\r'));
        } else if opts.ignore_space_change {
            let mut out_s = String::new();
            let mut prev_ws = false;
            for c in s.chars() {
                let is_ws = matches!(c, ' ' | '\t' | '\x0b' | '\x0c' | '\r');
                if is_ws {
                    if !prev_ws {
                        out_s.push(' ');
                    }
                } else {
                    out_s.push(c);
                }
                prev_ws = is_ws;
            }
            s = out_s.trim_end_matches(' ').to_string();
        } else if opts.ignore_trailing_space {
            s = s
                .trim_end_matches([' ', '\t', '\x0b', '\x0c', '\r'])
                .to_string();
        }
        if ignore_case {
            s = s.to_ascii_lowercase();
        }
        if !ws_ignores_eof_nl && (has_nl || (ed_script && !brief)) {
            s.push('\n');
        }
        s
    };

    let raw_a = split_diff_lines(eff_a);
    let raw_b = split_diff_lines(eff_b);
    let lines_a: Vec<&str> = raw_a.iter().map(|(l, _)| *l).collect();
    let lines_b: Vec<&str> = raw_b.iter().map(|(l, _)| *l).collect();
    let nl_a: Vec<bool> = raw_a
        .iter()
        .map(|(_, nl)| *nl || (ed_script && !brief))
        .collect();
    let nl_b: Vec<bool> = raw_b
        .iter()
        .map(|(_, nl)| *nl || (ed_script && !brief))
        .collect();

    let norm_a: Vec<String> = raw_a.iter().map(|(l, nl)| norm_line(l, *nl)).collect();
    let norm_b: Vec<String> = raw_b.iter().map(|(l, nl)| norm_line(l, *nl)).collect();

    let same_keys = norm_a == norm_b;
    if same_keys
        && !matches!(
            format,
            DiffFormat::Ifdef | DiffFormat::SideBySide | DiffFormat::CustomLines
        )
    {
        if report_identical {
            return (
                format!("Files {label_a} and {label_b} are identical\n"),
                false,
            );
        }
        return (String::new(), false);
    }

    let edits = compute_lcs_edits(&norm_a, &norm_b);
    let mut changes: Vec<DiffChange> = Vec::with_capacity(edits.len());
    let mut cur_b_for_keep = 0usize;
    for e in &edits {
        match *e {
            DiffEdit::Keep(ia) => {
                changes.push(DiffChange {
                    kind: ' ',
                    old_idx: Some(ia),
                    new_idx: Some(cur_b_for_keep),
                    ignored: false,
                });
                cur_b_for_keep += 1;
            }
            DiffEdit::Delete(ia) => {
                changes.push(DiffChange {
                    kind: '-',
                    old_idx: Some(ia),
                    new_idx: None,
                    ignored: false,
                });
            }
            DiffEdit::Insert(ib) => {
                changes.push(DiffChange {
                    kind: '+',
                    old_idx: None,
                    new_idx: Some(ib),
                    ignored: false,
                });
                cur_b_for_keep = ib + 1;
            }
        }
    }

    if !same_keys && (ignore_blank_lines || !opts.ignore_regexes.is_empty()) {
        let rx = if opts.ignore_regexes.is_empty() {
            None
        } else {
            Some(ZeroRegex::new(
                opts.ignore_regexes.clone(),
                ignore_case,
                false,
                false,
                false,
            ))
        };
        let mut scan = 0usize;
        while scan < changes.len() {
            if changes[scan].kind == ' ' {
                scan += 1;
                continue;
            }
            let start = scan;
            let mut block_ignored = true;
            while scan < changes.len() && changes[scan].kind != ' ' {
                let body = match changes[scan].kind {
                    '-' => lines_a[changes[scan].old_idx.unwrap()],
                    '+' => lines_b[changes[scan].new_idx.unwrap()],
                    _ => "",
                };
                let blank_ok = ignore_blank_lines
                    && (body.is_empty()
                        || ((opts.ignore_all_space || opts.ignore_space_change)
                            && body
                                .chars()
                                .all(|c| matches!(c, ' ' | '\t' | '\x0b' | '\x0c' | '\r'))));
                let rx_ok = rx.as_ref().is_some_and(|r| r.is_match(body));
                if !blank_ok && !rx_ok {
                    block_ignored = false;
                }
                scan += 1;
            }
            if block_ignored {
                for item in &mut changes[start..scan] {
                    item.ignored = true;
                }
            }
        }
    }

    let differed = changes.iter().any(|c| c.kind != ' ' && !c.ignored);

    if !differed
        && !matches!(
            format,
            DiffFormat::Ifdef | DiffFormat::SideBySide | DiffFormat::CustomLines
        )
    {
        if report_identical {
            return (
                format!("Files {label_a} and {label_b} are identical\n"),
                false,
            );
        }
        return (String::new(), false);
    }

    if brief {
        if differed {
            return (format!("Files {label_a} and {label_b} differ\n"), true);
        }
        if report_identical {
            return (
                format!("Files {label_a} and {label_b} are identical\n"),
                false,
            );
        }
        return (String::new(), false);
    }

    if format == DiffFormat::CustomLines {
        let mut out = String::new();
        for change in &changes {
            let (line_format, (line, has_nl)) = match (change.kind, change.ignored) {
                ('+', true) => continue,
                ('+', false) => (&opts.new_line_format, raw_b[change.new_idx.unwrap()]),
                ('-', false) => (&opts.old_line_format, raw_a[change.old_idx.unwrap()]),
                _ => (&opts.unchanged_line_format, raw_a[change.old_idx.unwrap()]),
            };
            let expanded;
            let line = if opts.expand_tabs {
                expanded = expand_tabs_line(line);
                expanded.as_str()
            } else {
                line
            };
            let mut chars = line_format.as_deref().unwrap_or("%l\n").chars();
            while let Some(ch) = chars.next() {
                if ch != '%' {
                    out.push(ch);
                    continue;
                }
                match chars.next() {
                    Some(code @ ('L' | 'l')) => {
                        out.push_str(line);
                        if code == 'L' && has_nl {
                            out.push('\n');
                        }
                    }
                    Some('%') => out.push('%'),
                    code => {
                        out.push('%');
                        if let Some(code) = code {
                            out.push(code);
                        }
                    }
                }
            }
        }
        if !differed && report_identical {
            out.push_str(&format!("Files {label_a} and {label_b} are identical\n"));
        }
        return (out, differed);
    }

    let fmt_line_with_nl = |prefix: &str, line: &str, has_nl: bool| -> String {
        let pfx = if opts.initial_tab {
            let base = if prefix.len() == 2 {
                &prefix[..1]
            } else {
                prefix.trim_end()
            };
            format!("{base}\t")
        } else {
            prefix.to_string()
        };
        let body = if opts.expand_tabs {
            expand_tabs_line(line)
        } else {
            line.to_string()
        };
        if has_nl {
            format!("{pfx}{body}\n")
        } else {
            format!("{pfx}{body}\n\\ No newline at end of file\n")
        }
    };

    let find_func_heading = |old_pos: usize| -> String {
        let mut patterns = opts.show_func_regexes.clone();
        if opts.show_c_func && patterns.is_empty() {
            patterns.push("^[A-Za-z_$]".to_string());
        }
        if patterns.is_empty() {
            return String::new();
        }
        let rx = ZeroRegex::new(patterns, false, false, false, false);
        let limit = old_pos.min(lines_a.len());
        lines_a[..limit]
            .iter()
            .rev()
            .find(|l| rx.is_match(l))
            .map(|l| {
                let truncated: String = l.chars().take(40).collect();
                format!(" {truncated}")
            })
            .unwrap_or_default()
    };

    let mut out = String::new();
    if format == DiffFormat::Unified || format == DiffFormat::Context {
        if format == DiffFormat::Unified {
            out.push_str(&format!("--- {label_a}\n+++ {label_b}\n"));
        } else {
            out.push_str(&format!("*** {label_a}\n--- {label_b}\n"));
        }
        let ctx = opts.ctx_lines.unwrap_or(3).min(changes.len());
        let unified_range = |start_pos: usize, count: usize| -> String {
            if count == 0 {
                format!("{start_pos},0")
            } else if count == 1 {
                format!("{}", start_pos + 1)
            } else {
                format!("{},{count}", start_pos + 1)
            }
        };
        let context_range = |start_pos: usize, count: usize| -> String {
            if count == 0 {
                format!("{start_pos}")
            } else if count == 1 {
                format!("{}", start_pos + 1)
            } else {
                format!("{},{}", start_pos + 1, start_pos + count)
            }
        };

        let mut scan = 0usize;
        let mut old_position = 0usize;
        let mut new_position = 0usize;
        while scan < changes.len() {
            let mut changed = scan;
            while changed < changes.len() && changes[changed].kind == ' ' {
                changed += 1;
            }
            if changed == changes.len() {
                break;
            }
            let start = changed.saturating_sub(ctx);
            let mut last_change = changed;
            let mut end = changed + 1;
            while end < changes.len() && end - last_change - 1 <= 2 * ctx {
                if changes[end].kind != ' ' {
                    if changes[end].ignored && end - last_change - 1 >= ctx {
                        break;
                    }
                    last_change = end;
                }
                end += 1;
            }
            end = (last_change + ctx + 1).min(changes.len());
            while scan > start {
                scan -= 1;
                if changes[scan].kind != '+' {
                    old_position -= 1;
                }
                if changes[scan].kind != '-' {
                    new_position -= 1;
                }
            }
            while scan < start {
                if changes[scan].kind != '+' {
                    old_position += 1;
                }
                if changes[scan].kind != '-' {
                    new_position += 1;
                }
                scan += 1;
            }
            let mut old_count = 0usize;
            let mut new_count = 0usize;
            let mut any_del = false;
            let mut any_ins = false;
            for item in &changes[start..end] {
                if item.kind != '+' {
                    old_count += 1;
                }
                if item.kind != '-' {
                    new_count += 1;
                }
                if item.kind == '-' {
                    any_del = true;
                }
                if item.kind == '+' {
                    any_ins = true;
                }
            }
            if !changes[start..end]
                .iter()
                .any(|c| c.kind != ' ' && !c.ignored)
            {
                old_position += old_count;
                new_position += new_count;
                scan = end;
                continue;
            }
            let func_heading = find_func_heading(old_position);
            if format == DiffFormat::Unified {
                out.push_str(&format!(
                    "@@ -{} +{} @@{func_heading}\n",
                    unified_range(old_position, old_count),
                    unified_range(new_position, new_count)
                ));
                for item in &changes[start..end] {
                    match item.kind {
                        ' ' => {
                            let ia = item.old_idx.unwrap();
                            out.push_str(&fmt_line_with_nl(" ", lines_a[ia], nl_a[ia]));
                        }
                        '-' => {
                            let ia = item.old_idx.unwrap();
                            out.push_str(&fmt_line_with_nl("-", lines_a[ia], nl_a[ia]));
                        }
                        '+' => {
                            let ib = item.new_idx.unwrap();
                            out.push_str(&fmt_line_with_nl("+", lines_b[ib], nl_b[ib]));
                        }
                        _ => {}
                    }
                }
            } else {
                out.push_str(&format!(
                    "***************{func_heading}\n*** {} ****\n",
                    context_range(old_position, old_count)
                ));
                if any_del {
                    let mut si = start;
                    while si < end {
                        if changes[si].kind == ' ' {
                            let ia = changes[si].old_idx.unwrap();
                            out.push_str(&fmt_line_with_nl("  ", lines_a[ia], nl_a[ia]));
                            si += 1;
                            continue;
                        }
                        let mut grp_del = false;
                        let mut grp_ins = false;
                        let mut ge = si;
                        while ge < end && changes[ge].kind != ' ' {
                            if changes[ge].kind == '-' {
                                grp_del = true;
                            } else {
                                grp_ins = true;
                            }
                            ge += 1;
                        }
                        let pfx = if grp_del && grp_ins { "! " } else { "- " };
                        while si < ge {
                            if changes[si].kind == '-' {
                                let ia = changes[si].old_idx.unwrap();
                                out.push_str(&fmt_line_with_nl(pfx, lines_a[ia], nl_a[ia]));
                            }
                            si += 1;
                        }
                    }
                }
                out.push_str(&format!(
                    "--- {} ----\n",
                    context_range(new_position, new_count)
                ));
                if any_ins {
                    let mut si = start;
                    while si < end {
                        if changes[si].kind == ' ' {
                            let ib = changes[si].new_idx.unwrap();
                            out.push_str(&fmt_line_with_nl("  ", lines_b[ib], nl_b[ib]));
                            si += 1;
                            continue;
                        }
                        let mut grp_del = false;
                        let mut grp_ins = false;
                        let mut ge = si;
                        while ge < end && changes[ge].kind != ' ' {
                            if changes[ge].kind == '-' {
                                grp_del = true;
                            } else {
                                grp_ins = true;
                            }
                            ge += 1;
                        }
                        let pfx = if grp_del && grp_ins { "! " } else { "+ " };
                        while si < ge {
                            if changes[si].kind == '+' {
                                let ib = changes[si].new_idx.unwrap();
                                out.push_str(&fmt_line_with_nl(pfx, lines_b[ib], nl_b[ib]));
                            }
                            si += 1;
                        }
                    }
                }
            }
            scan = end;
            old_position += old_count;
            new_position += new_count;
        }
    } else if format == DiffFormat::SideBySide {
        let width = if opts.width > 0 { opts.width } else { 130 };
        let mut half = width.saturating_sub(3) / 2;
        let mut right_start = width - half;
        if !opts.expand_tabs {
            right_start = ((width + 11) / 16) * 8;
            half = right_start
                .saturating_sub(3)
                .min(width.saturating_sub(right_start));
            if half == 0 {
                right_start = width;
            }
        }
        let marker_col = (half + right_start).saturating_sub(1) / 2;

        let emit_row = |out: &mut String, left: Option<&str>, right: Option<&str>, marker: char| {
            if marker == ' ' && opts.suppress_common {
                return;
            }
            let (first_text, first_col) = sbs_clipped(left.unwrap_or(""), half, opts.expand_tabs);
            let mut row_text = first_text;
            if marker == ' ' && opts.left_column {
                row_text.push_str(&sbs_padding(first_col, marker_col, opts.expand_tabs));
                row_text.push('(');
                row_text.push('\n');
                out.push_str(&row_text);
                return;
            }
            if marker != ' ' {
                row_text.push_str(&sbs_padding(first_col, marker_col, opts.expand_tabs));
                row_text.push(marker);
            }
            if let Some(r) = right
                && !r.is_empty()
            {
                let col = if marker == ' ' {
                    first_col
                } else {
                    marker_col + 1
                };
                let (second_text, _) = sbs_clipped(r, half, opts.expand_tabs);
                row_text.push_str(&sbs_padding(col, right_start, opts.expand_tabs));
                row_text.push_str(&second_text);
            }
            row_text.push('\n');
            out.push_str(&row_text);
        };

        let mut ei = 0usize;
        while ei < edits.len() {
            match edits[ei] {
                DiffEdit::Keep(ia) => {
                    emit_row(&mut out, Some(lines_a[ia]), Some(lines_a[ia]), ' ');
                    ei += 1;
                }
                DiffEdit::Delete(_) | DiffEdit::Insert(_) => {
                    let mut dels = Vec::new();
                    let mut inss = Vec::new();
                    while ei < edits.len() {
                        match edits[ei] {
                            DiffEdit::Keep(_) => break,
                            DiffEdit::Delete(ia) => dels.push(lines_a[ia]),
                            DiffEdit::Insert(ib) => inss.push(lines_b[ib]),
                        }
                        ei += 1;
                    }
                    let max_n = dels.len().max(inss.len());
                    for k in 0..max_n {
                        let l = dels.get(k).copied();
                        let r = inss.get(k).copied();
                        let m = match (l, r) {
                            (None, Some(_)) => '>',
                            (Some(_), None) => '<',
                            _ => '|',
                        };
                        emit_row(&mut out, l, r, m);
                    }
                }
            }
        }
    } else if format == DiffFormat::Ifdef {
        let m = &opts.ifdef_macro;
        let mut ei = 0usize;
        while ei < edits.len() {
            match edits[ei] {
                DiffEdit::Keep(ia) => {
                    out.push_str(&format!("{}\n", lines_a[ia]));
                    ei += 1;
                }
                DiffEdit::Delete(_) | DiffEdit::Insert(_) => {
                    let run_start = ei;
                    let mut dels = Vec::new();
                    let mut inss = Vec::new();
                    while ei < edits.len() {
                        match edits[ei] {
                            DiffEdit::Keep(_) => break,
                            DiffEdit::Delete(ia) => dels.push(lines_a[ia]),
                            DiffEdit::Insert(ib) => inss.push(lines_b[ib]),
                        }
                        ei += 1;
                    }
                    if changes[run_start].ignored {
                        for d in dels {
                            out.push_str(&format!("{d}\n"));
                        }
                        continue;
                    }
                    if !dels.is_empty() && !inss.is_empty() {
                        out.push_str(&format!("#ifndef {m}\n"));
                        for d in dels {
                            out.push_str(&format!("{d}\n"));
                        }
                        out.push_str(&format!("#else /* {m} */\n"));
                        for ins in inss {
                            out.push_str(&format!("{ins}\n"));
                        }
                        out.push_str(&format!("#endif /* {m} */\n"));
                    } else if !dels.is_empty() {
                        out.push_str(&format!("#ifndef {m}\n"));
                        for d in dels {
                            out.push_str(&format!("{d}\n"));
                        }
                        out.push_str(&format!("#endif /* ! {m} */\n"));
                    } else if !inss.is_empty() {
                        out.push_str(&format!("#ifdef {m}\n"));
                        for ins in inss {
                            out.push_str(&format!("{ins}\n"));
                        }
                        out.push_str(&format!("#endif /* {m} */\n"));
                    }
                }
            }
        }
    } else {
        let normal_range = |start_pos: usize, count: usize| -> String {
            if count == 0 {
                format!("{start_pos}")
            } else if count == 1 {
                format!("{}", start_pos + 1)
            } else {
                format!("{},{}", start_pos + 1, start_pos + count)
            }
        };
        if ed_script || format == DiffFormat::Rcs {
            let mut groups: Vec<(usize, Vec<usize>, Vec<usize>)> = Vec::new();
            let mut scan = 0usize;
            let mut pos = 0usize;
            while scan < changes.len() {
                if changes[scan].kind == ' ' {
                    pos += 1;
                    scan += 1;
                    continue;
                }
                let start = scan;
                let grp_pos = pos;
                let mut dels = Vec::new();
                let mut inss = Vec::new();
                while scan < changes.len() && changes[scan].kind != ' ' {
                    if changes[scan].kind == '-' {
                        dels.push(changes[scan].old_idx.unwrap());
                        pos += 1;
                    } else {
                        inss.push(changes[scan].new_idx.unwrap());
                    }
                    scan += 1;
                }
                if !changes[start].ignored {
                    groups.push((grp_pos, dels, inss));
                }
            }
            if ed_script {
                if format == DiffFormat::Ed {
                    groups.reverse();
                }
                for (grp_pos, dels, inss) in groups {
                    let start_1 = grp_pos + 1;
                    let end_1 = grp_pos + dels.len();
                    let range = if dels.len() > 1 {
                        let separator = if format == DiffFormat::ForwardEd {
                            " "
                        } else {
                            ","
                        };
                        format!("{start_1}{separator}{end_1}")
                    } else {
                        format!("{start_1}")
                    };
                    let addr = if dels.is_empty() {
                        format!("{grp_pos}")
                    } else {
                        range
                    };
                    let cmd_ch = if dels.is_empty() {
                        'a'
                    } else if inss.is_empty() {
                        'd'
                    } else {
                        'c'
                    };
                    if format == DiffFormat::ForwardEd {
                        out.push_str(&format!("{cmd_ch}{addr}\n"));
                    } else {
                        out.push_str(&format!("{addr}{cmd_ch}\n"));
                    }
                    if !inss.is_empty() {
                        for (idx_ins, &ib) in inss.iter().enumerate() {
                            let l = lines_b[ib];
                            if l == "." && format == DiffFormat::Ed {
                                out.push_str("..\n.\ns/.//\n");
                                if idx_ins + 1 < inss.len() {
                                    out.push_str("a\n");
                                }
                            } else {
                                out.push_str(&format!("{l}\n"));
                            }
                        }
                        if format == DiffFormat::ForwardEd || lines_b[*inss.last().unwrap()] != "." {
                            out.push_str(".\n");
                        }
                    }
                }
            } else {
                for (grp_pos, dels, inss) in groups {
                    if !dels.is_empty() {
                        out.push_str(&format!("d{} {}\n", grp_pos + 1, dels.len()));
                    }
                    if !inss.is_empty() {
                        out.push_str(&format!("a{} {}\n", grp_pos + dels.len(), inss.len()));
                        for ib in inss {
                            out.push_str(lines_b[ib]);
                            if nl_b[ib] {
                                out.push('\n');
                            }
                        }
                    }
                }
            }
        } else {
            let mut scan = 0usize;
            let mut old_pos = 0usize;
            let mut new_pos = 0usize;
            while scan < changes.len() {
                if changes[scan].kind == ' ' {
                    old_pos += 1;
                    new_pos += 1;
                    scan += 1;
                    continue;
                }
                let start = scan;
                let mut old_count = 0usize;
                let mut new_count = 0usize;
                while scan < changes.len() && changes[scan].kind != ' ' {
                    if changes[scan].kind == '-' {
                        old_count += 1;
                    } else {
                        new_count += 1;
                    }
                    scan += 1;
                }
                if changes[start].ignored {
                    old_pos += old_count;
                    new_pos += new_count;
                    continue;
                }
                let op = if old_count == 0 {
                    'a'
                } else if new_count == 0 {
                    'd'
                } else {
                    'c'
                };
                out.push_str(&format!(
                    "{}{op}{}\n",
                    normal_range(old_pos, old_count),
                    normal_range(new_pos, new_count)
                ));
                for item in &changes[start..scan] {
                    if item.kind == '-' {
                        let ia = item.old_idx.unwrap();
                        out.push_str(&fmt_line_with_nl("< ", lines_a[ia], nl_a[ia]));
                    }
                }
                if old_count > 0 && new_count > 0 {
                    out.push_str("---\n");
                }
                for item in &changes[start..scan] {
                    if item.kind == '+' {
                        let ib = item.new_idx.unwrap();
                        out.push_str(&fmt_line_with_nl("> ", lines_b[ib], nl_b[ib]));
                    }
                }
                old_pos += old_count;
                new_pos += new_count;
            }
        }
    }
    if !differed && report_identical {
        out.push_str(&format!("Files {label_a} and {label_b} are identical\n"));
    }
    (out, differed)
}

fn diff_two_byte_inputs(
    path_a: &str,
    path_b: &str,
    label_a: &str,
    label_b: &str,
    bytes_a: &[u8],
    bytes_b: &[u8],
    nested: bool,
    opts: &DiffOpts,
    stderr: &mut String,
) -> (String, bool, bool) {
    let format = opts
        .format
        .unwrap_or(if !opts.show_func_regexes.is_empty() || opts.show_c_func {
            DiffFormat::Context
        } else {
            DiffFormat::Normal
        });
    let has_nul = bytes_a.contains(&0) || bytes_b.contains(&0);
    let mut trouble = false;
    let mut incomplete_ed = false;
    if matches!(format, DiffFormat::Ed | DiffFormat::ForwardEd)
        && !opts.brief
        && (opts.text || !has_nul)
    {
        for (p, b) in [(path_a, bytes_a), (path_b, bytes_b)] {
            if !b.is_empty() && !b.ends_with(b"\n") {
                stderr.push_str(&format!("diff: {p}: No newline at end of file\n\n"));
                trouble = true;
                incomplete_ed = true;
            }
        }
    }
    if !opts.text
        && bytes_a == bytes_b
        && (!matches!(
            format,
            DiffFormat::SideBySide | DiffFormat::Ifdef | DiffFormat::CustomLines
        ) || bytes_a.contains(&0))
    {
        let mut out = String::new();
        if opts.report_identical && !incomplete_ed {
            out.push_str(&format!("Files {label_a} and {label_b} are identical\n"));
        }
        return (out, false, trouble);
    }
    if !opts.text && has_nul {
        let msg = format!(
            "{} {label_a} and {label_b} differ\n",
            if opts.brief { "Files" } else { "Binary files" }
        );
        return (msg, true, trouble);
    }
    let (text_a, text_b) = match (std::str::from_utf8(bytes_a), std::str::from_utf8(bytes_b)) {
        (Ok(sa), Ok(sb)) => (sa.to_string(), sb.to_string()),
        _ => (
            crate::vfs::bytes_to_stream_string(bytes_a),
            crate::vfs::bytes_to_stream_string(bytes_b),
        ),
    };
    let (mut d_out, differed) = diff_two_texts(label_a, label_b, &text_a, &text_b, opts);
    if incomplete_ed && !differed && opts.report_identical {
        d_out.clear();
    }
    if nested && !opts.brief && (differed || format == DiffFormat::SideBySide) {
        let mut hdr = String::from("diff");
        for oa in &opts.option_args {
            hdr.push(' ');
            hdr.push_str(&quote_diff_arg(oa));
        }
        hdr.push(' ');
        hdr.push_str(&quote_diff_arg(label_a));
        hdr.push(' ');
        hdr.push_str(&quote_diff_arg(label_b));
        hdr.push('\n');
        d_out.insert_str(0, &hdr);
    }
    (d_out, differed, trouble)
}

#[allow(clippy::too_many_arguments)]
fn diff_dirs_recursive(
    disp_a: &str,
    disp_b: &str,
    full_a: &str,
    full_b: &str,
    opts: &DiffOpts,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
    out: &mut String,
    stderr: &mut String,
    any_diff: &mut bool,
    any_trouble: &mut bool,
) {
    let new_file = opts.new_file;
    let unidir_new_file = opts.unidir_new_file;
    let mut map: BTreeMap<String, (Option<String>, Option<String>)> = BTreeMap::new();
    for n in directory_names(fs, budget, full_a).unwrap_or_default() {
        let key = if opts.ignore_file_name_case {
            n.to_ascii_lowercase()
        } else {
            n.clone()
        };
        let entry = map.entry(key).or_insert((None, None));
        if entry.0.is_none() {
            entry.0 = Some(n);
        }
    }
    for n in directory_names(fs, budget, full_b).unwrap_or_default() {
        let key = if opts.ignore_file_name_case {
            n.to_ascii_lowercase()
        } else {
            n.clone()
        };
        let entry = map.entry(key).or_insert((None, None));
        if entry.1.is_none() {
            entry.1 = Some(n);
        }
    }
    for (_key, (left_opt, right_opt)) in map {
        let name_a = left_opt.as_deref().or(right_opt.as_deref()).unwrap_or("");
        let name_b = right_opt.as_deref().or(left_opt.as_deref()).unwrap_or("");
        if let Some(ref sf) = opts.starting_file {
            let cmp_ok = if opts.ignore_file_name_case {
                name_a.to_ascii_lowercase() >= sf.to_ascii_lowercase()
            } else {
                name_a >= sf.as_str()
            };
            if !cmp_ok {
                continue;
            }
        }
        if opts
            .excludes
            .iter()
            .any(|p| diff_glob_matches(p, name_a) || diff_glob_matches(p, name_b))
        {
            continue;
        }
        let ca = if full_a == "/" {
            format!("/{name_a}")
        } else {
            format!("{full_a}/{name_a}")
        };
        let cb = if full_b == "/" {
            format!("/{name_b}")
        } else {
            format!("{full_b}/{name_b}")
        };
        let da = format!("{}/{name_a}", disp_a.trim_end_matches('/'));
        let db = format!("{}/{name_b}", disp_b.trim_end_matches('/'));
        let sym_a = read_link_operand(fs, budget, &ca).ok();
        let sym_b = read_link_operand(fs, budget, &cb).ok();
        if opts.no_deref && (sym_a.is_some() || sym_b.is_some()) {
            if sym_a != sym_b {
                *any_diff = true;
                out.push_str(&format!("Symbolic links {da} and {db} differ\n"));
            }
            continue;
        }
        let ex_a = left_opt.is_some() && (super::operand_stat(fs, budget, &ca, true).is_ok() || sym_a.is_some());
        let ex_b = right_opt.is_some() && (super::operand_stat(fs, budget, &cb, true).is_ok() || sym_b.is_some());
        if ex_a && !ex_b {
            *any_diff = true;
            if new_file {
                if super::operand_stat(fs, budget, &ca, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
                    let mut rels = Vec::new();
                    collect_rel_files(&ca, "", fs, budget, &mut rels);
                    for r in rels {
                        let fa = format!("{ca}/{r}");
                        let l_a = format!("{da}/{r}");
                        let txt = super::collect_operand(fs, budget, &fa)
                            .map(|b| String::from_utf8_lossy(&b).into_owned())
                            .unwrap_or_default();
                        let ls: Vec<&str> = txt.lines().collect();
                        out.push_str(&format!(
                            "--- {l_a}\n+++ /dev/null\n@@ -1,{} +0,0 @@\n",
                            ls.len()
                        ));
                        for l in ls {
                            out.push_str(&format!("-{l}\n"));
                        }
                    }
                } else {
                    let txt = super::collect_operand(fs, budget, &ca)
                        .map(|b| String::from_utf8_lossy(&b).into_owned())
                        .unwrap_or_default();
                    let ls: Vec<&str> = txt.lines().collect();
                    out.push_str(&format!(
                        "--- {da}\n+++ /dev/null\n@@ -1,{} +0,0 @@\n",
                        ls.len()
                    ));
                    for l in ls {
                        out.push_str(&format!("-{l}\n"));
                    }
                }
            } else {
                out.push_str(&format!(
                    "Only in {}: {name_a}\n",
                    disp_a.trim_end_matches('/')
                ));
            }
        } else if !ex_a && ex_b {
            *any_diff = true;
            if new_file || unidir_new_file {
                if super::operand_stat(fs, budget, &cb, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
                    let mut rels = Vec::new();
                    collect_rel_files(&cb, "", fs, budget, &mut rels);
                    for r in rels {
                        let fb = format!("{cb}/{r}");
                        let l_b = format!("{db}/{r}");
                        let txt = super::collect_operand(fs, budget, &fb)
                            .map(|b| String::from_utf8_lossy(&b).into_owned())
                            .unwrap_or_default();
                        let ls: Vec<&str> = txt.lines().collect();
                        out.push_str(&format!(
                            "--- /dev/null\n+++ {l_b}\n@@ -0,0 +1,{} @@\n",
                            ls.len()
                        ));
                        for l in ls {
                            out.push_str(&format!("+{l}\n"));
                        }
                    }
                } else {
                    let txt = super::collect_operand(fs, budget, &cb)
                        .map(|b| String::from_utf8_lossy(&b).into_owned())
                        .unwrap_or_default();
                    let ls: Vec<&str> = txt.lines().collect();
                    out.push_str(&format!(
                        "--- /dev/null\n+++ {db}\n@@ -0,0 +1,{} @@\n",
                        ls.len()
                    ));
                    for l in ls {
                        out.push_str(&format!("+{l}\n"));
                    }
                }
            } else {
                out.push_str(&format!(
                    "Only in {}: {name_b}\n",
                    disp_b.trim_end_matches('/')
                ));
            }
        } else if super::operand_stat(fs, budget, &ca, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) != super::operand_stat(fs, budget, &cb, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            *any_diff = true;
            let type_desc = |p: &str| -> &'static str {
                if super::operand_stat(fs, budget, p, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
                    "directory"
                } else if super::collect_operand(fs, budget, p).map(|b| b.is_empty()).unwrap_or(false) {
                    "regular empty file"
                } else {
                    "regular file"
                }
            };
            out.push_str(&format!(
                "File {da} is a {} while file {db} is a {}\n",
                type_desc(&ca),
                type_desc(&cb)
            ));
        } else if super::operand_stat(fs, budget, &ca, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) && super::operand_stat(fs, budget, &cb, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            if opts.recursive {
                let mut child_opts = opts.clone();
                child_opts.starting_file = None;
                diff_dirs_recursive(
                    &da,
                    &db,
                    &ca,
                    &cb,
                    &child_opts,
                    fs, budget,
                    out,
                    stderr,
                    any_diff,
                    any_trouble,
                );
            } else {
                out.push_str(&format!("Common subdirectories: {da} and {db}\n"));
            }
        } else {
            let ba = super::collect_operand(fs, budget, &ca).unwrap_or_default();
            let bb = super::collect_operand(fs, budget, &cb).unwrap_or_default();
            let la = opts.labels.first().map(|s| s.as_str()).unwrap_or(&da);
            let lb = opts.labels.get(1).map(|s| s.as_str()).unwrap_or(&db);
            let (d_out, differed, tr) =
                diff_two_byte_inputs(&da, &db, la, lb, &ba, &bb, true, opts, stderr);
            if differed {
                *any_diff = true;
            }
            if tr {
                *any_trouble = true;
            }
            out.push_str(&d_out);
        }
    }
}

fn cmd_diff(command: &str, args: &[String], stdin: &str, cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut opts = DiffOpts {
        width: 130,
        ..Default::default()
    };
    let mut from_file: Option<String> = None;
    let mut to_file: Option<String> = None;
    let mut files = Vec::new();
    let mut exclude_files = Vec::new();
    let mut selected_format: Option<DiffFormat> = None;
    let mut explicit_ctx_width: Option<usize> = None;
    let mut legacy_context: Option<usize> = None;
    let mut operands_only = false;

    let select_format =
        |fmt: DiffFormat, sel: &mut Option<DiffFormat>, o: &mut DiffOpts| -> Result<(), String> {
            if let Some(prev) = *sel
                && prev != fmt
            {
                return Err("diff: conflicting output format options\n".to_string());
            }
            *sel = Some(fmt);
            o.format = Some(fmt);
            Ok(())
        };

    let parse_ctx_len = |val: &str| -> Result<usize, String> {
        let trimmed = val.trim_start_matches([' ', '\t', '\n', '\x0b', '\x0c', '\r']);
        if trimmed.is_empty() {
            return Ok(0);
        }
        let digits = trimmed.strip_prefix('+').unwrap_or(trimmed);
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("diff: invalid context length: {val}\n"));
        }
        match digits.parse::<u64>() {
            Ok(n) => Ok(n.min(9_007_199_254_740_991).min(usize::MAX as u64) as usize),
            Err(_) => Ok(usize::MAX),
        }
    };

    let parse_width = |val: &str| -> Result<usize, String> {
        let w = parse_ctx_len(val)?;
        if w < 1 {
            return Err(format!("diff: invalid width: {val}\n"));
        }
        Ok(w)
    };

    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !operands_only && a == "--" {
            operands_only = true;
            i += 1;
            continue;
        }
        if operands_only || a == "-" || !a.starts_with('-') {
            files.push(a.clone());
            i += 1;
            continue;
        }
        let opt_start = i;
        if command == "zdiff" && matches!(a.as_str(), "--help" | "--version") {
            return ok_out(if a == "--help" {
                "Usage: zdiff [OPTION]... FILE1 [FILE2]\nCompare gzip or plain files using diff options.\nWith one compressed file, compare it with the raw file obtained by removing its suffix.\nExit status: 0 if equal, 1 if different, 2 on error.\n"
            } else {
                "zdiff (safe-bash)\n"
            });
        }
        match a.as_str() {
            _ if matches!(
                a.split_once('=').map_or(a.as_str(), |(name, _)| name),
                "--old-line-format" | "--new-line-format" | "--unchanged-line-format"
            ) => {
                let (name, value) = if let Some((name, value)) = a.split_once('=') {
                    (name, value)
                } else {
                    i += 1;
                    let Some(value) = args.get(i) else {
                        return err_out(&format!("diff: {a} requires an argument\n"), 2);
                    };
                    (a.as_str(), value.as_str())
                };
                if let Err(e) =
                    select_format(DiffFormat::CustomLines, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                let target = match name {
                    "--old-line-format" => &mut opts.old_line_format,
                    "--new-line-format" => &mut opts.new_line_format,
                    _ => &mut opts.unchanged_line_format,
                };
                if target.as_ref().is_some_and(|previous| previous != value) {
                    return err_out("diff: conflicting output style options\n", 2);
                }
                *target = Some(value.to_string());
            }
            "--normal" => {
                if let Err(e) = select_format(DiffFormat::Normal, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
            }
            "-u" | "--unified" => {
                if let Err(e) = select_format(DiffFormat::Unified, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                opts.ctx_lines = Some(explicit_ctx_width.unwrap_or(3));
            }
            "-c" | "--context" => {
                if let Err(e) = select_format(DiffFormat::Context, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                opts.ctx_lines = Some(explicit_ctx_width.unwrap_or(3));
            }
            "-e" | "--ed" => {
                if let Err(e) = select_format(DiffFormat::Ed, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
            }
            "-f" | "--forward-ed" => {
                if let Err(e) = select_format(DiffFormat::ForwardEd, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
            }
            "-n" | "--rcs" => {
                if let Err(e) = select_format(DiffFormat::Rcs, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
            }
            "-y" | "--side-by-side" => {
                if let Err(e) =
                    select_format(DiffFormat::SideBySide, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
            }
            "--left-column" => opts.left_column = true,
            "--suppress-common-lines" => opts.suppress_common = true,
            "--no-dereference" => opts.no_deref = true,
            "--strip-trailing-cr" => opts.strip_trailing_cr = true,
            "-a" | "--text" => opts.text = true,
            "--ignore-file-name-case" => opts.ignore_file_name_case = true,
            "--no-ignore-file-name-case" => opts.ignore_file_name_case = false,
            "-d" | "--minimal" | "-l" | "--paginate" | "--color" | "--color=always"
            | "--color=auto" | "--color=never" => {}
            other if other.starts_with("--color=") => {
                let mode = &other["--color=".len()..];
                return err_out(&format!("diff: invalid color: {mode}\n"), 2);
            }
            "-p" | "--show-c-function" => {
                opts.show_c_func = true;
                opts.show_func_regexes.push("^[A-Za-z_$]".to_string());
            }
            "-N" | "--new-file" => opts.new_file = true,
            "-P" | "--unidirectional-new-file" => opts.unidir_new_file = true,
            "-q" | "--brief" => opts.brief = true,
            "-s" | "--report-identical-files" => opts.report_identical = true,
            "-i" | "--ignore-case" => opts.ignore_case = true,
            "-w" | "--ignore-all-space" => opts.ignore_all_space = true,
            "-b" | "--ignore-space-change" => opts.ignore_space_change = true,
            "-E" | "--ignore-tab-expansion" => opts.ignore_tab_expansion = true,
            "-Z" | "--ignore-trailing-space" => opts.ignore_trailing_space = true,
            "-t" | "--expand-tabs" => opts.expand_tabs = true,
            "-T" | "--initial-tab" => opts.initial_tab = true,
            "-B" | "--ignore-blank-lines" => opts.ignore_blank_lines = true,
            "-r" | "--recursive" => opts.recursive = true,
            "-U" => {
                if i + 1 >= args.len() {
                    return err_out("diff: -U requires an argument\n", 2);
                }
                if let Err(e) = select_format(DiffFormat::Unified, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                i += 1;
                let w = match parse_ctx_len(&args[i]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
                if let Some(prev) = explicit_ctx_width
                    && prev != w
                {
                    return err_out("diff: conflicting output style options\n", 2);
                }
                explicit_ctx_width = Some(w);
                opts.ctx_lines = Some(w);
            }
            "-C" => {
                if i + 1 >= args.len() {
                    return err_out("diff: -C requires an argument\n", 2);
                }
                if let Err(e) = select_format(DiffFormat::Context, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                i += 1;
                let w = match parse_ctx_len(&args[i]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
                if let Some(prev) = explicit_ctx_width
                    && prev != w
                {
                    return err_out("diff: conflicting output style options\n", 2);
                }
                explicit_ctx_width = Some(w);
                opts.ctx_lines = Some(w);
            }
            "-W" | "--width" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.width = match parse_width(&args[i]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
            }
            "-F" | "--show-function-line" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.show_func_regexes.push(args[i].clone());
            }
            "-S" | "--starting-file" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.starting_file = Some(args[i].clone());
            }
            "-X" | "--exclude-from" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                exclude_files.push(args[i].clone());
            }
            "-D" | "--ifdef" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                if let Err(e) = select_format(DiffFormat::Ifdef, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
                i += 1;
                opts.ifdef_macro = args[i].clone();
            }
            "-L" | "--label" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.labels.push(args[i].clone());
            }
            "-I" | "--ignore-matching-lines" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.ignore_regexes.push(args[i].clone());
            }
            "-x" | "--exclude" => {
                if i + 1 >= args.len() {
                    return err_out(&format!("diff: {a} requires an argument\n"), 2);
                }
                i += 1;
                opts.excludes.push(args[i].clone());
            }
            "--from-file" => {
                if i + 1 >= args.len() {
                    return err_out("diff: --from-file requires an argument\n", 2);
                }
                i += 1;
                from_file = Some(args[i].clone());
            }
            "--to-file" => {
                if i + 1 >= args.len() {
                    return err_out("diff: --to-file requires an argument\n", 2);
                }
                i += 1;
                to_file = Some(args[i].clone());
            }
            _ if a.starts_with("--label=") => {
                opts.labels.push(a["--label=".len()..].to_string());
            }
            _ if a.starts_with("--ignore-matching-lines=") => {
                opts.ignore_regexes
                    .push(a["--ignore-matching-lines=".len()..].to_string());
            }
            _ if a.starts_with("--show-function-line=") => {
                opts.show_func_regexes
                    .push(a["--show-function-line=".len()..].to_string());
            }
            _ if a.starts_with("--width=") => {
                opts.width = match parse_width(&a["--width=".len()..]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
            }
            _ if a.starts_with("--ifdef=") => {
                if let Err(e) = select_format(DiffFormat::Ifdef, &mut selected_format, &mut opts) {
                    return err_out(&e, 2);
                }
                opts.ifdef_macro = a["--ifdef=".len()..].to_string();
            }
            _ if a.starts_with("--exclude=") => {
                opts.excludes.push(a["--exclude=".len()..].to_string());
            }
            _ if a.starts_with("--exclude-from=") => {
                exclude_files.push(a["--exclude-from=".len()..].to_string());
            }
            _ if a.starts_with("--starting-file=") => {
                opts.starting_file = Some(a["--starting-file=".len()..].to_string());
            }
            _ if a.starts_with("--from-file=") => {
                from_file = Some(a["--from-file=".len()..].to_string());
            }
            _ if a.starts_with("--to-file=") => {
                to_file = Some(a["--to-file=".len()..].to_string());
            }
            _ if a.starts_with("--unified=") => {
                if let Err(e) = select_format(DiffFormat::Unified, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                let w = match parse_ctx_len(&a["--unified=".len()..]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
                if let Some(prev) = explicit_ctx_width
                    && prev != w
                {
                    return err_out("diff: conflicting output style options\n", 2);
                }
                explicit_ctx_width = Some(w);
                opts.ctx_lines = Some(w);
            }
            _ if a.starts_with("--context=") => {
                if let Err(e) = select_format(DiffFormat::Context, &mut selected_format, &mut opts)
                {
                    return err_out(&e, 2);
                }
                let w = match parse_ctx_len(&a["--context=".len()..]) {
                    Ok(v) => v,
                    Err(e) => return err_out(&e, 2),
                };
                if let Some(prev) = explicit_ctx_width
                    && prev != w
                {
                    return err_out("diff: conflicting output style options\n", 2);
                }
                explicit_ctx_width = Some(w);
                opts.ctx_lines = Some(w);
            }
            _ if a.starts_with("--") => {
                return err_out(&format!("diff: unsupported option: {a}\n"), 2);
            }
            _ if a.starts_with('-') && a != "-" => {
                let mut prev_digit = false;
                for (byte_off, ch) in a[1..].char_indices() {
                    if ch.is_ascii_digit() {
                        let d = (ch as u8 - b'0') as usize;
                        legacy_context = Some(if prev_digit {
                            legacy_context
                                .unwrap_or(0)
                                .saturating_mul(10)
                                .saturating_add(d)
                        } else {
                            d
                        });
                        prev_digit = true;
                        continue;
                    }
                    prev_digit = false;
                    match ch {
                        'u' => {
                            if let Err(e) =
                                select_format(DiffFormat::Unified, &mut selected_format, &mut opts)
                            {
                                return err_out(&e, 2);
                            }
                            opts.ctx_lines = Some(explicit_ctx_width.unwrap_or(3));
                        }
                        'c' => {
                            if let Err(e) =
                                select_format(DiffFormat::Context, &mut selected_format, &mut opts)
                            {
                                return err_out(&e, 2);
                            }
                            opts.ctx_lines = Some(explicit_ctx_width.unwrap_or(3));
                        }
                        'e' => {
                            if let Err(e) =
                                select_format(DiffFormat::Ed, &mut selected_format, &mut opts)
                            {
                                return err_out(&e, 2);
                            }
                        }
                        'f' => {
                            if let Err(e) =
                                select_format(DiffFormat::ForwardEd, &mut selected_format, &mut opts)
                            {
                                return err_out(&e, 2);
                            }
                        }
                        'n' => {
                            if let Err(e) =
                                select_format(DiffFormat::Rcs, &mut selected_format, &mut opts)
                            {
                                return err_out(&e, 2);
                            }
                        }
                        'y' => {
                            if let Err(e) = select_format(
                                DiffFormat::SideBySide,
                                &mut selected_format,
                                &mut opts,
                            ) {
                                return err_out(&e, 2);
                            }
                        }
                        'a' => opts.text = true,
                        'd' | 'l' => {}
                        'N' => opts.new_file = true,
                        'P' => opts.unidir_new_file = true,
                        'r' => opts.recursive = true,
                        'q' => opts.brief = true,
                        's' => opts.report_identical = true,
                        'i' => opts.ignore_case = true,
                        'w' => opts.ignore_all_space = true,
                        'b' => opts.ignore_space_change = true,
                        'E' => opts.ignore_tab_expansion = true,
                        'Z' => opts.ignore_trailing_space = true,
                        't' => opts.expand_tabs = true,
                        'T' => opts.initial_tab = true,
                        'B' => opts.ignore_blank_lines = true,
                        'p' => {
                            opts.show_c_func = true;
                            opts.show_func_regexes.push("^[A-Za-z_$]".to_string());
                        }
                        'U' | 'C' | 'L' | 'W' | 'D' | 'I' | 'F' | 'x' | 'X' | 'S' => {
                            let rest = &a[1 + byte_off + ch.len_utf8()..];
                            let param = if !rest.is_empty() {
                                rest.to_string()
                            } else if i + 1 < args.len() {
                                i += 1;
                                args[i].clone()
                            } else {
                                return err_out(&format!("diff: -{ch} requires an argument\n"), 2);
                            };
                            match ch {
                                'U' => {
                                    if let Err(e) = select_format(
                                        DiffFormat::Unified,
                                        &mut selected_format,
                                        &mut opts,
                                    ) {
                                        return err_out(&e, 2);
                                    }
                                    let w = match parse_ctx_len(&param) {
                                        Ok(v) => v,
                                        Err(e) => return err_out(&e, 2),
                                    };
                                    if let Some(prev) = explicit_ctx_width
                                        && prev != w
                                    {
                                        return err_out(
                                            "diff: conflicting output style options\n",
                                            2,
                                        );
                                    }
                                    explicit_ctx_width = Some(w);
                                    opts.ctx_lines = Some(w);
                                }
                                'C' => {
                                    if let Err(e) = select_format(
                                        DiffFormat::Context,
                                        &mut selected_format,
                                        &mut opts,
                                    ) {
                                        return err_out(&e, 2);
                                    }
                                    let w = match parse_ctx_len(&param) {
                                        Ok(v) => v,
                                        Err(e) => return err_out(&e, 2),
                                    };
                                    if let Some(prev) = explicit_ctx_width
                                        && prev != w
                                    {
                                        return err_out(
                                            "diff: conflicting output style options\n",
                                            2,
                                        );
                                    }
                                    explicit_ctx_width = Some(w);
                                    opts.ctx_lines = Some(w);
                                }
                                'L' => opts.labels.push(param),
                                'W' => {
                                    opts.width = match parse_width(&param) {
                                        Ok(v) => v,
                                        Err(e) => return err_out(&e, 2),
                                    };
                                }
                                'D' => {
                                    if let Err(e) = select_format(
                                        DiffFormat::Ifdef,
                                        &mut selected_format,
                                        &mut opts,
                                    ) {
                                        return err_out(&e, 2);
                                    }
                                    opts.ifdef_macro = param;
                                }
                                'I' => opts.ignore_regexes.push(param),
                                'F' => opts.show_func_regexes.push(param),
                                'x' => opts.excludes.push(param),
                                'X' => exclude_files.push(param),
                                'S' => opts.starting_file = Some(param),
                                _ => {}
                            }
                            break;
                        }
                        other => {
                            return err_out(&format!("diff: unsupported option: -{other}\n"), 2);
                        }
                    }
                }
            }
            _ => files.push(a.clone()),
        }
        opts.option_args.extend_from_slice(&args[opt_start..=i]);
        i += 1;
    }

    if let Some(lc) = legacy_context
        && matches!(opts.format, Some(DiffFormat::Unified | DiffFormat::Context))
    {
        opts.ctx_lines = Some(explicit_ctx_width.map_or(lc, |ew| ew.max(lc)));
    }
    if opts.labels.len() > 2 {
        return err_out("diff: at most two labels are supported\n", 2);
    }
    if command == "zdiff" {
        if from_file.is_some() || to_file.is_some() || opts.recursive || !exclude_files.is_empty() {
            return err_out("zdiff: directory comparison options are unsupported\n", 2);
        }
        let [a, b] = match zcompare::read_pair(command, &mut files, stdin, cwd, fs, budget) {
            Ok(bytes) => bytes,
            Err(error) => return err_out(&error, 2),
        };
        let mut stderr = String::new();
        let (stdout, different, trouble) = diff_two_byte_inputs(
            &files[0],
            &files[1],
            opts.labels.first().unwrap_or(&files[0]),
            opts.labels.get(1).unwrap_or(&files[1]),
            &a,
            &b,
            false,
            &opts,
            &mut stderr,
        );
        return BuiltinOutcome {
            stdout,
            stderr,
            exit_code: if trouble { 2 } else { i32::from(different) },
        };
    }
    if from_file.is_some() && to_file.is_some() {
        return err_out(
            "diff: --from-file and --to-file may not both be specified\n",
            2,
        );
    }
    if from_file.is_some() || to_file.is_some() {
        if files.is_empty() {
            return err_out("diff: expected at least one file or directory\n", 2);
        }
    } else if files.len() != 2 {
        return err_out("diff: expected two files or directories\n", 2);
    }

    let has_bad_name =
        |s: &str| s.is_empty() || s.chars().any(|c| matches!(c, '\0' | '\r' | '\n' | '\t'));
    let has_ctrl_char = |s: &str| s.chars().any(|c| matches!(c, '\0' | '\r' | '\n' | '\t'));
    if files.iter().any(|s| has_bad_name(s))
        || from_file.as_deref().is_some_and(has_bad_name)
        || to_file.as_deref().is_some_and(has_bad_name)
        || opts.labels.iter().any(|s| has_ctrl_char(s))
    {
        return err_out(
            "diff: empty names or control characters in filenames/labels are unsupported\n",
            2,
        );
    }

    for exf in exclude_files {
        let full = absolute_operand(cwd, &exf);
        if super::operand_stat(fs, budget, &full, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory) {
            return err_out(
                "diff: diff input requires identity-checked retained reads\n",
                2,
            );
        }
        if let Ok(bytes) = super::collect_operand(fs, budget, &full) {
            let txt = String::from_utf8_lossy(&bytes);
            for line in txt.lines() {
                if !line.is_empty() {
                    opts.excludes.push(line.to_string());
                }
            }
        } else {
            return err_out(
                "diff: diff input requires identity-checked retained reads\n",
                2,
            );
        }
    }

    if from_file.is_some() || to_file.is_some() {
        let mut pairs = Vec::new();
        if let Some(ref ff) = from_file {
            for f in &files {
                pairs.push((ff.clone(), f.clone()));
            }
        } else if let Some(ref tf) = to_file {
            for f in &files {
                pairs.push((f.clone(), tf.clone()));
            }
        }
        let mut total_out = String::new();
        let mut total_err = String::new();
        let mut any_diff = false;
        let mut any_trouble = false;
        for (fa, fb) in pairs {
            let ba = if fa == "-" {
                crate::vfs::stream_string_to_bytes(stdin)
            } else {
                match super::collect_operand(fs, budget, &absolute_operand(cwd, &fa)) {
                    Ok(b) => b,
                    Err(_) => {
                        total_err.push_str(&format!("diff: {fa}: No such file or directory\n"));
                        any_trouble = true;
                        continue;
                    }
                }
            };
            let bb = if fb == "-" {
                crate::vfs::stream_string_to_bytes(stdin)
            } else {
                match super::collect_operand(fs, budget, &absolute_operand(cwd, &fb)) {
                    Ok(b) => b,
                    Err(_) => {
                        total_err.push_str(&format!("diff: {fb}: No such file or directory\n"));
                        any_trouble = true;
                        continue;
                    }
                }
            };
            let la = opts.labels.first().unwrap_or(&fa);
            let lb = opts.labels.get(1).unwrap_or(&fb);
            let (o, d, tr) =
                diff_two_byte_inputs(&fa, &fb, la, lb, &ba, &bb, false, &opts, &mut total_err);
            if d {
                any_diff = true;
            }
            if tr {
                any_trouble = true;
            }
            total_out.push_str(&o);
        }
        return BuiltinOutcome {
            stdout: total_out,
            stderr: total_err,
            exit_code: if any_trouble {
                2
            } else if any_diff {
                1
            } else {
                0
            },
        };
    }

    let mut full_a = absolute_operand(cwd, &files[0]);
    let mut full_b = absolute_operand(cwd, &files[1]);
    let is_dir_a = files[0] != "-" && super::operand_stat(fs, budget, &full_a, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory);
    let is_dir_b = files[1] != "-" && super::operand_stat(fs, budget, &full_b, true).is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory);
    if matches!(opts.format, Some(DiffFormat::Ifdef)) && (is_dir_a || is_dir_b) {
        return err_out("diff: -D option not supported with directories\n", 2);
    }
    if (files[0] == "-" && is_dir_b) || (files[1] == "-" && is_dir_a) {
        return err_out("diff: cannot compare stdin with a directory\n", 2);
    }
    if files[0] != "-" && files[1] != "-" {
        if is_dir_a && is_dir_b {
            let mut out = String::new();
            let mut stderr = String::new();
            let mut any_diff = false;
            let mut any_trouble = false;
            diff_dirs_recursive(
                &files[0],
                &files[1],
                &full_a,
                &full_b,
                &opts,
                fs, budget,
                &mut out,
                &mut stderr,
                &mut any_diff,
                &mut any_trouble,
            );
            return BuiltinOutcome {
                stdout: out,
                stderr,
                exit_code: if any_trouble {
                    2
                } else if any_diff {
                    1
                } else {
                    0
                },
            };
        } else if !is_dir_a && is_dir_b {
            let base = files[0].rsplit('/').next().unwrap_or(&files[0]).to_string();
            files[1] = format!("{}/{base}", files[1].trim_end_matches('/'));
            full_b = absolute_operand(cwd, &files[1]);
        } else if is_dir_a && !is_dir_b {
            let base = files[1].rsplit('/').next().unwrap_or(&files[1]).to_string();
            files[0] = format!("{}/{base}", files[0].trim_end_matches('/'));
            full_a = absolute_operand(cwd, &files[0]);
        }
    }
    let raw_a = if files[0] == "-" {
        Some(crate::vfs::stream_string_to_bytes(stdin))
    } else {
        super::collect_operand(fs, budget, &full_a).ok()
    };
    let raw_b = if files[1] == "-" {
        Some(crate::vfs::stream_string_to_bytes(stdin))
    } else {
        super::collect_operand(fs, budget, &full_b).ok()
    };
    if raw_a.is_none() && raw_b.is_none() {
        return err_out(
            &format!(
                "diff: {}: No such file or directory\ndiff: {}: No such file or directory\n",
                files[0], files[1]
            ),
            2,
        );
    }
    let treat_missing_a = raw_a.is_none() && (opts.new_file || opts.unidir_new_file);
    let treat_missing_b = raw_b.is_none() && opts.new_file;
    if (raw_a.is_none() && !treat_missing_a) || (raw_b.is_none() && !treat_missing_b) {
        let mut missing_err = String::new();
        if raw_a.is_none() && !treat_missing_a {
            missing_err.push_str(&format!("diff: {}: No such file or directory\n", files[0]));
        }
        if raw_b.is_none() && !treat_missing_b {
            missing_err.push_str(&format!("diff: {}: No such file or directory\n", files[1]));
        }
        return err_out(&missing_err, 2);
    }
    let default_label_a = if raw_a.is_none() {
        "/dev/null"
    } else {
        files[0].as_str()
    };
    let default_label_b = if raw_b.is_none() {
        "/dev/null"
    } else {
        files[1].as_str()
    };
    let bytes_a = raw_a.unwrap_or_default();
    let bytes_b = raw_b.unwrap_or_default();

    let mut stderr = String::new();
    let (out, differed, trouble) = diff_two_byte_inputs(
        &files[0],
        &files[1],
        opts.labels.first().map_or(default_label_a, |s| s.as_str()),
        opts.labels.get(1).map_or(default_label_b, |s| s.as_str()),
        &bytes_a,
        &bytes_b,
        false,
        &opts,
        &mut stderr,
    );

    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code: if trouble {
            2
        } else if differed {
            1
        } else {
            0
        },
    }
}

enum DiffEdit {
    Keep(usize),
    Delete(usize),
    Insert(usize),
}

fn compute_lcs_edits(a: &[String], b: &[String]) -> Vec<DiffEdit> {
    let n = a.len();
    let m = b.len();
    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if a[i] == b[j] {
                1 + dp[i + 1][j + 1]
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let mut edits = Vec::new();
    let mut i = 0usize;
    let mut j = 0usize;
    while i < n && j < m {
        if a[i] == b[j] {
            edits.push(DiffEdit::Keep(i));
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            edits.push(DiffEdit::Delete(i));
            i += 1;
        } else {
            edits.push(DiffEdit::Insert(j));
            j += 1;
        }
    }
    while i < n {
        edits.push(DiffEdit::Delete(i));
        i += 1;
    }
    while j < m {
        edits.push(DiffEdit::Insert(j));
        j += 1;
    }
    edits
}

#[derive(Clone, Default)]
struct PatchOpts {
    strip: Option<usize>,
    reverse: bool,
    silent: bool,
    dry_run: bool,
    always_backup: bool,
    backup_if_mismatch: bool,
    posix: bool,
    reject_format: Option<String>,
    was_context_diff: bool,
    was_normal_diff: bool,
    strip_cr: bool,
    backup_suffix: String,
    backup_prefix: Option<String>,
    backup_basename_prefix: Option<String>,
    version_control: Option<String>,
    remove_empty: bool,
    ignore_ws: bool,
    fuzz: usize,
    forward_only: bool,
    force: bool,
    merge_mode: bool,
    merge_diff3: bool,
    atomic: bool,
    ifdef_guard: Option<String>,
    work_cwd: String,
}

fn decode_patch_header_path(raw_line: &str) -> Result<(String, bool), BuiltinOutcome> {
    let invalid = || err_out("patch: invalid UTF-8 or NUL in filename\n", 2);
    // Bodies use the shell's reversible byte representation; filenames still
    // belong to the filesystem's UTF-8 path domain.
    let raw_line = crate::vfs::stream_utf8(raw_line).map_err(|_| invalid())?;
    let is_epoch = raw_line.split_once('\t').is_some_and(|(_, ts)| {
        let t = ts.trim();
        t.starts_with("1970-01-01 00:00:00") || t.starts_with("1969-12-31 ")
    });
    let trimmed = raw_line.trim_start();
    let decoded = if let Some(rest) = trimmed.strip_prefix('"') {
        let mut bytes = Vec::new();
        let chars: Vec<char> = rest.chars().collect();
        let mut idx = 0usize;
        while idx < chars.len() {
            let ch = chars[idx];
            idx += 1;
            if ch == '"' {
                break;
            }
            if ch == '\\' && idx < chars.len() {
                let esc = chars[idx];
                idx += 1;
                if ('0'..='7').contains(&esc)
                    && idx + 1 < chars.len()
                    && ('0'..='7').contains(&chars[idx])
                    && ('0'..='7').contains(&chars[idx + 1])
                {
                    let oct_s: String = [esc, chars[idx], chars[idx + 1]].iter().collect();
                    idx += 2;
                    if let Ok(b) = u8::from_str_radix(&oct_s, 8) {
                        bytes.push(b);
                        continue;
                    }
                }
                match esc {
                    'a' => bytes.push(7),
                    'b' => bytes.push(8),
                    't' => bytes.push(9),
                    'n' => bytes.push(10),
                    'v' => bytes.push(11),
                    'f' => bytes.push(12),
                    'r' => bytes.push(13),
                    '"' => bytes.push(b'"'),
                    '\\' => bytes.push(b'\\'),
                    other => {
                        let mut buf = [0u8; 4];
                        bytes.extend_from_slice(other.encode_utf8(&mut buf).as_bytes());
                    }
                }
            } else {
                let mut buf = [0u8; 4];
                bytes.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
            }
        }
        String::from_utf8(bytes).map_err(|_| invalid())?
    } else if let Some((before_tab, _)) = trimmed.split_once('\t') {
        before_tab.trim_end().to_string()
    } else {
        trimmed.split_whitespace().next().unwrap_or("").to_string()
    };
    if decoded.contains('\0') {
        return Err(invalid());
    }
    Ok((crate::vfs::shell_text(&decoded).into_owned(), is_epoch))
}

fn context_range_to_unified(r: &str) -> String {
    let r = r.trim();
    if let Some((s_str, e_str)) = r.split_once(',')
        && let (Ok(s), Ok(e)) = (s_str.trim().parse::<usize>(), e_str.trim().parse::<usize>())
    {
        let count = if s == 0 { 0 } else { e.saturating_sub(s) + 1 };
        format!("{s},{count}")
    } else if let Ok(s) = r.parse::<usize>() {
        let count = if s == 0 { 0 } else { 1 };
        format!("{s},{count}")
    } else {
        r.to_string()
    }
}

fn convert_context_diff_to_unified(text: &str) -> String {
    if !text.contains("***************") {
        return text.to_string();
    }
    let mut out = String::new();
    let lines: Vec<&str> = text
        .split_terminator('\n')
        .map(|line| {
            if line.starts_with("*** ") || line.starts_with("--- ") {
                line.strip_suffix('\r').unwrap_or(line)
            } else {
                line
            }
        })
        .collect();
    let mut i = 0usize;
    while i < lines.len() {
        if let Some(a_hdr) = lines[i].strip_prefix("*** ")
            && !a_hdr.ends_with("****")
        {
            out.push_str(&format!("--- {a_hdr}\n"));
            if i + 1 < lines.len()
                && let Some(b_hdr) = lines[i + 1].strip_prefix("--- ")
                && !b_hdr.ends_with("----")
            {
                out.push_str(&format!("+++ {b_hdr}\n"));
                i += 2;
                continue;
            }
        }
        if lines[i].starts_with("***************") {
            i += 1;
            if i < lines.len() && lines[i].starts_with("*** ") && lines[i].ends_with("****") {
                let a_range_raw = lines[i]
                    .trim_start_matches('*')
                    .trim_end_matches('*')
                    .trim();
                let a_range = context_range_to_unified(a_range_raw);
                i += 1;
                let mut old_part = Vec::new();
                while i < lines.len()
                    && !(lines[i].starts_with("--- ") && lines[i].ends_with("----"))
                    && !lines[i].starts_with("***************")
                {
                    old_part.push(lines[i]);
                    i += 1;
                }
                let mut b_range = a_range.clone();
                let mut new_part = Vec::new();
                if i < lines.len() && lines[i].starts_with("--- ") && lines[i].ends_with("----") {
                    let b_range_raw = lines[i]
                        .trim_start_matches('-')
                        .trim_end_matches('-')
                        .trim();
                    b_range = context_range_to_unified(b_range_raw);
                    i += 1;
                    while i < lines.len()
                        && !lines[i].starts_with("***************")
                        && !lines[i].starts_with("*** ")
                    {
                        new_part.push(lines[i]);
                        i += 1;
                    }
                }
                if old_part.is_empty() {
                    old_part = new_part
                        .iter()
                        .copied()
                        .filter(|l| l.starts_with("  "))
                        .collect();
                } else if new_part.is_empty() {
                    new_part = old_part
                        .iter()
                        .copied()
                        .filter(|l| l.starts_with("  "))
                        .collect();
                }
                out.push_str(&format!("@@ -{a_range} +{b_range} @@\n"));
                let mut oi = 0usize;
                let mut ni = 0usize;
                while oi < old_part.len() || ni < new_part.len() {
                    let ol = old_part.get(oi).copied().unwrap_or("");
                    let nl = new_part.get(ni).copied().unwrap_or("");
                    if let Some(c) = ol.strip_prefix("  ")
                        && nl.starts_with("  ")
                    {
                        out.push_str(&format!(" {c}\n"));
                        oi += 1;
                        ni += 1;
                    } else if let Some(d) = ol.strip_prefix("- ").or_else(|| ol.strip_prefix("! "))
                    {
                        out.push_str(&format!("-{d}\n"));
                        oi += 1;
                    } else if let Some(a) = nl.strip_prefix("+ ").or_else(|| nl.strip_prefix("! "))
                    {
                        out.push_str(&format!("+{a}\n"));
                        ni += 1;
                    } else if oi < old_part.len() {
                        if let Some(c) = ol.strip_prefix("  ") {
                            out.push_str(&format!(" {c}\n"));
                        }
                        oi += 1;
                    } else {
                        if let Some(c) = nl.strip_prefix("  ") {
                            out.push_str(&format!(" {c}\n"));
                        }
                        ni += 1;
                    }
                }
                continue;
            }
        }
        out.push_str(lines[i]);
        out.push('\n');
        i += 1;
    }
    out
}

fn cmd_patch(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut opts = PatchOpts {
        backup_if_mismatch: true,
        fuzz: 2,
        backup_suffix: ".orig".to_string(),
        work_cwd: cwd.to_string(),
        ..Default::default()
    };
    let mut backup_explicit = false;
    let mut fuzz_explicit = false;
    let mut binary = false;
    let mut ed = false;
    let mut input_file: Option<String> = Some("-".to_string());
    let mut output_file: Option<String> = None;
    let mut reject_file: Option<String> = None;
    let mut directory_opt: Option<String> = None;
    let mut operands: Vec<String> = Vec::new();

    let parse_patch_int = |val: &str, label: &str| -> Result<usize, String> {
        if val.is_empty() || !val.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("patch: invalid {label}: {val}\n"));
        }
        match val.parse::<u64>() {
            Ok(n) if n <= 9_007_199_254_740_991 => Ok(n.min(usize::MAX as u64) as usize),
            _ => Err(format!("patch: invalid {label}: {val}\n")),
        }
    };
    let parse_version_control = |val: &str| -> Result<String, String> {
        match val {
            "simple" | "never" => Ok("simple".to_string()),
            "numbered" | "t" => Ok("numbered".to_string()),
            "existing" | "nil" => Ok("existing".to_string()),
            _ => Err(format!("patch: invalid version control: {val}\n")),
        }
    };

    let mut i = 0usize;
    let mut literal = false;
    while i < args.len() {
        let a = &args[i];
        if literal || a == "-" || !a.starts_with('-') {
            operands.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            literal = true;
            i += 1;
            continue;
        }
        if a == "--reverse" {
            opts.reverse = true;
        } else if a == "--silent" || a == "--quiet" {
            opts.silent = true;
        } else if a == "--verbose" {
            opts.silent = false;
        } else if a == "--dry-run" {
            opts.dry_run = true;
        } else if a == "--backup" {
            opts.always_backup = true;
        } else if a == "--backup-if-mismatch" {
            opts.backup_if_mismatch = true;
            backup_explicit = true;
        } else if a == "--no-backup-if-mismatch" {
            opts.backup_if_mismatch = false;
            backup_explicit = true;
        } else if a == "--posix" {
            opts.posix = true;
        } else if a == "--remove-empty-files" {
            opts.remove_empty = true;
        } else if a == "--ignore-whitespace" || a == "--ignore-white-space" {
            opts.ignore_ws = true;
        } else if a == "--forward" {
            opts.forward_only = true;
        } else if a == "--force" {
            opts.force = true;
        } else if a == "--binary" {
            binary = true;
        } else if a == "--ed" {
            ed = true;
        } else if a == "--batch"
            || a == "--set-time"
            || a == "--set-utc"
            || a == "--unified"
            || a == "--context"
            || a == "--normal"
        {
        } else if a == "--atomic" {
            opts.atomic = true;
        } else if a == "--merge" || a.starts_with("--merge=") {
            let style = a.split_once('=').map_or("merge", |(_, v)| v);
            if style != "merge" && style != "diff3" {
                return err_out(&format!("patch: invalid merge style: {style}\n"), 2);
            }
            opts.merge_mode = true;
            opts.merge_diff3 = style == "diff3";
        } else if a.starts_with("--") {
            let (name, eq_val) = match a.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (a.as_str(), None),
            };
            if matches!(
                name,
                "--strip"
                    | "--input"
                    | "--fuzz"
                    | "--reject-file"
                    | "--output"
                    | "--directory"
                    | "--get"
                    | "--suffix"
                    | "--prefix"
                    | "--basename-prefix"
                    | "--version-control"
                    | "--ifdef"
                    | "--quoting-style"
                    | "--reject-format"
                    | "--read-only"
            ) {
                let param = if let Some(v) = eq_val {
                    v
                } else if i + 1 < args.len() {
                    i += 1;
                    args[i].clone()
                } else {
                    return err_out(&format!("patch: {name} requires an argument\n"), 2);
                };
                match name {
                    "--ifdef" => opts.ifdef_guard = Some(param),
                    "--quoting-style" => {
                        if !matches!(
                            param.as_str(),
                            "literal"
                                | "shell"
                                | "shell-always"
                                | "shell-escape"
                                | "shell-escape-always"
                                | "c"
                                | "escape"
                                | "locale"
                                | "clocale"
                        ) {
                            return err_out(&format!("patch: invalid quoting style: {param}\n"), 2);
                        }
                    }
                    "--reject-format" => {
                        if param != "unified" && param != "context" {
                            return err_out(&format!("patch: invalid reject format: {param}\n"), 2);
                        }
                        opts.reject_format = Some(param);
                    }
                    "--read-only" => {
                        if !matches!(param.as_str(), "ignore" | "warn" | "fail") {
                            return err_out(
                                &format!("patch: invalid read-only behavior: {param}\n"),
                                2,
                            );
                        }
                    }
                    "--strip" => match parse_patch_int(&param, "strip count") {
                        Ok(n) => opts.strip = Some(n),
                        Err(e) => return err_out(&e, 2),
                    },
                    "--fuzz" => match parse_patch_int(&param, "fuzz") {
                        Ok(n) => {
                            opts.fuzz = n;
                            fuzz_explicit = true;
                        }
                        Err(e) => return err_out(&e, 2),
                    },
                    "--reject-file" => reject_file = Some(param),
                    "--output" => output_file = Some(param),
                    "--directory" => directory_opt = Some(param),
                    "--suffix" => opts.backup_suffix = param,
                    "--prefix" => opts.backup_prefix = Some(param),
                    "--basename-prefix" => opts.backup_basename_prefix = Some(param),
                    "--version-control" => match parse_version_control(&param) {
                        Ok(vc) => opts.version_control = Some(vc),
                        Err(e) => return err_out(&e, 2),
                    },
                    "--get" => {
                        if param != "0" {
                            return err_out(
                                "patch: version-control acquisition is unsupported; use --get=0\n",
                                2,
                            );
                        }
                    }
                    "--input" => input_file = Some(param),
                    _ => {}
                }
            } else {
                return err_out(&format!("patch: unsupported option: {a}\n"), 2);
            }
        } else {
            for (byte_off, ch) in a[1..].char_indices() {
                match ch {
                    'R' => opts.reverse = true,
                    's' => opts.silent = true,
                    'f' => opts.force = true,
                    'e' => ed = true,
                    't' | 'T' | 'Z' | 'u' | 'c' | 'n' => {}
                    'b' => opts.always_backup = true,
                    'N' => opts.forward_only = true,
                    'E' => opts.remove_empty = true,
                    'l' => opts.ignore_ws = true,
                    'p' | 'i' | 'F' | 'r' | 'o' | 'd' | 'g' | 'z' | 'B' | 'Y' | 'V' | 'D' => {
                        let rest = &a[1 + byte_off + ch.len_utf8()..];
                        let param = if !rest.is_empty() {
                            rest.to_string()
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out(&format!("patch: -{ch} requires an argument\n"), 2);
                        };
                        match ch {
                            'D' => opts.ifdef_guard = Some(param),
                            'p' => match parse_patch_int(&param, "strip count") {
                                Ok(n) => opts.strip = Some(n),
                                Err(e) => return err_out(&e, 2),
                            },
                            'F' => match parse_patch_int(&param, "fuzz") {
                                Ok(n) => {
                                    opts.fuzz = n;
                                    fuzz_explicit = true;
                                }
                                Err(e) => return err_out(&e, 2),
                            },
                            'r' => reject_file = Some(param),
                            'o' => output_file = Some(param),
                            'd' => directory_opt = Some(param),
                            'z' => opts.backup_suffix = param,
                            'B' => opts.backup_prefix = Some(param),
                            'Y' => opts.backup_basename_prefix = Some(param),
                            'V' => match parse_version_control(&param) {
                                Ok(vc) => opts.version_control = Some(vc),
                                Err(e) => return err_out(&e, 2),
                            },
                            'g' => {
                                if param != "0" {
                                    return err_out(
                                        "patch: version-control acquisition is unsupported; use -g0\n",
                                        2,
                                    );
                                }
                            }
                            'i' => input_file = Some(param),
                            _ => {}
                        }
                        break;
                    }
                    other => return err_out(&format!("patch: unsupported option: -{other}\n"), 2),
                }
            }
        }
        i += 1;
    }

    if operands.len() > 2 {
        return err_out(
            "patch: expected at most a target file and a patch input file\n",
            2,
        );
    }
    let target_file = operands.first().cloned();
    if operands.len() == 2 {
        input_file = Some(operands[1].clone());
    }
    let inf_val = input_file.clone().unwrap_or_default();
    if inf_val.is_empty() || inf_val.contains('\0') {
        return err_out("patch: invalid patch input path\n", 2);
    }
    for opt_path in [&output_file, &directory_opt] {
        if let Some(p) = opt_path
            && (p.is_empty() || p.contains('\0'))
        {
            return err_out("patch: invalid patch option path\n", 2);
        }
    }
    if let Some(ref sym) = opts.ifdef_guard
        && (sym.is_empty() || !sym.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
    {
        return err_out("patch: invalid ifdef symbol\n", 2);
    }
    if let Some(ref dir) = directory_opt {
        let resolved_dir = resolve_posix_path(cwd, dir);
        if !super::operand_stat(fs, budget, &resolved_dir, true)
            .is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory)
        {
            return err_out(&format!("patch: not a directory: {dir}\n"), 2);
        }
        opts.work_cwd = resolved_dir;
    }
    if let Some(ref out_p) = output_file
        && out_p != "-"
        && resolve_posix_path(&opts.work_cwd, out_p) == "/dev/null"
    {
        return err_out("patch: /dev/null is not an output file\n", 2);
    }
    if let Some(ref tgt_p) = target_file
        && resolve_posix_path(&opts.work_cwd, tgt_p) == "/dev/null"
    {
        return err_out("patch: /dev/null is not an explicit target\n", 2);
    }
    if let Some(ref rej_p) = reject_file
        && rej_p != "-"
        && resolve_posix_path(&opts.work_cwd, rej_p) == "/dev/null"
    {
        return err_out("patch: /dev/null is not a reject file; use -r -\n", 2);
    }

    if opts.posix && !backup_explicit {
        opts.backup_if_mismatch = false;
    }
    if opts.merge_mode && !fuzz_explicit {
        opts.fuzz = 0;
    }

    let patch_bytes = if let Some(inf) = input_file.filter(|s| s != "-") {
        let full = resolve_posix_path(&opts.work_cwd, &inf);
        if super::operand_stat(fs, budget, &full, true)
            .is_ok_and(|s| s.metadata.kind == crate::vfs::VfsEntryKind::Directory)
        {
            return err_out("patch: patch input must be a regular file\n", 2);
        }
        match super::collect_operand(fs, budget, &full) {
            Ok(b) => b,
            Err(_) => return err_out("patch: patch input must be a regular file\n", 2),
        }
    } else {
        crate::vfs::stream_string_to_bytes(stdin)
    };
    let patch_text = crate::vfs::bytes_to_stream_string(&patch_bytes);
    // A CR in a hunk is file content unless the patch itself uses CRLF throughout.
    opts.strip_cr = !binary
        && patch_text.ends_with("\r\n")
        && patch_text
            .split_terminator('\n')
            .all(|line| line.ends_with('\r'));
    let patch_text = if opts.strip_cr {
        patch_text.replace("\r\n", "\n")
    } else {
        patch_text
    };
    let mut normal_index = None;
    let mut lines = patch_text.split_terminator('\n').peekable();
    while let Some(&line) = lines.peek() {
        if !ed && (line.starts_with("--- ") || line.starts_with("*** ") || line.starts_with("@@ ")) {
            break;
        }
        if let Some(path) = line.strip_prefix("Index: ") {
            let (decoded, _) = match decode_patch_header_path(path) {
                Ok(value) => value,
                Err(error) => return error,
            };
            normal_index = Some(resolve_patch_target_path(
                &decoded,
                opts.strip,
                &opts.work_cwd,
                fs,
                budget,
            ));
            lines.next();
            continue;
        }
        if !line.is_empty() && (ed || patch_ed::command(line, 0).is_some()) {
            ed = true;
            break;
        }
        if normal_diff_ranges(line).is_some() {
            opts.was_normal_diff = true;
            break;
        }
        lines.next();
    }
    if ed {
        return match patch_ed::apply(
            lines,
            target_file.as_deref().or(normal_index.as_deref()),
            output_file.as_deref(),
            &opts,
            fs,
            budget,
        ) {
            Ok(stdout) => ok_out(&stdout),
            Err(error) => err_out(&format!("patch: {error}\n"), 2),
        };
    }
    let normalized_patch = if opts.was_normal_diff {
        if target_file.is_none() && normal_index.is_none() {
            return err_out(
                "patch: **** Only garbage was found in the patch input.\n",
                2,
            );
        }
        match convert_normal_diff_to_unified(lines) {
            Ok(patch) => patch,
            Err(e) => return err_out(e, 2),
        }
    } else {
        normal_index = None;
        opts.was_context_diff = patch_text.contains("***************");
        convert_context_diff_to_unified(&patch_text)
    };

    let mut stdout_patched = String::new();
    match apply_unified_diff(
        &normalized_patch,
        target_file.as_deref().or(normal_index.as_deref()),
        output_file.as_deref(),
        reject_file.as_deref(),
        normal_index.as_deref(),
        &opts,
        fs,
        budget,
        &mut stdout_patched,
    ) {
        Ok((status_msg, had_failure)) => {
            if output_file.as_deref() == Some("-") {
                BuiltinOutcome {
                    stdout: stdout_patched,
                    stderr: status_msg,
                    exit_code: if had_failure { 1 } else { 0 },
                }
            } else {
                BuiltinOutcome {
                    stdout: status_msg,
                    stderr: String::new(),
                    exit_code: if had_failure { 1 } else { 0 },
                }
            }
        }
        Err(error) => error,
    }
}

// A missing parent is retained at its first absent binding. Later directory
// creation advances only that binding; it never reacquires a pathname.
struct PatchTarget<'a> {
    target: crate::vfs::fuse_runtime::FusePublicationTarget<'a>,
    missing: Vec<Vec<u8>>,
    ordinary_write: bool,
}

fn observe_patch_target<'a>(
    fs: &'a dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<PatchTarget<'a>, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = false;
    let mut candidate = path.to_owned();
    let mut missing = Vec::new();
    loop {
        match crate::vfs::fuse_runtime::resolve_fuse_publication_target(
            fs,
            &crate::vfs::stream_string_to_bytes(&candidate),
            &options,
        ) {
            Ok(target) => {
                target.expected_revision()?;
                missing.reverse();
                return Ok(PatchTarget {
                    target,
                    missing,
                    ordinary_write: false,
                });
            }
            Err(error) if error.starts_with("ENOENT:") && candidate != "/" => {
                let (parent, name) = candidate.rsplit_once('/').unwrap_or(("/", &candidate));
                missing.push(crate::vfs::stream_string_to_bytes(name));
                candidate = if parent.is_empty() {
                    "/".into()
                } else {
                    parent.into()
                };
            }
            Err(error) => return Err(error),
        }
    }
}

struct PatchPublications<'a> {
    fs: &'a dyn FuseFileSystem,
    targets: BTreeMap<String, PatchTarget<'a>>,
    acquired: Vec<crate::vfs::fuse::FuseInode>,
}

impl Drop for PatchPublications<'_> {
    fn drop(&mut self) {
        for ino in self.acquired.drain(..).rev() {
            let _ = self.fs.forget(ino, 1);
        }
    }
}

impl<'a> PatchPublications<'a> {
    fn forget(&mut self) -> Result<(), String> {
        let mut errors = Vec::new();
        for value in self.targets.values_mut() {
            if let Err(error) = value.target.forget() {
                errors.push(error);
            }
        }
        for ino in self.acquired.drain(..).rev() {
            if let Err(error) = self.fs.forget(ino, 1) {
                errors.push(error);
            }
        }
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("; "))
        }
    }

    fn commit(
        &mut self,
        budget: &ExecutionBudget,
        path: &str,
        bytes: Option<&[u8]>,
        unchanged: bool,
    ) -> Result<(), String> {
        use crate::vfs::fuse::{
            FuseAncestorBinding, FuseExpected, FuseMkdirOptions, FuseMutationOptions,
            FusePublicationOptions, FuseRemoveOptions,
        };
        let operation = budget.fuse_path_options(path)?.operation;
        if let Some(bytes) = bytes {
            budget.add_output_bytes(bytes.len())?;
        }
        let mut directories: Vec<(
            crate::vfs::fuse::FuseInode,
            Vec<u8>,
            Vec<FuseAncestorBinding>,
        )> = Vec::new();
        let result = (|| {
            loop {
                let entries = self
                    .targets
                    .values()
                    .filter(|value| !value.ordinary_write)
                    .map(|value| value.target.entry_binding())
                    .collect::<Result<Vec<_>, _>>()?;
                let mut ancestors: Vec<_> = self
                    .targets
                    .values()
                    .flat_map(|value| value.target.ancestors.iter().cloned())
                    .collect();
                let mutation = FuseMutationOptions {
                    operation: operation.clone(),
                    entries: &entries,
                    ancestors: &ancestors,
                    ..Default::default()
                };
                let value = &self.targets[path];
                if unchanged {
                    return self.fs.check_entries(&mutation);
                }
                if !value.missing.is_empty() {
                    let parent = value.target.parent;
                    let name = value.target.name.clone();
                    budget.tick_fs_op()?;
                    let created = run_fuse_future(self.fs.mkdir(
                        parent,
                        &name,
                        Some(0o777),
                        &FuseMkdirOptions {
                            mutation,
                            expected: FuseExpected::Absent,
                            ..Default::default()
                        },
                    ))?;
                    self.acquired.push(created.entry.ino);
                    let binding = FuseAncestorBinding {
                        parent,
                        name: name.clone(),
                        ino: created.entry.ino,
                    };
                    let mut cleanup_ancestors = value.target.ancestors.clone();
                    cleanup_ancestors.push(binding.clone());
                    directories.push((parent, name.clone(), cleanup_ancestors));
                    for value in self.targets.values_mut() {
                        if value.target.parent == parent && value.target.name == name {
                            if value.missing.is_empty() {
                                return Err("EAGAIN: patch target became a parent directory".into());
                            }
                            value.target.ancestors.push(binding.clone());
                            value.target.parent = created.entry.ino;
                            value.target.name = value.missing.remove(0);
                            value.target.entry = None;
                        }
                    }
                    continue;
                }
                let parent = value.target.parent;
                let name = value.target.name.clone();
                let previous = value.target.entry.as_ref().map(|entry| entry.ino);
                let expected = if value.ordinary_write {
                    None
                } else {
                    value.target.expected_revision()?
                };
                budget.tick_fs_op()?;
                let published = if let Some(bytes) = bytes {
                    let atomic = self
                        .fs
                        .getattr(parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: operation.clone(), expected: None })?
                        .atomic_publication
                        && value
                            .target
                            .entry
                            .as_ref()
                            .is_none_or(|entry| entry.stat.preserve_identity_publication);
                    if atomic {
                        let max_bytes = u64::try_from(bytes.len())
                            .map_err(|_| "EFBIG: patch output size exceeds u64")?;
                        let published = run_fuse_future(self.fs.publish(
                            parent,
                            &name,
                            Box::new(super::FuseBytesSource::new(bytes)),
                            &FusePublicationOptions {
                                mutation,
                                expected,
                                preserve_identity: value.target.entry.is_some(),
                                max_bytes: Some(max_bytes),
                                ..Default::default()
                            },
                        ))?;
                        self.acquired.push(published.entry.ino);
                        Some(published.entry)
                    } else {
                        use crate::vfs::fuse::{
                            FuseAccess, FuseAttributes, FuseCreateOptions, FuseOpenOptions,
                            FuseReleaseOptions, FuseSetattrOptions, FuseWriteOperation,
                        };
                        budget.tick_fs_op()?;
                        let (mut entry, fh) = if let Some(entry) = &value.target.entry {
                            let fh = run_fuse_future(self.fs.open(
                                entry.ino,
                                &FuseOpenOptions {
                                    access: FuseAccess::Write,
                                    synchronization: None,
                                    write_operation: Some(FuseWriteOperation::Write),
                                    special: None,
                                },
                                &mutation,
                            ))?;
                            (entry.clone(), fh)
                        } else {
                            let created = run_fuse_future(self.fs.create(
                                parent,
                                &name,
                                &FuseCreateOptions {
                                    flag: FuseCreateFlag::WriteExclusive,
                                    expected: FuseExpected::Absent,
                                    write_operation: Some(FuseWriteOperation::Write),
                                    mutation,
                                    ..Default::default()
                                },
                            ))?;
                            self.acquired.push(created.entry.ino);
                            (created.entry, created.fh)
                        };
                        let ino = entry.ino;
                        let result = (|| {
                            if previous.is_some() {
                                budget.tick_fs_op()?;
                                entry.stat = run_fuse_future(self.fs.setattr(
                                    ino,
                                    &FuseAttributes {
                                        size: Some(0),
                                        ..Default::default()
                                    },
                                    Some(fh),
                                    &FuseSetattrOptions {
                                        mutation: FuseMutationOptions {
                                            operation: operation.clone(),
                                            entries: &entries,
                                            ancestors: &ancestors,
                                            ..Default::default()
                                        },
                                        expected,
                                    },
                                ))?;
                            }
                            // Admission checked every original receipt. Ordinary writes
                            // keep this inode binding and may leave a prefix on failure;
                            // they cannot return a new content revision to adopt.
                            let entries: Vec<_> = entries
                                .into_iter()
                                .filter(|binding| binding.parent != parent || binding.name != name)
                                .collect();
                            if previous.is_none() {
                                ancestors.push(FuseAncestorBinding {
                                    parent,
                                    name: name.clone(),
                                    ino,
                                });
                            }
                            let mutation = FuseMutationOptions {
                                operation: operation.clone(),
                                entries: &entries,
                                ancestors: &ancestors,
                                ..Default::default()
                            };
                            let mut offset = 0;
                            while offset < bytes.len() {
                                budget.tick_fs_op()?;
                                let chunk =
                                    &bytes[offset..bytes.len().min(offset.saturating_add(65_536))];
                                let count =
                                    self.fs.write(ino, fh, offset as u64, chunk, &mutation)?;
                                if count == 0 || count > chunk.len() {
                                    return Err("EIO: invalid patch output write count".into());
                                }
                                offset += count;
                            }
                            budget.tick_fs_op()?;
                            self.fs.check_entries(&mutation)?;
                            budget.tick_fs_op()?;
                            self.fs.flush(ino, fh, &operation)?;
                            Ok(entry)
                        })();
                        let cleanup = self.fs.release(
                            ino,
                            fh,
                            &FuseReleaseOptions {
                                discard: result.is_err(),
                            },
                        );
                        let entry = match (result, cleanup) {
                            (Err(error), Err(cleanup)) => {
                                return Err(format!("{error}; file cleanup failed: {cleanup}"));
                            }
                            (Err(error), _) | (_, Err(error)) => return Err(error),
                            (Ok(entry), Ok(())) => entry,
                        };
                        for value in self.targets.values_mut() {
                            if value.target.parent == parent && value.target.name == name {
                                value.ordinary_write = true;
                                if previous.is_none() {
                                    value.target.ancestors.push(FuseAncestorBinding {
                                        parent,
                                        name: name.clone(),
                                        ino,
                                    });
                                }
                            }
                        }
                        Some(entry)
                    }
                } else {
                    if previous.is_none() {
                        return Err(format!("ENOENT: missing target: {path}"));
                    }
                    run_fuse_future(self.fs.unlink(
                        parent,
                        &name,
                        &FuseRemoveOptions {
                            mutation,
                            expected,
                            ..Default::default()
                        },
                    ))?;
                    None
                };
                // Atomic writes return their own receipts. Completed ordinary writes
                // retain only inode bindings; untouched content receipts stay unchanged.
                for value in self.targets.values_mut() {
                    if value.target.parent == parent && value.target.name == name {
                        value.target.entry = published.clone();
                        if published.is_none() {
                            value.ordinary_write = false;
                        }
                    }
                    if published.is_none() {
                        value.target.ancestors.retain(|binding| {
                            !(binding.parent == parent
                                && binding.name == name
                                && Some(binding.ino) == previous)
                        });
                    }
                }
                return Ok(());
            }
        })();
        if let Err(mut error) = result {
            // Empty-directory removal cannot consume concurrent children. Cleanup
            // ignores cancellation but keeps the retained identity/ancestor guards.
            for (parent, name, ancestors) in directories.into_iter().rev() {
                if let Err(cleanup) = run_fuse_future(self.fs.rmdir(
                    parent,
                    &name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions {
                            ancestors: &ancestors,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )) {
                    error.push_str(&format!("; parent cleanup failed: {cleanup}"));
                }
            }
            Err(error)
        } else {
            Ok(())
        }
    }
}

fn compute_backup_path(
    orig_full: &str,
    opts: &PatchOpts,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> String {
    let cwd = &opts.work_cwd;
    if opts.backup_prefix.is_some() || opts.backup_basename_prefix.is_some() {
        let cwd_prefix = format!("{}/", cwd.trim_end_matches('/'));
        let rel = orig_full.strip_prefix(&cwd_prefix).unwrap_or(orig_full);
        let prefixed = if let Some(ref pre) = opts.backup_prefix {
            format!("{pre}{rel}")
        } else {
            let dir = crate::vfs::dirname_posix_path(orig_full);
            let base = orig_full.rsplit('/').next().unwrap_or(orig_full);
            let bp = opts.backup_basename_prefix.as_deref().unwrap_or("");
            if dir == "/" {
                format!("/{bp}{base}")
            } else {
                format!("{dir}/{bp}{base}")
            }
        };
        return resolve_posix_path(cwd, &format!("{prefixed}{}", opts.backup_suffix));
    }
    let vc = opts.version_control.as_deref().unwrap_or("simple");
    if vc == "numbered" || vc == "existing" {
        let parent = crate::vfs::dirname_posix_path(orig_full);
        let base = orig_full.rsplit('/').next().unwrap_or(orig_full);
        let prefix = format!("{base}.~");
        let mut max_ver = 0usize;
        for entry in directory_names(fs, budget, &parent).unwrap_or_default() {
            if let Some(rest) = entry.strip_prefix(&prefix)
                && let Some(num_s) = rest.strip_suffix('~')
                && let Ok(n) = num_s.parse::<usize>()
                && n > max_ver
            {
                max_ver = n;
            }
        }
        if max_ver > 0 || vc == "numbered" {
            return format!("{orig_full}.~{}~", max_ver + 1);
        }
    }
    format!("{orig_full}{}", opts.backup_suffix)
}

fn write_patch_file(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    bytes: &[u8],
    mode: Option<u32>,
) -> Result<(), String> {
    use crate::vfs::fuse_runtime::{FuseMkdirPathOptions, mkdir_fuse_path};
    let resolution = budget.fuse_path_options(path)?;
    budget.add_output_bytes(bytes.len())?;
    let parent = crate::vfs::dirname_posix_path(path);
    run_fuse_future(mkdir_fuse_path(
        fs,
        &crate::vfs::stream_string_to_bytes(&parent),
        &FuseMkdirPathOptions {
            resolution: resolution.clone(),
            recursive: true,
            ..Default::default()
        },
    ))?;
    budget.tick_fs_op()?;
    let mut target = crate::vfs::fuse_runtime::resolve_fuse_publication_target(
        fs,
        &crate::vfs::stream_string_to_bytes(path),
        &resolution,
    )?;
    let result = (|| {
        let parent = fs.getattr(
            target.parent,
            None,
            &crate::vfs::fuse::FuseGetattrOptions {
                operation: resolution.operation.clone(),
                expected: None,
            },
        )?;
        // Preserve whole-file memory admission and ordinary native output.
        // Select the capability before writing; publication errors return directly.
        let atomic = parent.atomic_publication
            && target.entry.as_ref().is_none_or(|entry| {
                entry.stat.metadata.kind == crate::vfs::VfsEntryKind::File
            });
        if atomic {
            let max_bytes =
                u64::try_from(bytes.len()).map_err(|_| "EFBIG: patch output size exceeds u64")?;
            let published = run_fuse_future(fs.publish(
                target.parent,
                &target.name,
                Box::new(super::FuseBytesSource::new(bytes)),
                &crate::vfs::fuse::FusePublicationOptions {
                    mutation: crate::vfs::fuse::FuseMutationOptions {
                        operation: resolution.operation.clone(),
                        ancestors: &target.ancestors,
                        ..Default::default()
                    },
                    expected: target.expected_revision()?,
                    max_bytes: Some(max_bytes),
                    mode: mode.or_else(|| {
                        target
                            .entry
                            .as_ref()
                            .filter(|entry| entry.stat.permissions)
                            .map(|entry| entry.stat.metadata.mode & 0o7777)
                    }),
                    ..Default::default()
                },
            ))?;
            fs.forget(published.entry.ino, 1)
        } else {
            run_fuse_future(async {
                let mut output = FuseOutputStream::open(
                    fs,
                    &crate::vfs::stream_string_to_bytes(path),
                    OpenFuseOutputOptions {
                        resolution: resolution.clone(),
                        mode,
                        ..Default::default()
                    },
                )
                .await?;
                let result = async {
                    let file = output.file();
                    if mode.is_some() && file.creation != crate::vfs::fuse::FuseCreation::Created {
                        fs.setattr(
                            file.path.entry.ino,
                            &crate::vfs::fuse::FuseAttributes {
                                mode,
                                ..Default::default()
                            },
                            Some(file.fh),
                            &crate::vfs::fuse::FuseSetattrOptions {
                                mutation: crate::vfs::fuse::FuseMutationOptions {
                                    operation: resolution.operation.clone(),
                                    ..Default::default()
                                },
                                ..Default::default()
                            },
                        )
                        .await?;
                    }
                    output.push(bytes)
                }
                .await;
                output.finish(result).await
            })
        }
    })();
    match (result, target.forget()) {
        (Err(error), Err(cleanup)) => {
            Err(format!("{error}; lookup cleanup also failed: {cleanup}"))
        }
        (Err(error), _) | (_, Err(error)) => Err(error),
        (Ok(()), Ok(())) => Ok(()),
    }
}

#[allow(clippy::too_many_arguments)]
fn flush_patched_file(
    target: &str,
    output_override: Option<&str>,
    file_lines: &[String],
    no_trailing_newline: bool,
    delete_to_dev_null: bool,
    created_from_dev_null: bool,
    should_backup: bool,
    opts: &PatchOpts,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    staged_writes: &mut Option<StagedPatchWrites>,
    stdout_patched: &mut String,
) -> Result<(), String> {
    let content = if file_lines.is_empty() {
        String::new()
    } else if no_trailing_newline {
        file_lines.join("\n")
    } else {
        format!("{}\n", file_lines.join("\n"))
    };
    if output_override == Some("-") {
        stdout_patched.push_str(&content);
        return Ok(());
    }
    if opts.dry_run {
        return Ok(());
    }
    let cwd = &opts.work_cwd;
    let orig_full = resolve_posix_path(cwd, target);
    if should_backup
        && output_override.is_none()
        && let Ok(orig_bytes) = super::collect_operand(fs, budget, &orig_full)
    {
        let stat = super::operand_stat(fs, budget, &orig_full, true)?;
        let mode = stat.permissions.then_some(stat.metadata.mode & 0o7777);
        let bak_path = compute_backup_path(&orig_full, opts, fs, budget);
        if let Some(staged) = staged_writes {
            staged.push((bak_path, Some(orig_bytes), mode));
        } else {
            let _ = write_patch_file(fs, budget, &bak_path, &orig_bytes, mode);
        }
    }
    let write_target = output_override.unwrap_or(target);
    let full = resolve_posix_path(cwd, write_target);
    if opts.ifdef_guard.is_none()
        && (delete_to_dev_null || opts.remove_empty)
        && file_lines.is_empty()
    {
        if let Some(staged) = staged_writes {
            staged.push((full, None, None));
        } else {
            if let Ok(resolution) = budget.fuse_path_options(&full) {
                let _ = run_fuse_future(crate::vfs::fuse_runtime::remove_fuse_path(
                    fs,
                    &crate::vfs::stream_string_to_bytes(&full),
                    &crate::vfs::fuse_runtime::FuseRemovePathOptions {
                        resolution,
                        ..Default::default()
                    },
                ));
            }
        }
        return Ok(());
    }
    if let Some(staged) = staged_writes {
        staged.push((
            full,
            Some(crate::vfs::stream_string_to_bytes(&content)),
            None,
        ));
        return Ok(());
    }
    write_patch_file(
        fs,
        budget,
        &full,
        &crate::vfs::stream_string_to_bytes(&content),
        None,
    )?;
    if created_from_dev_null {
        let _ = run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            fs,
            &crate::vfs::stream_string_to_bytes(&full),
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o644),
                ..Default::default()
            },
            &budget.fuse_path_options(&full)?,
        ));
    }
    Ok(())
}

fn normal_diff_ranges(line: &str) -> Option<(char, usize, usize, usize, usize)> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    let at = line.find(['a', 'c', 'd'])?;
    let op = line.as_bytes()[at] as char;
    let range = |part: &str, empty: bool| {
        let (first, last) = part.split_once(',').unwrap_or((part, part));
        if ![first, last]
            .iter()
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        {
            return None;
        }
        let start = first.parse::<usize>().ok()?;
        let end = last.parse::<usize>().ok()?;
        let count = if empty {
            if part.contains(',') {
                return None;
            }
            0
        } else {
            end.checked_sub(start)?.checked_add(1)?
        };
        Some((start, count))
    };
    let (old, removed) = range(&line[..at], op == 'a')?;
    let (new, added) = range(&line[at + 1..], op == 'd')?;
    Some((op, old, removed, new, added))
}

fn convert_normal_diff_to_unified<'a>(
    mut lines: std::iter::Peekable<impl Iterator<Item = &'a str>>,
) -> Result<String, &'static str> {
    // Normal diffs have no filename headers. GNU uses /dev/null for both reject names.
    let mut out = String::from("--- /dev/null\n+++ /dev/null\n");
    let range = |start, count| {
        if count == 1 {
            format!("{start}")
        } else {
            format!("{start},{count}")
        }
    };
    while let Some(line) = lines.next() {
        if line.is_empty() {
            continue;
        }
        let (op, old, removed, new, added) =
            normal_diff_ranges(line).ok_or("patch: malformed normal patch command\n")?;
        out.push_str(&format!(
            "@@ -{} +{} @@\n",
            range(old, removed),
            range(new, added)
        ));
        for (prefix, sign, count) in [('<', '-', removed), ('>', '+', added)] {
            if prefix == '>' && op == 'c' && !matches!(lines.next(), Some("---" | "---\r")) {
                return Err("patch: missing normal change separator\n");
            }
            for _ in 0..count {
                let rest = lines
                    .next()
                    .and_then(|l| l.strip_prefix(prefix))
                    .ok_or("patch: malformed normal patch body\n")?;
                let text = if rest.is_empty() {
                    ""
                } else {
                    rest.strip_prefix([' ', '\t'])
                        .ok_or("patch: malformed normal patch body\n")?
                };
                out.push(sign);
                out.push_str(text);
                out.push('\n');
                if lines
                    .next_if(|l| l.starts_with("\\ No newline at end of file"))
                    .is_some()
                {
                    out.push_str("\\ No newline at end of file\n");
                }
            }
        }
    }
    Ok(out)
}

fn resolve_patch_target_path(
    chosen_raw: &str,
    strip: Option<usize>,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> String {
    if let Some(s) = strip {
        return strip_path_components(chosen_raw, s);
    }
    let candidate_full = resolve_posix_path(cwd, chosen_raw);
    if super::operand_stat(fs, budget, &candidate_full, true).is_ok() {
        return chosen_raw.to_string();
    }
    chosen_raw
        .rsplit('/')
        .next()
        .unwrap_or(chosen_raw)
        .to_string()
}

fn format_context_reject_hunk(raw_hunk_lines: &[String], normal: bool) -> String {
    let header = raw_hunk_lines.first().map(|s| s.as_str()).unwrap_or("");
    let (old_s, old_c, new_s, new_c) = parse_hunk_starts_and_counts(header);
    let ctx_range = |s: usize, c: usize| -> String {
        if c == 0 {
            "0".to_string()
        } else if c == 1 {
            format!("{s}")
        } else {
            format!("{s},{}", s + c - 1)
        }
    };
    let mut entries: Vec<(char, &str)> = Vec::new();
    for hl in raw_hunk_lines.iter().skip(1) {
        if let Some(r) = hl.strip_prefix('-') {
            entries.push(('-', r));
        } else if let Some(a) = hl.strip_prefix('+') {
            entries.push(('+', a));
        } else if let Some(c) = hl.strip_prefix(' ') {
            entries.push((' ', c));
        }
    }
    let old_suffix = if normal { "" } else { " ****" };
    let new_suffix = if normal { " -----" } else { " ----" };
    let mut out = format!(
        "***************\n*** {}{old_suffix}\n",
        ctx_range(old_s, old_c)
    );
    for side in ['-', '+'] {
        if side == '+' {
            out.push_str(&format!("--- {}{new_suffix}\n", ctx_range(new_s, new_c)));
        }
        let mut idx = 0usize;
        while idx < entries.len() {
            if entries[idx].0 == ' ' {
                out.push_str(&format!("  {}", entries[idx].1));
                idx += 1;
                continue;
            }
            let mut end = idx;
            let mut has_rem = false;
            let mut has_add = false;
            while end < entries.len() && entries[end].0 != ' ' {
                if entries[end].0 == '-' {
                    has_rem = true;
                } else if entries[end].0 == '+' {
                    has_add = true;
                }
                end += 1;
            }
            let mark = if !normal && has_rem && has_add {
                '!'
            } else {
                side
            };
            for &(k, text) in &entries[idx..end] {
                if k == side {
                    out.push_str(&format!("{mark} {text}"));
                }
            }
            idx = end;
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn apply_unified_diff(
    patch_text: &str,
    explicit_target: Option<&str>,
    output_override: Option<&str>,
    reject_file: Option<&str>,
    normal_index: Option<&str>,
    opts: &PatchOpts,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    stdout_patched: &mut String,
) -> Result<(String, bool), BuiltinOutcome> {
    let io_error = |e: String| err_out(&format!("patch: {e}\n"), 1);
    let strip = opts.strip;
    let reverse = opts.reverse;
    let dry_run = opts.dry_run;
    let cwd = &opts.work_cwd;
    let action_verb = if dry_run { "checking" } else { "patching" };
    let transport_notice = if opts.strip_cr {
        "(Stripping trailing CRs from patch; use --binary to disable.)\n"
    } else {
        ""
    };
    let mut staged_writes: Option<StagedPatchWrites> =
        if opts.atomic { Some(Vec::new()) } else { None };

    let mut current_target: Option<String> = None;
    let mut current_old_hdr = String::new();
    let mut current_new_hdr = String::new();
    let mut pending_minus_raw = String::new();
    let mut pending_minus_epoch = false;
    let mut delete_to_dev_null = false;
    let mut created_from_dev_null = false;
    let mut no_trailing_newline = false;
    let mut file_lines: Vec<String> = Vec::new();
    let mut prev_delta: isize = 0;
    let mut file_hunk_count = 0usize;
    let mut file_failed_count = 0usize;
    let mut file_mismatch = false;
    let mut file_forward_skipped = false;
    let mut file_rej_hunks: Vec<Vec<String>> = Vec::new();
    let mut any_file_failed = false;
    let mut any_file_skipped = false;
    let mut status_out = String::new();

    let finalize_file = |target: &str,
                         old_hdr: &str,
                         new_hdr: &str,
                         file_lines: &[String],
                         no_trailing_newline: bool,
                         delete_to_dev_null: bool,
                         created_from_dev_null: bool,
                         file_hunk_count: usize,
                         file_failed_count: usize,
                         file_mismatch: bool,
                         file_forward_skipped: bool,
                         file_rej_hunks: &[Vec<String>],
                         staged_writes: &mut Option<StagedPatchWrites>,
                         stdout_patched: &mut String,
                         status_out: &mut String,
                         any_file_failed: &mut bool|
     -> Result<(), String> {
        let should_backup = opts.always_backup || (opts.backup_if_mismatch && file_mismatch);
        if !file_forward_skipped {
            flush_patched_file(
                target,
                output_override,
                file_lines,
                no_trailing_newline,
                delete_to_dev_null,
                created_from_dev_null,
                should_backup,
                opts,
                fs,
                budget,
                staged_writes,
                stdout_patched,
            )?;
        }
        if file_failed_count > 0 {
            *any_file_failed |= !file_forward_skipped;
            if !opts.merge_mode {
                let rej_target = match reject_file {
                    Some("-") => None,
                    Some(r) => Some(r.to_string()),
                    None => Some(format!("{target}.rej")),
                };
                let hunk_word = if file_hunk_count <= 1 {
                    "hunk"
                } else {
                    "hunks"
                };
                let outcome = if file_forward_skipped {
                    "ignored"
                } else {
                    "FAILED"
                };
                if !dry_run
                    && (!opts.atomic || file_forward_skipped)
                    && let Some(ref rt) = rej_target
                {
                    if !opts.silent || file_forward_skipped {
                        status_out.push_str(&format!(
                            "{file_failed_count} out of {} {hunk_word} {outcome} -- saving rejects to file {rt}\n",
                            file_hunk_count.max(1),
                        ));
                    }
                    let rej_full = resolve_posix_path(cwd, rt);
                    let use_ctx = opts.reject_format.as_deref() == Some("context")
                        || (opts.reject_format.is_none()
                            && (opts.was_normal_diff || opts.was_context_diff));
                    let (r_old, r_new) = if reverse {
                        (new_hdr, old_hdr)
                    } else {
                        (old_hdr, new_hdr)
                    };
                    let mut rej_body = if use_ctx {
                        format!("*** {r_old}\n--- {r_new}\n")
                    } else {
                        format!("--- {r_old}\n+++ {r_new}\n")
                    };
                    if let Some(index) = normal_index {
                        rej_body.insert_str(0, &format!("Index: {index}\n"));
                    }
                    for rh in file_rej_hunks {
                        if use_ctx {
                            rej_body
                                .push_str(&format_context_reject_hunk(rh, opts.was_normal_diff));
                        } else {
                            for l in rh {
                                rej_body.push_str(l);
                            }
                        }
                    }
                    let bytes = crate::vfs::stream_string_to_bytes(&rej_body);
                    if let Some(staged) = staged_writes {
                        staged.push((rej_full, Some(bytes), None));
                    } else {
                        write_patch_file(fs, budget, &rej_full, &bytes, None)?;
                    }
                } else if !opts.silent || file_forward_skipped {
                    status_out.push_str(&format!(
                        "{file_failed_count} out of {} {hunk_word} {outcome}\n",
                        file_hunk_count.max(1),
                    ));
                }
            }
        }
        Ok(())
    };

    let lines: Vec<&str> = patch_text.split_terminator('\n').collect();
    let mut idx = 0usize;

    while idx < lines.len() {
        let line = lines[idx];
        if let Some(minus_path) = line.strip_prefix("--- ") {
            if let Some(prev_target) = current_target.take() {
                finalize_file(
                    &prev_target,
                    &current_old_hdr,
                    &current_new_hdr,
                    &file_lines,
                    no_trailing_newline,
                    delete_to_dev_null,
                    created_from_dev_null,
                    file_hunk_count,
                    file_failed_count,
                    file_mismatch,
                    file_forward_skipped,
                    &file_rej_hunks,
                    &mut staged_writes,
                    stdout_patched,
                    &mut status_out,
                    &mut any_file_failed,
                )
                .map_err(io_error)?;
            }
            let (dec_minus, is_ep) = decode_patch_header_path(minus_path)?;
            pending_minus_raw = dec_minus;
            pending_minus_epoch = is_ep;
            idx += 1;
            continue;
        }
        if let Some(plus_path) = line.strip_prefix("+++ ") {
            let (raw_plus_owned, plus_epoch) = decode_patch_header_path(plus_path)?;
            let raw_plus = raw_plus_owned.as_str();
            let old_is_null =
                !opts.was_normal_diff && (pending_minus_raw == "/dev/null" || pending_minus_epoch);
            let new_is_null = !opts.was_normal_diff && (raw_plus == "/dev/null" || plus_epoch);
            delete_to_dev_null = if reverse { old_is_null } else { new_is_null };
            created_from_dev_null = if reverse { new_is_null } else { old_is_null };
            let chosen_raw = if raw_plus == "/dev/null" {
                pending_minus_raw.as_str()
            } else {
                raw_plus
            };
            let stripped = resolve_patch_target_path(chosen_raw, strip, cwd, fs, budget);
            let target = explicit_target.unwrap_or(&stripped).to_string();
            current_old_hdr = if pending_minus_raw == "/dev/null" {
                "/dev/null".to_string()
            } else {
                resolve_patch_target_path(&pending_minus_raw, strip, cwd, fs, budget)
            };
            current_new_hdr = if raw_plus == "/dev/null" {
                "/dev/null".to_string()
            } else {
                stripped.clone()
            };
            if !opts.silent {
                if let Some(out_ov) = output_override {
                    status_out.push_str(&format!(
                        "{transport_notice}{action_verb} file {out_ov} (read from {target})\n"
                    ));
                } else {
                    status_out
                        .push_str(&format!("{transport_notice}{action_verb} file {target}\n"));
                }
            }
            let full = resolve_posix_path(cwd, &target);
            no_trailing_newline = false;
            file_lines.clear();
            if let Ok(bytes) = super::collect_operand(fs, budget, &full) {
                let s = crate::vfs::bytes_to_stream_string(&bytes);
                if !created_from_dev_null {
                    no_trailing_newline = !s.is_empty() && !s.ends_with('\n');
                    file_lines.extend(s.split_terminator('\n').map(str::to_owned));
                }
            }
            current_target = Some(target);
            prev_delta = 0;
            file_hunk_count = 0;
            file_failed_count = 0;
            file_mismatch = false;
            file_forward_skipped = false;
            file_rej_hunks.clear();
            idx += 1;
            continue;
        }

        if line.starts_with("@@ ") {
            file_hunk_count += 1;
            if current_target.is_some() && file_lines.is_empty() && !created_from_dev_null {
                if let Some(t) = &current_target {
                    let full = resolve_posix_path(cwd, t);
                    if let Ok(bytes) = super::collect_operand(fs, budget, &full) {
                        let s = crate::vfs::bytes_to_stream_string(&bytes);
                        no_trailing_newline = !s.is_empty() && !s.ends_with('\n');
                        file_lines = s.split_terminator('\n').map(|l| l.to_string()).collect();
                    }
                }
            }
            let hunk_header = format!("{line}\n");
            let (old_start, old_count, new_start, new_count) = parse_hunk_starts_and_counts(line);
            let (orig_start, orig_count) = if reverse {
                (new_start, new_count)
            } else {
                (old_start, old_count)
            };
            idx += 1;
            let mut hunk_old = Vec::new();
            let mut hunk_new = Vec::new();
            let mut hunk_entries: Vec<(char, String)> = Vec::new();
            let mut raw_hunk_lines = vec![hunk_header];
            let mut last_sign = ' ';
            let mut old_no_nl = false;
            let mut new_no_nl = false;
            while idx < lines.len() {
                let hl = lines[idx];
                // Within the declared range, "--- " and "+++ " are ordinary edits.
                if (hunk_old.len() == old_count
                    && hunk_new.len() == new_count
                    && !hl.starts_with("\\ No newline at end of file"))
                    || hl.starts_with("@@ ")
                    || (hunk_old.len() >= old_count && hl.starts_with("--- "))
                    || (hunk_new.len() >= new_count && hl.starts_with("+++ "))
                    || hl.starts_with("diff ")
                    || hl.starts_with("Index: ")
                {
                    break;
                }
                if hl.starts_with("\\ No newline at end of file") {
                    if let Some(previous) = raw_hunk_lines.last_mut() {
                        // Keep the marker with its edit when reverse rejects reorder edits.
                        previous.push_str(hl);
                        previous.push('\n');
                    }
                    match last_sign {
                        '-' => old_no_nl = true,
                        '+' => new_no_nl = true,
                        _ => {
                            old_no_nl = true;
                            new_no_nl = true;
                        }
                    }
                    idx += 1;
                    continue;
                }
                raw_hunk_lines.push(format!("{hl}\n"));
                if let Some(rem) = hl.strip_prefix('-') {
                    hunk_old.push(rem.to_string());
                    hunk_entries.push((if reverse { '+' } else { '-' }, rem.to_string()));
                    last_sign = '-';
                } else if let Some(add) = hl.strip_prefix('+') {
                    hunk_new.push(add.to_string());
                    hunk_entries.push((if reverse { '-' } else { '+' }, add.to_string()));
                    last_sign = '+';
                } else if let Some(ctx) = hl.strip_prefix(' ') {
                    hunk_old.push(ctx.to_string());
                    hunk_new.push(ctx.to_string());
                    hunk_entries.push((' ', ctx.to_string()));
                    last_sign = ' ';
                } else if hl.is_empty() {
                    hunk_old.push(String::new());
                    hunk_new.push(String::new());
                    hunk_entries.push((' ', String::new()));
                    last_sign = ' ';
                }
                idx += 1;
            }
            // Tolerated count recovery still requires a mismatch backup.
            file_mismatch |= hunk_old.len() != old_count || hunk_new.len() != new_count;
            // At EOF, equally missing context is tolerated, but missing changes are not.
            if hunk_old.len() > old_count
                || hunk_new.len() > new_count
                || old_count - hunk_old.len() != new_count - hunk_new.len()
                || (hunk_old.len() < old_count && (idx < lines.len() || old_no_nl || new_no_nl))
            {
                return Err(err_out("patch: malformed hunk line counts\n", 2));
            }
            if reverse {
                std::mem::swap(&mut hunk_old, &mut hunk_new);
                std::mem::swap(&mut old_no_nl, &mut new_no_nl);
            }
            let leading_ctx = hunk_entries.iter().take_while(|(k, _)| *k == ' ').count();
            let trailing_ctx = hunk_entries
                .iter()
                .rev()
                .take(hunk_entries.len().saturating_sub(leading_ctx))
                .take_while(|(k, _)| *k == ' ')
                .count();
            let unshifted_start = if orig_count == 0 && hunk_old.is_empty() {
                orig_start
            } else {
                orig_start.saturating_sub(1)
            };
            let expected_pos = ((unshifted_start as isize) + prev_delta).max(0) as usize;
            let mut match_opt = find_subslice_pos_with_fuzz(
                &file_lines,
                &hunk_old,
                expected_pos,
                leading_ctx,
                trailing_ctx,
                opts.ignore_ws,
                opts.fuzz,
                no_trailing_newline,
                old_no_nl,
            );

            if match_opt.is_none()
                && (!reverse || opts.forward_only)
                && !file_forward_skipped
                && (!opts.forward_only || file_hunk_count == 1)
                && !opts.force
                && !hunk_new.is_empty()
                && let Some(rev_pos) = find_subslice_pos(
                    &file_lines,
                    &hunk_new,
                    expected_pos,
                    opts.ignore_ws,
                    no_trailing_newline,
                    new_no_nl,
                )
            {
                if opts.forward_only {
                    status_out.push_str(
                        "Reversed (or previously applied) patch detected!  Skipping patch.\n",
                    );
                    file_forward_skipped = true;
                    any_file_skipped = true;
                } else {
                    if !opts.silent {
                        status_out.push_str(
                            "Reversed (or previously applied) patch detected!  Assuming -R.\n",
                        );
                    }
                    std::mem::swap(&mut hunk_old, &mut hunk_new);
                    std::mem::swap(&mut old_no_nl, &mut new_no_nl);
                    for (k, _) in &mut hunk_entries {
                        if *k == '-' {
                            *k = '+';
                        } else if *k == '+' {
                            *k = '-';
                        }
                    }
                    file_mismatch = true;
                    match_opt = Some((rev_pos, 0, 0, 0));
                }
            }

            if file_forward_skipped {
                file_failed_count += 1;
                if reverse {
                    if let Some((old_range, rest)) =
                        line.strip_prefix("@@ -").and_then(|s| s.split_once(" +"))
                        && let Some((new_range, section)) = rest.split_once(" @@")
                    {
                        raw_hunk_lines[0] = format!("@@ -{new_range} +{old_range} @@{section}\n");
                    }
                    for line in raw_hunk_lines.iter_mut().skip(1) {
                        if line.starts_with('-') {
                            line.replace_range(..1, "+");
                        } else if line.starts_with('+') {
                            line.replace_range(..1, "-");
                        }
                    }
                    // Unified rejects put deletions before additions within each edit.
                    for edit in raw_hunk_lines[1..].split_mut(|line| line.starts_with(' ')) {
                        edit.sort_by_key(|line| line.starts_with('+'));
                    }
                }
                file_rej_hunks.push(raw_hunk_lines);
                continue;
            }

            let (pos, used_fuzz, pf, sf) = match match_opt {
                Some(m) => m,
                None => {
                    file_failed_count += 1;
                    file_mismatch = true;
                    let fail_line = expected_pos + 1;
                    if opts.merge_mode {
                        let ins_at = expected_pos.min(file_lines.len());
                        let end_at = (ins_at + hunk_old.len()).min(file_lines.len());
                        let mut conflict_block = Vec::new();
                        let mut ci = 0usize;
                        while ci < hunk_old.len().max(hunk_new.len()) {
                            let ol = hunk_old.get(ci).map(|s| s.as_str()).unwrap_or("");
                            let nl = hunk_new.get(ci).map(|s| s.as_str()).unwrap_or("");
                            let fl = file_lines
                                .get(ins_at + ci)
                                .map(|s| s.as_str())
                                .unwrap_or("");
                            if ol == nl && fl == ol {
                                conflict_block.push(fl.to_string());
                            } else {
                                conflict_block.push("<<<<<<<".to_string());
                                if !fl.is_empty() {
                                    conflict_block.push(fl.to_string());
                                }
                                if opts.merge_diff3 {
                                    conflict_block.push("|||||||".to_string());
                                    if !ol.is_empty() {
                                        conflict_block.push(ol.to_string());
                                    }
                                }
                                conflict_block.push("=======".to_string());
                                if !nl.is_empty() {
                                    conflict_block.push(nl.to_string());
                                }
                                conflict_block.push(">>>>>>>".to_string());
                            }
                            ci += 1;
                        }
                        file_lines.splice(ins_at..end_at, conflict_block);
                    } else {
                        if !opts.silent {
                            status_out.push_str(&format!(
                                "Hunk #{file_hunk_count} FAILED at {fail_line}.\n"
                            ));
                        }
                        file_rej_hunks.push(raw_hunk_lines);
                    }
                    continue;
                }
            };

            // Uneven context needs fuzz away from its corresponding file boundary,
            // even when every parsed line matches (for example, a short hunk count).
            file_mismatch |= (leading_ctx > trailing_ctx && pos + hunk_old.len() != file_lines.len())
                || (trailing_ctx > leading_ctx && pos != 0);
            let hunk_offset = ((pos as isize) - prev_delta) - (unshifted_start as isize);
            if used_fuzz > 0 || hunk_offset != 0 {
                file_mismatch = true;
                let succeeded_line = pos + 1;
                let fuzz_part = if used_fuzz > 0 {
                    format!(" with fuzz {used_fuzz}")
                } else {
                    String::new()
                };
                let offset_part = if hunk_offset != 0 {
                    let unit = if hunk_offset == 1 { "line" } else { "lines" };
                    format!(" (offset {hunk_offset} {unit})")
                } else {
                    String::new()
                };
                if !opts.silent {
                    status_out.push_str(&format!(
                        "Hunk #{file_hunk_count} succeeded at {succeeded_line}{fuzz_part}{offset_part}.\n"
                    ));
                }
            }

            let splice_start = pos + pf;
            let splice_end = pos + hunk_old.len().saturating_sub(sf);
            let old_slice_len = splice_end.saturating_sub(splice_start);
            let entry_end = hunk_entries.len().saturating_sub(sf);
            let active_entries = &hunk_entries[pf.min(entry_end)..entry_end];
            let replacement: Vec<String> = if let Some(ref macro_name) = opts.ifdef_guard {
                let mut blk = Vec::new();
                let mut file_cursor = splice_start;
                let mut ei = 0usize;
                while ei < active_entries.len() {
                    if active_entries[ei].0 == ' ' {
                        blk.push(
                            file_lines
                                .get(file_cursor)
                                .cloned()
                                .unwrap_or_else(|| active_entries[ei].1.clone()),
                        );
                        file_cursor += 1;
                        ei += 1;
                        continue;
                    }
                    let mut run_end = ei;
                    let mut rem_lines = Vec::new();
                    let mut add_lines = Vec::new();
                    while run_end < active_entries.len() && active_entries[run_end].0 != ' ' {
                        if active_entries[run_end].0 == '-' {
                            rem_lines.push(active_entries[run_end].1.clone());
                            file_cursor += 1;
                        } else if active_entries[run_end].0 == '+' {
                            add_lines.push(active_entries[run_end].1.clone());
                        }
                        run_end += 1;
                    }
                    if !rem_lines.is_empty() && !add_lines.is_empty() {
                        blk.push(format!("#ifndef {macro_name}"));
                        blk.extend(rem_lines);
                        blk.push("#else".to_string());
                        blk.extend(add_lines);
                        blk.push("#endif".to_string());
                    } else if !rem_lines.is_empty() {
                        blk.push(format!("#ifndef {macro_name}"));
                        blk.extend(rem_lines);
                        blk.push("#endif".to_string());
                    } else if !add_lines.is_empty() {
                        blk.push(format!("#ifdef {macro_name}"));
                        blk.extend(add_lines);
                        blk.push("#endif".to_string());
                    }
                    ei = run_end;
                }
                blk
            } else {
                let mut blk = Vec::new();
                let mut file_cursor = splice_start;
                for (kind, text) in active_entries {
                    match *kind {
                        ' ' => {
                            blk.push(
                                file_lines
                                    .get(file_cursor)
                                    .cloned()
                                    .unwrap_or_else(|| text.clone()),
                            );
                            file_cursor += 1;
                        }
                        '-' => {
                            file_cursor += 1;
                        }
                        '+' => {
                            blk.push(text.clone());
                        }
                        _ => {}
                    }
                }
                blk
            };
            let new_slice_len = replacement.len();
            if splice_end == file_lines.len() && trailing_ctx == 0 {
                no_trailing_newline =
                    new_no_nl && !replacement.is_empty() && opts.ifdef_guard.is_none();
            }
            file_lines.splice(splice_start..splice_end, replacement);
            prev_delta = (pos as isize) - (unshifted_start as isize) + (new_slice_len as isize)
                - (old_slice_len as isize);
            continue;
        }
        idx += 1;
    }

    if let Some(target) = current_target {
        finalize_file(
            &target,
            &current_old_hdr,
            &current_new_hdr,
            &file_lines,
            no_trailing_newline,
            delete_to_dev_null,
            created_from_dev_null,
            file_hunk_count,
            file_failed_count,
            file_mismatch,
            file_forward_skipped,
            &file_rej_hunks,
            &mut staged_writes,
            stdout_patched,
            &mut status_out,
            &mut any_file_failed,
        )
        .map_err(io_error)?;
        if any_file_failed {
            return Ok((
                if opts.atomic {
                    String::new()
                } else {
                    status_out
                },
                true,
            ));
        }
        if let Some(staged) = staged_writes {
            for (full, data_opt, mode) in staged {
                if let Some(bytes) = data_opt {
                    write_patch_file(fs, budget, &full, &bytes, mode).map_err(io_error)?;
                } else {
                    if let Ok(resolution) = budget.fuse_path_options(&full) {
                        let _ = run_fuse_future(crate::vfs::fuse_runtime::remove_fuse_path(
                            fs,
                            &crate::vfs::stream_string_to_bytes(&full),
                            &crate::vfs::fuse_runtime::FuseRemovePathOptions {
                                resolution,
                                ..Default::default()
                            },
                        ));
                    }
                }
            }
        }
        Ok((status_out, any_file_skipped))
    } else if patch_text.is_empty() {
        Ok((status_out, false))
    } else {
        Err(err_out(
            "patch: **** Only garbage was found in the patch input.\n",
            2,
        ))
    }
}

fn strip_path_components(path: &str, strip: usize) -> String {
    if strip == 0 {
        return path.to_string();
    }
    let parts: Vec<&str> = path.split('/').collect();
    if strip >= parts.len() {
        parts.last().copied().unwrap_or(path).to_string()
    } else {
        parts[strip..].join("/")
    }
}

fn parse_hunk_starts_and_counts(header: &str) -> (usize, usize, usize, usize) {
    let mut old_s = 1usize;
    let mut old_c = 1usize;
    let mut new_s = 1usize;
    let mut new_c = 1usize;
    for part in header.split_whitespace() {
        if let Some(rest) = part.strip_prefix('-') {
            if let Some((s_str, c_str)) = rest.split_once(',') {
                if let Ok(v) = s_str.parse() {
                    old_s = v;
                }
                if let Ok(v) = c_str.parse() {
                    old_c = v;
                }
            } else if let Ok(v) = rest.parse() {
                old_s = v;
                old_c = 1;
            }
        } else if let Some(rest) = part.strip_prefix('+') {
            if let Some((s_str, c_str)) = rest.split_once(',') {
                if let Ok(v) = s_str.parse() {
                    new_s = v;
                }
                if let Ok(v) = c_str.parse() {
                    new_c = v;
                }
            } else if let Ok(v) = rest.parse() {
                new_s = v;
                new_c = 1;
            }
        }
    }
    (old_s, old_c, new_s, new_c)
}

fn find_subslice_pos(
    hay: &[String],
    needle: &[String],
    hint: usize,
    ignore_ws: bool,
    file_no_lf: bool,
    hunk_no_lf: bool,
) -> Option<usize> {
    let last = hay.len().checked_sub(needle.len())?;
    let start = hint.min(last);
    let matches = |pos: usize| {
        let slice = &hay[pos..pos + needle.len()];
        if ignore_ws {
            slice.iter().zip(needle).all(|(a, b)| {
                let blank = [' ', '\t'];
                let a = a.trim_end_matches(blank);
                let b = b.trim_end_matches(blank);
                a.starts_with(blank) == b.starts_with(blank)
                    && a.split(blank)
                        .filter(|s| !s.is_empty())
                        .eq(b.split(blank).filter(|s| !s.is_empty()))
            })
        } else {
            (needle.is_empty() || (file_no_lf && pos == last) == hunk_no_lf) && slice == needle
        }
    };
    if matches(start) {
        return Some(start);
    }
    for distance in 1..=start.max(last - start) {
        if distance <= last - start && matches(start + distance) {
            return Some(start + distance);
        }
        if distance <= start && matches(start - distance) {
            return Some(start - distance);
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
fn find_subslice_pos_with_fuzz(
    hay: &[String],
    needle: &[String],
    hint: usize,
    leading_ctx: usize,
    trailing_ctx: usize,
    ignore_ws: bool,
    fuzz: usize,
    file_no_lf: bool,
    hunk_no_lf: bool,
) -> Option<(usize, usize, usize, usize)> {
    if let Some(pos) = find_subslice_pos(hay, needle, hint, ignore_ws, file_no_lf, hunk_no_lf) {
        return Some((pos, 0, 0, 0));
    }
    let max_context = leading_ctx.max(trailing_ctx);
    for tol in 1..=fuzz.min(max_context) {
        let pf = (tol + leading_ctx)
            .saturating_sub(max_context)
            .min(leading_ctx);
        let sf = (tol + trailing_ctx)
            .saturating_sub(max_context)
            .min(trailing_ctx);
        if pf + sf < needle.len() {
            let trimmed = &needle[pf..needle.len() - sf];
            if let Some(inner_pos) = find_subslice_pos(
                hay,
                trimmed,
                hint.saturating_add(pf),
                ignore_ws,
                file_no_lf,
                hunk_no_lf && sf == 0,
            ) && inner_pos >= pf
                && inner_pos + trimmed.len() + sf <= hay.len()
            {
                return Some((inner_pos - pf, tol, pf, sf));
            }
        }
    }
    None
}

fn apply_patch_norm(s: &str, pass: u8) -> String {
    if pass == 0 {
        return s.to_string();
    }
    let trimmed = if pass == 1 { s.trim_end() } else { s.trim() };
    if pass < 3 {
        return trimmed.to_string();
    }
    let mut out = String::with_capacity(trimmed.len());
    for ch in trimmed.chars() {
        if "‐‑‒–—―−".contains(ch) {
            out.push('-');
        } else if "‘’‚‛".contains(ch) {
            out.push('\'');
        } else if "“”„‟".contains(ch) {
            out.push('"');
        } else if "\u{00a0}\u{2000}\u{2001}\u{2002}\u{2003}\u{2004}\u{2005}\u{2006}\u{2007}\u{2008}\u{2009}\u{200a}\u{202f}\u{205f}\u{3000}".contains(ch) {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
    out
}

fn patch_record<'a>(source: &'a str, offsets: &[usize], index: usize) -> (&'a str, &'a str) {
    let line = &source[offsets[index]..offsets[index + 1]];
    if let Some(text) = line.strip_suffix("\r\n") {
        (text, "\r\n")
    } else if let Some(text) = line.strip_suffix('\n') {
        (text, "\n")
    } else if let Some(text) = line.strip_suffix('\r') {
        (text, "\r")
    } else {
        (line, "")
    }
}

fn find_apply_patch_slice(
    source: &str,
    offsets: &[usize],
    pattern: &[String],
    start: usize,
    eof: bool,
) -> Option<usize> {
    let last = (offsets.len() - 1).checked_sub(pattern.len())?;
    let first = if eof { last } else { start };
    if first < start || first > last {
        return None;
    }
    for pass in 0..4u8 {
        for cand in first..=last {
            let mut matched = true;
            for (off, pat) in pattern.iter().enumerate() {
                let act = patch_record(source, offsets, cand + off).0;
                let ok = match pass {
                    0 => act == pat,
                    1 => act.trim_end() == pat.trim_end(),
                    2 => act.trim() == pat.trim(),
                    _ => apply_patch_norm(act, pass) == apply_patch_norm(pat, pass),
                };
                if !ok {
                    matched = false;
                    break;
                }
            }
            if matched {
                return Some(cand);
            }
        }
    }
    None
}

#[derive(Clone)]
struct ApplyPatchHunk {
    anchors: Vec<String>,
    lines: Vec<(char, String)>,
    eof: bool,
}

#[derive(Clone)]
enum ApplyPatchFileKind {
    Add,
    Delete,
    Update,
}

#[derive(Clone)]
struct ApplyPatchFileSpec {
    kind: ApplyPatchFileKind,
    path: String,
    label: String,
    destination: Option<String>,
    destination_label: Option<String>,
    added: Vec<String>,
    hunks: Vec<ApplyPatchHunk>,
}

fn validate_apply_patch_target_path(value: &str, cwd: &str) -> Result<String, BuiltinOutcome> {
    if !cwd.starts_with('/') || cwd.contains('\0') {
        return Err(err_out(
            "apply_patch: cwd must be an absolute virtual path\n",
            2,
        ));
    }
    for ch in value.chars() {
        let code = ch as u32;
        if code < 32 || code == 127 {
            return Err(err_out("apply_patch: control character in path\n", 2));
        }
    }
    for seg in value.split('/') {
        if seg == ".." {
            return Err(err_out("apply_patch: parent traversal is unsupported\n", 2));
        }
    }
    if value.is_empty() || value.ends_with('/') || value.split('/').next_back() == Some(".") {
        return Err(err_out("apply_patch: path names a directory\n", 2));
    }
    let absolute = resolve_posix_path(cwd, value);
    if absolute == "/" {
        return Err(err_out("apply_patch: root target is unsupported\n", 2));
    }
    Ok(absolute)
}

fn inspect_apply_patch_path<'a>(
    path: &str,
    fs: &'a dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<PatchTarget<'a>, BuiltinOutcome> {
    let error = |e: String| {
        if e.starts_with("EACCES:") {
            err_out(&format!("apply_patch: permission denied: {path}\n"), 1)
        } else {
            err_out(&format!("apply_patch: {e}\n"), 1)
        }
    };
    let value = observe_patch_target(fs, budget, path).map_err(error)?;
    let operation = budget.fuse_path_options(path).map_err(error)?.operation;
    let root = fs.getattr(fs.root(), None, &crate::vfs::fuse::FuseGetattrOptions { operation: operation.clone(), expected: None }).map_err(error)?;
    if root.metadata.mode & 0o100 == 0 {
        return Err(err_out(
            &format!("apply_patch: permission denied: {path}\n"),
            1,
        ));
    }
    let mut display = String::new();
    for binding in &value.target.ancestors {
        display.push('/');
        display.push_str(&crate::vfs::bytes_to_stream_string(&binding.name));
        let stat = fs.getattr(binding.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: operation.clone(), expected: None }).map_err(error)?;
        if stat.metadata.kind == crate::vfs::VfsEntryKind::Symlink {
            return Err(err_out(
                &format!("apply_patch: symlink paths are unsupported: {display}\n"),
                1,
            ));
        }
        if value
            .target
            .entry
            .as_ref()
            .is_none_or(|entry| entry.ino != binding.ino)
        {
            if stat.metadata.kind != crate::vfs::VfsEntryKind::Directory {
                return Err(err_out(
                    &format!("apply_patch: not a directory: {display}\n"),
                    1,
                ));
            }
            if stat.metadata.mode & 0o100 == 0 {
                return Err(err_out(
                    &format!("apply_patch: permission denied: {path}\n"),
                    1,
                ));
            }
        }
    }
    Ok(value)
}

fn cmd_apply_patch(
    args: &[String],
    stdin: &str,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    if args.len() > 1 {
        return err_out(
            "apply_patch: expected stdin or one literal patch argument\n",
            2,
        );
    }
    let patch_input = if args.len() == 1 {
        args[0].clone()
    } else {
        let raw_bytes = crate::vfs::stream_string_to_bytes(stdin);
        match String::from_utf8(raw_bytes) {
            Ok(s) => s,
            Err(_) => return err_out("apply_patch: invalid UTF-8\n", 2),
        }
    };
    let without_bom = patch_input.strip_prefix('\u{feff}').unwrap_or(&patch_input);
    let trimmed_patch = without_bom.trim();
    let lines: Vec<&str> = if trimmed_patch.is_empty() {
        Vec::new()
    } else {
        trimmed_patch
            .split('\n')
            .map(|l| l.strip_suffix('\r').unwrap_or(l))
            .collect()
    };
    let lines = if lines.len() >= 4
        && matches!(lines[0], "<<EOF" | "<<'EOF'" | "<<\"EOF\"")
        && lines.last().unwrap().ends_with("EOF")
    {
        &lines[1..lines.len() - 1]
    } else {
        &lines[..]
    };
    if lines.is_empty()
        || lines[0].trim() != "*** Begin Patch"
        || lines.last().unwrap().trim() != "*** End Patch"
    {
        return err_out(
            "apply_patch: expected Begin Patch and End Patch envelope\n",
            1,
        );
    }

    let mut idx = 1usize;
    let body_end = lines.len() - 1;
    if idx < body_end
        && let Some(id) = lines[idx].trim().strip_prefix("*** Environment ID:")
    {
        if id.trim().is_empty() {
            return err_out("apply_patch: environment_id cannot be empty\n", 2);
        }
        // Metadata never changes the caller's filesystem or working directory.
        idx += 1;
    }
    let mut parsed_files: Vec<ApplyPatchFileSpec> = Vec::new();

    while idx < body_end {
        let header = lines[idx].trim();
        idx += 1;
        let (kind, label) = if let Some(lbl) = header.strip_prefix("*** Add File: ") {
            (ApplyPatchFileKind::Add, lbl.to_string())
        } else if let Some(lbl) = header.strip_prefix("*** Delete File: ") {
            (ApplyPatchFileKind::Delete, lbl.to_string())
        } else if let Some(lbl) = header.strip_prefix("*** Update File: ") {
            (ApplyPatchFileKind::Update, lbl.to_string())
        } else {
            return err_out(
                &format!("apply_patch: invalid file header at patch line {idx}\n"),
                2,
            );
        };
        let path = match validate_apply_patch_target_path(&label, cwd) {
            Ok(p) => p,
            Err(e) => return e,
        };
        let mut destination: Option<String> = None;
        let mut destination_label: Option<String> = None;
        if matches!(kind, ApplyPatchFileKind::Update)
            && idx < body_end
            && let Some(mv) = lines[idx].trim_end().strip_prefix("*** Move to: ")
        {
            idx += 1;
            let dl = mv.to_string();
            let dp = match validate_apply_patch_target_path(&dl, cwd) {
                Ok(p) => p,
                Err(e) => return e,
            };
            destination = Some(dp);
            destination_label = Some(dl);
        }
        let mut added: Vec<String> = Vec::new();
        let mut hunks: Vec<ApplyPatchHunk> = Vec::new();
        let mut current: Option<ApplyPatchHunk> = None;
        while idx < body_end {
            let line = lines[idx];
            // Update indentation is payload; only directive endings are trimmed.
            let directive = if matches!(kind, ApplyPatchFileKind::Update) {
                line.trim_end()
            } else {
                line.trim()
            };
            if directive.starts_with("*** Add File: ")
                || directive.starts_with("*** Delete File: ")
                || directive.starts_with("*** Update File: ")
            {
                break;
            }
            match kind {
                ApplyPatchFileKind::Add => {
                    if let Some(a) = line.strip_prefix('+') {
                        added.push(a.to_string());
                    } else {
                        return err_out(
                            &format!("apply_patch: invalid Add body at patch line {}\n", idx + 1),
                            2,
                        );
                    }
                }
                ApplyPatchFileKind::Delete => {
                    return err_out("apply_patch: Delete cannot have a body\n", 2);
                }
                ApplyPatchFileKind::Update => {
                    if directive == "@@" || directive.starts_with("@@ ") {
                        let named = directive.starts_with("@@ ");
                        if let Some(ref cur) = current
                            && cur.lines.is_empty()
                        {
                            if !named || cur.anchors.is_empty() {
                                return err_out("apply_patch: empty update hunk\n", 2);
                            }
                        } else {
                            if let Some(cur) = current.take() {
                                hunks.push(cur);
                            }
                            current = Some(ApplyPatchHunk {
                                anchors: Vec::new(),
                                lines: Vec::new(),
                                eof: false,
                            });
                        }
                        if named && let Some(ref mut cur) = current {
                            cur.anchors.push(directive[3..].to_string());
                        }
                    } else if current.as_ref().is_some_and(|cur| cur.eof) {
                        if !line.trim().is_empty() {
                            return err_out("apply_patch: expected a new hunk after EOF\n", 2);
                        }
                    } else if directive == "*** End of File" {
                        let Some(ref mut cur) = current else {
                            return err_out("apply_patch: EOF requires a nonempty hunk\n", 2);
                        };
                        if cur.lines.is_empty() {
                            return err_out("apply_patch: EOF requires a nonempty hunk\n", 2);
                        }
                        cur.eof = true;
                    } else {
                        let (prefix, rest) = if line.is_empty() {
                            (' ', "")
                        } else if let Some(r) = line.strip_prefix(' ') {
                            (' ', r)
                        } else if let Some(r) = line.strip_prefix('+') {
                            ('+', r)
                        } else if let Some(r) = line.strip_prefix('-') {
                            ('-', r)
                        } else {
                            return err_out(
                                &format!("apply_patch: invalid hunk line {}\n", idx + 1),
                                2,
                            );
                        };
                        if current.is_none() {
                            current = Some(ApplyPatchHunk {
                                anchors: Vec::new(),
                                lines: Vec::new(),
                                eof: false,
                            });
                        }
                        if let Some(ref mut cur) = current {
                            cur.lines.push((prefix, rest.to_string()));
                        }
                    }
                }
            }
            idx += 1;
        }
        let last_empty = current.as_ref().is_some_and(|c| c.lines.is_empty());
        if let Some(cur) = current {
            hunks.push(cur);
        }
        if matches!(kind, ApplyPatchFileKind::Update)
            && (if hunks.is_empty() {
                destination.is_none()
            } else {
                last_empty
            })
        {
            return err_out("apply_patch: Update requires a nonempty hunk\n", 2);
        }
        parsed_files.push(ApplyPatchFileSpec {
            kind,
            path,
            label,
            destination,
            destination_label,
            added,
            hunks,
        });
    }
    if parsed_files.is_empty() {
        return err_out("apply_patch: patch contains no file operations\n", 1);
    }

    let mut paths = BTreeMap::new();
    for f in &parsed_files {
        if f.destination.as_ref() == Some(&f.path) {
            return err_out("apply_patch: duplicate or conflicting patch paths\n", 2);
        }
        for (path, label) in std::iter::once((&f.path, &f.label))
            .chain(f.destination.iter().zip(f.destination_label.iter()))
        {
            paths.entry(path.clone()).or_insert(label);
        }
    }
    for path in paths.keys() {
        if path
            .match_indices('/')
            .skip(1)
            .any(|(i, _)| paths.contains_key(&path[..i]))
        {
            return err_out("apply_patch: duplicate or conflicting patch paths\n", 2);
        }
    }
    let mut publications = PatchPublications {
        fs,
        targets: BTreeMap::new(),
        acquired: Vec::new(),
    };
    for path in paths.keys() {
        let value = match inspect_apply_patch_path(path, fs, budget) {
            Ok(value) => value,
            Err(error) => return error,
        };
        publications.targets.insert(path.clone(), value);
    }
    let identity_memory = budget.alloc_guard.scope();
    let retained = publications.targets.values().filter(|value| value.target.entry.is_some()).count();
    if retained != 0 {
        // Cover hash buckets/control bytes and both inode vectors before allocating.
        let bytes = retained.saturating_add(4).saturating_mul(
            4 * (std::mem::size_of::<crate::vfs::fuse::FuseStorageIdentity>() + 1)
                + 2 * std::mem::size_of::<crate::vfs::fuse::FuseInode>(),
        );
        if let Err(error) = identity_memory.reserve(bytes) {
            return err_out(&format!("apply_patch: {}\n", budget.record_exceeded(error)), 1);
        }
    }
    let mut storage_identities = std::collections::HashSet::with_capacity(retained);
    let mut identities = Vec::with_capacity(retained);
    let mut unknown_identities = Vec::with_capacity(retained);
    let mut unreadable = None;
    let mut staged_ops: Vec<(String, Option<Vec<u8>>, usize)> = Vec::new();
    let mut staged_paths: BTreeMap<String, usize> = BTreeMap::new();
    let mut summary_lines: Vec<String> = Vec::new();
    let operation = crate::vfs::fuse::FuseOptions {
        cancel: Some(&budget.cancel_token),
        ..Default::default()
    };

    for (path, label) in &paths {
        if let Some(entry) = publications.targets[path].target.entry.as_ref() {
            let stat = &entry.stat.metadata;
            if stat.kind != crate::vfs::VfsEntryKind::File || (stat.mode & 0o170000) == 0o020000 {
                return err_out(
                    &format!("apply_patch: target is not a regular file: {label}\n"),
                    1,
                );
            }
            let identity = match operation.check()
                .and_then(|()| fs.storage_identity(entry.ino, &operation))
                .and_then(|identity| operation.check().map(|()| identity))
            {
                Ok(identity) => identity,
                Err(error) => return err_out(&format!("apply_patch: {error}\n"), 1),
            };
            // Private proofs identify backing storage across retained views. Unknown
            // providers still own every comparison involving one of their targets.
            let comparisons = if let Some(identity) = identity {
                if !storage_identities.insert(identity) {
                    return err_out(
                        "apply_patch: patch operations refer to the same backing entry\n",
                        1,
                    );
                }
                &unknown_identities
            } else {
                unknown_identities.push(entry.ino);
                &identities
            };
            for &ino in comparisons {
                match fs.same_inode(entry.ino, ino, &operation)
                    .and_then(|same| operation.check().map(|()| same))
                {
                    Ok(Some(true)) => {
                        return err_out(
                            "apply_patch: patch operations refer to the same backing entry\n",
                            1,
                        );
                    }
                    Ok(_) => (),
                    Err(error) => return err_out(&format!("apply_patch: {error}\n"), 1),
                }
            }
            identities.push(entry.ino);
            if stat.mode & 0o400 == 0 && unreadable.is_none() {
                unreadable = Some(path);
            }
        }
    }
    for f in &parsed_files {
        for path in std::iter::once(&f.path).chain(f.destination.iter()) {
            let value = &publications.targets[path];
            let parent = path == &f.path
                && (f.destination.is_some() || matches!(f.kind, ApplyPatchFileKind::Delete));
            let (stat, display) = if !parent && let Some(entry) = &value.target.entry {
                (entry.stat.clone(), path.clone())
            } else {
                let stat = match fs.getattr(value.target.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: operation.clone(), expected: None }) {
                    Ok(stat) => stat,
                    Err(error) => return err_out(&format!("apply_patch: {error}\n"), 1),
                };
                let display = crate::vfs::dirname_posix_path(&crate::vfs::bytes_to_stream_string(
                    &value.target.canonical_path,
                ));
                (stat, display)
            };
            if stat.metadata.mode & 0o200 == 0 {
                return err_out(&format!("apply_patch: permission denied: {display}\n"), 1);
            }
        }
    }
    if let Some(path) = unreadable {
        return err_out(&format!("apply_patch: permission denied: {path}\n"), 1);
    }

    for (i, f) in parsed_files.iter().enumerate() {
        let exists = staged_paths.get(&f.path).map_or_else(
            || publications.targets[&f.path].target.entry.is_some(),
            |&index| staged_ops[index].1.is_some(),
        );
        if !exists && !matches!(f.kind, ApplyPatchFileKind::Add) {
            return err_out(&format!("apply_patch: missing target: {}\n", f.label), 1);
        }
        let start = staged_ops.len();
        match f.kind {
            ApplyPatchFileKind::Add => {
                let payload = if f.added.is_empty() {
                    String::new()
                } else {
                    format!("{}\n", f.added.join("\n"))
                };
                staged_ops.push((f.path.clone(), Some(payload.into_bytes()), i + 1));
                summary_lines.push(format!("A {}", f.label));
            }
            ApplyPatchFileKind::Delete => {
                staged_ops.push((f.path.clone(), None, i + 1));
                summary_lines.push(format!("D {}", f.label));
            }
            ApplyPatchFileKind::Update => {
                let original;
                let orig_bytes = if let Some(&index) = staged_paths.get(&f.path) {
                    staged_ops[index].1.as_deref().unwrap()
                } else {
                    original = match super::read_observed_file(
                        fs,
                        budget,
                        publications.targets[&f.path].target.entry.as_ref().unwrap(),
                        &operation,
                    ) {
                        Ok(b) => b,
                        Err(e) => return err_out(&format!("apply_patch: {e}\n"), 1),
                    };
                    &original
                };
                let updated_bytes = if f.hunks.is_empty() {
                    orig_bytes.to_vec()
                } else {
                    let orig = match std::str::from_utf8(orig_bytes) {
                        Ok(s) => s,
                        Err(_) => return err_out("apply_patch: invalid UTF-8\n", 1),
                    };
                    let mut offsets = vec![0];
                    for (i, byte) in orig.bytes().enumerate() {
                        if byte == b'\n'
                            || (byte == b'\r' && orig.as_bytes().get(i + 1) != Some(&b'\n'))
                        {
                            offsets.push(i + 1);
                        }
                    }
                    if offsets.last() != Some(&orig.len()) {
                        offsets.push(orig.len());
                    }
                    let count = offsets.len() - 1;
                    let default_ending = if count > 0 {
                        match patch_record(orig, &offsets, 0).1 {
                            "" => "\n",
                            ending => ending,
                        }
                    } else {
                        "\n"
                    };
                    let mut replacements = Vec::new();
                    let mut cursor = 0usize;
                    for hunk in &f.hunks {
                        let mut anchor_pos: Option<usize> = None;
                        for anc in &hunk.anchors {
                            let Some(apos) = find_apply_patch_slice(
                                orig,
                                &offsets,
                                std::slice::from_ref(anc),
                                cursor,
                                false,
                            ) else {
                                return err_out(
                                    &format!(
                                        "apply_patch: context anchor not found: {}\n",
                                        f.label
                                    ),
                                    1,
                                );
                            };
                            cursor = apos + 1;
                            anchor_pos = Some(apos);
                        }
                        let mut pattern: Vec<String> = hunk
                            .lines
                            .iter()
                            .filter(|(k, _)| *k != '+')
                            .map(|(_, s)| s.clone())
                            .collect();
                        if pattern.is_empty() {
                            continue;
                        }
                        let search_start = if let Some(ap) = anchor_pos
                            && apply_patch_norm(patch_record(orig, &offsets, ap).0, 3)
                                == apply_patch_norm(&pattern[0], 3)
                        {
                            ap
                        } else {
                            cursor
                        };
                        let mut start_opt =
                            find_apply_patch_slice(orig, &offsets, &pattern, search_start, hunk.eof);
                        let mut length = hunk.lines.len();
                        // Retry only after every matching pass rejects the full pattern.
                        if start_opt.is_none() && pattern.last().is_some_and(String::is_empty) {
                            pattern.pop();
                            if let Some(i) = hunk.lines.iter().rposition(|(kind, _)| *kind != '-')
                                && hunk.lines[i].1.is_empty()
                            {
                                length = i;
                            }
                            start_opt = if pattern.is_empty() {
                                Some(search_start)
                            } else {
                                find_apply_patch_slice(orig, &offsets, &pattern, search_start, hunk.eof)
                            };
                        }
                        let Some(start) = start_opt else {
                            return err_out(
                                &format!("apply_patch: expected context not found: {}\n", f.label),
                                1,
                            );
                        };
                        cursor = start + pattern.len();
                        replacements.push((start, cursor, &hunk.lines[..length]));
                    }

                    let mut out_str = String::new();
                    let mut emit = |text: &str, ending: &str| {
                        let ending = if ending.is_empty() {
                            default_ending
                        } else {
                            ending
                        };
                        out_str.push_str(text);
                        out_str.push_str(ending);
                    };
                    let mut pos = 0;
                    for (start, end, lines) in replacements {
                        if start < pos {
                            return err_out("apply_patch: overlapping update hunks\n", 1);
                        }
                        for i in pos..start {
                            let (text, ending) = patch_record(orig, &offsets, i);
                            emit(text, ending);
                        }
                        let mut matched = start;
                        for (kind, text) in lines {
                            match kind {
                                ' ' if matched >= end => {
                                    emit(text, default_ending);
                                    matched += 1;
                                }
                                ' ' => {
                                    let (text, ending) = patch_record(orig, &offsets, matched);
                                    emit(text, ending);
                                    matched += 1;
                                }
                                '-' => matched += 1,
                                '+' => emit(text, default_ending),
                                _ => {}
                            }
                        }
                        pos = end;
                    }
                    for i in pos..count {
                        let (text, ending) = patch_record(orig, &offsets, i);
                        emit(text, ending);
                    }
                    for hunk in &f.hunks {
                        if hunk.lines.iter().all(|(kind, _)| *kind == '+') {
                            for (_, text) in &hunk.lines {
                                emit(text, default_ending);
                            }
                        }
                    }
                    out_str.into_bytes()
                };
                if let Some(dest) = &f.destination {
                    staged_ops.push((dest.clone(), Some(updated_bytes), i + 1));
                    staged_ops.push((f.path.clone(), None, i + 1));
                    summary_lines.push(format!(
                        "M {}",
                        f.destination_label.as_deref().unwrap_or(&f.label)
                    ));
                } else {
                    staged_ops.push((f.path.clone(), Some(updated_bytes), i + 1));
                    summary_lines.push(format!("M {}", f.label));
                }
            }
        }
        for (index, (path, _, _)) in staged_ops.iter().enumerate().skip(start) {
            staged_paths.insert(path.clone(), index);
        }
    }

    for (path, data, ordinal) in staged_ops {
        let unchanged = if !publications.targets[&path].ordinary_write
            && let (Some(bytes), Some(entry)) = (
            data.as_deref(),
            publications.targets[&path].target.entry.as_ref(),
        ) {
            match super::read_observed_file(fs, budget, entry, &operation) {
                Ok(original) => original == bytes,
                Err(error) => return err_out(&format!("apply_patch: {error}\n"), 1),
            }
        } else {
            false
        };
        if let Err(e) = publications.commit(budget, &path, data.as_deref(), unchanged) {
            let detail = match e.split_once(':').map(|(code, _)| code) {
                Some(code @ ("ENOSPC" | "EFBIG" | "EACCES")) => {
                    let message = match code {
                        "ENOSPC" => "no space left on device",
                        "EFBIG" => "file too large",
                        _ => "permission denied",
                    };
                    let mut detail = format!("{message}: {path}");
                    if let Some((_, cleanup)) = e.split_once("; ") {
                        detail.push_str("; ");
                        detail.push_str(cleanup);
                    }
                    detail
                }
                _ => e,
            };
            return err_out(
                &format!("apply_patch: operation {ordinal}; prior changes may remain: {detail}\n"),
                1,
            );
        }
    }
    if let Err(error) = publications.forget() {
        return err_out(&format!("apply_patch: {error}\n"), 1);
    }

    let mut out = String::from("Success. Updated the following files:\n");
    for kind in ['A', 'M', 'D'] {
        for line in summary_lines.iter().filter(|line| line.starts_with(kind)) {
            out.push_str(line);
            out.push('\n');
        }
    }
    ok_out(&out)
}

fn parse_cmp_byte_count(raw: &str, opt_name: &str, max_val: u128) -> Result<usize, String> {
    let err = || format!("invalid {opt_name} value '{raw}'");
    if raw.is_empty() {
        return Err(err());
    }
    let negative = raw.starts_with('-');
    let mut pos = usize::from(negative || raw.starts_with('+'));
    let bytes = raw.as_bytes();
    let base = if pos + 2 <= bytes.len()
        && bytes[pos] == b'0'
        && (bytes[pos + 1] == b'x' || bytes[pos + 1] == b'X')
    {
        pos += 2;
        16u32
    } else if pos + 1 < bytes.len() && bytes[pos] == b'0' && bytes[pos + 1].is_ascii_digit() {
        pos += 1;
        8u32
    } else {
        10u32
    };
    let start = pos;
    while pos < raw.len() {
        let ch = raw[pos..].chars().next().unwrap();
        if ch.to_digit(base).is_some() {
            pos += ch.len_utf8();
        } else {
            break;
        }
    }
    let num_part = &raw[start..pos];
    let suf_part = &raw[pos..];
    if num_part.is_empty() && !(start == 0 && !suf_part.is_empty()) {
        return Err(err());
    }
    let mut val: u128 = if num_part.is_empty() {
        1
    } else {
        let mut acc = 0u128;
        for ch in num_part.chars() {
            let d = ch.to_digit(base).ok_or_else(err)? as u128;
            acc = acc
                .checked_mul(base as u128)
                .and_then(|v| v.checked_add(d))
                .ok_or_else(err)?;
        }
        acc
    };
    if !suf_part.is_empty() {
        let first = suf_part.chars().next().unwrap();
        let power: u32 = match first {
            'k' | 'K' => 1,
            'M' => 2,
            'G' => 3,
            'T' => 4,
            'P' => 5,
            'E' => 6,
            'Z' => 7,
            'Y' => 8,
            _ => return Err(err()),
        };
        let tail = &suf_part[first.len_utf8()..];
        let mult: u128 = match tail {
            "" | "iB" => 1024u128.pow(power),
            "B" | "D" => 1000u128.pow(power),
            _ => return Err(err()),
        };
        val = val.checked_mul(mult).ok_or_else(err)?;
    }
    if (negative && val != 0) || val > max_val {
        return Err(err());
    }
    Ok(val.min(usize::MAX as u128) as usize)
}

fn cmp_print_byte(byte: u8) -> String {
    let prefix = if byte >= 128 { "M-" } else { "" };
    let ch = byte & 127;
    let body = if ch < 32 {
        format!("^{}", (ch + 64) as char)
    } else if ch == 127 {
        "^?".to_string()
    } else {
        (ch as char).to_string()
    };
    format!("{prefix}{body}")
}

fn cmd_cmp(
    command: &str,
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut silent = false;
    let mut verbose_list = false;
    let mut print_bytes = false;
    let mut skips = (0usize, 0usize);
    let mut max_bytes: Option<usize> = None;
    let mut files = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    let posixly_correct = env.contains_key("POSIXLY_CORRECT");

    let apply_skip = |v: &str, sk: &mut (usize, usize)| -> Result<(), String> {
        if let Some((s1, s2)) = v.split_once(':') {
            let n1 = parse_cmp_byte_count(s1, "--ignore-initial", i64::MAX as u128)
                .map_err(|_| format!("invalid --ignore-initial value '{v}'"))?;
            let n2 = parse_cmp_byte_count(s2, "--ignore-initial", i64::MAX as u128)?;
            sk.0 = sk.0.max(n1);
            sk.1 = sk.1.max(n2);
        } else {
            let n1 = parse_cmp_byte_count(v, "--ignore-initial", i64::MAX as u128)
                .map_err(|_| format!("invalid --ignore-initial value '{v}'"))?;
            sk.0 = sk.0.max(n1);
            sk.1 = sk.1.max(n1);
        }
        Ok(())
    };
    let cmp_usage_err = |msg: &str| -> BuiltinOutcome {
        err_out(
            &format!("cmp: {msg}\ncmp: Try 'cmp --help' for more information.\n"),
            2,
        )
    };

    let long_opts: &[(&str, char)] = &[
        ("print-bytes", 'b'),
        ("print-chars", 'c'),
        ("ignore-initial", 'i'),
        ("verbose", 'l'),
        ("bytes", 'n'),
        ("silent", 's'),
        ("quiet", 's'),
        ("version", 'v'),
        ("help", 'h'),
    ];

    while i < args.len() {
        let a = &args[i];
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.clone());
            if posixly_correct {
                ended = true;
            }
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            let (name, eq_val) = match a[2..].split_once('=') {
                Some((n, v)) => (n, Some(v)),
                None => (&a[2..], None),
            };
            let exact = long_opts.iter().find(|&&(k, _)| k == name).copied();
            let selected = if let Some(ex) = exact {
                ex
            } else {
                let matches: Vec<(&str, char)> = long_opts
                    .iter()
                    .copied()
                    .filter(|&(k, _)| k.starts_with(name))
                    .collect();
                if matches.is_empty() {
                    return cmp_usage_err(&format!("unrecognized option '{a}'"));
                }
                let first_key = matches[0].1;
                if matches.iter().any(|&(_, ch)| ch != first_key) {
                    let poss: Vec<String> =
                        matches.iter().map(|&(k, _)| format!("'--{k}'")).collect();
                    return cmp_usage_err(&format!(
                        "option '{a}' is ambiguous; possibilities: {}",
                        poss.join(" ")
                    ));
                }
                matches[0]
            };
            let (sel_name, key) = selected;
            match key {
                's' => {
                    if eq_val.is_some() {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' doesn't allow an argument"
                        ));
                    }
                    if verbose_list {
                        return cmp_usage_err("options -l and -s are incompatible");
                    }
                    silent = true;
                    i += 1;
                }
                'l' => {
                    if eq_val.is_some() {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' doesn't allow an argument"
                        ));
                    }
                    if silent {
                        return cmp_usage_err("options -l and -s are incompatible");
                    }
                    verbose_list = true;
                    i += 1;
                }
                'b' | 'c' => {
                    if eq_val.is_some() {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' doesn't allow an argument"
                        ));
                    }
                    print_bytes = true;
                    i += 1;
                }
                'v' => {
                    if eq_val.is_some() {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' doesn't allow an argument"
                        ));
                    }
                    return ok_out(&format!("{command} (virtual-bash)\n"));
                }
                'h' => {
                    if eq_val.is_some() {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' doesn't allow an argument"
                        ));
                    }
                    if command == "zcmp" {
                        return ok_out("Usage: zcmp [OPTION]... FILE1 [FILE2]\nCompare bytes using cmp options, decoding compressed inputs.\nWith one compressed file, compare it with the raw file obtained by removing its suffix.\nExit status: 0 if equal, 1 if different, 2 on error.\n");
                    }
                    return ok_out(
                        "Usage: cmp [OPTION]... FILE1 [FILE2 [SKIP1 [SKIP2]]]\nCompare bytes in the virtual filesystem; omitted FILE2 or '-' reads stdin.\n  -s, --silent, --quiet  report status only\n  -l, --verbose         list differing bytes in octal\n  -b, -c, --print-bytes  also display byte characters\n  -i, --ignore-initial=SKIP[:SKIP2]  skip initial bytes\n  -n, --bytes=LIMIT     compare at most LIMIT bytes\n  --help, -v, --version show virtual-bash command information\n",
                    );
                }
                'i' => {
                    let val = if let Some(v) = eq_val {
                        i += 1;
                        v.to_string()
                    } else if i + 1 < args.len() {
                        let v = args[i + 1].clone();
                        i += 2;
                        v
                    } else {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' requires an argument"
                        ));
                    };
                    if let Err(e) = apply_skip(&val, &mut skips) {
                        return cmp_usage_err(&e);
                    }
                }
                'n' => {
                    let val = if let Some(v) = eq_val {
                        i += 1;
                        v.to_string()
                    } else if i + 1 < args.len() {
                        let v = args[i + 1].clone();
                        i += 2;
                        v
                    } else {
                        return cmp_usage_err(&format!(
                            "option '--{sel_name}' requires an argument"
                        ));
                    };
                    match parse_cmp_byte_count(&val, "--bytes", u64::MAX as u128) {
                        Ok(n) => max_bytes = Some(max_bytes.map_or(n, |p| p.min(n))),
                        Err(e) => return cmp_usage_err(&e),
                    }
                }
                _ => unreachable!(),
            }
        } else {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut ci = 0usize;
            while ci < chars.len() {
                match chars[ci] {
                    's' => {
                        if verbose_list {
                            return cmp_usage_err("options -l and -s are incompatible");
                        }
                        silent = true;
                    }
                    'l' => {
                        if silent {
                            return cmp_usage_err("options -l and -s are incompatible");
                        }
                        verbose_list = true;
                    }
                    'b' | 'c' => print_bytes = true,
                    'v' => return ok_out(&format!("{command} (virtual-bash)\n")),
                    'i' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return cmp_usage_err("option requires an argument -- 'i'");
                        };
                        if let Err(e) = apply_skip(&val, &mut skips) {
                            return cmp_usage_err(&e);
                        }
                        break;
                    }
                    'n' => {
                        let rest: String = chars[ci + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return cmp_usage_err("option requires an argument -- 'n'");
                        };
                        match parse_cmp_byte_count(&val, "--bytes", u64::MAX as u128) {
                            Ok(n) => max_bytes = Some(max_bytes.map_or(n, |p| p.min(n))),
                            Err(e) => return cmp_usage_err(&e),
                        }
                        break;
                    }
                    other => return cmp_usage_err(&format!("invalid option -- '{other}'")),
                }
                ci += 1;
            }
            i += 1;
        }
    }

    if files.is_empty() {
        let last_arg = args.last().map_or("cmp", |s| s.as_str());
        return cmp_usage_err(&format!("missing operand after '{last_arg}'"));
    }
    if files.len() > 4 {
        return cmp_usage_err(&format!("extra operand '{}'", files[4]));
    }
    let single = files.len() == 1;
    let decoded = if command == "zcmp" {
        match zcompare::read_pair(command, &mut files, stdin, cwd, fs, budget) {
            Ok(bytes) => Some(bytes),
            Err(error) => return err_out(&error, 2),
        }
    } else {
        None
    };
    let mut name1 = files[0].clone();
    let mut name2 = files.get(1).cloned().unwrap_or_else(|| "-".to_string());
    if let Some(pos_s1) = files.get(2) {
        match parse_cmp_byte_count(pos_s1, "--ignore-initial", i64::MAX as u128) {
            Ok(n) => skips.0 = skips.0.max(n),
            Err(e) => return cmp_usage_err(&e),
        }
    }
    if let Some(pos_s2) = files.get(3) {
        match parse_cmp_byte_count(pos_s2, "--ignore-initial", i64::MAX as u128) {
            Ok(n) => skips.1 = skips.1.max(n),
            Err(e) => return cmp_usage_err(&e),
        }
    }
    if name1 == "-" && name2 == "-" {
        return ok_out("");
    }

    let read_b = |f: &str| -> Result<Vec<u8>, (String, bool)> {
        if f == "-" {
            return Ok(crate::vfs::stream_string_to_bytes(stdin));
        }
        let full = absolute_operand(cwd, f);
        super::collect_operand(fs, budget, &full).map_err(|error| {
            if error.starts_with("EISDIR:") {
                (format!("cmp: {f}: Is a directory\n"), false)
            } else {
                (format!("cmp: {f}: {}\n", super::coreutils::file_error_reason(&error)), true)
            }
        })
    };
    let [raw1, raw2] = if let Some(bytes) = decoded {
        bytes
    } else {
        let raw1 = match read_b(&name1) {
            Ok(b) => b,
            Err((e, suppress_silent)) => {
                return err_out(if silent && suppress_silent { "" } else { &e }, 2);
            }
        };
        let raw2 = match read_b(&name2) {
            Ok(b) => b,
            Err((e, suppress_silent)) => {
                return err_out(if silent && suppress_silent { "" } else { &e }, 2);
            }
        };
        [raw1, raw2]
    };
    if command == "zcmp" {
        let first = zcompare::compressed_name(&name1);
        let second = !single && zcompare::compressed_name(&name2);
        if first {
            name1 = if second { "/dev/fd/5" } else { "-" }.into();
        }
        if second {
            name2 = "-".into();
        }
    }
    let mut b1 = &raw1[skips.0.min(raw1.len())..];
    let mut b2 = &raw2[skips.1.min(raw2.len())..];
    let mut known = usize::MAX;
    if name1 != "-" {
        known = known.min(b1.len());
    }
    if name2 != "-" {
        known = known.min(b2.len());
    }
    if let Some(limit) = max_bytes {
        known = known.min(limit);
        b1 = &b1[..limit.min(b1.len())];
        b2 = &b2[..limit.min(b2.len())];
    }
    let width = if known < usize::MAX {
        known.to_string().len()
    } else {
        19
    };

    if b1 == b2 {
        return ok_out("");
    }
    if silent {
        return BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 1,
        };
    }

    let min_len = b1.len().min(b2.len());
    let mut newlines = 0usize;
    let mut last_byte: Option<u8> = None;
    let mut out = String::new();

    for idx in 0..min_len {
        let c1 = b1[idx];
        let c2 = b2[idx];
        let compared = idx + 1;
        if c1 != c2 {
            if !verbose_list {
                let locale = env
                    .get("LC_ALL")
                    .or_else(|| env.get("LC_MESSAGES"))
                    .or_else(|| env.get("LANG"))
                    .map(|s| s.as_str())
                    .unwrap_or("");
                let unit =
                    if !print_bytes && (locale.is_empty() || locale == "C" || locale == "POSIX") {
                        "char"
                    } else {
                        "byte"
                    };
                let detail = if print_bytes {
                    format!(
                        " is {:>3o} {} {:>3o} {}",
                        c1,
                        cmp_print_byte(c1),
                        c2,
                        cmp_print_byte(c2)
                    )
                } else {
                    String::new()
                };
                return BuiltinOutcome {
                    stdout: format!(
                        "{name1} {name2} differ: {unit} {compared}, line {}{detail}\n",
                        newlines + 1
                    ),
                    stderr: String::new(),
                    exit_code: 1,
                };
            }
            if print_bytes {
                out.push_str(&format!(
                    "{compared:>width$} {:>3o} {:<4} {:>3o} {}\n",
                    c1,
                    cmp_print_byte(c1),
                    c2,
                    cmp_print_byte(c2),
                    width = width
                ));
            } else {
                out.push_str(&format!(
                    "{compared:>width$} {:>3o} {:>3o}\n",
                    c1,
                    c2,
                    width = width
                ));
            }
        }
        if c1 == b'\n' {
            newlines += 1;
        }
        last_byte = Some(c1);
    }

    let mut stderr = String::new();
    if b1.len() != b2.len() {
        let shorter = if b1.len() < b2.len() { &name1 } else { &name2 };
        let detail = if min_len == 0 {
            "which is empty".to_string()
        } else if verbose_list {
            format!("after byte {min_len}")
        } else if last_byte == Some(b'\n') {
            format!("after byte {min_len}, line {newlines}")
        } else {
            format!("after byte {min_len}, in line {}", newlines + 1)
        };
        stderr = format!("cmp: EOF on {shorter} {detail}\n");
    }

    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code: 1,
    }
}

#[derive(Clone, Copy)]
struct Diff3Range {
    start: usize,
    end: usize,
}

#[derive(Clone, Copy)]
struct Diff3Edit {
    base: Diff3Range,
    variant: Diff3Range,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Diff3RegionKind {
    Left,
    Right,
    Identical,
    Adjacent,
    Conflict,
}

#[derive(Clone, Copy)]
struct Diff3Region {
    kind: Diff3RegionKind,
    base: Diff3Range,
    left: Diff3Range,
    right: Diff3Range,
}

fn diff3_pair_edits(base: &[String], variant: &[String]) -> Vec<Diff3Edit> {
    let raw = compute_lcs_edits(base, variant);
    let mut edits = Vec::new();
    let mut b_idx = 0usize;
    let mut v_idx = 0usize;
    let mut ei = 0usize;
    while ei < raw.len() {
        if matches!(raw[ei], DiffEdit::Keep(_)) {
            b_idx += 1;
            v_idx += 1;
            ei += 1;
            continue;
        }
        let b_start = b_idx;
        let v_start = v_idx;
        while ei < raw.len() && !matches!(raw[ei], DiffEdit::Keep(_)) {
            match raw[ei] {
                DiffEdit::Delete(_) => b_idx += 1,
                DiffEdit::Insert(_) => v_idx += 1,
                DiffEdit::Keep(_) => break,
            }
            ei += 1;
        }
        edits.push(Diff3Edit {
            base: Diff3Range {
                start: b_start,
                end: b_idx,
            },
            variant: Diff3Range {
                start: v_start,
                end: v_idx,
            },
        });
    }
    edits
}

fn diff3_align_regions(
    left_lines: &[String],
    right_lines: &[String],
    left: &[Diff3Edit],
    right: &[Diff3Edit],
) -> Vec<Diff3Region> {
    let streams = [left, right];
    let mut offsets = [0usize, 0usize];
    let mut delta = [0isize, 0isize];
    let mut result = Vec::new();

    while offsets[0] < left.len() || offsets[1] < right.len() {
        let next_left = left.get(offsets[0]);
        let next_right = right.get(offsets[1]);
        let first_side = if next_right.is_none()
            || next_left.is_some_and(|nl| nl.base.start <= next_right.unwrap().base.start)
        {
            0
        } else {
            1
        };
        let first = streams[first_side][offsets[first_side]];
        let start = first.base.start;
        let mut end = first.base.end;
        let initial_delta = delta;
        let mut seen = [false, false];
        let mut overlap = false;
        let mut last: [Option<Diff3Range>; 2] = [None, None];

        loop {
            let a = left.get(offsets[0]);
            let b = right.get(offsets[1]);
            let side = if b.is_none() || a.is_some_and(|al| al.base.start <= b.unwrap().base.start)
            {
                0
            } else {
                1
            };
            let Some(edit) = streams[side].get(offsets[side]).copied() else {
                break;
            };
            if edit.base.start > end {
                break;
            }
            if let Some(other) = last[1 - side] {
                let a_empty = edit.base.start == edit.base.end;
                let b_empty = other.start == other.end;
                let ov = if a_empty && b_empty {
                    edit.base.start == other.start
                } else if a_empty {
                    edit.base.start > other.start && edit.base.start < other.end
                } else if b_empty {
                    other.start > edit.base.start && other.start < edit.base.end
                } else {
                    edit.base.start < other.end && other.start < edit.base.end
                };
                overlap = overlap || ov;
            }
            last[side] = Some(edit.base);
            seen[side] = true;
            end = end.max(edit.base.end);
            delta[side] = (edit.variant.end as isize) - (edit.base.end as isize);
            offsets[side] += 1;
        }
        let base = Diff3Range { start, end };
        let l = Diff3Range {
            start: ((start as isize) + initial_delta[0]) as usize,
            end: ((end as isize) + delta[0]) as usize,
        };
        let r = Diff3Range {
            start: ((start as isize) + initial_delta[1]) as usize,
            end: ((end as isize) + delta[1]) as usize,
        };
        let mut kind = if !seen[0] {
            Diff3RegionKind::Right
        } else if !seen[1] {
            Diff3RegionKind::Left
        } else if overlap {
            Diff3RegionKind::Conflict
        } else {
            Diff3RegionKind::Adjacent
        };
        if seen[0]
            && seen[1]
            && l.end - l.start == r.end - r.start
            && left_lines[l.start..l.end] == right_lines[r.start..r.end]
        {
            kind = Diff3RegionKind::Identical;
        }
        result.push(Diff3Region {
            kind,
            base,
            left: l,
            right: r,
        });
    }
    result
}

#[derive(Clone, PartialEq, Eq)]
struct Diff3Line {
    text: String,
    terminated: bool,
}

impl Diff3Line {
    fn cmp_key(&self, strip_cr: bool) -> String {
        let body = if strip_cr && self.terminated {
            self.text.strip_suffix('\r').unwrap_or(&self.text)
        } else {
            &self.text
        };
        if self.terminated {
            format!("{body}\n")
        } else {
            body.to_string()
        }
    }
}

fn cmd_diff3(args: &[String], stdin: &str, cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut merge = false;
    let mut selector: Option<char> = None;
    let mut write_quit = false;
    let mut initial_tab = false;
    let mut strip_trailing_cr = false;
    let mut text_mode = false;
    let mut information: Option<&str> = None;
    let mut labels: Vec<String> = Vec::new();
    let mut files: Vec<String> = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    let set_selector = |sel: &mut Option<char>, ch: char| -> Result<(), String> {
        if let Some(prev) = *sel
            && prev != ch
        {
            return Err("diff3: Incompatible script selectors\n".to_string());
        }
        *sel = Some(ch);
        Ok(())
    };
    let long_opts = [
        "diff-program",
        "easy-only",
        "ed",
        "help",
        "initial-tab",
        "label",
        "merge",
        "overlap-only",
        "show-all",
        "show-overlap",
        "strip-trailing-cr",
        "text",
        "version",
    ];
    while i < args.len() {
        let a = &args[i];
        if !ended && a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if ended || a == "-" || !a.starts_with('-') {
            files.push(a.clone());
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            let (raw_name, eq_val) = match a[2..].split_once('=') {
                Some((n, v)) => (n, Some(v)),
                None => (&a[2..], None),
            };
            let matches: Vec<&str> = long_opts
                .iter()
                .copied()
                .filter(|k| k.starts_with(raw_name))
                .collect();
            if matches.len() != 1 {
                return err_out("diff3: Unknown or ambiguous long option\n", 2);
            }
            let key = matches[0];
            if key == "diff-program" {
                return err_out("diff3: External diff programs are unavailable\n", 2);
            }
            if key != "label" && eq_val.is_some() {
                return err_out("diff3: Option does not accept a value\n", 2);
            }
            match key {
                "help" => information = Some("help"),
                "version" => {
                    if information.is_none() {
                        information = Some("version");
                    }
                }
                "merge" => merge = true,
                "show-all" => {
                    if let Err(e) = set_selector(&mut selector, 'A') {
                        return err_out(&e, 2);
                    }
                }
                "ed" => {
                    if let Err(e) = set_selector(&mut selector, 'e') {
                        return err_out(&e, 2);
                    }
                }
                "show-overlap" => {
                    if let Err(e) = set_selector(&mut selector, 'E') {
                        return err_out(&e, 2);
                    }
                }
                "overlap-only" => {
                    if let Err(e) = set_selector(&mut selector, 'x') {
                        return err_out(&e, 2);
                    }
                }
                "easy-only" => {
                    if let Err(e) = set_selector(&mut selector, '3') {
                        return err_out(&e, 2);
                    }
                }
                "initial-tab" => initial_tab = true,
                "strip-trailing-cr" => strip_trailing_cr = true,
                "text" => text_mode = true,
                "label" => {
                    let lbl = if let Some(v) = eq_val {
                        v.to_string()
                    } else if i + 1 < args.len() {
                        i += 1;
                        args[i].clone()
                    } else {
                        return err_out("diff3: Label requires a value\n", 2);
                    };
                    labels.push(lbl);
                }
                _ => unreachable!(),
            }
            i += 1;
        } else {
            for (byte_off, ch) in a[1..].char_indices() {
                match ch {
                    'm' => merge = true,
                    'A' | 'e' | 'E' | 'x' | 'X' | '3' => {
                        if let Err(e) = set_selector(&mut selector, ch) {
                            return err_out(&e, 2);
                        }
                    }
                    'i' => write_quit = true,
                    'T' => initial_tab = true,
                    'a' => text_mode = true,
                    'v' => {
                        if information.is_none() {
                            information = Some("version");
                        }
                    }
                    'L' => {
                        let rest = &a[1 + byte_off + ch.len_utf8()..];
                        let val = if !rest.is_empty() {
                            rest.to_string()
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out("diff3: Label requires a value\n", 2);
                        };
                        labels.push(val);
                        break;
                    }
                    _ => return err_out("diff3: Unsupported option\n", 2),
                }
            }
            i += 1;
        }
    }
    let eff_sel = selector.or(if merge { Some('A') } else { None });
    if merge && write_quit {
        return err_out("diff3: Incompatible options: merge and write/quit\n", 2);
    }
    if labels.len() > 3 {
        return err_out("diff3: Too many file labels\n", 2);
    }
    if !labels.is_empty() && !matches!(eff_sel, Some('A' | 'E' | 'X')) {
        return err_out("diff3: Labels require a flagging mode\n", 2);
    }
    if let Some(info) = information {
        return if info == "help" {
            ok_out(
                "Usage: diff3 [OPTION]... OURS BASE THEIRS\nReports, -m merge, -A/-e/-E/-3/-x/-X ed scripts; -a -T -L -i --strip-trailing-cr.\nNo external diff/ed programs. One stdin operand in any position. Ed labels must be single-line.\n",
            )
        } else {
            ok_out("diff3 (safe-bash; GNU diffutils 3.12 qualified profile)\n")
        };
    }
    if files.len() != 3 {
        return err_out("diff3: Exactly three operands are required\n", 2);
    }
    if files.iter().filter(|f| f.as_str() == "-").count() > 1 {
        return err_out("diff3: Multiple stdin operands are unavailable\n", 2);
    }
    let lbls = [
        labels.first().unwrap_or(&files[0]).clone(),
        labels.get(1).unwrap_or(&files[1]).clone(),
        labels.get(2).unwrap_or(&files[2]).clone(),
    ];
    if !merge
        && matches!(eff_sel, Some('A' | 'E' | 'X'))
        && lbls.iter().any(|l| l.contains('\n') || l.contains('\r'))
    {
        return err_out("diff3: Ed labels must be single-line\n", 2);
    }
    let read_raw = |p: &str| -> Result<Vec<u8>, String> {
        if p == "-" {
            return Ok(crate::vfs::stream_string_to_bytes(stdin));
        }
        let full = absolute_operand(cwd, p);
        super::collect_operand(fs, budget, &full)
            .map_err(|_| "diff3: VFS read failed\n".to_string())
    };
    let raw0 = match read_raw(&files[0]) {
        Ok(b) => b,
        Err(e) => return err_out(&e, 2),
    };
    let raw1 = match read_raw(&files[1]) {
        Ok(b) => b,
        Err(e) => return err_out(&e, 2),
    };
    let raw2 = match read_raw(&files[2]) {
        Ok(b) => b,
        Err(e) => return err_out(&e, 2),
    };
    if !text_mode
        && (raw0 != raw1 || raw1 != raw2)
        && (raw0.contains(&0) || raw1.contains(&0) || raw2.contains(&0))
    {
        return err_out("diff3: Binary input requires text comparison\n", 2);
    }
    let to_lines = |bytes: &[u8]| -> Vec<Diff3Line> {
        let text = crate::vfs::bytes_to_stream_string(bytes);
        split_diff_lines(&text)
            .into_iter()
            .map(|(l, term)| Diff3Line {
                text: l.to_string(),
                terminated: term,
            })
            .collect()
    };
    let all_files = [to_lines(&raw0), to_lines(&raw1), to_lines(&raw2)];

    let report = selector.is_none() && !merge;
    let sel = selector.unwrap_or('A');
    let preferred_common = if report { 2usize } else { 1usize };
    let common = if files[preferred_common] == "-" {
        3 - preferred_common
    } else {
        preferred_common
    };
    let other = 3 - common;

    let base_lines = &all_files[common];
    let left_lines = &all_files[0];
    let right_lines = &all_files[other];
    let base_keys: Vec<String> = base_lines
        .iter()
        .map(|l| l.cmp_key(strip_trailing_cr))
        .collect();
    let left_keys: Vec<String> = left_lines
        .iter()
        .map(|l| l.cmp_key(strip_trailing_cr))
        .collect();
    let right_keys: Vec<String> = right_lines
        .iter()
        .map(|l| l.cmp_key(strip_trailing_cr))
        .collect();
    let left_edits = diff3_pair_edits(&base_keys, &left_keys);
    let right_edits = diff3_pair_edits(&base_keys, &right_keys);
    let mut stderr = String::new();
    if !report && !merge {
        for (edits, variant_lines) in [(&left_edits, left_lines), (&right_edits, right_lines)] {
            for edit in edits {
                if edit.base.end > edit.base.start && !base_lines[edit.base.end - 1].terminated {
                    stderr.push_str("diff3: No newline at end of file\n");
                }
                if edit.variant.end > edit.variant.start
                    && !variant_lines[edit.variant.end - 1].terminated
                {
                    stderr.push_str("diff3: No newline at end of file\n");
                }
            }
        }
    }
    let mut regions = diff3_align_regions(&left_keys, &right_keys, &left_edits, &right_edits);
    if !merge && !report {
        regions.reverse();
    }

    let address = |r: Diff3Range| -> String {
        if r.start == r.end {
            format!("{}a", r.start)
        } else if r.start + 1 == r.end {
            format!("{}c", r.start + 1)
        } else {
            format!("{},{}c", r.start + 1, r.end)
        }
    };
    let indent = if initial_tab { "\t" } else { "  " };
    let emit_range = |out: &mut String, file_idx: usize, r: Diff3Range, mode: &str| -> bool {
        let mut dots = false;
        for token in &all_files[file_idx][r.start..r.end] {
            if mode == "report" {
                out.push_str(indent);
            } else if mode == "ed" && token.text.starts_with('.') {
                dots = true;
                out.push('.');
            }
            if mode == "source" {
                out.push_str(&token.text);
                if token.terminated {
                    out.push('\n');
                }
            } else {
                let body = if strip_trailing_cr && token.terminated {
                    token.text.strip_suffix('\r').unwrap_or(&token.text)
                } else {
                    &token.text
                };
                out.push_str(body);
                if token.terminated || mode == "ed" || mode == "report" {
                    out.push('\n');
                }
                if !token.terminated && mode == "report" {
                    out.push_str("\\ No newline at end of file\n");
                }
            }
        }
        dots
    };

    let mut out = String::new();
    let mut conflict = false;
    let mut cursor = 0usize;

    for region in regions {
        let mut ranges = [
            Diff3Range { start: 0, end: 0 },
            Diff3Range { start: 0, end: 0 },
            Diff3Range { start: 0, end: 0 },
        ];
        ranges[0] = region.left;
        ranges[other] = region.right;
        ranges[common] = region.base;
        let base_r = ranges[1];
        let theirs_r = ranges[2];
        let different = match region.kind {
            Diff3RegionKind::Left => 1usize,
            Diff3RegionKind::Right => other + 1,
            Diff3RegionKind::Identical => common + 1,
            Diff3RegionKind::Adjacent | Diff3RegionKind::Conflict => 0,
        };
        if report {
            if different == 0 {
                out.push_str("====\n");
            } else {
                out.push_str(&format!("===={different}\n"));
            }
            let sequence = if different == 2 {
                [0usize, 2, 1]
            } else {
                [0usize, 1, 2]
            };
            for (seq_i, &file_idx) in sequence.iter().enumerate() {
                out.push_str(&format!("{}:{}\n", file_idx + 1, address(ranges[file_idx])));
                if different == 0
                    || file_idx + 1 == different
                    || (seq_i == 1 && different != 1)
                    || (seq_i == 2 && different == 1)
                {
                    emit_range(&mut out, file_idx, ranges[file_idx], "report");
                }
            }
            continue;
        }
        let flagged =
            (different == 0 && matches!(sel, 'A' | 'E' | 'X')) || (different == 2 && sel == 'A');
        let replace = (different == 3 && matches!(sel, 'A' | 'E' | 'e' | '3'))
            || (different == 0 && matches!(sel, 'e' | 'x'));
        if merge {
            emit_range(
                &mut out,
                0,
                Diff3Range {
                    start: cursor,
                    end: region.left.start,
                },
                "source",
            );
            if flagged {
                conflict = true;
                if different == 2 {
                    out.push_str(&format!("<<<<<<< {}\n", lbls[1]));
                    emit_range(&mut out, 1, base_r, "changed");
                } else {
                    out.push_str(&format!("<<<<<<< {}\n", lbls[0]));
                    emit_range(&mut out, 0, region.left, "changed");
                    if sel == 'A' {
                        out.push_str(&format!("||||||| {}\n", lbls[1]));
                        emit_range(&mut out, 1, base_r, "changed");
                    }
                }
                out.push_str("=======\n");
                emit_range(&mut out, 2, theirs_r, "changed");
                out.push_str(&format!(">>>>>>> {}\n", lbls[2]));
            } else if replace {
                emit_range(&mut out, 2, theirs_r, "changed");
            } else {
                emit_range(&mut out, 0, region.left, "source");
            }
            cursor = region.left.end;
        } else if replace {
            if theirs_r.start == theirs_r.end {
                if region.left.start != region.left.end {
                    let addr = address(region.left);
                    out.push_str(&format!("{}d\n", &addr[..addr.len() - 1]));
                }
            } else {
                out.push_str(&format!("{}\n", address(region.left)));
                let dots = emit_range(&mut out, 2, theirs_r, "ed");
                out.push_str(".\n");
                if dots {
                    let s = region.left.start + 1;
                    let e = region.left.start + (theirs_r.end - theirs_r.start);
                    if e > s {
                        out.push_str(&format!("{s},{e}s/^\\.//\n"));
                    } else {
                        out.push_str(&format!("{s}s/^\\.//\n"));
                    }
                }
            }
        } else if flagged {
            conflict = true;
            out.push_str(&format!("{}a\n", region.left.end));
            let mut dots = false;
            if different != 2 {
                if sel == 'A' {
                    out.push_str(&format!("||||||| {}\n", lbls[1]));
                    dots = emit_range(&mut out, 1, base_r, "ed");
                }
                out.push_str("=======\n");
                dots = emit_range(&mut out, 2, theirs_r, "ed") || dots;
            }
            out.push_str(&format!(">>>>>>> {}\n.\n", lbls[2]));
            if dots {
                let s = region.left.end + 2;
                let e = region.left.end
                    + (base_r.end - base_r.start)
                    + (theirs_r.end - theirs_r.start)
                    + 2;
                out.push_str(&format!("{s},{e}s/^\\.//\n"));
            }
            out.push_str(&format!(
                "{}a\n<<<<<<< {}\n",
                region.left.start,
                lbls[if different == 2 { 1 } else { 0 }]
            ));
            if different == 2 {
                let base_dots = emit_range(&mut out, 1, base_r, "ed");
                out.push_str("=======\n.\n");
                if base_dots {
                    let s = region.left.start + 2;
                    let e = region.left.start + (base_r.end - base_r.start) + 1;
                    if e > s {
                        out.push_str(&format!("{s},{e}s/^\\.//\n"));
                    } else {
                        out.push_str(&format!("{s}s/^\\.//\n"));
                    }
                }
            } else {
                out.push_str(".\n");
            }
        }
    }

    if merge {
        emit_range(
            &mut out,
            0,
            Diff3Range {
                start: cursor,
                end: all_files[0].len(),
            },
            "source",
        );
    } else if !report && write_quit {
        out.push_str("w\nq\n");
    }

    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code: if conflict { 1 } else { 0 },
    }
}
fn cmd_wdiff(
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut statistics = false;
    let mut avoid_wraps = false;
    let mut markers = [None; 4];
    let mut ignore_case = false;
    let mut no_deleted = false;
    let mut no_inserted = false;
    let mut no_common = false;
    let mut terminal = None;
    let mut printer = false;
    let mut less = false;
    let mut options_ended = false;
    let mut diff_input = false;
    let mut operands = Vec::new();
    let mut arguments = args.iter();
    while let Some(arg) = arguments.next() {
        if options_ended || arg == "-" || !arg.starts_with('-') {
            operands.push(arg.as_str());
            continue;
        }
        let (option, attached) = if arg.starts_with("--") {
            arg.split_once('=')
                .map_or((arg.as_str(), None), |(name, value)| (name, Some(value)))
        } else {
            (arg.as_str(), None)
        };
        let flags = match option {
            "--" if attached.is_none() => {
                options_ended = true;
                continue;
            }
            "--help" if attached.is_none() => {
                return ok_out(
                    "Usage: wdiff [OPTION]... OLD NEW\nCompare whitespace-delimited words; [-deleted-] and {+inserted+}.\n  -n, --avoid-wraps  close and reopen change markers at each newline\n  -s, --statistics   report word counts and percentages\n  -i, --ignore-case  ignore ASCII case differences\n  -d, --diff-input   read a unified diff from one file or stdin\n  -1, --no-deleted   suppress deleted words\n  -2, --no-inserted  suppress inserted words\n  -3, --no-common    suppress common words\n  -a, --auto-pager   accepted for captured output; no pager is started\n  -t, --terminal     use TERM capabilities (-K is an alias)\n  -p, --printer      underline deletions and bold insertions with overstrikes\n  -l, --less-mode    also overstrike internal whitespace, except newlines\n",
                );
            }
            "--avoid-wraps" => "n",
            "--start-delete" => "w",
            "--end-delete" => "x",
            "--start-insert" => "y",
            "--end-insert" => "z",
            "--statistics" => "s",
            "--ignore-case" => "i",
            "--diff-input" => "d",
            "--no-deleted" => "1",
            "--no-inserted" => "2",
            "--no-common" => "3",
            "--terminal" => "t",
            "--printer" => "p",
            "--less-mode" => "l",
            "--auto-pager" => "a",
            _ => &arg[1..],
        };
        if attached.is_some() && !matches!(flags, "w" | "x" | "y" | "z") {
            return err_out(
                &format!("wdiff: option does not allow an argument: {option}\n"),
                2,
            );
        }
        for (index, flag) in flags.bytes().enumerate() {
            match flag {
                b'd' => diff_input = true,
                b'n' => avoid_wraps = true,
                b'w'..=b'z' => {
                    let Some(value) = attached
                        .or_else(|| flags.get(index + 1..).filter(|value| !value.is_empty()))
                        .or_else(|| arguments.next().map(String::as_str))
                    else {
                        return err_out(
                            &format!("wdiff: option requires an argument: {option}\n"),
                            2,
                        );
                    };
                    markers[usize::from(flag - b'w')] = Some(value);
                    break;
                }
                b's' => statistics = true,
                b'i' => ignore_case = true,
                b'1' => no_deleted = true,
                b'2' => no_inserted = true,
                b'3' => no_common = true,
                b't' | b'K' => {
                    terminal.get_or_insert(true);
                }
                b'p' => printer = true,
                b'l' => {
                    printer = true;
                    less = true;
                    terminal.get_or_insert(false);
                }
                // Output is captured, so auto-pager has no effect.
                b'a' => {}
                _ => return err_out(&format!("wdiff: invalid option: {arg}\n"), 2),
            }
        }
    }
    if diff_input {
        if operands.len() > 1 {
            return err_out("wdiff: expected at most one unified diff file\n", 2);
        }
        if operands.is_empty() {
            operands.push("-");
        }
    } else if operands.len() != 2 || operands.iter().filter(|&&s| s == "-").count() > 1 {
        return err_out("wdiff: expected two files (at most one stdin operand)\n", 2);
    }
    // Fixed GNU wdiff capability profiles: never consult host terminfo or spawn tput.
    let terminal_markers = if terminal == Some(true) {
        match env.get("TERM").map(String::as_str) {
            Some("xterm" | "xterm-256color" | "tmux" | "tmux-256color") => {
                Some(("\x1b[4m", "\x1b[24m", "\x1b[7m", "\x1b[27m"))
            }
            Some("screen" | "screen-256color") => {
                Some(("\x1b[4m", "\x1b[24m", "\x1b[3m", "\x1b[23m"))
            }
            Some("ansi" | "vt100") => Some(("\x1b[4m", "\x1b[m", "\x1b[7m", "\x1b[m")),
            Some("dumb") => None,
            Some(term) => {
                return err_out(
                    &format!("wdiff: terminal type `{term}' is not defined\n"),
                    2,
                );
            }
            None => {
                return err_out(
                    "wdiff: select a terminal through the TERM environment variable\n",
                    2,
                );
            }
        }
    } else {
        None
    };
    let (delete_start, delete_end, insert_start, insert_end) =
        terminal_markers.unwrap_or(if printer {
            ("", "", "", "")
        } else {
            ("[-", "-]", "{+", "+}")
        });
    let [delete_start, delete_end, insert_start, insert_end] = [
        markers[0].unwrap_or(delete_start),
        markers[1].unwrap_or(delete_end),
        markers[2].unwrap_or(insert_start),
        markers[3].unwrap_or(insert_end),
    ];
    #[derive(Clone)]
    struct WWord {
        space: String,
        text: String,
    }
    let tokenize = |bytes: &[u8]| -> (Vec<WWord>, String) {
        let is_space = |b: u8| b == 32 || (9..=13).contains(&b);
        let mut res = Vec::new();
        let mut off = 0usize;
        while off < bytes.len() {
            let start = off;
            while off < bytes.len() && is_space(bytes[off]) {
                off += 1;
            }
            let space = crate::vfs::bytes_to_stream_string(&bytes[start..off]);
            let first = off;
            while off < bytes.len() && !is_space(bytes[off]) {
                off += 1;
            }
            if first == off {
                return (res, space);
            }
            let text = crate::vfs::bytes_to_stream_string(&bytes[first..off]);
            res.push(WWord { space, text });
        }
        (res, String::new())
    };
    let mut inputs = Vec::new();
    for &name in &operands {
        let bytes = if name == "-" || (diff_input && name.is_empty()) {
            crate::vfs::stream_string_to_bytes(stdin)
        } else {
            let full = absolute_operand(cwd, name);
            match super::collect_operand(fs, budget, &full) {
                Ok(b) => b,
                Err(e) => return err_out(&format!("wdiff: {name}: {e}\n"), 2),
            }
        };
        if diff_input {
            let mut old = Vec::new();
            let mut new = Vec::new();
            // GNU routes by the first byte, even for file headers, and treats
            // CR and LF independently as line boundaries.
            for line in bytes.split_inclusive(|byte| matches!(byte, b'\r' | b'\n')) {
                match line[0] {
                    b'-' => old.extend_from_slice(&line[1..]),
                    b'+' => new.extend_from_slice(&line[1..]),
                    prefix => {
                        let common = if prefix == b' ' { &line[1..] } else { line };
                        old.extend_from_slice(common);
                        new.extend_from_slice(common);
                    }
                }
            }
            inputs.push(tokenize(&old));
            inputs.push(tokenize(&new));
        } else {
            inputs.push(tokenize(&bytes));
        }
    }
    let (a, old_trailing) = &inputs[0];
    let (b, new_trailing) = &inputs[1];
    let equal = |left: &WWord, right: &WWord| {
        if ignore_case {
            left.text.eq_ignore_ascii_case(&right.text)
        } else {
            left.text == right.text
        }
    };
    let width = b.len() + 1;
    let mut matrix = vec![0u32; (a.len() + 1) * width];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            matrix[i * width + j] = if equal(&a[i], &b[j]) {
                1 + matrix[(i + 1) * width + j + 1]
            } else {
                matrix[(i + 1) * width + j].max(matrix[i * width + j + 1])
            };
        }
    }
    let mut out = String::new();
    let separator = "\n======================================================================\n";
    let separate_changes = if no_common {
        !no_deleted || !no_inserted
    } else {
        no_deleted && no_inserted
    };
    let emphasis = !(no_common && (no_deleted || no_inserted));
    let mut i = 0usize;
    let mut j = 0usize;
    let mut changed = false;
    let mut common = 0usize;
    let mut deleted = 0usize;
    let mut inserted = 0usize;
    while i < a.len() || j < b.len() {
        if i < a.len() && j < b.len() && equal(&a[i], &b[j]) {
            common += 1;
            if !no_common {
                let word = if no_inserted && !no_deleted {
                    &a[i]
                } else {
                    &b[j]
                };
                out.push_str(&word.space);
                out.push_str(&word.text);
            }
            i += 1;
            j += 1;
            continue;
        }
        changed = true;
        let mut removed: Vec<&WWord> = Vec::new();
        let mut added: Vec<&WWord> = Vec::new();
        while (i < a.len() || j < b.len()) && !(i < a.len() && j < b.len() && equal(&a[i], &b[j])) {
            if i < a.len()
                && (j == b.len() || matrix[(i + 1) * width + j] >= matrix[i * width + j + 1])
            {
                removed.push(&a[i]);
                i += 1;
            } else {
                added.push(&b[j]);
                j += 1;
            }
        }
        if added.is_empty() {
            deleted += removed.len();
        } else if removed.is_empty() {
            inserted += added.len();
        }
        if separate_changes {
            out.push_str(separator);
        }
        for (words, hidden, start, end, deleted) in [
            (&removed, no_deleted, delete_start, delete_end, true),
            (&added, no_inserted, insert_start, insert_end, false),
        ] {
            if hidden || words.is_empty() {
                continue;
            }
            out.push_str(&words[0].space);
            if emphasis {
                out.push_str(start);
            }
            if emphasis && (avoid_wraps || printer || terminal_markers.is_some()) {
                let mut rendered = Vec::new();
                for (idx, word) in words.iter().enumerate() {
                    for (text, whitespace) in [
                        (if idx > 0 { word.space.as_str() } else { "" }, true),
                        (word.text.as_str(), false),
                    ] {
                        for byte in crate::vfs::stream_string_to_bytes(text) {
                            if byte == b'\n' {
                                if avoid_wraps || terminal_markers.is_some() {
                                    rendered.extend_from_slice(end.as_bytes());
                                }
                                rendered.push(byte);
                                if avoid_wraps || terminal_markers.is_some() {
                                    rendered.extend_from_slice(start.as_bytes());
                                }
                            } else {
                                if printer && (!whitespace || less) && !(deleted && byte == b'_') {
                                    rendered.extend_from_slice(&[
                                        if deleted { b'_' } else { byte },
                                        b'\x08',
                                    ]);
                                }
                                rendered.push(byte);
                            }
                        }
                    }
                }
                out.push_str(&crate::vfs::bytes_to_stream_string(&rendered));
            } else {
                for (idx, w) in words.iter().enumerate() {
                    if idx > 0 {
                        out.push_str(&w.space);
                    }
                    out.push_str(&w.text);
                }
            }
            if emphasis {
                out.push_str(end);
            }
        }
    }
    if no_common {
        if separate_changes {
            out.push_str(separator);
        }
    } else {
        out.push_str(if no_inserted && !no_deleted {
            old_trailing
        } else {
            new_trailing
        });
    }
    if statistics {
        for (index, total, unique, kind) in [
            (0, a.len(), deleted, "deleted"),
            (1, b.len(), inserted, "inserted"),
        ] {
            let label = if diff_input || operands[index] == "-" {
                "(null)"
            } else {
                operands[index]
            };
            out.push_str(&format!(
                "{label}: {total} word{}",
                if total == 1 { "" } else { "s" }
            ));
            if total != 0 {
                for (count, category) in [
                    (common, "common"),
                    (unique, kind),
                    (total - common - unique, "changed"),
                ] {
                    // GNU's %.0f rounds percentages to nearest, ties to even.
                    out.push_str(&format!(
                        "  {count} {:.0}% {category}",
                        100.0 * count as f64 / total as f64
                    ));
                }
            }
            out.push('\n');
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr: String::new(),
        exit_code: if changed { 1 } else { 0 },
    }
}

#[cfg(test)]
mod tests {
    use crate::vfs::fuse_runtime::{run_fuse_future, stat_fuse_path};

    use crate::shell::fixtures::{seed_file, seed_directory, contents};

    use super::*;
    use crate::vfs::MemoryVfs;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn sed_folded_ranges_preserve_neighboring_punctuation() {
        // GNU sed 4.9, LC_ALL=C: replace every match with X in these exact bytes.
        let input = "AZ[\\]^_`az";
        for extended in [false, true] {
            for (pattern, ignore_case, expected) in [
                ("[A-z]", true, "XX[\\]^_`XX"),
                ("[A-z]", false, "XXXXXXXXXX"),
                ("[M-a]", false, "AXXXXXXXXz"),
                ("[Z-a]", false, "AXXXXXXXXz"),
                ("[A-m]", true, "XZ[\\]^_`Xz"),
                ("[M-z]", true, "AX[\\]^_`aX"),
                ("[a-z]", true, "XX[\\]^_`XX"),
                ("[A-Z_]", true, "XX[\\]^X`XX"),
                ("[A-z_]", true, "XX[\\]^X`XX"),
                ("[A-_]", true, "XXXXXXX`XX"),
                ("[Z-_]", true, "AXXXXXX`aX"),
                ("[^A-z]", true, "AZ[\\]^_`az"),
            ] {
                let script = format!("s/{pattern}/X/g{}", if ignore_case { "i" } else { "" });
                let out = cmd_sed(
                    &args(&[if extended { "-E" } else { "-e" }, &script]),
                    input,
                    "/",
                    &BTreeMap::new(),
                    &MemoryVfs::new().fuse(),
                    &ExecutionBudget::default(),
                );
                assert_eq!(
                    out.exit_code, 0,
                    "{script}, extended={extended}: {}",
                    out.stderr
                );
                assert_eq!(out.stderr, "", "{script}, extended={extended}");
                assert_eq!(out.stdout, expected, "{script}, extended={extended}");
            }
            for pattern in ["[M-a]", "[Z-a]"] {
                for script in [format!("s/{pattern}/X/gi"), format!("/{pattern}/Ip")] {
                    for input in [input, ""] {
                        let out = cmd_sed(
                            &args(&[if extended { "-E" } else { "-e" }, &script]),
                            input,
                            "/",
                            &BTreeMap::new(),
                            &MemoryVfs::new().fuse(),
                            &ExecutionBudget::default(),
                        );
                        assert_eq!(out.exit_code, 1, "{script}, extended={extended}");
                        assert_eq!(out.stdout, "", "{script}, extended={extended}");
                        assert_eq!(
                            out.stderr, "sed: reversed character range\n",
                            "{script}, extended={extended}"
                        );
                    }
                }
            }
            let out = cmd_sed(
                &args(&["-n", if extended { "-E" } else { "-e" }, "/[A-z]/Ip"]),
                "_\nA\nZ\na\nz\n",
                "/",
                &BTreeMap::new(),
                &MemoryVfs::new().fuse(),
                &ExecutionBudget::default(),
            );
            assert_eq!(out.exit_code, 0, "{}", out.stderr);
            assert_eq!(out.stderr, "");
            assert_eq!(out.stdout, "A\nZ\na\nz\n", "extended={extended}");
        }
    }

    #[test]
    fn awk_redirect_keeps_the_open_file_after_rename_and_flush() {
        let storage = MemoryVfs::new();
        let session = storage.fuse();
        let mut replaced = false;
        let result = cmd_awk(
            &args(&[r#"BEGIN { print "one" > "/out"; print "replace"; fflush(); print "two" > "/out" }"#]),
            super::super::CommandInput { text: &mut String::new(), file: None },
            "/",
            &BTreeMap::new(),
            &session,
            &ExecutionBudget::default(),
            &mut |fd, chunk, output| {
                if fd == 1 && chunk.contains("replace") && !replaced {
                    replaced = true;
                    run_fuse_future(crate::vfs::fuse_runtime::rename_fuse_path(
                        &session, b"/out", b"/old", false, &Default::default(),
                    )).unwrap();
                    seed_file(&storage, "/out", b"replacement").unwrap();
                }
                super::super::capture_write(fd, chunk, output)
            },
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(replaced);
        assert_eq!(contents(&storage, "/out").unwrap(), b"replacement");
        assert_eq!(contents(&storage, "/old").unwrap(), b"one\ntwo\n");
    }

    #[test]
    fn awk_getline_resolves_targets_before_reading_and_preserves_eof_values() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        for (program, input, expected) in [
            (
                r#"BEGIN{x="seed";r=getline x;print r,x,NR,FNR}"#,
                "",
                "0 seed 0 0\n",
            ),
            (
                r#"BEGIN{i=0;a[0]="seed";r=getline a[i++];print r,i,a[0]}"#,
                "",
                "0 1 seed\n",
            ),
            (
                r#"BEGIN{i=0;a[0]="seed";r=getline a[i++];print r,i,a[0]}"#,
                "value\n",
                "1 1 value\n",
            ),
            (
                "BEGIN{r=getline a[NR];print r,(0 in a),(1 in a)}",
                "value\n",
                "1 1 0\n",
            ),
            (
                "BEGIN{i=0;r=getline a[i++];print r,i,(0 in a),length(a)}",
                "",
                "0 1 1 1\n",
            ),
            (
                r#"BEGIN{$0="left right";i=1;r=getline $(i++);print r,i,NF,$0}"#,
                "",
                "0 2 2 left right\n",
            ),
            (
                r#"BEGIN{$0="left right";i=1;r=getline $(i++);print r,i,NF,$0}"#,
                "value\n",
                "1 2 2 value right\n",
            ),
        ] {
            let out = try_run_text_command(
                "awk",
                &args(&[program]),
                input,
                "/",
                &BTreeMap::new(),
                &MemoryVfs::new().fuse(), &budget,
            )
            .unwrap();
            assert_eq!(
                (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
                (0, expected, ""),
                "{program}"
            );
        }
    }

    #[test]
    fn awk_resolves_assignment_targets_once_before_evaluating_the_right_side() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let program = r#"BEGIN {
          i=0; a[0]=4; print a[i++]++,i,a[0],(1 in a);
          i=0; print ++a[i++],i,a[0];
          i=0; print a[i++]+=10,i,a[0];
          i=0; print a[i++]=i++,i,a[0];
          x=3; x+=(x=4); print x;
          n=1; $1=2; print $(n++)++,n,$1,$2;
          b[0]="abc"; i=0; print sub(/b/,"x",b[i++]),i,b[0];
          print c["x"],length(c),("x" in c);
          d["seed"]=0; print d[0]+=length(d)
        }"#;
        let out = try_run_text_command(
            "awk",
            &args(&[program]),
            "",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (
                0,
                "4 1 5 0\n6 1 6\n16 1 16\n1 2 1\n8\n2 2 3 \n1 1 axc\n 1 1\n1\n",
                ""
            )
        );
    }

    #[test]
    fn awk_native_formatter_checks_missing_positional_arguments() {
        for format in ["%1$s", "%*1$s", "%.*1$s"] {
            assert_eq!(format_awk_printf(format, &[], None), Err((2, "not enough arguments for format")));
        }
    }

    #[test]
    fn awk_print_and_printf_expand_one_grouped_argument_list() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let fs = MemoryVfs::new();
        let session = fs.fuse();
        let program = r#"BEGIN { OFS="|"; print ((1, "x" ~ /[(]/, 2)) > "/rows"; printf (("%s:%d", "abc", 3)); print (1+2)*3,(4+5) }"#;
        let out =
            try_run_text_command("awk", &args(&[program]), "", "/", &BTreeMap::new(), &session, &budget).unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (0, "abc:39|9\n", "")
        );
        assert_eq!(contents(&fs, "/rows").unwrap(), b"1|0|2\n");
        let bad = r#"BEGIN{print "before"; print ((1,2),3); print "after"}"#;
        let out =
            try_run_text_command("awk", &args(&[bad]), "", "/", &BTreeMap::new(), &session, &budget).unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (
                2,
                "before\n",
                "awk: tuple is only valid as an array membership key\n"
            )
        );
    }

    #[test]
    fn awk_match_positions_count_preserved_input_bytes() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let stdin = crate::vfs::bytes_to_stream_string(b"a\xffz\n");
        let program = r#"{ print match($0,/z/),RSTART,RLENGTH; print match($0,/a(.)/,m),RLENGTH,ord(m[1]); print match($0,/$/),RLENGTH }"#;
        let out = try_run_text_command(
            "awk",
            &args(&["-lordchr", program]),
            &stdin,
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (0, "3 3 1\n1 2 255\n4 0\n", "")
        );
    }

    #[test]
    fn awk_calendar_obeys_the_virtual_zone_and_dst_selection() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let env = BTreeMap::from([("TZ".into(), "america/new_york".into())]);
        let program = r#"BEGIN { ENVIRON["TZ"]="UTC"; print strftime("%F %T %z %Z",0); print mktime("2024 03 10 02 30 00"),mktime("2024 11 03 01 30 00"); print mktime("1970 01 01 00 00 60",1),mktime("invalid",1) }"#;
        let result =
            try_run_text_command("awk", &args(&[program]), "", "/", &env, &MemoryVfs::new().fuse(), &budget)
                .unwrap();
        assert_eq!(
            result.stdout,
            "1969-12-31 19:00:00 -0500 EST\n1710055800 1730611800\n60 -1\n"
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }

    #[test]
    fn awk_keeps_numbers_through_variables_arrays_fields_and_function_calls() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let program = r#"function f(x) { return x } {
            x=1/3; a[1]=x; $1=x; OFMT="%.3f"; CONVFMT="%.4f";
            printf "%.12f %.12f %.12f\n", x,a[1],f($1);
            print x*3, a[1]*3, f($1)*3, x, a[1], $1;
            print "x="x, length(x), sprintf("%s",f(x)), $0
        }"#;
        let out = try_run_text_command(
            "awk",
            &args(&[program]),
            "a b\n",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!((out.exit_code, out.stderr.as_str()), (0, ""));
        assert_eq!(
            out.stdout,
            "0.333333333333 0.333333333333 0.333333333333\n1 1 1 0.333 0.333 0.333\nx=0.3333 6 0.3333 0.333333 b\n"
        );
    }

    #[test]
    fn awk_keeps_input_number_spelling_and_distinguishes_literal_strings() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let program = r#"{ x="0"; print $1, x?1:0, $2?1:0, $1==3, "003"==3; printf "%c%c%c", "65", $1, "é" }"#;
        let out = try_run_text_command(
            "awk",
            &args(&[program]),
            "003 0\n",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!(out.exit_code, 0);
        assert_eq!(
            crate::vfs::stream_string_to_bytes(&out.stdout),
            b"003 1 0 1 0\n6\x03\xc3"
        );
    }

    #[test]
    fn awk_field_references_use_numeric_indices_and_missing_fields_are_strings() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        for (program, status, stdout, stderr) in [
            (
                r#"{ CONVFMT="%.0f"; i=1.9; print $i; $i=9; j="2suffix"; print $0,$j }"#,
                0,
                "alpha\n9 beta beta\n",
                "",
            ),
            (
                "{ print $3==0; NF=4; print $4==0; $6=1; print $5==0 }",
                0,
                "0\n0\n0\n",
                "",
            ),
            (
                "{ i=-1; print 1; print $i }",
                2,
                "1\n",
                "awk: invalid or excessive field index\n",
            ),
            (
                "{ i=9007199254740992; $i=2; print $0 }",
                2,
                "",
                "awk: invalid or excessive field index\n",
            ),
        ] {
            let out = try_run_text_command(
                "awk",
                &args(&[program]),
                "alpha beta\n",
                "/",
                &BTreeMap::new(),
                &MemoryVfs::new().fuse(), &budget,
            )
            .unwrap();
            assert_eq!(
                (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
                (status, stdout, stderr),
                "{program}"
            );
        }
    }

    #[test]
    fn awk_formats_rounded_significands_and_subnormals() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let program = r#"BEGIN { printf "%.6g|%.6g|%.0e|%.1f|%.17e|%.0f|%#.1G", 999999.5, .00009999999, 2.5, 1.25, 5e-324, 1e21, 10 }"#;
        let out = try_run_text_command(
            "awk",
            &args(&[program]),
            "",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!((out.exit_code, out.stderr.as_str()), (0, ""));
        assert_eq!(
            out.stdout,
            "1e+06|0.0001|2e+00|1.2|4.94065645841246544e-324|1000000000000000000000|1.E+01"
        );
    }

    #[test]
    fn awk_formats_negative_zero_and_high_general_precision() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let out = try_run_text_command(
            "awk",
            &args(&[r#"BEGIN { printf "%+.0f|%.100g", -0, .000125 }"#]),
            "",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!((out.exit_code, out.stderr.as_str()), (0, ""));
        assert_eq!(out.stdout, "-0|0.000125000000000000002602085213965210641617886722087860107421875");
    }

    #[test]
    fn awk_preserves_nonfinite_math_and_float_output() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        for (program, input, expected) in [
            (
                r#"{print $1, int($1)}"#,
                "1e999\n-1e999\n",
                "1e999 +inf\n-1e999 -inf\n",
            ),
            (
                r#"BEGIN {print sqrt(-1), log(0), log(-1), exp(1000), int(sqrt(-1))}"#,
                "",
                "-nan -inf -nan +inf -nan\n",
            ),
            (
                r#"BEGIN {x=exp(1000); print x, "value=" x, log(x), sin(x), cos(x)}"#,
                "",
                "+inf value=+inf +inf -nan -nan\n",
            ),
            (
                r#"BEGIN {printf "%#f|%010f|%+g|%G|%.101g\n", exp(1000), exp(1000), sqrt(-1), log(0), exp(1000)}"#,
                "",
                "+inf|      +inf|-nan|-INF|+inf\n",
            ),
            (
                r#"BEGIN {printf "%s|%.2s|%8s\n", exp(1000), log(0), sqrt(-1)}"#,
                "",
                "+inf|-i|    -nan\n",
            ),
        ] {
            let out = try_run_text_command(
                "awk",
                &args(&[program]),
                input,
                "/",
                &BTreeMap::new(),
                &MemoryVfs::new().fuse(), &budget,
            )
            .unwrap();
            // This table only generates NaNs through arithmetic, whose sign is host-dependent.
            // Explicit signed NaN inputs remain exact in the awk_strtonum fixtures.
            let stdout = out.stdout.replace("+nan", "-nan");
            assert_eq!(
                (out.exit_code, stdout.as_str(), out.stderr.as_str()),
                (0, expected, ""),
                "{program}"
            );
        }
    }

    #[test]
    fn awk_integer_formats_preserve_nonfinite_results() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let out = try_run_text_command(
            "awk",
            &args(&[r#"BEGIN { print 1; printf "%d", "1e999"; print 2 }"#]),
            "",
            "/",
            &BTreeMap::new(),
            &MemoryVfs::new().fuse(), &budget,
        )
        .unwrap();
        assert_eq!(
            (out.exit_code, out.stdout.as_str(), out.stderr.as_str()),
            (0, "1\n+inf2\n", "")
        );
    }

    #[test]
    fn unit_sed_awk_diff_patch_apply_patch_cmp_wdiff() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        let env = BTreeMap::new();
        seed_directory(&vfs, "/work").unwrap();

        let sed_out = try_run_text_command(
            "sed",
            &args(&["-E", "s/([a-z]+)=([0-9]+)/\\2:\\1/g"]),
            "foo=12 bar=34\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(sed_out.exit_code, 0);
        assert_eq!(sed_out.stdout, "12:foo 34:bar\n");

        let awk_out = try_run_text_command(
            "awk",
            &args(&["-F:", "{ sum += $2 } END { print sum }"]),
            "a:10\nb:25\nc:7\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_out.exit_code, 0);
        assert_eq!(awk_out.stdout, "42\n");

        seed_file(&vfs, "/work/orig.txt", b"line1\nline2\nline3\n")
            .unwrap();
        seed_file(&vfs, "/work/mod.txt", b"line1\nline2_changed\nline3\n")
            .unwrap();
        let diff_out = try_run_text_command(
            "diff",
            &args(&["-u", "/work/orig.txt", "/work/mod.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(diff_out.exit_code, 1);
        assert!(diff_out.stdout.contains("-line2\n+line2_changed\n"));

        let patch_out = try_run_text_command(
            "patch",
            &args(&["/work/orig.txt"]),
            &diff_out.stdout,
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(patch_out.exit_code, 0);
        assert_eq!(
            contents(&vfs, "/work/orig.txt").unwrap(),
            b"line1\nline2_changed\nline3\n"
        );

        let cmp_same = try_run_text_command(
            "cmp",
            &args(&["/work/orig.txt", "/work/mod.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_same.exit_code, 0);

        seed_file(&vfs, "/work/w1.txt", b"the quick brown fox\n")
            .unwrap();
        seed_file(&vfs, "/work/w2.txt", b"the fast brown dog\n")
            .unwrap();
        let wdiff_out = try_run_text_command(
            "wdiff",
            &args(&["/work/w1.txt", "/work/w2.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(wdiff_out.exit_code, 1);
        assert!(wdiff_out.stdout.contains("[-quick-] {+fast+}"));
    }

    #[test]
    fn unit_sed_in_place_and_awk_associative_aggregation() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work").unwrap();
        seed_file(&vfs, "/work/cfg.ini", b"port=8080\nhost=localhost\n")
            .unwrap();
        let env = BTreeMap::new();

        let sed_i = try_run_text_command(
            "sed",
            &args(&["-i", "s/8080/9090/g", "/work/cfg.ini"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(sed_i.exit_code, 0);
        assert_eq!(
            String::from_utf8_lossy(&contents(&vfs, "/work/cfg.ini").unwrap()),
            "port=9090\nhost=localhost\n"
        );

        let awk_agg = try_run_text_command(
            "awk",
            &args(&[
                "-F,",
                "{ sum[$1] += $2 } END { print \"a=\" sum[\"a\"], \"b=\" sum[\"b\"] }",
            ]),
            "a,10\nb,20\na,15\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_agg.exit_code, 0);
        assert_eq!(awk_agg.stdout, "a=25 b=20\n");
    }

    #[test]
    fn unit_cmp_wdiff_and_diff3_merge_operations() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work").unwrap();
        let env = BTreeMap::new();
        seed_file(&vfs, "/work/f1.txt", b"hello one world\n")
            .unwrap();
        seed_file(&vfs, "/work/f2.txt", b"hello two world\n")
            .unwrap();

        let cmp_same = try_run_text_command(
            "cmp",
            &args(&["/work/f1.txt", "/work/f1.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_same.exit_code, 0);

        let cmp_diff = try_run_text_command(
            "cmp",
            &args(&["-s", "/work/f1.txt", "/work/f2.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_diff.exit_code, 1);

        let wdiff = try_run_text_command(
            "wdiff",
            &args(&["/work/f1.txt", "/work/f2.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(wdiff.exit_code, 1);
        assert!(wdiff.stdout.contains("[-one-]") && wdiff.stdout.contains("{+two+}"));
    }

    #[test]
    fn unit_diff_formats_patch_backups_apply_patch_move_cmp_skip_and_diff3_conflict() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work").unwrap();
        let env = BTreeMap::new();
        seed_file(&vfs, "/work/a.txt", b"common\nold_val\n").unwrap();
        seed_file(&vfs, "/work/b.txt", b"common\nnew_val\n").unwrap();

        let ifdef = try_run_text_command(
            "diff",
            &args(&["-D", "FLAG", "/work/a.txt", "/work/b.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(ifdef.exit_code, 1);
        assert!(
            ifdef
                .stdout
                .contains("#ifndef FLAG\nold_val\n#else /* FLAG */\nnew_val\n#endif /* FLAG */\n")
        );

        let rcs = try_run_text_command(
            "diff",
            &args(&["-n", "/work/a.txt", "/work/b.txt"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(rcs.exit_code, 1);
        assert_eq!(rcs.stdout, "d2 1\na2 1\nnew_val\n");

        let ap = try_run_text_command(
            "apply_patch",
            &args(&[]),
            "*** Begin Patch\n*** Update File: a.txt\n*** Move to: moved.txt\n@@\n common\n-old_val\n+moved_val\n*** End Patch\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(ap.exit_code, 0);
        assert!(!stat_fuse_path(&session, b"/work/a.txt", &Default::default()).is_ok());
        assert_eq!(
            contents(&vfs, "/work/moved.txt").unwrap(),
            b"common\nmoved_val\n"
        );

        seed_file(&vfs, "/work/c1.bin", b"AAXBB").unwrap();
        seed_file(&vfs, "/work/c2.bin", b"AAYBB").unwrap();
        let cmp_l = try_run_text_command(
            "cmp",
            &args(&["-l", "/work/c1.bin", "/work/c2.bin"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_l.exit_code, 1);
        assert_eq!(cmp_l.stdout, "3 130 131\n");

        let cmp_skip = try_run_text_command(
            "cmp",
            &args(&["-s", "-i", "3:3", "/work/c1.bin", "/work/c2.bin"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_skip.exit_code, 0);

        seed_file(&vfs, "/work/m.txt", b"mine\nsame\n").unwrap();
        seed_file(&vfs, "/work/o.txt", b"base\nsame\n").unwrap();
        seed_file(&vfs, "/work/t.txt", b"theirs\nsame\n").unwrap();
        let d3 = try_run_text_command(
            "diff3",
            &args(&[
                "-m",
                "-L",
                "M",
                "-L",
                "O",
                "-L",
                "T",
                "/work/m.txt",
                "/work/o.txt",
                "/work/t.txt",
            ]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(d3.exit_code, 1);
        assert!(
            d3.stdout
                .contains("<<<<<<< M\nmine\n||||||| O\nbase\n=======\ntheirs\n>>>>>>> T\n")
        );
    }

    #[test]
    fn unit_sed_hold_space_branching_and_awk_functions_getline_subsep() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work").unwrap();
        let env = BTreeMap::new();

        let sed_rev = try_run_text_command(
            "sed",
            &args(&["1!G;h;$!d"]),
            "one\ntwo\nthree\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(sed_rev.exit_code, 0);
        assert_eq!(sed_rev.stdout, "three\ntwo\none\n");

        let sed_branch = try_run_text_command(
            "sed",
            &args(&[":loop; s/^0\\([0-9]\\)/\\1/; t loop"]),
            "00042\n000\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(sed_branch.exit_code, 0);
        assert_eq!(sed_branch.stdout, "42\n0\n");

        let awk_fn = try_run_text_command(
            "awk",
            &args(&["function f(n) { return n <= 1 ? 1 : n * f(n - 1) } BEGIN { g[\"a\", \"b\"] = f(5); print ((\"a\", \"b\") in g), g[\"a\", \"b\"] }"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_fn.exit_code, 0);
        assert_eq!(awk_fn.stdout, "1 120\n");

        let awk_rs = try_run_text_command(
            "awk",
            &args(&["BEGIN { RS = \"::\" } { print $0 }"]),
            "a::b::",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_rs.exit_code, 0);
        assert_eq!(awk_rs.stdout, "a\nb\n");
        assert_eq!(awk_rs.stderr, "");
    }

    #[test]
    fn unit_awk_paragraph_nextfile_sed_range_negation_write_file_and_patch_reverse() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work").unwrap();
        let env = BTreeMap::new();

        seed_file(&vfs, "/work/p1.txt", b"a=1\nb=2\n\na=3\nb=4\n")
            .unwrap();
        seed_file(&vfs, "/work/p2.txt", b"a=5\nb=6\n").unwrap();
        let awk_nf = try_run_text_command(
            "awk",
            &args(&[
                "BEGIN { RS=\"\"; FS=\"\\n\"; OFS=\"|\" } { print FNR, NR, $1, $2; if (FNR == 1) nextfile }",
                "/work/p1.txt",
                "/work/p2.txt",
            ]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_nf.exit_code, 0);
        assert_eq!(awk_nf.stdout, "1|1|a=1|b=2\n1|2|a=5|b=6\n");

        let sed_w = try_run_text_command(
            "sed",
            &args(&["2,3!s#/bin#/sbin#g; /sbin/w /work/out.txt"]),
            "/usr/bin\n/opt/bin\n/var/bin\n/home/bin\n",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(sed_w.exit_code, 0);
        assert_eq!(
            contents(&vfs, "/work/out.txt").unwrap(),
            b"/usr/sbin\n/home/sbin\n"
        );
    }

    #[test]
    fn patch_publication_rejects_stale_content_and_parent_bindings() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        run_fuse_future(crate::vfs::fuse_runtime::mkdir_fuse_path(
            &fs,
            b"/dir",
            &crate::vfs::fuse_runtime::FuseMkdirPathOptions {
                resolution: budget.fuse_path_options("/dir").unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        super::super::write_operand(&fs, &budget, "/dir/file", b"old", FuseCreateFlag::Write)
            .unwrap();
        let mut publications = PatchPublications {
            fs: &fs,
            targets: BTreeMap::new(),
            acquired: Vec::new(),
        };
        publications.targets.insert(
            "/dir/file".into(),
            observe_patch_target(&fs, &budget, "/dir/file").unwrap(),
        );
        super::super::write_operand(
            &fs,
            &budget,
            "/dir/file",
            b"concurrent",
            FuseCreateFlag::Write,
        )
        .unwrap();
        assert!(
            publications
                .commit(&budget, "/dir/file", Some(b"lost"), false)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/dir/file").unwrap(),
            b"concurrent"
        );
        publications.forget().unwrap();
        publications.targets.clear();
        publications.targets.insert(
            "/dir/new".into(),
            observe_patch_target(&fs, &budget, "/dir/new").unwrap(),
        );
        run_fuse_future(crate::vfs::fuse_runtime::rename_fuse_path(
            &fs,
            b"/dir",
            b"/moved",
            false,
            &budget.fuse_path_options("/dir").unwrap(),
        ))
        .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::mkdir_fuse_path(
            &fs,
            b"/dir",
            &crate::vfs::fuse_runtime::FuseMkdirPathOptions {
                resolution: budget.fuse_path_options("/dir").unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(
            publications
                .commit(&budget, "/dir/new", Some(b"lost"), false)
                .unwrap_err()
                .starts_with("EAGAIN:")
        );
        assert!(super::super::operand_stat(&fs, &budget, "/dir/new", false).is_err());
        assert!(super::super::operand_stat(&fs, &budget, "/moved/new", false).is_err());
    }

    #[test]
    fn patch_delete_unlinks_the_symlink_without_removing_its_target() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        super::super::write_operand(&fs, &budget, "/file", b"old\n", FuseCreateFlag::Write)
            .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::symlink_fuse_path(
            &fs,
            b"/file",
            b"/alias",
            &budget.fuse_path_options("/alias").unwrap(),
        ))
        .unwrap();
        let result = cmd_patch(
            &[],
            "--- alias\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n",
            "/",
            &fs,
            &budget,
        );
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/file").unwrap(),
            b"old\n"
        );
        assert!(super::super::operand_stat(&fs, &budget, "/alias", false).is_err());
    }

    #[test]
    fn patch_atomic_stages_hunks_but_keeps_prior_publications_on_io_failure() {
        let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
            max_file_bytes: 4,
            ..Default::default()
        })
        .unwrap();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        for path in ["/one", "/two"] {
            super::super::write_operand(&fs, &budget, path, b"old\n", FuseCreateFlag::Write)
                .unwrap();
        }
        let rejected = cmd_patch(
            &args(&["--atomic"]),
            "--- one\n+++ one\n@@ -1 +1 @@\n-old\n+new\n--- two\n+++ two\n@@ -1 +1 @@\n-missing\n+bad\n",
            "/",
            &fs,
            &budget,
        );
        assert_eq!(rejected.exit_code, 1);
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/one").unwrap(),
            b"old\n"
        );
        let failed = cmd_patch(
            &args(&["--atomic"]),
            "--- one\n+++ one\n@@ -1 +1 @@\n-old\n+new\n--- two\n+++ two\n@@ -1 +1 @@\n-old\n+oversized\n",
            "/",
            &fs,
            &budget,
        );
        assert_eq!(failed.exit_code, 1);
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/one").unwrap(),
            b"new\n"
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/two").unwrap(),
            b"old\n"
        );
    }

    #[test]
    fn apply_patch_source_records_preserve_matching_and_endings() {
        for (input, hunk, expected, code) in [
            ("", "+new", "new\n", 0),
            ("\u{feff}", "+new", "\u{feff}\nnew\n", 0),
            ("last", "-last", "", 0),
            ("a\r\nb\nlast", "-b\n+B", "a\r\nB\r\nlast\r\n", 0),
            ("a\nlast", " last\n+next", "a\nlast\nnext\n", 0),
            (" b \nb\n", "-b\n+B", " b \nB\n", 0),
            (" b\nb \n", "-b\n+B", " b\nB\n", 0),
            ("“hi”\n", "-\"hi\"\n+hello", "hello\n", 0),
            ("a\nb\n", "-a\n+A\n@@\n-missing\n+M", "a\nb\n", 1),
            ("a\nb\n", "-a\n+A\n@@ a\n-A\n+B", "a\nb\n", 1),
            ("a\nb\n", "+last\n*** End of File", "a\nb\nlast\n", 0),
            ("\u{feff}a\r\n", "-a\n+A", "\u{feff}a\r\n", 1),
        ] {
            let (mut shell, fs) = crate::Shell::with_memory_fs();
            let budget = ExecutionBudget::new(Default::default(), None);
            super::super::write_operand(&fs.fuse(), &budget, "/input", input.as_bytes(), FuseCreateFlag::Write).unwrap();
            let patch = format!("*** Begin Patch\n*** Update File: /input\n@@\n{hunk}\n*** End Patch\n");
            super::super::write_operand(&fs.fuse(), &budget, "/patch", patch.as_bytes(), FuseCreateFlag::Write).unwrap();
            let result = shell.exec("apply_patch < /patch").unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, code, "{input:?}: {}", result.stderr);
            assert_eq!(super::super::collect_operand(&fs.fuse(), &budget, "/input").unwrap(), expected.as_bytes(), "{input:?}, {hunk}");
        }
    }

    #[test]
    fn apply_patch_eof_marker_scopes_only_the_preceding_hunk() {
        for (input, hunks, expected, code) in [
            // Recorded original Codex result, with and without blank separators.
            ("first\nlast\n", "@@\n-last\n+end\n*** End of File\n\n@@\n+added", "first\nend\nadded\n", 0),
            ("first\nlast\n", "@@\n-last\n+end\n*** End of File\n@@\n+added", "first\nend\nadded\n", 0),
            ("first\nlast\n", "@@\n-last\n+end\n*** End of File\n\n\n@@\n+added\n*** End of File\n\n@@\n+more", "first\nend\nadded\nmore\n", 0),
            ("first\nlast\n", "@@\n-last\n+end\n*** End of File\n\n", "first\nend\n", 0),
            ("first\nlast\n", "@@\n-last\n+end\n*** End of File\n \t\u{2003}\n@@\n+added", "first\nend\nadded\n", 0),
            // EOF must still match the final source record, even with a later hunk.
            ("last\nfirst\nlast\n", "@@\n-last\n+end\n*** End of File\n\n@@\n+added", "last\nfirst\nend\nadded\n", 0),
            ("first\nlast\ntail\n", "@@\n-last\n+end\n*** End of File\n\n@@\n+added", "first\nlast\ntail\n", 1),
            // An insertion-only EOF hunk must not constrain the next hunk to EOF.
            ("first\nlast\n", "@@\n+added\n*** End of File\n\n@@\n-first\n+start", "start\nlast\nadded\n", 0),
        ] {
            let (mut shell, fs) = crate::Shell::with_memory_fs();
            let budget = ExecutionBudget::new(Default::default(), None);
            super::super::write_operand(&fs.fuse(), &budget, "/input", input.as_bytes(), FuseCreateFlag::Write).unwrap();
            let patch = format!("*** Begin Patch\n*** Update File: /input\n{hunks}\n*** End Patch\n");
            let result = shell.exec_with_options("apply_patch", crate::ExecOptions {
                stdin: Some(patch),
                ..Default::default()
            }).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, code, "{input:?}, {hunks}: {}", result.stderr);
            assert_eq!(result.stdout, if code == 0 { "Success. Updated the following files:\nM /input\n" } else { "" });
            assert_eq!(result.stderr, if code == 0 { "" } else { "apply_patch: expected context not found: /input\n" });
            assert_eq!(super::super::collect_operand(&fs.fuse(), &budget, "/input").unwrap(), expected.as_bytes(), "{input:?}, {hunks}");
        }
    }

    #[test]
    fn apply_patch_rejects_malformed_eof_continuations() {
        for continuation in ["invalid", "+added", "*** End of File", "@@"] {
            let (mut shell, fs) = crate::Shell::with_memory_fs();
            let budget = ExecutionBudget::new(Default::default(), None);
            super::super::write_operand(&fs.fuse(), &budget, "/input", b"old\n", FuseCreateFlag::Write).unwrap();
            let patch = format!("*** Begin Patch\n*** Update File: /input\n@@\n-old\n+new\n*** End of File\n\n{continuation}\n*** End Patch\n");
            let result = shell.exec_with_options("apply_patch", crate::ExecOptions {
                stdin: Some(patch),
                ..Default::default()
            }).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 2, "{continuation}: {}", result.stderr);
            assert_eq!(result.stdout, "");
            assert_eq!(super::super::collect_operand(&fs.fuse(), &budget, "/input").unwrap(), b"old\n");
        }
    }

    #[test]
    fn apply_patch_insertion_only_hunks_follow_contextual_updates() {
        for (hunks, expected) in [
            ("@@\n+X", "a\nb\nX\n"),
            ("@@ a\n+X", "a\nb\nX\n"),
            ("@@ a\n+X\n@@\n-b\n+B\n@@\n+Y", "a\nB\nX\nY\n"),
            ("@@\n a\n+X", "a\nX\nb\n"),
            ("@@ a\n+X\n@@\n+Y\n@@ b\n+Z", "a\nb\nX\nY\nZ\n"),
        ] {
            let (mut shell, fs) = crate::Shell::with_memory_fs();
            let budget = ExecutionBudget::new(Default::default(), None);
            super::super::write_operand(&fs.fuse(), &budget, "/input", b"a\nb\n", FuseCreateFlag::Write).unwrap();
            let patch = format!("*** Begin Patch\n*** Update File: /input\n{hunks}\n*** End Patch\n");
            let result = shell.exec_with_options("apply_patch", crate::ExecOptions {
                stdin: Some(patch),
                ..Default::default()
            }).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{hunks}: {}", result.stderr);
            assert_eq!(result.stdout, "Success. Updated the following files:\nM /input\n");
            assert_eq!(result.stderr, "");
            assert_eq!(super::super::collect_operand(&fs.fuse(), &budget, "/input").unwrap(), expected.as_bytes(), "{hunks}");
        }
    }

    #[test]
    fn apply_patch_insertion_only_anchor_failures_publish_nothing() {
        for hunks in ["@@ missing\n+X", "@@ b\n+X\n@@ a\n+Y"] {
            let (mut shell, fs) = crate::Shell::with_memory_fs();
            let budget = ExecutionBudget::new(Default::default(), None);
            super::super::write_operand(&fs.fuse(), &budget, "/input", b"a\nb\n", FuseCreateFlag::Write).unwrap();
            let patch = format!("*** Begin Patch\n*** Add File: /new\n+new\n*** Update File: /input\n{hunks}\n*** End Patch\n");
            let result = shell.exec_with_options("apply_patch", crate::ExecOptions {
                stdin: Some(patch),
                ..Default::default()
            }).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "apply_patch: context anchor not found: /input\n");
            assert_eq!(super::super::collect_operand(&fs.fuse(), &budget, "/input").unwrap(), b"a\nb\n");
            assert!(super::super::operand_stat(&fs.fuse(), &budget, "/new", true).is_err());
        }
    }

    #[test]
    fn apply_patch_failed_nested_add_cleans_created_parents() {
        let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
            max_file_bytes: 4,
            ..Default::default()
        })
        .unwrap();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        let result = cmd_apply_patch(
            &[],
            "*** Begin Patch\n*** Add File: a/b/file\n+oversized\n*** End Patch",
            "/",
            &fs,
            &budget,
        );
        assert_eq!(result.exit_code, 1);
        assert!(super::super::operand_stat(&fs, &budget, "/a", false).is_err());
    }

    #[test]
    fn apply_patch_shares_created_parents_and_preserves_hard_links() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        let result = cmd_apply_patch(
            &[],
            "*** Begin Patch\n*** Add File: a/one\n+one\n*** Add File: a/two\n+two\n*** End Patch",
            "/",
            &fs,
            &budget,
        );
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        run_fuse_future(crate::vfs::fuse_runtime::link_fuse_path(
            &fs,
            b"/a/one",
            b"/alias",
            true,
            &budget.fuse_path_options("/alias").unwrap(),
        ))
        .unwrap();
        let before = super::super::operand_stat(&fs, &budget, "/a/one", true).unwrap();
        let result = cmd_apply_patch(
            &[],
            "*** Begin Patch\n*** Add File: a/one\n+changed\n*** End Patch",
            "/",
            &fs,
            &budget,
        );
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/alias").unwrap(),
            b"changed\n"
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/a/two").unwrap(),
            b"two\n"
        );
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/a/one", true)
                .unwrap()
                .metadata
                .identity,
            before.metadata.identity
        );
    }

    #[test]
    fn apply_patch_creates_new_modes_and_preserves_existing_entries() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        run_fuse_future(crate::vfs::fuse_runtime::mkdir_fuse_path(
            &fs,
            b"/work",
            &crate::vfs::fuse_runtime::FuseMkdirPathOptions {
                resolution: budget.fuse_path_options("/work").unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/work",
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o750),
                ..Default::default()
            },
            &budget.fuse_path_options("/work").unwrap(),
        ))
        .unwrap();
        let patch = |body: &str| {
            cmd_apply_patch(
                &[],
                &format!("*** Begin Patch\n{body}\n*** End Patch"),
                "/work",
                &fs,
                &budget,
            )
        };
        assert_eq!(patch("*** Add File: a/b/new\n+one").exit_code, 0);
        for path in ["/work/a", "/work/a/b"] {
            assert_eq!(
                super::super::operand_stat(&fs, &budget, path, true)
                    .unwrap()
                    .metadata
                    .mode,
                0o40777
            );
        }
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/work", true)
                .unwrap()
                .metadata
                .mode,
            0o40750
        );
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/work/a/b/new", true)
                .unwrap()
                .metadata
                .mode,
            0o100666
        );
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/work/a/b/new",
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o751),
                ..Default::default()
            },
            &budget.fuse_path_options("/work/a/b/new").unwrap(),
        ))
        .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/work/a/b/new",
            &crate::vfs::fuse::FuseAttributes {
                mtime_ns: Some(42_000_000),
                ..Default::default()
            },
            &budget.fuse_path_options("/work/a/b/new").unwrap(),
        ))
        .unwrap();
        assert_eq!(patch("*** Add File: a/b/new\n+one").exit_code, 0);
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/work/a/b/new", true)
                .unwrap()
                .metadata
                .mtime_ms,
            42.0
        );
        assert_eq!(patch("*** Add File: a/b/new\n+two").exit_code, 0);
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/work/a/b/new", true)
                .unwrap()
                .metadata
                .mode,
            0o100751
        );
        assert_eq!(
            patch("*** Update File: a/b/new\n*** Move to: dest").exit_code,
            0
        );
        assert_eq!(
            super::super::operand_stat(&fs, &budget, "/work/dest", true)
                .unwrap()
                .metadata
                .mode,
            0o100666
        );
        assert!(!super::super::operand_stat(&fs, &budget, "/work/a/b/new", true).is_ok());
    }

    #[test]
    fn apply_patch_preflights_backing_entries_and_owner_permissions() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        run_fuse_future(crate::vfs::fuse_runtime::mkdir_fuse_path(
            &fs,
            b"/d",
            &crate::vfs::fuse_runtime::FuseMkdirPathOptions {
                resolution: budget.fuse_path_options("/d").unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        super::super::write_operand(&fs, &budget, "/d/file", b"old\n", FuseCreateFlag::Write)
            .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::link_fuse_path(
            &fs,
            b"/d/file",
            b"/alias",
            true,
            &budget.fuse_path_options("/alias").unwrap(),
        ))
        .unwrap();
        let patch = |body: &str| {
            cmd_apply_patch(
                &[],
                &format!("*** Begin Patch\n{body}\n*** End Patch"),
                "/",
                &fs,
                &budget,
            )
        };
        let r = patch("*** Add File: d/file\n+new\n*** Delete File: alias");
        assert_eq!(
            r.stderr,
            "apply_patch: patch operations refer to the same backing entry\n"
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/alias").unwrap(),
            b"old\n"
        );
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/d/file",
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o460),
                ..Default::default()
            },
            &budget.fuse_path_options("/d/file").unwrap(),
        ))
        .unwrap();
        let r = patch("*** Add File: first\n+one\n*** Add File: d/file\n+two");
        assert_eq!(r.stderr, "apply_patch: permission denied: /d/file\n");
        assert!(!super::super::operand_stat(&fs, &budget, "/first", true).is_ok());
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/d/file",
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o644),
                ..Default::default()
            },
            &budget.fuse_path_options("/d/file").unwrap(),
        ))
        .unwrap();
        run_fuse_future(crate::vfs::fuse_runtime::setattr_fuse_path(
            &fs,
            b"/d",
            &crate::vfs::fuse::FuseAttributes {
                mode: Some(0o555),
                ..Default::default()
            },
            &budget.fuse_path_options("/d").unwrap(),
        ))
        .unwrap();
        assert_eq!(patch("*** Add File: d/file\n+old").exit_code, 0);
        let r = patch("*** Add File: first\n+one\n*** Add File: d/file\n+changed");
        assert_eq!(
            r.stderr,
            "apply_patch: operation 2; prior changes may remain: permission denied: /d/file\n"
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/first").unwrap(),
            b"one\n"
        );
        assert_eq!(
            super::super::collect_operand(&fs, &budget, "/d/file").unwrap(),
            b"old\n"
        );
        assert_eq!(
            patch("*** Delete File: d/file").stderr,
            "apply_patch: permission denied: /d\n"
        );
    }

    #[test]
    fn apply_patch_failed_move_keeps_the_source() {
        let storage = MemoryVfs::with_limits(crate::vfs::MemoryVfsLimits {
            max_file_bytes: 4,
            ..Default::default()
        })
        .unwrap();
        let vfs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        super::super::write_operand(&vfs, &budget, "/src", b"old\n", FuseCreateFlag::Write)
            .unwrap();
        let patch = "*** Begin Patch\n*** Update File: src\n*** Move to: dest\n@@\n-old\n+oversized\n*** End Patch";
        let result = cmd_apply_patch(&[], patch, "/", &vfs, &budget);
        assert_eq!(result.exit_code, 1);
        assert_eq!(
            super::super::collect_operand(&vfs, &budget, "/src").unwrap(),
            b"old\n"
        );
        assert!(!super::super::operand_stat(&vfs, &budget, "/dest", true).is_ok());
    }

    #[test]
    fn unit_apply_patch_anchors_binary_move_and_validation_match_typescript() {
        let storage = MemoryVfs::new();
        let vfs = storage.fuse();
        let budget = ExecutionBudget::new(Default::default(), None);
        seed_directory(&storage, "/work").unwrap();
        let env = BTreeMap::new();

        super::super::write_operand(
            &vfs,
            &budget,
            "/work/bin.dat",
            &[0xff, 0x00, 0x80],
            FuseCreateFlag::Write,
        )
        .unwrap();
        let pure_move = try_run_text_command(
            "apply_patch",
            &[],
            "*** Begin Patch\n*** Update File: bin.dat\n*** Move to: sub/moved.dat\n*** End Patch\n",
            "/work",
            &env,
            &vfs, &budget,
        )
        .unwrap();
        assert_eq!(pure_move.exit_code, 0);
        assert_eq!(
            super::super::collect_operand(&vfs, &budget, "/work/sub/moved.dat").unwrap(),
            vec![0xff, 0x00, 0x80]
        );
        assert!(!super::super::operand_stat(&vfs, &budget, "/work/bin.dat", true).is_ok());

        super::super::write_operand(
            &vfs,
            &budget,
            "/work/file.txt",
            b"first\nsecond\nthird\n",
            FuseCreateFlag::Write,
        )
        .unwrap();
        let bad_anchor = try_run_text_command(
            "apply_patch",
            &[],
            "*** Begin Patch\n*** Update File: file.txt\n@@ missing_anchor\n-second\n+changed\n*** End Patch\n",
            "/work",
            &env,
            &vfs, &budget,
        )
        .unwrap();
        assert_eq!(bad_anchor.exit_code, 1);
        assert_eq!(
            bad_anchor.stderr,
            "apply_patch: context anchor not found: file.txt\n"
        );

        let eof_after = try_run_text_command(
            "apply_patch",
            &[],
            "*** Begin Patch\n*** Update File: file.txt\n@@\n-third\n+3rd\n*** End of File\n@@\n-first\n+1st\n*** End Patch\n",
            "/work",
            &env,
            &vfs, &budget,
        )
        .unwrap();
        assert_eq!(eof_after.exit_code, 1);
        assert_eq!(
            eof_after.stderr,
            "apply_patch: expected context not found: file.txt\n"
        );
        assert_eq!(
            super::super::collect_operand(&vfs, &budget, "/work/file.txt").unwrap(),
            b"first\nsecond\nthird\n"
        );
    }

    #[test]
    fn unit_sed_awk_diff_patch_cmp_diff3_diagnostics_and_option_parity() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work/sub").unwrap();
        let env = BTreeMap::new();

        let sed_help =
            try_run_text_command("sed", &args(&["-h"]), "", "/work", &env, &session, &budget).unwrap();
        assert_eq!(sed_help.exit_code, 2);
        assert_eq!(sed_help.stderr, "sed: unsupported option '-h'\n");

        let sed_ll =
            try_run_text_command("sed", &args(&["-l", "abc", "p"]), "", "/work", &env, &session, &budget)
                .unwrap();
        assert_eq!(sed_ll.exit_code, 2);
        assert_eq!(
            sed_ll.stderr,
            "sed: line length must be a nonnegative safe integer\n"
        );

        let sed_f_missing = try_run_text_command(
            "sed",
            &args(&["-f", "missing.sed"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        // GNU sed 4.9: missing script is fatal; missing input is an input error.
        assert_eq!(sed_f_missing.exit_code, 4);
        assert_eq!(
            sed_f_missing.stderr,
            "sed: ENOENT: no such file or directory, readFile '/work/missing.sed'\n"
        );

        let sed_in_missing =
            try_run_text_command("sed", &args(&["p", "missing.txt"]), "", "/work", &env, &session, &budget)
                .unwrap();
        assert_eq!(sed_in_missing.exit_code, 2);
        assert_eq!(
            sed_in_missing.stderr,
            "sed: ENOENT: no such file or directory, readStream '/work/missing.txt'\n"
        );

        let awk_missing = try_run_text_command("awk", &[], "", "/work", &env, &session, &budget).unwrap();
        assert_eq!(awk_missing.exit_code, 2);
        assert_eq!(awk_missing.stderr, "awk: missing awk program\n");

        let awk_bad_v = try_run_text_command(
            "awk",
            &args(&["-v", "123=1", "BEGIN{}"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(awk_bad_v.exit_code, 2);
        assert_eq!(
            awk_bad_v.stderr,
            "awk: -v requires a NAME=value assignment\n"
        );

        let awk_dbg = try_run_text_command("awk", &args(&["-D"]), "", "/work", &env, &session, &budget).unwrap();
        assert_eq!(awk_dbg.exit_code, 2);
        assert_eq!(
            awk_dbg.stderr,
            "awk: debugging requires an explicit VFS command file; interactive debugging is unavailable\n"
        );

        let diff_color = try_run_text_command(
            "diff",
            &args(&["--color=rainbow", "a", "b"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(diff_color.exit_code, 2);
        assert_eq!(diff_color.stderr, "diff: invalid color: rainbow\n");

        let diff_ifdef_dir = try_run_text_command(
            "diff",
            &args(&["-D", "M", "/work/sub", "/work/sub"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(diff_ifdef_dir.exit_code, 2);
        assert_eq!(
            diff_ifdef_dir.stderr,
            "diff: -D option not supported with directories\n"
        );

        let patch_merge =
            try_run_text_command("patch", &args(&["--merge=bad"]), "", "/work", &env, &session, &budget)
                .unwrap();
        assert_eq!(patch_merge.exit_code, 2);
        assert_eq!(patch_merge.stderr, "patch: invalid merge style: bad\n");

        let cmp_ver =
            try_run_text_command("cmp", &args(&["--version"]), "", "/work", &env, &session, &budget).unwrap();
        assert_eq!(cmp_ver.exit_code, 0);
        assert_eq!(cmp_ver.stdout, "cmp (virtual-bash)\n");

        let cmp_bad_skip = try_run_text_command(
            "cmp",
            &args(&["-i", "bad:2", "a", "b"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(cmp_bad_skip.exit_code, 2);
        assert_eq!(
            cmp_bad_skip.stderr,
            "cmp: invalid --ignore-initial value 'bad:2'\ncmp: Try 'cmp --help' for more information.\n"
        );

        let d3_help_err = try_run_text_command(
            "diff3",
            &args(&["--help", "-m", "-i"]),
            "",
            "/work",
            &env,
            &session, &budget,
        )
        .unwrap();
        assert_eq!(d3_help_err.exit_code, 2);
        assert_eq!(
            d3_help_err.stderr,
            "diff3: Incompatible options: merge and write/quit\n"
        );
    }
}
