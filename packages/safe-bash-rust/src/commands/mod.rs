pub mod wget;
#[cfg(all(feature = "native-ocr", target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
pub mod tesseract;
#[cfg(all(feature = "native-ocr", target_os = "linux", target_arch = "x86_64", target_env = "gnu"))]
pub mod ocrmypdf;
pub mod curl;
pub mod http;
pub mod archive;
pub mod codecs;
mod col;
mod colrm;
mod duckdb;
mod typst;
mod jpegtran;
pub(crate) mod node;
pub mod coreutils;
mod creation_fs;
mod fc_scan;
#[path = "../document/mod.rs"]
pub mod document;
pub mod fs;
mod gh_config;
#[cfg_attr(target_arch = "wasm32", path = "git_wasm.rs")]
pub(crate) mod git;
mod gzip_input;
mod office_collation;
mod office_csv_encoding;
mod office_formula_gamma_log;
#[cfg(test)]
mod office_name_order;
mod office_ods_case_fold;
mod office_ods_function_names;
pub mod integrations;
pub mod search;
mod stdbuf;
pub mod structured;
pub mod spreadsheet;
pub mod text;

// Each block has at most 128 matches, so its byte sum can use packed lanes.
fn count_byte(bytes: &[u8], needle: u8) -> usize {
    bytes
        .chunks(128)
        .map(|block| usize::from(block.iter().map(|&b| u8::from(b == needle)).sum::<u8>()))
        .sum()
}

use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::ExecutionBudget;
use std::cell::RefCell;
use std::collections::BTreeMap;

pub(crate) struct FuseBytesSource<B> {
    bytes: B,
    offset: usize,
}

impl<B: AsRef<[u8]>> FuseBytesSource<B> {
    pub(crate) fn new(bytes: B) -> Self {
        Self { bytes, offset: 0 }
    }
}

impl<B: AsRef<[u8]>> crate::vfs::fuse::FuseByteSource for FuseBytesSource<B> {
    fn poll_next(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
        let remaining = &self.bytes.as_ref()[self.offset..];
        if remaining.is_empty() {
            return std::task::Poll::Ready(None);
        }
        let chunk = &remaining[..remaining.len().min(64 * 1024)];
        self.offset += chunk.len();
        std::task::Poll::Ready(Some(Ok(chunk.to_vec())))
    }

    fn poll_close(
        &mut self,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Result<(), String>> {
        self.offset = self.bytes.as_ref().len();
        std::task::Poll::Ready(Ok(()))
    }
}

fn operand_stat(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow_final: bool,
) -> Result<crate::vfs::fuse::FuseStat, String> {
    let mut options = budget.fuse_path_options(path)?;
    options.follow_final = follow_final;
    let mut entry = crate::vfs::fuse_runtime::resolve_fuse_path(
        fs, &crate::vfs::stream_string_to_bytes(path), &options,
    )?;
    entry.forget()?;
    Ok(entry.entry.stat)
}

/// Collect a command operand with the execution's input cap, retaining its inode until EOF.
fn collect_operand(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<Vec<u8>, String> {
    use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file, run_fuse_future};
    let limit = budget.limits.max_input_bytes;
    let options = FuseReadOptions {
        resolution: budget.fuse_path_options(path)?,
        max_bytes: Some(limit),
        ..Default::default()
    };
    run_fuse_future(read_fuse_file(
        fs,
        &crate::vfs::stream_string_to_bytes(path),
        &options,
    ))
    .map_err(|error| operand_read_error(budget, error))
}

fn operand_read_error(budget: &ExecutionBudget, error: String) -> String {
    if error.starts_with("EFBIG: file exceeds read byte limit")
        || error.starts_with("EFBIG: read byte limit exceeded")
    {
        let message = budget.record_exceeded(crate::ShellLimits::limit_error(
            "maxInputBytes", budget.limits.max_input_bytes,
        ));
        match error.split_once("; ") {
            Some((_, cleanup)) => format!("{message}; {cleanup}"),
            None => message,
        }
    } else {
        error
    }
}

/// Read the exact revision pinned by a prepared publication target.
fn read_observed_file(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    entry: &crate::vfs::fuse::FuseEntry,
    operation: &crate::vfs::fuse::FuseOptions<'_>,
) -> Result<Vec<u8>, String> {
    let revision = entry.stat.revision.as_ref().ok_or("ENOTSUP: input revision unavailable")?;
    read_retained_file(fs, budget, entry, operation, Some(revision))
}

fn read_retained_file(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    entry: &crate::vfs::fuse::FuseEntry,
    operation: &crate::vfs::fuse::FuseOptions<'_>,
    expected: Option<&crate::vfs::fuse::FuseRevision>,
) -> Result<Vec<u8>, String> {
    use crate::vfs::fuse::{FuseAccess, FuseMutationOptions, FuseOpenOptions};
    use crate::vfs::fuse_runtime::run_fuse_future;
    let file_type = entry.stat.metadata.mode & 0o170000;
    let regular = file_type == 0o100000;
    let limit = budget.limits.max_input_bytes;
    let too_large = || budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit));
    if let Some(expected) = expected {
        fs.getattr(entry.ino, None, &crate::vfs::fuse::FuseGetattrOptions {
            operation: operation.clone(), expected: Some(expected.clone()),
        })?;
    }
    let fh = run_fuse_future(fs.open(entry.ino, &FuseOpenOptions {
        access: FuseAccess::Read, synchronization: None, write_operation: None,
        special: (file_type == 0o020000).then_some(crate::vfs::fuse::FuseSpecialType::Character),
    }, &FuseMutationOptions { operation: operation.clone(), ..Default::default() }))?;
    let read = (|| {
        let captured = if regular || expected.is_some() {
            Some(fs.getattr(entry.ino, Some(fh), &crate::vfs::fuse::FuseGetattrOptions {
                operation: operation.clone(), expected: None,
            })?)
        } else { None };
        let end = if regular {
            let size = captured.as_ref().unwrap().metadata.size;
            if size > limit as u64 { return Err(too_large()); }
            size
        } else { (limit as u64).saturating_add(1) };
        let retained = if let Some(expected) = expected {
            let revision = captured.unwrap().revision.ok_or("ENOTSUP: input handle revision unavailable")?;
            fs.getattr(entry.ino, None, &crate::vfs::fuse::FuseGetattrOptions {
                operation: operation.clone(), expected: Some(expected.clone()),
            })?;
            Some(revision)
        } else { None };
        let check = || -> Result<(), String> {
            if let Some(expected) = &retained {
                budget.tick_fs_op()?;
                fs.getattr(entry.ino, Some(fh), &crate::vfs::fuse::FuseGetattrOptions {
                    operation: operation.clone(), expected: Some(expected.clone()),
                })?;
            }
            Ok(())
        };
        check()?;
        let mut bytes = Vec::new();
        while (bytes.len() as u64) < end {
            budget.tick_fs_op()?;
            let count = (end - bytes.len() as u64).min(65536) as usize;
            let chunk = fs.read(entry.ino, fh, bytes.len() as u64, count, operation)?;
            if chunk.is_empty() && !regular { break; }
            if chunk.is_empty() || chunk.len() > count {
                return Err("EAGAIN: input changed".into());
            }
            if chunk.len() > limit - bytes.len() { return Err(too_large()); }
            bytes.try_reserve(chunk.len()).map_err(|_| "ENOSPC: insufficient memory for input")?;
            bytes.extend_from_slice(&chunk);
        }
        check()?;
        Ok(bytes)
    })();
    let release = fs.release(entry.ino, fh, &Default::default());
    match (read, release) {
        (Err(error), Err(cleanup)) => Err(format!("{error}; file cleanup failed: {cleanup}")),
        (Err(error), _) => Err(error),
        (Ok(bytes), result) => result.map(|()| bytes),
    }
}

/// Named command output charges bytes before opening or mutating the destination.
fn write_operand(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    bytes: &[u8],
    flag: crate::vfs::fuse::FuseCreateFlag,
) -> Result<(), String> {
    use crate::vfs::fuse_runtime::{OpenFuseOutputOptions, run_fuse_future, write_fuse_file};
    let options = OpenFuseOutputOptions {
        resolution: budget.fuse_path_options(path)?,
        flag,
        ..Default::default()
    };
    budget.add_output_bytes(bytes.len())?;
    run_fuse_future(write_fuse_file(
        fs,
        &crate::vfs::stream_string_to_bytes(path),
        bytes,
        &options,
    ))
}

fn js_number(value: &str, empty: f64) -> f64 {
    let s = value.trim_matches(|c: char| c == '\u{feff}' || c != '\u{85}' && c.is_whitespace());
    if s.is_empty() {
        return empty;
    }
    for (prefix, radix) in [("0x", 16u32), ("0o", 8), ("0b", 2)] {
        if s.get(..2).is_some_and(|p| p.eq_ignore_ascii_case(prefix)) {
            if s.len() == 2 {
                return f64::NAN;
            }
            // Keep 53 significand bits, the rounding bit and whether any later
            // bit is set. Accumulating directly in f64 would round repeatedly.
            let (mut significand, mut bits, mut trailing) = (0u64, 0i32, false);
            for c in s[2..].chars() {
                let Some(digit) = c.to_digit(radix) else {
                    return f64::NAN;
                };
                for shift in (0..radix.ilog2()).rev() {
                    let bit = (digit >> shift) & 1;
                    if bits == 0 && bit == 0 {
                        continue;
                    }
                    if bits < 54 {
                        significand = (significand << 1) | u64::from(bit);
                    } else {
                        trailing |= bit != 0;
                    }
                    // Still validate every digit after the value overflows.
                    bits = (bits + 1).min(1025);
                }
            }
            if bits <= 53 {
                return significand as f64;
            }
            if bits > 1024 {
                return f64::INFINITY;
            }
            let rounded = (significand >> 1)
                + u64::from(significand & 1 != 0 && (trailing || significand & 2 != 0));
            return rounded as f64 * 2.0f64.powi(bits - 53);
        }
    }
    let unsigned = s.strip_prefix(['+', '-']).unwrap_or(s);
    if unsigned.starts_with(['i', 'I']) && unsigned != "Infinity" {
        return f64::NAN;
    }
    s.parse().unwrap_or(f64::NAN)
}

/// The open file offset can be ahead of the consumer when a chunk has been prefetched.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FileInputPosition {
    pub(crate) offset: u64,
    pulled: usize,
    stopped: bool,
    bounded_reads: bool,
    pub(crate) remaining: usize,
    pub(crate) buffered: usize,
    pub(crate) revision: Option<crate::vfs::fuse::FuseRevision>,
}

impl FileInputPosition {
    pub(crate) fn replace_tail(&mut self, unread: &mut String, tail: &[u8]) {
        if self.buffered == 0 {
            *unread = crate::vfs::bytes_to_stream_string(tail);
        } else {
            let mut bytes = crate::vfs::stream_string_to_bytes(unread);
            bytes.truncate(self.buffered);
            self.buffered = bytes.len();
            bytes.extend_from_slice(tail);
            *unread = crate::vfs::bytes_to_stream_string(&bytes);
        }
        self.remaining = self.buffered + tail.len();
    }

    pub(crate) fn consume(&mut self, remaining: usize) -> Result<(), String> {
        let used = self.remaining.saturating_sub(remaining);
        let needed = used.saturating_sub(self.buffered);
        let pulled = needed
            .checked_next_multiple_of(65536).unwrap_or(usize::MAX)
            .min(self.remaining.saturating_sub(self.buffered));
        self.offset = self.offset.checked_add(pulled as u64).ok_or("EFBIG: input offset overflow")?;
        self.pulled = self.pulled.checked_add(pulled).ok_or("EFBIG: input length overflow")?;
        self.buffered = (self.buffered + pulled).saturating_sub(used);
        self.remaining = remaining;
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn consuming_prefetched_data_preserves_a_64_bit_file_offset() {
    let mut position = FileInputPosition {
        offset: u64::from(u32::MAX) - 1,
        remaining: 4,
        ..Default::default()
    };
    position.consume(0).unwrap();
    assert_eq!(position.offset, u64::from(u32::MAX) + 3);
    position.offset = u64::MAX;
    position.remaining = 1;
    assert!(position.consume(0).unwrap_err().starts_with("EFBIG:"));
}

pub(crate) type StdinChunks =
    dyn FnMut(&crate::budget::ExecutionBudget) -> Option<Result<Vec<u8>, String>>;

#[derive(Clone, Copy)]
pub(crate) enum InputSource<'a> {
    File(&'a crate::shell::eval::ShellFile, &'a str),
    Chunks(&'a RefCell<StdinChunks>),
}

#[derive(Clone, Copy)]
pub(crate) struct FileCommandInput<'a> {
    pub(crate) position: &'a RefCell<FileInputPosition>,
    pub(crate) unread: &'a RefCell<String>,
    pub(crate) source: InputSource<'a>,
    pub(crate) budget: &'a crate::budget::ExecutionBudget,
}

impl FileCommandInput<'_> {
    pub(crate) fn rewind_read_ahead(&self, text: &mut String) {
        if !matches!(self.source, InputSource::File(file, _) if file.regular && file.info.seekable) {
            return;
        }
        let mut pos = self.position.borrow_mut();
        pos.offset -= pos.buffered as u64;
        pos.pulled -= pos.buffered;
        pos.buffered = 0;
        pos.remaining = 0;
        pos.revision = None;
        text.clear();
    }

    fn operation(&self) -> crate::vfs::fuse::FuseOptions<'_> {
        crate::vfs::fuse::FuseOptions {
            cancel: Some(&self.budget.cancel_token),
            ..Default::default()
        }
    }

    fn read_handle(
        &self,
        file: &crate::shell::eval::ShellFile,
        offset: u64,
        size: usize,
        options: &crate::vfs::fuse::FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.budget.check_cancelled()?;
        let bytes = file
            .fs
            .read(file.ino, file.fh, offset, size, options)?;
        self.budget.check_cancelled()?;
        if bytes.len() > size {
            return Err("EIO: provider exceeded requested read size".into());
        }
        Ok(bytes)
    }

    pub(crate) fn admit_bounded_read(&self) -> Result<(), String> {
        if matches!(self.source, InputSource::Chunks(_)) {
            let mut pos = self.position.borrow_mut();
            pos.bounded_reads = true;
            if pos.pulled > self.budget.limits.max_input_bytes {
                return Err(self
                    .budget
                    .record_exceeded(crate::budget::ShellLimits::limit_error(
                        "maxInputBytes",
                        self.budget.limits.max_input_bytes,
                    )));
            }
        }
        Ok(())
    }

    pub(crate) fn materialize(&self, text: &mut String) -> Result<(), String> {
        self.admit_bounded_read()?;
        let mut pos = self.position.borrow().clone();
        if pos.stopped {
            return Ok(());
        }
        let (handle, path) = match self.source {
            InputSource::File(handle, path) if handle.regular && handle.info.seekable => {
                (handle, path)
            }
            _ => {
                let mut bytes = Vec::new();
                self.read(text, usize::MAX, |chunk, _| {
                    bytes.extend_from_slice(chunk);
                    Ok((true, chunk.len()))
                })?;
                let mut pos = self.position.borrow().clone();
                pos.remaining = bytes.len();
                pos.buffered = bytes.len();
                self.position.replace(pos);
                *text = crate::vfs::bytes_to_stream_string(&bytes);
                return Ok(());
            }
        };
        let options = self.operation();
        self.budget.check_cancelled()?;
        if let Some(expected) = &pos.revision {
            match handle.fs.getattr(handle.ino, Some(handle.fh), &crate::vfs::fuse::FuseGetattrOptions {
                operation: options.clone(), expected: Some(expected.clone()),
            }) {
                Ok(_) => { self.budget.check_cancelled()?; return Ok(()); }
                // This only invalidates a read cache; unversioned ordinary reads
                // still work when the backend cannot prove the cached tail current.
                Err(error) if error.starts_with("EAGAIN:") || error.starts_with("ENOTSUP:") => {}
                Err(error) => return Err(error),
            }
        }
        self.budget.check_cancelled()?;
        let revision = handle.fs.getattr(handle.ino, Some(handle.fh), &crate::vfs::fuse::FuseGetattrOptions {
            operation: options.clone(), expected: None,
        })?.revision;
        self.budget.check_cancelled()?;
        pos.consume(crate::vfs::stream_byte_len(text))?;
        let available = self
            .budget
            .limits
            .max_input_bytes
            .saturating_sub(pos.pulled);
        self.budget.tick_fs_op()?;
        let mut tail = Vec::new();
        loop {
            let size = available
                .saturating_sub(tail.len())
                .saturating_add(1)
                .min(65536);
            let offset = pos
                .offset
                .checked_add(tail.len() as u64)
                .ok_or("EFBIG: input offset overflow")?;
            let chunk = self.read_handle(handle, offset, size, &options)?;
            if chunk.is_empty() {
                break;
            }
            if chunk.len() > available - tail.len() {
                return Err(format!("EFBIG: file too large, read '{path}'"));
            }
            tail.try_reserve(chunk.len())
                .map_err(|_| "ENOSPC: insufficient memory for input")?;
            tail.extend_from_slice(&chunk);
        }
        pos.replace_tail(text, &tail);
        pos.revision = revision;
        self.position.replace(pos);
        Ok(())
    }

    pub(crate) fn read(
        &self,
        text: &mut String,
        mut maximum: usize,
        mut consume: impl FnMut(&[u8], bool) -> Result<(bool, usize), String>,
    ) -> Result<(), String> {
        use crate::vfs::{bytes_to_stream_string, stream_byte_len, stream_string_to_bytes};
        let mut pos = self.position.borrow().clone();
        pos.consume(stream_byte_len(text))?;
        // Keep bytes already fetched by another reader. Its speculative tail can be reread from the handle.
        let mut bytes = if pos.buffered == 0 {
            Vec::new()
        } else {
            stream_string_to_bytes(text)
        };
        bytes.truncate(pos.buffered);
        let mut start = 0;
        let limit = self.budget.limits.max_input_bytes;
        let result = (|| {
            while maximum != 0 {
                if start == bytes.len() {
                    if pos.stopped {
                        consume(&[], true)?;
                        break;
                    }
                    let size = maximum.min(65536);
                    match self.source {
                        InputSource::File(handle, path) => {
                            let available = limit.saturating_sub(pos.pulled);
                            self.budget.tick_fs_op()?;
                            bytes = self
                                .read_handle(
                                    handle,
                                    pos.offset,
                                    size.min(limit.max(1)).min(available.saturating_add(1)),
                                    &self.operation(),
                                )
                                .map_err(|error| {
                                    if !handle.regular || !handle.info.seekable {
                                        pos.stopped = true;
                                        if error.starts_with("EIO:") {
                                            return format!(
                                                "EIO: input/output error, read '{path}'"
                                            );
                                        }
                                    }
                                    error
                                })?;
                            start = 0;
                            pos.offset = pos
                                .offset
                                .checked_add(bytes.len() as u64)
                                .ok_or("EFBIG: input offset overflow")?;
                            if bytes.len() > available {
                                pos.stopped = true;
                                bytes.clear();
                                return Err(format!("EFBIG: file too large, read '{path}'"));
                            }
                            pos.pulled += bytes.len();
                            if bytes.is_empty() && (!handle.regular || !handle.info.seekable) {
                                pos.stopped = true;
                            }
                        }
                        InputSource::Chunks(source) => {
                            self.budget.check_cancelled()?;
                            let _suspended = suspend_execution_clock();
                            start = 0;
                            bytes.clear();
                            match source.borrow_mut()(self.budget) {
                                Some(Ok(chunk)) => {
                                    pos.pulled = pos.pulled.saturating_add(chunk.len());
                                    if pos.bounded_reads && pos.pulled > limit {
                                        pos.stopped = true;
                                        return Err(self.budget.record_exceeded(
                                            crate::budget::ShellLimits::limit_error(
                                                "maxInputBytes",
                                                limit,
                                            ),
                                        ));
                                    }
                                    if chunk.is_empty() {
                                        continue;
                                    }
                                    bytes = chunk;
                                }
                                Some(Err(e)) => {
                                    pos.stopped = true;
                                    return Err(e);
                                }
                                None => pos.stopped = true,
                            }
                        }
                    }
                    if bytes.is_empty() {
                        consume(&[], true)?;
                        break;
                    }
                }
                let end = bytes.len().min(start.saturating_add(maximum));
                let (more, used) = consume(&bytes[start..end], false)?;
                start += used;
                maximum -= used;
                if !more {
                    break;
                }
            }
            Ok(())
        })();
        *text = bytes_to_stream_string(&bytes[start..]);
        pos.buffered = bytes.len() - start;
        pos.remaining = pos.buffered;
        pos.revision = None;
        self.position.replace(pos);
        result
    }
}

pub(crate) struct CommandInput<'a> {
    pub(crate) text: &'a mut String,
    pub(crate) file: Option<FileCommandInput<'a>>,
}

impl<'a> CommandInput<'a> {
    fn buffered(self) -> Result<&'a mut String, String> {
        if let Some(source) = self.file {
            source.materialize(self.text)?;
        }
        Ok(self.text)
    }
}

#[derive(Clone, Debug)]
struct TimeoutFrame {
    id: u64,
    deadline_ms: f64,
    kill_deadline_ms: Option<f64>,
    sig_num: i32,
    expired: bool,
    killed: bool,
}

#[derive(Default)]
struct VirtualClock {
    caller: Option<Box<VirtualClock>>,
    now_ms: f64,
    next_id: u64,
    stack: Vec<TimeoutFrame>,
    expired_id: Option<u64>,
}

thread_local! {
    static VIRTUAL_CLOCK: RefCell<VirtualClock> = RefCell::new(VirtualClock::default());
}

pub fn reset_virtual_clock() {
    VIRTUAL_CLOCK.with(|c| {
        let mut clock = c.borrow_mut();
        clock.now_ms = 0.0;
        clock.next_id = 0;
        clock.stack.clear();
        clock.expired_id = None;
    });
}

impl VirtualClock {
    fn enter(mut clock: Box<Self>) {
        VIRTUAL_CLOCK.with_borrow_mut(|active| {
            std::mem::swap(active, &mut clock);
            active.caller = Some(clock);
        });
    }
}

pub(crate) fn with_execution_clock<T>(run: impl FnOnce() -> T) -> (T, u32) {
    struct Finish;
    impl Drop for Finish {
        fn drop(&mut self) {
            VIRTUAL_CLOCK.with_borrow_mut(|active| {
                if let Some(caller) = active.caller.take()
                    && caller.caller.is_some()
                {
                    *active = *caller;
                }
            });
        }
    }
    VirtualClock::enter(Box::default());
    let _finish = Finish;
    let result = run();
    (result, virtual_clock_elapsed_ms().ceil() as u32)
}

// Keep the execution's clock and timeout frames on its own stack while a host
// read is pending. The caller at resume need not be the caller at suspension.
pub(crate) fn suspend_execution_clock() -> impl Drop {
    struct Resume(Option<Box<VirtualClock>>);
    impl Drop for Resume {
        fn drop(&mut self) {
            if let Some(clock) = self.0.take() {
                VirtualClock::enter(clock);
            }
        }
    }
    Resume(VIRTUAL_CLOCK.with_borrow_mut(|active| {
        let mut caller = active.caller.take()?;
        std::mem::swap(active, &mut caller);
        Some(caller)
    }))
}

pub fn virtual_clock_elapsed_ms() -> f64 {
    VIRTUAL_CLOCK.with(|c| c.borrow().now_ms)
}

pub fn is_timeout_expired() -> bool {
    VIRTUAL_CLOCK.with(|c| c.borrow().expired_id.is_some())
}

const SIGNAL_NAMES: [&str; 31] = [
    "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2",
    "PIPE", "ALRM", "TERM", "STKFLT", "CHLD", "CONT", "STOP", "TSTP", "TTIN", "TTOU", "URG",
    "XCPU", "XFSZ", "VTALRM", "PROF", "WINCH", "IO", "PWR", "SYS",
];

pub fn signal_name(num: i32) -> String {
    if (1..=31).contains(&num) {
        SIGNAL_NAMES[(num - 1) as usize].to_string()
    } else {
        num.to_string()
    }
}

pub fn parse_signal_spec(spec: &str) -> Option<i32> {
    if spec.is_empty() || spec.trim() != spec {
        return None;
    }
    if spec.bytes().all(|b| b.is_ascii_digit()) {
        let n = spec.parse::<i32>().ok()?;
        return if (0..=64).contains(&n) { Some(n) } else { None };
    }
    let up = spec.to_ascii_uppercase();
    let name = up.strip_prefix("SIG").unwrap_or(&up);
    if name == "EXIT" {
        return Some(0);
    }
    if name == "IOT" {
        return Some(6);
    }
    if name == "CLD" {
        return Some(17);
    }
    if name == "POLL" {
        return Some(29);
    }
    if name == "RTMIN" {
        return Some(34);
    }
    if name == "RTMAX" {
        return Some(64);
    }
    if let Some(rest) = name.strip_prefix("RTMIN+") {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            let offset = rest.parse::<i32>().ok()?;
            if (1..=30).contains(&offset) {
                return Some(34 + offset);
            }
        }
        return None;
    }
    if let Some(rest) = name.strip_prefix("RTMAX-") {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            let offset = rest.parse::<i32>().ok()?;
            if (1..=30).contains(&offset) {
                return Some(64 - offset);
            }
        }
        return None;
    }
    SIGNAL_NAMES
        .iter()
        .position(|&s| s == name)
        .map(|i| (i as i32) + 1)
}

fn is_signal_ignored(sig_num: i32, env: &BTreeMap<String, String>) -> bool {
    if matches!(sig_num, 0 | 17 | 18 | 23 | 28) {
        return true;
    }
    if matches!(sig_num, 9 | 19) {
        return false;
    }
    let sname = signal_name(sig_num);
    env
        .get(&format!("\0trap_ignored__SIG{sname}"))
        .map(|v| v == "1")
        .unwrap_or(false)
        || env
            .get(&format!("\0trap_ignored__SIG{sig_num}"))
            .map(|v| v == "1")
            .unwrap_or(false)
}

pub fn advance_virtual_clock(ms: f64, env: &BTreeMap<String, String>) {
    if ms <= 0.0 || !ms.is_finite() {
        return;
    }
    VIRTUAL_CLOCK.with(|c| {
        let mut clock = c.borrow_mut();
        if clock.expired_id.is_some() {
            return;
        }
        let target = clock.now_ms + ms;
        let mut earliest_stop: Option<(f64, u64)> = None;
        for frame in clock.stack.iter_mut() {
            if !frame.expired && target >= frame.deadline_ms {
                frame.expired = true;
                let stop_sig = (19..=22).contains(&frame.sig_num)
                    && (frame.sig_num == 19 || !is_signal_ignored(frame.sig_num, env));
                let ignored = is_signal_ignored(frame.sig_num, env);
                if !stop_sig && !ignored {
                    match earliest_stop {
                        None => earliest_stop = Some((frame.deadline_ms, frame.id)),
                        Some((d, _)) if frame.deadline_ms < d => {
                            earliest_stop = Some((frame.deadline_ms, frame.id))
                        }
                        _ => {}
                    }
                }
            }
            if frame.expired
                && !frame.killed
                && let Some(kd) = frame.kill_deadline_ms
                && target >= kd
            {
                frame.killed = true;
                match earliest_stop {
                    None => earliest_stop = Some((kd, frame.id)),
                    Some((d, _)) if kd < d => earliest_stop = Some((kd, frame.id)),
                    _ => {}
                }
            }
        }
        if let Some((stop_time, id)) = earliest_stop {
            clock.now_ms = stop_time;
            clock.expired_id = Some(id);
        } else {
            clock.now_ms = target;
        }
    });
}

pub fn tick_virtual_loop(env: &BTreeMap<String, String>) {
    let has_active = VIRTUAL_CLOCK.with(|c| {
        let clock = c.borrow();
        !clock.stack.is_empty() && clock.expired_id.is_none()
    });
    if has_active {
        advance_virtual_clock(0.5, env);
    }
}

#[derive(Clone, Debug)]
pub enum SleepInterval {
    Unbounded,
    Decimal {
        coefficient: String,
        scale: i128,
        multiplier: u64,
    },
    Millis(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SleepParseError {
    Invalid,
}

const MAX_SAFE_INT_U128: u128 = 9_007_199_254_740_991;

fn trim_leading_ascii_ws(raw: &str) -> &str {
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) {
        i += 1;
    }
    &raw[i..]
}

fn parse_signed_i128(s: &str) -> Option<i128> {
    if s.is_empty() {
        return None;
    }
    let (neg, digits) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let trimmed = digits.trim_start_matches('0');
    if trimmed.is_empty() {
        return Some(0);
    }
    if trimmed.len() > 36 {
        return Some(if neg { i128::MIN / 2 } else { i128::MAX / 2 });
    }
    let val = trimmed.parse::<i128>().ok()?;
    Some(if neg { -val } else { val })
}

pub fn parse_sleep_interval(raw: &str) -> Result<SleepInterval, SleepParseError> {
    let s = trim_leading_ascii_ws(raw);
    if s.is_empty() {
        return Err(SleepParseError::Invalid);
    }
    let is_hex_no_p = {
        let r = s
            .strip_prefix('-')
            .or_else(|| s.strip_prefix('+'))
            .unwrap_or(s);
        (r.starts_with("0x") || r.starts_with("0X")) && !r.contains('p') && !r.contains('P')
    };
    let (body, multiplier) = if let Some(b) = s.strip_suffix('s') {
        (b, 1_000u64)
    } else if let Some(b) = s.strip_suffix('m') {
        (b, 60_000u64)
    } else if let Some(b) = s.strip_suffix('h') {
        (b, 3_600_000u64)
    } else if !is_hex_no_p && let Some(b) = s.strip_suffix('d') {
        (b, 86_400_000u64)
    } else {
        (s, 1_000u64)
    };
    if body.is_empty() {
        return Err(SleepParseError::Invalid);
    }
    let (sign, rest) = if let Some(r) = body.strip_prefix('-') {
        (-1i32, r)
    } else if let Some(r) = body.strip_prefix('+') {
        (1i32, r)
    } else {
        (1i32, body)
    };

    if sign > 0 && (rest.eq_ignore_ascii_case("inf") || rest.eq_ignore_ascii_case("infinity")) {
        return Ok(SleepInterval::Unbounded);
    }

    if let Some(hex_body) = rest.strip_prefix("0x").or_else(|| rest.strip_prefix("0X")) {
        let (mantissa, exp_str) = if let Some((m, e)) = hex_body.split_once('p') {
            (m, Some(e))
        } else if let Some((m, e)) = hex_body.split_once('P') {
            (m, Some(e))
        } else {
            (hex_body, None)
        };
        let (whole, frac) = if let Some((w, f)) = mantissa.split_once('.') {
            if f.contains('.') {
                return Err(SleepParseError::Invalid);
            }
            (w, f)
        } else {
            (mantissa, "")
        };
        if (whole.is_empty() && frac.is_empty())
            || !whole.bytes().all(|b| b.is_ascii_hexdigit())
            || !frac.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(SleepParseError::Invalid);
        }
        let exp = match exp_str {
            Some(es) => parse_signed_i128(es).ok_or(SleepParseError::Invalid)?,
            None => 0i128,
        };
        let digits: String = format!("{whole}{frac}").trim_start_matches('0').to_string();
        if digits.is_empty() {
            return Ok(SleepInterval::Millis(0));
        }
        if sign < 0 {
            return Err(SleepParseError::Invalid);
        }
        let first_nibble = u8::from_str_radix(&digits[0..1], 16).unwrap_or(1);
        let first_bits = (8 - first_nibble.leading_zeros()) as i128;
        let bits = (digits.len() as i128 - 1) * 4 + first_bits;
        let shift = exp - (frac.len() as i128) * 4;
        if bits + shift > 44 {
            return Ok(SleepInterval::Unbounded);
        }
        if bits + shift < -1074 {
            return Ok(SleepInterval::Millis(0));
        }
        let sign_str = if sign < 0 { "-" } else { "" };
        let val = parse_hex_float(sign_str, whole, frac, exp) * (multiplier as f64);
        if !val.is_finite() || val.ceil() > (MAX_SAFE_INT_U128 as f64) {
            return Ok(SleepInterval::Unbounded);
        }
        return Ok(SleepInterval::Millis(val.ceil() as u64));
    }

    let (mantissa, exp_str) = if let Some((m, e)) = rest.split_once('e') {
        (m, Some(e))
    } else if let Some((m, e)) = rest.split_once('E') {
        (m, Some(e))
    } else {
        (rest, None)
    };
    let (whole, frac) = if let Some((w, f)) = mantissa.split_once('.') {
        if f.contains('.') {
            return Err(SleepParseError::Invalid);
        }
        (w, f)
    } else {
        (mantissa, "")
    };
    if (whole.is_empty() && frac.is_empty())
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !frac.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(SleepParseError::Invalid);
    }
    let exp = match exp_str {
        Some(es) => parse_signed_i128(es).ok_or(SleepParseError::Invalid)?,
        None => 0i128,
    };
    let raw_coeff = format!("{whole}{frac}");
    let trimmed = raw_coeff.trim_start_matches('0');
    if trimmed.is_empty() {
        return Ok(SleepInterval::Millis(0));
    }
    if sign < 0 {
        return Err(SleepParseError::Invalid);
    }
    let trimmed_right = trimmed.trim_end_matches('0');
    let trailing_zeros = (trimmed.len() - trimmed_right.len()) as i128;
    let scale = exp - (frac.len() as i128) + trailing_zeros;
    if (trimmed_right.len() as i128) + scale > 16 {
        return Ok(SleepInterval::Unbounded);
    }
    Ok(SleepInterval::Decimal {
        coefficient: trimmed_right.to_string(),
        scale,
        multiplier,
    })
}

fn parse_hex_float(sign: &str, whole: &str, frac: &str, exp: i128) -> f64 {
    let mut val = 0.0f64;
    for ch in whole.chars() {
        let d = ch.to_digit(16).unwrap_or(0) as f64;
        val = val * 16.0 + d;
    }
    let mut factor = 1.0 / 16.0;
    for ch in frac.chars() {
        let d = ch.to_digit(16).unwrap_or(0) as f64;
        val += d * factor;
        factor /= 16.0;
    }
    let clamped_exp = exp.clamp(-2000, 2000) as i32;
    let res = val * 2.0f64.powi(clamped_exp);
    if sign == "-" { -res } else { res }
}

const COLUMN_RADIX: u128 = 1_000_000_000;

fn add_column(columns: &mut BTreeMap<i128, u128>, mut index: i128, mut value: u128) {
    while value > 0 {
        let total = columns.get(&index).copied().unwrap_or(0) + value;
        let rem = total % COLUMN_RADIX;
        if rem > 0 {
            columns.insert(index, rem);
        } else {
            columns.remove(&index);
        }
        value = total / COLUMN_RADIX;
        index += 1;
    }
}

pub fn sum_sleep_intervals_ms(intervals: &[SleepInterval]) -> Result<u64, ()> {
    let mut total_ms: u128 = 0;
    let mut frac_cols: BTreeMap<i128, u128> = BTreeMap::new();

    for iv in intervals {
        match iv {
            SleepInterval::Unbounded => return Err(()),
            SleepInterval::Millis(ms) => {
                total_ms = total_ms.saturating_add(*ms as u128);
            }
            SleepInterval::Decimal {
                coefficient,
                scale,
                multiplier,
            } => {
                let mut offset = 0usize;
                let bytes = coefficient.as_bytes();
                let mut end = bytes.len();
                while end > 0 {
                    let start = end.saturating_sub(9);
                    let chunk_str = std::str::from_utf8(&bytes[start..end]).unwrap_or("0");
                    let chunk_val = chunk_str.parse::<u128>().unwrap_or(0) * (*multiplier as u128);
                    let digits_after = offset as i128;
                    let power = *scale + digits_after;
                    if power >= 0 {
                        if power > 20 {
                            return Err(());
                        }
                        let factor = 10u128.checked_pow(power as u32).ok_or(())?;
                        let add = chunk_val.checked_mul(factor).ok_or(())?;
                        total_ms = total_ms.checked_add(add).ok_or(())?;
                    } else {
                        let neg = -power;
                        let col = -((neg + 8) / 9);
                        let shift = ((-col) * 9 - neg) as u32;
                        let factor = 10u128.pow(shift);
                        add_column(&mut frac_cols, col, chunk_val * factor);
                    }
                    end = start;
                    offset += 9;
                }
            }
        }
        if total_ms > MAX_SAFE_INT_U128 {
            return Err(());
        }
    }

    if let Some(int_from_frac) = frac_cols.remove(&0) {
        total_ms = total_ms.saturating_add(int_from_frac);
    }
    for (&k, &v) in frac_cols.iter() {
        if k > 0 && v > 0 {
            let factor = COLUMN_RADIX.checked_pow(k as u32).ok_or(())?;
            total_ms = total_ms.saturating_add(v.saturating_mul(factor));
        }
    }
    let has_frac = frac_cols.iter().any(|(&k, &v)| k < 0 && v > 0);
    if has_frac {
        total_ms = total_ms.saturating_add(1);
    }
    if total_ms > MAX_SAFE_INT_U128 {
        return Err(());
    }
    Ok(total_ms as u64)
}

fn parse_timeout_duration_ms(raw: &str) -> Option<f64> {
    if raw.is_empty() {
        return None;
    }
    let s = trim_leading_ascii_ws(raw);
    if s.is_empty() || s.trim_end() != s {
        return None;
    }
    let (neg, after_sign) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    if after_sign.is_empty() {
        return None;
    }
    let lower = after_sign.to_ascii_lowercase();
    if let Some(rest_inf) = lower
        .strip_prefix("infinity")
        .or_else(|| lower.strip_prefix("inf"))
    {
        if neg {
            return None;
        }
        if rest_inf.is_empty() || matches!(rest_inf, "s" | "m" | "h" | "d") {
            return Some(f64::INFINITY);
        }
        return None;
    }
    let is_hex = after_sign.starts_with("0x") || after_sign.starts_with("0X");
    let is_hex_no_p = is_hex && !after_sign.contains('p') && !after_sign.contains('P');
    let (body, mult) = if let Some(b) = after_sign.strip_suffix('s') {
        (b, 1_000.0)
    } else if let Some(b) = after_sign.strip_suffix('m') {
        (b, 60_000.0)
    } else if let Some(b) = after_sign.strip_suffix('h') {
        (b, 3_600_000.0)
    } else if !is_hex_no_p && let Some(b) = after_sign.strip_suffix('d') {
        (b, 86_400_000.0)
    } else {
        (after_sign, 1_000.0)
    };
    if body.is_empty() {
        return None;
    }
    if let Some(hex) = body.strip_prefix("0x").or_else(|| body.strip_prefix("0X")) {
        let (mant, exp_s) = if let Some((m, e)) = hex.split_once('p') {
            (m, Some(e))
        } else if let Some((m, e)) = hex.split_once('P') {
            (m, Some(e))
        } else {
            (hex, None)
        };
        let (w, f) = if let Some((w, f)) = mant.split_once('.') {
            if f.contains('.') {
                return None;
            }
            (w, f)
        } else {
            (mant, "")
        };
        if (w.is_empty() && f.is_empty())
            || !w.bytes().all(|b| b.is_ascii_hexdigit())
            || !f.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return None;
        }
        let exp = match exp_s {
            Some(es) => parse_signed_i128(es)?,
            None => 0,
        };
        let digits_nonzero = w.bytes().chain(f.bytes()).any(|b| b != b'0');
        if !digits_nonzero {
            return Some(0.0);
        }
        if neg {
            return None;
        }
        if exp > 1024 {
            return Some(f64::INFINITY);
        }
        let val = parse_hex_float("", w, f, exp);
        if !val.is_finite() {
            return Some(f64::INFINITY);
        }
        let ms = (val * mult).ceil();
        return Some(if ms.is_finite() {
            ms.max(1.0)
        } else {
            f64::MAX
        });
    }

    let (mant, exp_s) = if let Some((m, e)) = body.split_once('e') {
        (m, Some(e))
    } else if let Some((m, e)) = body.split_once('E') {
        (m, Some(e))
    } else {
        (body, None)
    };
    let (w, f) = if let Some((w, f)) = mant.split_once('.') {
        if f.contains('.') {
            return None;
        }
        (w, f)
    } else {
        (mant, "")
    };
    if (w.is_empty() && f.is_empty())
        || !w.bytes().all(|b| b.is_ascii_digit())
        || !f.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let exp = match exp_s {
        Some(es) => parse_signed_i128(es)?,
        None => 0,
    };
    let digits_nonzero = w.bytes().chain(f.bytes()).any(|b| b != b'0');
    if !digits_nonzero {
        return Some(0.0);
    }
    if neg {
        return None;
    }
    if exp > 310 {
        return Some(f64::INFINITY);
    }
    let val = body.parse::<f64>().unwrap_or(f64::INFINITY);
    if !val.is_finite() {
        return Some(f64::INFINITY);
    }
    let ms = (val * mult).ceil();
    Some(if ms.is_finite() {
        ms.max(1.0)
    } else {
        f64::MAX
    })
}

pub fn try_run_command<F>(
    cmd: &str,
    args: &[String],
    stdin: &str,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    integration_states: &integrations::IntegrationStates,
    gh_state_owner: u32,
    mut exec_sub: F,
) -> Option<BuiltinOutcome>
where
    F: FnMut(&[String], &str, &mut String, &mut BTreeMap<String, String>) -> BuiltinOutcome,
{
    try_run_command_with_input(
        cmd,
        args,
        CommandInput {
            text: &mut stdin.to_owned(),
            file: None,
        },
        cwd,
        env,
        fs,
        budget,
        integration_states,
        gh_state_owner,
        &crate::shell::eval::FdTarget::Stdout,
        &mut capture_write,
        |words, input, cwd, env, io| Ok(io.captured(exec_sub(words, input, cwd, env))),
    )
    .unwrap_or_else(|e| Some(e.diagnose("shell: line 1: ")))
}

pub(crate) enum ChildIo<'a> {
    Capture,
    ZipChecker { ino: crate::vfs::fuse::FuseInode, fh: crate::vfs::fuse::FuseFileHandle, revision: &'a crate::vfs::fuse::FuseRevision },
    Inherit { stderr_before: &'a str },
}

impl ChildIo<'_> {
    fn captured(self, mut out: BuiltinOutcome) -> BuiltinOutcome {
        if let Self::Inherit { stderr_before } = self {
            out.stderr.insert_str(0, stderr_before);
        }
        out
    }
}

// Err stops the invoking command: the child could not be started, for
// example because the preceding xargs trace failed to write.
type ChildRun = Result<BuiltinOutcome, BuiltinOutcome>;

/// An uncaught input error follows any output the command already produced.
pub(crate) struct CommandFailure {
    pub output: BuiltinOutcome,
    pub message: String,
}

impl CommandFailure {
    pub(crate) fn diagnose(mut self, prefix: &str) -> BuiltinOutcome {
        self.output.stderr.push_str(prefix);
        self.output.stderr.push_str(&self.message);
        self.output.stderr.push('\n');
        self.output.exit_code = 1;
        self.output
    }
}

type CommandWriter<'a> = dyn FnMut(u32, &str, &mut BuiltinOutcome) -> bool + 'a;

fn capture_write(fd: u32, data: &str, out: &mut BuiltinOutcome) -> bool {
    if fd == 1 {
        out.stdout.push_str(data);
    } else {
        out.stderr.push_str(data);
    }
    true
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn try_run_command_with_input<F>(
    cmd: &str,
    args: &[String],
    input: CommandInput,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    integration_states: &integrations::IntegrationStates,
    gh_state_owner: u32,
    stdout: &crate::shell::eval::FdTarget,
    write: &mut CommandWriter<'_>,
    mut exec_sub: F,
) -> Result<Option<BuiltinOutcome>, CommandFailure>
where
    F: FnMut(
        &[String],
        &mut String,
        &mut String,
        &mut BTreeMap<String, String>,
        ChildIo,
    ) -> ChildRun,
{
    let command_fs = creation_fs::CommandFuse {
        inner: fs,
        mask: env.get("\0umask").and_then(|value| u32::from_str_radix(value, 8).ok()).unwrap_or(0o022),
    };
    let fs: &dyn FuseFileSystem = &command_fs;
    let CommandInput { text: stdin, file } = input;
    if cmd == "stdbuf" {
        return Ok(Some(match stdbuf::command(args) {
            Ok(words) => exec_sub(words, stdin, cwd, env, ChildIo::Inherit { stderr_before: "" })
                .unwrap_or_else(std::convert::identity),
            Err(out) => out,
        }));
    }
    if cmd == "env" {
        return Ok(Some(run_env_command(
            args,
            stdin,
            cwd,
            env,
            fs,
            budget,
            |words, input, cwd, env, stderr_before| {
                exec_sub(words, input, cwd, env, ChildIo::Inherit { stderr_before })
                    .unwrap_or_else(std::convert::identity)
            },
        )));
    }

    if cmd == "timeout" {
        return Ok(Some(run_timeout_command(
            args,
            stdin,
            cwd,
            env,
            |words, input, cwd, env| {
                exec_sub(
                    words,
                    input,
                    cwd,
                    env,
                    ChildIo::Inherit { stderr_before: "" },
                )
                .unwrap_or_else(std::convert::identity)
            },
        )));
    }

    if let Some(out) = coreutils::try_run_coreutil_with_input(
        cmd,
        args,
        CommandInput { text: stdin, file },
        cwd,
        env,
        fs,
        budget,
        stdout,
        write,
    )? {
        return Ok(Some(out));
    }
    if let Some(out) =
        fs::try_run_fs_with_input(cmd, args, CommandInput { text: stdin, file }, cwd, env, fs, budget, write)
    {
        return Ok(Some(out));
    }
    if matches!(cmd, "awk" | "gawk" | "mawk") {
        return Ok(Some(text::cmd_awk(
            args,
            CommandInput { text: stdin, file },
            cwd,
            env,
            fs,
            budget,
            write,
        )));
    }
    if matches!(cmd, "jq" | "xq") {
        return structured::cmd_jq(
            cmd,
            args,
            CommandInput { text: stdin, file },
            cwd,
            env,
            fs,
            budget,
            write,
        )
        .map(Some);
    }
    if cmd == "ssh" {
        return Ok(Some(archive::cmd_ssh(args, cwd, env, fs, budget)));
    }
    if archive::is_compression_command(cmd) {
        return Ok(Some(archive::cmd_gzip(
            cmd,
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if let Some(algorithm) = archive::checksum_algorithm(cmd) {
        return Ok(Some(archive::run_checksum(
            algorithm,
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
            write,
        )));
    }
    if cmd == "gpg" {
        return Ok(Some(archive::cmd_gpg(args, CommandInput { text: stdin, file }, cwd, env, fs, budget, write)));
    }
    if matches!(cmd, "base64" | "base32" | "basenc") {
        return Ok(Some(archive::run_base_cmd(
            cmd,
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
            write,
        )));
    }
    if cmd == "fc-scan" {
        return Ok(Some(fc_scan::run(args, cwd, fs, budget, write)));
    }
    if cmd == "duckdb" {
        return Ok(Some(duckdb::run(args, cwd, fs, budget, write)));
    }
    if cmd == "typst" {
        return Ok(Some(typst::run(args, CommandInput { text: stdin, file }, cwd, fs, budget, write)));
    }
    if cmd == "colrm" {
        return Ok(Some(colrm::run(
            args,
            CommandInput { text: stdin, file },
            budget,
            write,
        )));
    }
    if cmd == "col" {
        return Ok(Some(col::run(
            args,
            CommandInput { text: stdin, file },
            env,
            budget,
            write,
        )));
    }
    if cmd == "od" {
        return Ok(Some(archive::cmd_od(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
            write,
        )));
    }
    if cmd == "xxd" {
        return Ok(Some(archive::cmd_xxd(
            args,
            CommandInput { text: stdin, file },
            cwd,
            env,
            fs,
            budget,
            write,
        )));
    }
    if cmd == "ffmpeg" {
        return Ok(Some(archive::cmd_ffmpeg(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "ffprobe" {
        return Ok(Some(archive::cmd_ffprobe(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "pdfinfo" {
        let mut result = archive::cmd_pdfinfo(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        );
        if result.exit_code == 1
            && result.stderr == "shell: line 1: internal error\n"
            && let Some(line) = env.get("\0lineno")
        {
            result.stderr = format!("shell: line {line}: internal error\n");
        }
        return Ok(Some(result));
    }
    if cmd == "pdftotext" {
        return Ok(Some(archive::cmd_pdftotext(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "pdffonts" {
        return Ok(Some(archive::cmd_pdffonts(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "pdfdetach" {
        return Ok(Some(archive::cmd_pdfdetach(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "rsvg-convert" {
        return Ok(Some(archive::cmd_rsvg_convert(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if cmd == "xmllint" {
        return Ok(Some(structured::cmd_xmllint(
            args,
            CommandInput { text: stdin, file },
            cwd,
            fs,
            budget,
        )));
    }
    if !search::is_known_command(cmd) {
        return Ok(None);
    }
    if let Some(res) = search::try_run_search_command_with_input(
        cmd,
        args,
        CommandInput { text: stdin, file },
        cwd,
        env,
        fs,
        budget,
        write,
        &mut exec_sub,
    ) {
        return Ok(Some(res));
    }
    if cmd == "zip" {
        return Ok(Some(archive::cmd_zip(
            args,
            CommandInput { text: stdin, file },
            cwd,
            env,
            fs,
            budget,
            stdout.is_seekable_output(),
            write,
            &mut |words, ino, fh, revision| {
                exec_sub(words, &mut String::new(), &mut cwd.clone(), &mut env.clone(),
                    ChildIo::ZipChecker { ino, fh, revision })
                    .unwrap_or_else(std::convert::identity).exit_code == 0
            },
        )));
    }
    let mut exec_with_copy =
        |words: &[String], input: &str, cwd: &mut String, env: &mut BTreeMap<String, String>| {
            exec_sub(words, &mut input.to_owned(), cwd, env, ChildIo::Capture)
                .unwrap_or_else(std::convert::identity)
        };
    if let Some(source) = file
        && let Err(error) = source.materialize(stdin)
    {
        return Ok(Some(BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{cmd}: {error}\n"),
            exit_code: 1,
        }));
    }
    if let Some(res) = integrations::try_run_integration_command(
        integration_states,
        gh_state_owner,
        cmd,
        args,
        stdin,
        cwd,
        env,
        fs,
        budget,
        &mut exec_with_copy,
    ) {
        return Ok(Some(res));
    }
    if let Some(res) = text::try_run_text_command(cmd, args, stdin, cwd, env, fs, budget) {
        return Ok(Some(res));
    }
    if let Some(res) = structured::try_run_structured_command(cmd, args, stdin, cwd, env, fs, budget) {
        return Ok(Some(res));
    }
    if let Some(res) = archive::try_run_archive_command(cmd, args, stdin, cwd, env, fs, budget) {
        return Ok(Some(res));
    }
    Ok(None)
}

fn timeout_err(msg: &str) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: String::new(),
        stderr: format!("timeout: {msg}\n"),
        exit_code: 125,
    }
}

enum EnvError {
    Split(String),
    Usage(String),
    Fs(String),
}

struct ParsedEnvOptions {
    ignore_env: bool,
    null_sep: bool,
    debug: bool,
    unsets: Vec<String>,
    chdir_target: Option<String>,
    argv0: Option<String>,
    operands: Vec<String>,
}

fn parse_env_options(
    args: &[String],
    env: &BTreeMap<String, String>,
    limits: &crate::budget::ShellLimits,
) -> Result<ParsedEnvOptions, EnvError> {
    let mut work = EnvSplitWork {
        max_bytes: limits.max_env_split_bytes,
        max_work: limits.max_env_split_work,
        max_arguments: limits.max_env_split_arguments,
        max_expansions: limits.max_env_split_expansions,
        ..EnvSplitWork::default()
    };
    let mut frames: Vec<(Vec<String>, usize)> = vec![(args.to_vec(), 0usize)];
    let next_arg = |frames: &mut Vec<(Vec<String>, usize)>| -> Option<String> {
        while let Some(frame) = frames.last_mut() {
            if frame.1 < frame.0.len() {
                let v = frame.0[frame.1].clone();
                frame.1 += 1;
                return Some(v);
            }
            frames.pop();
        }
        None
    };
    let mut ignore_env = false;
    let mut null_sep = false;
    let mut debug = false;
    let mut unsets = Vec::new();
    let mut chdir_target: Option<String> = None;
    let mut argv0: Option<String> = None;
    let mut operands = Vec::new();

    let mut accept = |key: char,
                      content: Option<String>,
                      frames: &mut Vec<(Vec<String>, usize)>,
                      work: &mut EnvSplitWork|
     -> Result<(), EnvError> {
        match key {
            'S' => {
                let raw = content.unwrap_or_default();
                let expanded = split_env_string(&raw, env, work).map_err(EnvError::Split)?;
                frames.push((expanded, 0));
            }
            'i' => ignore_env = true,
            '0' => null_sep = true,
            'v' => debug = true,
            'u' => {
                if let Some(c) = content {
                    unsets.push(c);
                }
            }
            'C' => chdir_target = content,
            'a' => argv0 = content,
            _ => {}
        }
        Ok(())
    };

    while let Some(argument) = next_arg(&mut frames) {
        work.tick(argument.chars().count() + 1)
            .map_err(EnvError::Split)?;
        if argument == "--" {
            break;
        }
        if argument == "-" || !argument.starts_with('-') {
            operands.push(argument);
            break;
        }
        if let Some(after_dd) = argument.strip_prefix("--") {
            let (name, eq_val) = match after_dd.split_once('=') {
                Some((n, v)) => (n, Some(v.to_string())),
                None => (after_dd, None),
            };
            let key = match name {
                "argv0" => 'a',
                "ignore-environment" => 'i',
                "unset" => 'u',
                "null" => '0',
                "chdir" => 'C',
                "split-string" => 'S',
                "debug" => 'v',
                _ => {
                    return Err(EnvError::Usage(format!("unrecognized option '{argument}'")));
                }
            };
            let required = matches!(key, 'a' | 'u' | 'C' | 'S');
            if !required && eq_val.is_some() {
                return Err(EnvError::Usage(format!(
                    "option '--{name}' does not take an argument"
                )));
            }
            let content = if required {
                match eq_val {
                    Some(v) => Some(v),
                    None => next_arg(&mut frames),
                }
            } else {
                None
            };
            if required && content.is_none() {
                return Err(EnvError::Usage(format!(
                    "option '--{name}' requires an argument"
                )));
            }
            accept(key, content, &mut frames, &mut work)?;
            continue;
        }
        let chars: Vec<char> = argument.chars().collect();
        let mut index = 1usize;
        while index < chars.len() {
            work.tick(1).map_err(EnvError::Split)?;
            let key = chars[index];
            if !matches!(key, 'a' | 'i' | 'u' | '0' | 'C' | 'S' | 'v') {
                return Err(EnvError::Usage(format!("invalid option -- '{key}'")));
            }
            let required = matches!(key, 'a' | 'u' | 'C' | 'S');
            let attached: String = chars[index + 1..].iter().collect();
            let content = if required {
                if !attached.is_empty() {
                    Some(attached)
                } else {
                    next_arg(&mut frames)
                }
            } else {
                None
            };
            if required && content.is_none() {
                return Err(EnvError::Usage(format!(
                    "option requires an argument -- '{key}'"
                )));
            }
            accept(key, content, &mut frames, &mut work)?;
            if required {
                break;
            }
            index += 1;
        }
    }
    while let Some(argument) = next_arg(&mut frames) {
        work.tick(1).map_err(EnvError::Split)?;
        operands.push(argument);
    }
    if operands.first().map(|s| s.as_str()) == Some("-") {
        ignore_env = true;
        operands.remove(0);
    }
    Ok(ParsedEnvOptions {
        ignore_env,
        null_sep,
        debug,
        unsets,
        chdir_target,
        argv0,
        operands,
    })
}

// BTreeMap has no insertion order. An env child receives the order its parent
// would print, but only for names which remain exported at the time of use.
fn exported_env_names(env: &BTreeMap<String, String>) -> Vec<&str> {
    let exported = env
        .keys()
        .map(String::as_str)
        .filter(|k| crate::shell::is_exported_scalar(env, k));
    let Some(order) = env.get("\0env_order") else {
        return exported.collect();
    };
    let mut remaining: std::collections::BTreeSet<&str> = exported.collect();
    let mut names: Vec<_> = order
        .split_terminator('\0')
        .filter_map(|name| remaining.take(name))
        .collect();
    names.extend(remaining);
    names
}

fn run_env_command<F>(
    args: &[String],
    stdin: &mut String,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    mut exec_sub: F,
) -> BuiltinOutcome
where
    F: FnMut(
        &[String],
        &mut String,
        &mut String,
        &mut BTreeMap<String, String>,
        &str,
    ) -> BuiltinOutcome,
{
    if args.first().map(|s| s.as_str()) == Some("--help") {
        return BuiltinOutcome {
            stdout: "Usage: env [OPTION]... [NAME=VALUE]... [COMMAND [ARG]...]\nPrint the environment or run a registered command with a modified environment.\n\nCommon supported options (additional behavior is documented in the package):\n  -i, --ignore-environment\n  -u, --unset=NAME\n  -C, --chdir=DIR\n  -S, --split-string=STR\n  -0, --null\n  --help     display this help and exit\n  --version  display implementation information and exit\n\nThis is the safe-bash virtual implementation; filesystem operations require backend capabilities.\n".to_string(),
            stderr: String::new(),
            exit_code: 0,
        };
    }
    if args.first().map(|s| s.as_str()) == Some("--version") {
        return BuiltinOutcome {
            stdout: "env (safe-bash virtual implementation)\n".to_string(),
            stderr: String::new(),
            exit_code: 0,
        };
    }

    let preserve_legacy = args
        .iter()
        .any(|a| a.starts_with("-S") || a.starts_with("--split-string"))
        || (args.len() == 1 && (args[0] == "-a" || args[0] == "--argv0"));

    let mut debug_stderr = String::new();
    let finish_err = |err: EnvError, debug_stderr: String| -> BuiltinOutcome {
        let (msg, code) = match err {
            EnvError::Split(m) => (m, 125),
            EnvError::Usage(m) => (m, if preserve_legacy { 2 } else { 125 }),
            EnvError::Fs(m) => (m, if preserve_legacy { 1 } else { 125 }),
        };
        BuiltinOutcome {
            stdout: String::new(),
            stderr: format!("{debug_stderr}env: {msg}\n"),
            exit_code: code,
        }
    };

    let parsed = match parse_env_options(args, env, &budget.limits) {
        Ok(p) => p,
        Err(e) => return finish_err(e, debug_stderr),
    };

    if parsed.debug && parsed.ignore_env {
        debug_stderr.push_str("cleaning environ\n");
    }

    let mut sub_env = if parsed.ignore_env {
        let mut inherited = BTreeMap::new();
        // The umask is inherited process state, not an exported variable.
        if let Some(mask) = env.get("\0umask") {
            inherited.insert("\0umask".to_string(), mask.clone());
        }
        inherited
    } else {
        env.clone()
    };

    for name in &parsed.unsets {
        if name.is_empty() || name.contains('=') || name.contains('\0') {
            return finish_err(
                EnvError::Usage(format!("cannot unset '{name}': Invalid argument")),
                debug_stderr,
            );
        }
        if parsed.debug {
            debug_stderr.push_str(&format!("unset:    {name}\n"));
        }
        sub_env.remove(name);
        if name == "PATH" {
            sub_env.insert("\0path_unset__".to_string(), "1".to_string());
        }
    }

    let inherited_names: Vec<String> = exported_env_names(&sub_env)
        .into_iter()
        .map(str::to_owned)
        .collect();
    let mut added_names: Vec<String> = Vec::new();
    let mut offset = 0usize;
    while offset < parsed.operands.len() && parsed.operands[offset].contains('=') {
        let assignment = &parsed.operands[offset];
        offset += 1;
        let (name, content) = assignment.split_once('=').unwrap();
        if name.contains('\0') {
            return finish_err(
                EnvError::Usage("invalid environment variable name".to_string()),
                debug_stderr,
            );
        }
        if content.contains('\0') {
            return finish_err(
                EnvError::Usage("environment values cannot contain NUL".to_string()),
                debug_stderr,
            );
        }
        if parsed.debug {
            debug_stderr.push_str(&format!("setenv:   {assignment}\n"));
        }
        let existed =
            inherited_names.iter().any(|k| k == name) || added_names.iter().any(|k| k == name);
        if !existed {
            added_names.push(name.to_string());
        }
        sub_env.remove(&format!("\0unexported__{name}"));
        if name == "PATH" {
            sub_env.remove("\0path_unset__");
        }
        sub_env.insert(name.to_string(), content.to_string());
    }

    let mut names = Vec::with_capacity(added_names.len() + inherited_names.len());
    for n in added_names.into_iter().rev() {
        names.push(n);
    }
    names.extend(inherited_names);

    if offset < parsed.operands.len() && parsed.null_sep {
        return finish_err(
            EnvError::Usage("cannot specify --null with a command".to_string()),
            debug_stderr,
        );
    }

    let mut exec_cwd = cwd.clone();
    if let Some(directory) = parsed.chdir_target {
        if parsed.debug {
            debug_stderr.push_str(&format!("chdir:    '{directory}'\n"));
        }
        let spelling = crate::vfs::path::absolute_operand(cwd, &directory);
        let enter = (|| {
            let options = budget.fuse_path_options(&spelling)?;
            let mut path = crate::vfs::fuse_runtime::resolve_fuse_path(
                fs,
                &crate::vfs::stream_string_to_bytes(&spelling),
                &options,
            )
            .map_err(|error| {
                if error.starts_with("ENOENT:") {
                    format!("ENOENT: no such file or directory, stat '{spelling}'")
                } else {
                    error
                }
            })?;
            if path.entry.stat.metadata.kind != crate::vfs::VfsEntryKind::Directory {
                return Err(format!("ENOTDIR: not a directory '{spelling}'"));
            }
            fs.access(
                path.entry.ino,
                1,
                &crate::vfs::fuse::FuseAccessOptions {
                    operation: options.operation,
                    ..Default::default()
                },
            )?;
            let canonical = crate::vfs::bytes_to_stream_string(&path.canonical_path);
            path.forget()?;
            Ok(canonical)
        })();
        exec_cwd = match enter {
            Ok(path) => path,
            Err(error) => return finish_err(EnvError::Fs(error), debug_stderr),
        };
    }

    if let Some(a0) = &parsed.argv0
        && a0.contains('\0')
    {
        return finish_err(
            EnvError::Usage("argv0 cannot contain NUL".to_string()),
            debug_stderr,
        );
    }
    if let Some(a0) = &parsed.argv0 {
        sub_env.insert("\0argv0".to_string(), a0.clone());
    } else {
        sub_env.remove("\0argv0");
    }

    if offset < parsed.operands.len() {
        if parsed.debug {
            debug_stderr.push_str(&format!("executing: {}\n", parsed.operands[offset]));
            for (idx, op) in parsed.operands[offset..].iter().enumerate() {
                debug_stderr.push_str(&format!("   arg[{idx}]= '{op}'\n"));
            }
        }
        let mut order = String::new();
        for name in names {
            order.push_str(&name);
            order.push('\0');
        }
        sub_env.insert("\0env_order".to_string(), order);
        return exec_sub(
            &parsed.operands[offset..],
            stdin,
            &mut exec_cwd,
            &mut sub_env,
            &debug_stderr,
        );
    }

    let sep = if parsed.null_sep { "\0" } else { "\n" };
    let mut stdout = String::new();
    for name in names {
        if let Some(val) = sub_env.get(&name) {
            stdout.push_str(&format!("{name}={val}{sep}"));
        }
    }
    BuiltinOutcome {
        stdout,
        stderr: debug_stderr,
        exit_code: 0,
    }
}

struct EnvSplitWork {
    max_bytes: usize,
    max_work: usize,
    max_arguments: usize,
    max_expansions: usize,
    bytes: usize,
    arguments: usize,
    expansions: usize,
    work: usize,
}

impl Default for EnvSplitWork {
    fn default() -> Self {
        Self {
            max_bytes: crate::budget::ShellLimits::default().max_env_split_bytes,
            max_work: crate::budget::ShellLimits::default().max_env_split_work,
            max_arguments: crate::budget::ShellLimits::default().max_env_split_arguments,
            max_expansions: crate::budget::ShellLimits::default().max_env_split_expansions,
            bytes: 0,
            arguments: 0,
            expansions: 0,
            work: 0,
        }
    }
}

impl EnvSplitWork {
    fn account(&mut self, text: &str) -> Result<(), String> {
        self.bytes = self.bytes.saturating_add(text.len());
        if self.bytes > self.max_bytes {
            return Err(format!(
                "split-string byte limit exceeded ({})",
                self.max_bytes
            ));
        }
        if text.contains('\0') || text.contains('\u{e000}') {
            return Err("NUL is not supported in -S strings".into());
        }
        Ok(())
    }

    fn argument(&mut self) -> Result<(), String> {
        self.arguments += 1;
        if self.arguments > self.max_arguments {
            return Err(format!(
                "split-string argument limit exceeded ({})",
                self.max_arguments
            ));
        }
        Ok(())
    }

    fn expansion(&mut self) -> Result<(), String> {
        self.expansions += 1;
        if self.expansions > self.max_expansions {
            return Err(format!(
                "split-string expansion limit exceeded ({})",
                self.max_expansions
            ));
        }
        if self.work > self.max_work {
            return Err(format!(
                "split-string work limit exceeded ({})",
                self.max_work
            ));
        }
        Ok(())
    }

    fn tick(&mut self, amount: usize) -> Result<(), String> {
        self.work = self.work.saturating_add(amount);
        if self.expansions > 0 && self.work > self.max_work {
            return Err(format!(
                "split-string work limit exceeded ({})",
                self.max_work
            ));
        }
        Ok(())
    }
}

fn split_env_string(
    raw: &str,
    env: &BTreeMap<String, String>,
    work: &mut EnvSplitWork,
) -> Result<Vec<String>, String> {
    work.expansion()?;
    work.account(raw)?;
    let chars: Vec<char> = raw.chars().collect();
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut active = false;
    let mut quote: Option<char> = None;
    let mut i = 0usize;
    let start = |active: &mut bool, work: &mut EnvSplitWork| -> Result<(), String> {
        if !*active {
            work.argument()?;
            *active = true;
        }
        Ok(())
    };
    let append_char = |ch: char,
                       cur: &mut String,
                       active: &mut bool,
                       work: &mut EnvSplitWork|
     -> Result<(), String> {
        let mut buf = [0u8; 4];
        let s = ch.encode_utf8(&mut buf);
        work.account(s)?;
        start(active, work)?;
        cur.push(ch);
        Ok(())
    };
    while i < chars.len() {
        work.tick(1)?;
        let ch = chars[i];
        if quote.is_none() && matches!(ch, ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b') {
            if active {
                tokens.push(std::mem::take(&mut cur));
                active = false;
            }
            i += 1;
            continue;
        }
        if quote.is_none() && ch == '#' && !active {
            break;
        }
        if ch == '\'' && quote != Some('"') {
            quote = if quote == Some('\'') {
                None
            } else {
                Some('\'')
            };
            start(&mut active, work)?;
            i += 1;
            continue;
        }
        if ch == '"' && quote != Some('\'') {
            quote = if quote == Some('"') { None } else { Some('"') };
            start(&mut active, work)?;
            i += 1;
            continue;
        }
        if ch == '\\' && (quote != Some('\'') || matches!(chars.get(i + 1), Some('\\' | '\''))) {
            i += 1;
            if i >= chars.len() {
                return Err("invalid backslash at end of string in -S".into());
            }
            let nxt = chars[i];
            match nxt {
                'n' => append_char('\n', &mut cur, &mut active, work)?,
                't' => append_char('\t', &mut cur, &mut active, work)?,
                'r' => append_char('\r', &mut cur, &mut active, work)?,
                'f' => append_char('\x0c', &mut cur, &mut active, work)?,
                'v' => append_char('\x0b', &mut cur, &mut active, work)?,
                'c' => {
                    if quote == Some('"') {
                        return Err("'\\c' must not appear in double-quoted -S string".into());
                    }
                    if active {
                        tokens.push(cur);
                    }
                    return Ok(tokens);
                }
                '_' => {
                    if quote.is_none() {
                        if active {
                            tokens.push(std::mem::take(&mut cur));
                            active = false;
                        }
                        i += 1;
                        continue;
                    } else {
                        append_char(' ', &mut cur, &mut active, work)?;
                    }
                }
                '"' | '#' | '$' | '\'' | '\\' => append_char(nxt, &mut cur, &mut active, work)?,
                other => return Err(format!("invalid sequence '\\{other}' in -S")),
            }
            i += 1;
            continue;
        }
        if ch == '$' && quote != Some('\'') {
            let tail: String = chars[i..].iter().collect();
            if i + 2 >= chars.len()
                || chars[i + 1] != '{'
                || !(chars[i + 2].is_ascii_alphabetic() || chars[i + 2] == '_')
            {
                return Err(format!(
                    "only ${{VARNAME}} expansion is supported, error at: {tail}"
                ));
            }
            let mut end = i + 3;
            while end < chars.len() && (chars[end].is_ascii_alphanumeric() || chars[end] == '_') {
                work.tick(1)?;
                end += 1;
            }
            if end >= chars.len() || chars[end] != '}' {
                return Err(format!(
                    "only ${{VARNAME}} expansion is supported, error at: {tail}"
                ));
            }
            let vname: String = chars[i + 2..end].iter().collect();
            if crate::shell::is_exported_scalar(env, &vname)
                && let Some(val) = env.get(&vname)
            {
                work.account(val)?;
                start(&mut active, work)?;
                cur.push_str(val);
                work.tick(val.chars().count())?;
            }
            i = end + 1;
            continue;
        }
        append_char(ch, &mut cur, &mut active, work)?;
        i += 1;
    }
    if quote.is_some() {
        return Err("no terminating quote in -S string".into());
    }
    if active {
        tokens.push(cur);
    }
    Ok(tokens)
}

fn run_timeout_command<F>(
    args: &[String],
    stdin: &mut String,
    cwd: &mut String,
    env: &mut BTreeMap<String, String>,
    mut exec_sub: F,
) -> BuiltinOutcome
where
    F: FnMut(&[String], &mut String, &mut String, &mut BTreeMap<String, String>) -> BuiltinOutcome,
{
    let mut idx = 0usize;
    let mut sig_num = 15i32;
    let mut preserve_status = false;
    let mut verbose = false;
    let mut kill_after_ms: Option<f64> = None;

    while idx < args.len() {
        let a = &args[idx];
        if a == "--" {
            idx += 1;
            break;
        }
        if a == "--help" {
            return BuiltinOutcome {
                stdout: "Usage: timeout [OPTION] DURATION COMMAND [ARG]...\nRun a virtual-bash command with a cooperative time limit.\n".to_string(),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        if a == "--version" {
            return BuiltinOutcome {
                stdout: "timeout (virtual-bash cooperative profile)\n".to_string(),
                stderr: String::new(),
                exit_code: 0,
            };
        }
        if !a.starts_with('-') || a == "-" {
            break;
        }
        if a == "--foreground" {
            idx += 1;
            continue;
        }
        if a == "--preserve-status" {
            preserve_status = true;
            idx += 1;
            continue;
        }
        if a == "--verbose" {
            verbose = true;
            idx += 1;
            continue;
        }
        if let Some(val) = a.strip_prefix("--signal=") {
            let Some(parsed) = parse_signal_spec(val) else {
                return timeout_err("invalid signal");
            };
            sig_num = parsed;
            idx += 1;
            continue;
        }
        if a == "--signal" {
            let Some(val) = args.get(idx + 1) else {
                return timeout_err("invalid signal");
            };
            let Some(parsed) = parse_signal_spec(val) else {
                return timeout_err("invalid signal");
            };
            sig_num = parsed;
            idx += 2;
            continue;
        }
        if let Some(val) = a.strip_prefix("--kill-after=") {
            let Some(ms) = parse_timeout_duration_ms(val) else {
                return timeout_err("invalid duration");
            };
            kill_after_ms = if ms > 0.0 && ms.is_finite() {
                Some(ms)
            } else {
                None
            };
            idx += 1;
            continue;
        }
        if a == "--kill-after" {
            let Some(val) = args.get(idx + 1) else {
                return timeout_err("missing duration");
            };
            let Some(ms) = parse_timeout_duration_ms(val) else {
                return timeout_err("invalid duration");
            };
            kill_after_ms = if ms > 0.0 && ms.is_finite() {
                Some(ms)
            } else {
                None
            };
            idx += 2;
            continue;
        }
        if a.starts_with("--") {
            return timeout_err("invalid option");
        }

        let chars: Vec<char> = a[1..].chars().collect();
        let mut ci = 0usize;
        let mut consumed_next = false;
        while ci < chars.len() {
            match chars[ci] {
                'f' => ci += 1,
                'p' => {
                    preserve_status = true;
                    ci += 1;
                }
                'v' => {
                    verbose = true;
                    ci += 1;
                }
                's' => {
                    let rest: String = chars[ci + 1..].iter().collect();
                    let val = if !rest.is_empty() {
                        rest
                    } else if let Some(next) = args.get(idx + 1) {
                        consumed_next = true;
                        next.clone()
                    } else {
                        return timeout_err("invalid signal");
                    };
                    let Some(parsed) = parse_signal_spec(&val) else {
                        return timeout_err("invalid signal");
                    };
                    sig_num = parsed;
                    break;
                }
                'k' => {
                    let rest: String = chars[ci + 1..].iter().collect();
                    let val = if !rest.is_empty() {
                        rest
                    } else if let Some(next) = args.get(idx + 1) {
                        consumed_next = true;
                        next.clone()
                    } else {
                        return timeout_err("missing duration");
                    };
                    let Some(ms) = parse_timeout_duration_ms(&val) else {
                        return timeout_err("invalid duration");
                    };
                    kill_after_ms = if ms > 0.0 && ms.is_finite() {
                        Some(ms)
                    } else {
                        None
                    };
                    break;
                }
                _ => {
                    return timeout_err("invalid option");
                }
            }
        }
        idx += if consumed_next { 2 } else { 1 };
    }

    let Some(dur_token) = args.get(idx) else {
        return timeout_err("missing duration");
    };
    let Some(duration_ms) = parse_timeout_duration_ms(dur_token) else {
        return timeout_err("invalid duration");
    };
    let Some(command_name) = args.get(idx + 1) else {
        return timeout_err("missing command");
    };

    let stop_signal = (19..=22).contains(&sig_num);
    if stop_signal && kill_after_ms.is_none() {
        return timeout_err("stop signals require finite kill-after on this host");
    }
    if duration_ms > 0.0
        && duration_ms.is_finite()
        && env
            .get("\0has_finite_shared_quota")
            .map(|v| v == "1")
            .unwrap_or(false)
    {
        return timeout_err("worker escalation cannot preserve finite shared interpreter quotas");
    }

    let sub_words = &args[idx + 1..];
    if duration_ms == 0.0 || !duration_ms.is_finite() {
        return exec_sub(sub_words, stdin, cwd, env);
    }

    let frame_id = VIRTUAL_CLOCK.with(|c| {
        let mut clock = c.borrow_mut();
        clock.next_id += 1;
        let id = clock.next_id;
        let deadline_ms = clock.now_ms + duration_ms;
        let kill_deadline_ms = kill_after_ms.map(|ka| deadline_ms + ka);
        clock.stack.push(TimeoutFrame {
            id,
            deadline_ms,
            kill_deadline_ms,
            sig_num,
            expired: false,
            killed: false,
        });
        id
    });

    let mut out = exec_sub(sub_words, stdin, cwd, env);

    let (this_expired, this_killed) = VIRTUAL_CLOCK.with(|c| {
        let mut clock = c.borrow_mut();
        let mut exp = false;
        let mut kld = false;
        if let Some(pos) = clock.stack.iter().position(|f| f.id == frame_id) {
            let removed = clock.stack.remove(pos);
            exp = removed.expired;
            kld = removed.killed;
        }
        if clock.expired_id == Some(frame_id) {
            clock.expired_id = None;
            exp = true;
        }
        (exp, kld)
    });

    if this_expired {
        if verbose {
            out.stderr.push_str(&format!(
                "timeout: sending signal {} to command ‘{command_name}’\n",
                signal_name(sig_num)
            ));
            if this_killed {
                out.stderr.push_str(&format!(
                    "timeout: sending signal KILL to command ‘{command_name}’\n"
                ));
            }
        }
        let ignored = is_signal_ignored(sig_num, env);
        if this_killed {
            out.exit_code = 137;
        } else if !ignored {
            out.exit_code = if sig_num == 9 || preserve_status {
                128 + sig_num
            } else {
                124
            };
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{seed_file, seed_directory};

    use super::*;

    #[test]
    fn materialized_stdin_follows_its_retained_handle_across_name_replacement() {
        use crate::shell::eval::ShellFile;
        use crate::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
        use crate::vfs::fuse_runtime::{
            open_fuse_file, rename_fuse_path, run_fuse_future, write_fuse_file,
        };
        use std::sync::Arc;

        let fs: Arc<dyn FuseFileSystem> = Arc::new(crate::MemoryVfs::new().fuse());
        let fs_ref = fs.as_ref();
        run_fuse_future(write_fuse_file(
            fs_ref,
            b"/input",
            b"old",
            &Default::default(),
        ))
        .unwrap();
        let opened = run_fuse_future(open_fuse_file(
            fs_ref,
            b"/input",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let file = ShellFile::acquire(&fs, opened, &Default::default()).unwrap();
        let input = FileCommandInput {
            source: InputSource::File(&file, "/input"),
            position: &RefCell::default(),
            unread: &RefCell::default(),
            budget: &crate::ExecutionBudget::default(),
        };
        let mut text = String::new();
        input.materialize(&mut text).unwrap();
        assert_eq!(text, "old");

        run_fuse_future(rename_fuse_path(
            fs_ref,
            b"/input",
            b"/moved",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            fs_ref,
            b"/input",
            b"replacement",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            fs_ref,
            b"/moved",
            b"changed",
            &Default::default(),
        ))
        .unwrap();
        input.materialize(&mut text).unwrap();
        assert_eq!(text, "changed");
        assert!(input.position.borrow().revision.is_some());
        input.budget.cancel_token.cancel();
        assert!(input.materialize(&mut text).is_err());
    }

    #[test]
    fn js_numbers_match_javascript() {
        use structured::{JVal, parse_json_stream};
        let data = parse_json_stream(include_str!("../../tests/fixtures/js-number.json")).unwrap();
        let JVal::Object(root) = &data[0] else {
            panic!("fixture object");
        };
        let JVal::Array(cases) = &root.iter().find(|(key, _)| key == "cases").unwrap().1 else {
            panic!("fixture cases");
        };
        let mut failures = Vec::new();
        for case in cases {
            let JVal::Array(parts) = case else {
                panic!("fixture case");
            };
            let [JVal::Str(input), JVal::Str(expected)] = parts.as_slice() else {
                panic!("fixture strings");
            };
            let value = js_number(input, 0.);
            let matches = if expected == "NaN" {
                value.is_nan()
            } else {
                value.to_bits() == u64::from_str_radix(expected, 16).unwrap()
            };
            if !matches {
                failures.push(format!(
                    "{input:?}: {:016x}, expected {expected}",
                    value.to_bits()
                ));
            }
        }
        assert!(
            failures.is_empty(),
            "{} mismatches:\n{}",
            failures.len(),
            failures
                .iter()
                .take(12)
                .cloned()
                .collect::<Vec<_>>()
                .join("\n")
        );
        assert_eq!(js_number(" ", 17.), 17.);
        assert!(js_number("", f64::NAN).is_nan());
    }

    #[test]
    fn overlapping_host_reads_resume_their_own_virtual_clock() {
        let env = BTreeMap::new();
        let (_, a_ms) = with_execution_clock(|| {
            advance_virtual_clock(1000.0, &env);
            let a = suspend_execution_clock();
            let (a, b_ms) = with_execution_clock(|| {
                advance_virtual_clock(5000.0, &env);
                let b = suspend_execution_clock();
                drop(a);
                assert_eq!(virtual_clock_elapsed_ms(), 1000.0);
                advance_virtual_clock(2000.0, &env);
                let a = suspend_execution_clock();
                drop(b);
                a
            });
            assert_eq!(b_ms, 5000);
            drop(a);
        });
        assert_eq!(a_ms, 3000);
    }

    #[test]
    fn unit_signal_parsing_and_naming_parity() {
        assert_eq!(parse_signal_spec("TERM"), Some(15));
        assert_eq!(parse_signal_spec("SIGTERM"), Some(15));
        assert_eq!(parse_signal_spec("9"), Some(9));
        assert_eq!(parse_signal_spec("SIGKILL"), Some(9));
        assert_eq!(parse_signal_spec("EXIT"), Some(0));
        assert_eq!(parse_signal_spec("RTMIN+4"), Some(38));
        assert_eq!(parse_signal_spec("RTMAX-2"), Some(62));
        assert_eq!(parse_signal_spec("INVALID"), None);
        assert_eq!(parse_signal_spec("99"), None);
        assert_eq!(signal_name(15), "TERM");
        assert_eq!(signal_name(9), "KILL");
    }

    #[test]
    fn unit_nested_timeout_and_virtual_clock_preemption() {
        let mut env = BTreeMap::new();
        let mut cwd = "/".to_string();
        reset_virtual_clock();

        // Outer timeout 0.1s, inner timeout 1s executing a subcommand that advances virtual clock by 500ms
        let args = vec![
            "0.1s".to_string(),
            "timeout".to_string(),
            "1s".to_string(),
            "work".to_string(),
        ];
        let out = run_timeout_command(
            &args,
            &mut String::new(),
            &mut cwd,
            &mut env,
            |sub_words, stdin, sub_cwd, sub_env| {
                // Inner timeout call
                let inner_args: Vec<String> = sub_words[1..].to_vec();
                run_timeout_command(&inner_args, stdin, sub_cwd, sub_env, |_, _, _, env2| {
                    advance_virtual_clock(500.0, env2);
                    if is_timeout_expired() {
                        BuiltinOutcome {
                            stdout: String::new(),
                            stderr: String::new(),
                            exit_code: 0,
                        }
                    } else {
                        BuiltinOutcome {
                            stdout: "late\n".to_string(),
                            stderr: String::new(),
                            exit_code: 0,
                        }
                    }
                })
            },
        );
        assert_eq!(out.exit_code, 124);
        assert_eq!(out.stdout, "");
        assert!((virtual_clock_elapsed_ms() - 100.0).abs() < 1e-6);

        // Verify --preserve-status with SIGINT (2) -> 130
        reset_virtual_clock();
        let args_ps = vec![
            "--preserve-status".to_string(),
            "-s".to_string(),
            "INT".to_string(),
            "0.05s".to_string(),
            "slow".to_string(),
        ];
        let out_ps = run_timeout_command(
            &args_ps,
            &mut String::new(),
            &mut cwd,
            &mut env,
            |_, _, _, sub_env| {
                advance_virtual_clock(200.0, sub_env);
                BuiltinOutcome {
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: 0,
                }
            },
        );
        assert_eq!(out_ps.exit_code, 130);
    }

    #[test]
    fn unit_env_split_string_escapes_comments_and_validation() {
        let mut env = BTreeMap::new();
        env.insert("GREET".into(), "hello".into());
        env.insert("TARGET".into(), "world".into());

        let tokens = split_env_string(
            r#"A="${GREET}_${TARGET}" B=two\tthree C="alpha\_beta" D=one\_two #comment ignored"#,
            &env,
            &mut EnvSplitWork::default(),
        )
        .unwrap();
        assert_eq!(
            tokens,
            vec![
                "A=hello_world",
                "B=two	three",
                "C=alpha beta",
                "D=one",
                "two"
            ]
        );

        let tokens_c = split_env_string(
            r#"FIRST=1 SECOND=2\cIGNORED_TAIL"#,
            &env,
            &mut EnvSplitWork::default(),
        )
        .unwrap();
        assert_eq!(tokens_c, vec!["FIRST=1", "SECOND=2"]);

        let err_c_quote =
            split_env_string(r#"BAD="\c""#, &env, &mut EnvSplitWork::default()).unwrap_err();
        assert!(err_c_quote.contains("must not appear in double-quoted -S string"));

        let err_var = split_env_string(r#"X=${BAD:-default}"#, &env, &mut EnvSplitWork::default())
            .unwrap_err();
        assert!(err_var.contains("only ${VARNAME} expansion is supported"));
    }

    #[test]
    fn unit_timeout_invalid_duration_returns_125() {
        let mut cwd = "/".to_string();
        let mut env = BTreeMap::new();
        let args = vec!["not_a_duration".to_string(), "echo".to_string()];
        let out = run_timeout_command(
            &args,
            &mut String::new(),
            &mut cwd,
            &mut env,
            |_, _, _, _| BuiltinOutcome {
                stdout: String::new(),
                stderr: String::new(),
                exit_code: 0,
            },
        );
        assert_eq!(out.exit_code, 125);
    }

    #[test]
    fn unit_env_command_diagnostics_debug_chdir_unset_and_null() {
        let budget = crate::ExecutionBudget::new(Default::default(), None);
        let vfs = crate::vfs::MemoryVfs::new();
        let session = vfs.fuse();
        seed_directory(&vfs, "/work/sub").unwrap();
        seed_file(&vfs, "/work/file.txt", b"x").unwrap();
        let mut cwd = "/work".to_string();
        let mut env = BTreeMap::new();
        env.insert("KEEP".into(), "1".into());

        let bad_unset = run_env_command(
            &["-u".into(), "A=B".into()],
            &mut String::new(),
            &mut cwd,
            &mut env,
            &session, &budget,
            |_, _, _, _, _| unreachable!(),
        );
        assert_eq!(bad_unset.exit_code, 125);
        assert_eq!(
            bad_unset.stderr,
            "env: cannot unset 'A=B': Invalid argument\n"
        );

        let null_cmd = run_env_command(
            &["-0".into(), "echo".into(), "hi".into()],
            &mut String::new(),
            &mut cwd,
            &mut env,
            &session, &budget,
            |_, _, _, _, _| unreachable!(),
        );
        assert_eq!(null_cmd.exit_code, 125);
        assert_eq!(
            null_cmd.stderr,
            "env: cannot specify --null with a command\n"
        );

        let enotdir = run_env_command(
            &["-C".into(), "/work/file.txt".into(), "pwd".into()],
            &mut String::new(),
            &mut cwd,
            &mut env,
            &session, &budget,
            |_, _, _, _, _| unreachable!(),
        );
        assert_eq!(enotdir.exit_code, 125);
        assert_eq!(
            enotdir.stderr,
            "env: ENOTDIR: not a directory '/work/file.txt'\n"
        );

        let debug_run = run_env_command(
            &[
                "-v".into(),
                "-i".into(),
                "-C".into(),
                "/work/sub".into(),
                "FOO=bar".into(),
                "echo".into(),
                "ok".into(),
            ],
            &mut String::new(),
            &mut cwd,
            &mut env,
            &session, &budget,
            |words, _, c, e, prefix| BuiltinOutcome {
                stdout: format!("{}:{}:{}\n", words.join(" "), c, e.get("FOO").unwrap()),
                stderr: prefix.into(),
                exit_code: 0,
            },
        );
        assert_eq!(debug_run.exit_code, 0);
        assert_eq!(debug_run.stdout, "echo ok:/work/sub:bar\n");
        assert!(debug_run.stderr.contains("cleaning environ\n"));
        assert!(debug_run.stderr.contains("setenv:   FOO=bar\n"));
        assert!(debug_run.stderr.contains("chdir:    '/work/sub'\n"));
        assert!(debug_run.stderr.contains("executing: echo\n"));
    }
}
