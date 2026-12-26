use crate::budget::{ExecutionBudget, alloc::AllocationScope};
use crate::vfs::{VfsEntryKind, fuse::*, fuse_runtime::*};
use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use wasmi::{
    Val,
    core::{LimiterError, ResourceLimiter},
};

const TRANSFER: usize = 64 * 1024;
const FILE_BYTES: u64 = 32 * 1024 * 1024;

#[cfg(test)]
mod tests;

enum Descriptor<'a> {
    File {
        file: OpenedFuseFile<'a>,
        position: u64,
        append: bool,
    },
    Directory {
        path: ResolvedFusePath<'a>,
        handle: FuseDirectoryHandle,
    },
}

pub(super) struct Host<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    pub(super) allocations: Arc<AllocationScope>,
    admitted_memory: usize,
    admitted_table: usize,
    descriptors: BTreeMap<u32, Descriptor<'a>>,
    // Providers may retire inode numbers after the last reference. Own one
    // lookup per observed inode until the guest can no longer compare it.
    inodes: HashSet<FuseInode>,
    args: Vec<Vec<u8>>,
    pub env: Vec<Vec<u8>>,
    input: Vec<u8>,
    input_position: usize,
    read_bytes: usize,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit: Option<i32>,
    written: u64,
    output: usize,
    started: Instant,
}

impl ResourceLimiter for Host<'_> {
    fn instances(&self) -> usize {
        1
    }
    fn tables(&self) -> usize {
        1
    }
    fn memories(&self) -> usize {
        1
    }
    fn memory_growing(
        &mut self,
        _current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> Result<bool, LimiterError> {
        let additional = desired.saturating_sub(self.admitted_memory);
        if desired > 256 * 1024 * 1024
            || maximum.is_some_and(|limit| desired > limit)
            || additional > self.allocations.remaining_bytes()
        {
            // Ruby probes large reservations and retries smaller ones when
            // memory.grow returns -1. A trap would abort valid bounded startup.
            return Ok(false);
        }
        self.allocations
            .reserve(additional)
            .map_err(|_| LimiterError::ResourceLimiterDeniedAllocation)?;
        // Wasmi can retry admission after a resumable fuel interruption.
        self.admitted_memory = self.admitted_memory.max(desired);
        Ok(true)
    }
    fn table_growing(
        &mut self,
        _current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> Result<bool, LimiterError> {
        if desired > 100_000
            || maximum.is_some_and(|limit| desired > limit)
            || self
                .allocations
                .reserve(desired.saturating_sub(self.admitted_table) * 16)
                .is_err()
        {
            return Err(LimiterError::ResourceLimiterDeniedAllocation);
        }
        self.admitted_table = self.admitted_table.max(desired);
        Ok(true)
    }
}

impl<'a> Host<'a> {
    pub fn new(
        fs: &'a dyn FuseFileSystem,
        budget: &'a ExecutionBudget,
        input: &str,
        args: Vec<String>,
    ) -> Result<Self, String> {
        let input = crate::vfs::stream_string_to_bytes(input);
        if input.len() > budget.limits.max_input_bytes {
            return Err("WASI input byte limit exceeded".into());
        }
        let allocations = budget.alloc_guard.scope();
        allocations
            .reserve(TRANSFER + input.len() + args.iter().map(String::len).sum::<usize>())?;
        let path = resolve_fuse_path(fs, b"/", &budget.fuse_path_options("/")?)?;
        let handle = fs.opendir(path.entry.ino, &Default::default())?;
        Ok(Self {
            fs,
            budget,
            allocations,
            admitted_memory: 0,
            admitted_table: 0,
            descriptors: [(3, Descriptor::Directory { path, handle })].into(),
            inodes: HashSet::new(),
            args: args.into_iter().map(String::into_bytes).collect(),
            env: Vec::new(),
            input,
            input_position: 0,
            read_bytes: 0,
            stdout: Vec::new(),
            stderr: Vec::new(),
            exit: None,
            written: 0,
            output: 0,
            started: Instant::now(),
        })
    }

    fn resolution(
        &self,
        fd: u32,
        path: &[u8],
        follow: bool,
    ) -> Result<ResolveFusePathOptions<'a>, String> {
        if path.starts_with(b"/") || path.contains(&0) {
            return Err("ENOTCAPABLE: invalid relative path".into());
        }
        if path.len() > 4096 {
            return Err("ENAMETOOLONG: path too long".into());
        }
        let Some(Descriptor::Directory {
            path: directory, ..
        }) = self.descriptors.get(&fd)
        else {
            return Err("EBADF: directory descriptor".into());
        };
        let mut options = self
            .budget
            .fuse_path_options(&String::from_utf8_lossy(path))?;
        options.root = Some(directory.entry.ino);
        options.follow_final = follow;
        Ok(options)
    }

    /// Take ownership of a lookup, releasing duplicates and rejected admissions.
    fn remember_inode(&mut self, ino: FuseInode) -> Result<(), String> {
        if self.inodes.contains(&ino) {
            return self.fs.forget(ino, 1);
        }
        // Cover hash-table capacity, control bytes and growth slack per entry.
        let admission = self
            .allocations
            .reserve(8 * size_of::<FuseInode>())
            .and_then(|()| {
                self.inodes
                    .try_reserve(1)
                    .map_err(|_| "ENOSPC: WASI inode memory exhausted".to_owned())
            });
        if let Err(error) = admission {
            return combine_cleanup(Err(error), self.fs.forget(ino, 1));
        }
        self.inodes.insert(ino);
        Ok(())
    }

    fn remember_path(&mut self, path: &mut ResolvedFusePath<'a>) -> Result<(), String> {
        let mut references = path.take_lookups().into_iter();
        while let Some(ino) = references.next() {
            if let Err(error) = self.remember_inode(ino) {
                let mut result = Err(error);
                for remaining in references {
                    result = combine_cleanup(result, self.fs.forget(remaining, 1));
                }
                return result;
            }
        }
        Ok(())
    }

    pub fn call(
        &mut self,
        name: &str,
        args: &[Val],
        memory: &mut [u8],
    ) -> Result<i32, wasmi::Error> {
        self.budget.check_cancelled().map_err(wasmi::Error::new)?;
        match self.syscall(name, args, memory) {
            Ok(()) => Ok(0),
            Err(error) => {
                self.budget.check_cancelled().map_err(wasmi::Error::new)?;
                let code = match error.split(':').next().unwrap_or("") {
                    "EACCES" | "EPERM" => 2,
                    "EBADF" => 8,
                    "EEXIST" => 20,
                    "EFAULT" => 21,
                    "EFBIG" => 22,
                    "EINVAL" => 28,
                    "EIO" => 29,
                    "EISDIR" => 31,
                    "ELOOP" => 32,
                    "EMFILE" => 33,
                    "ENAMETOOLONG" => 37,
                    "ENOENT" => 44,
                    "ENOSYS" => 52,
                    "ENOTDIR" => 54,
                    "ENOTEMPTY" => 55,
                    "ENOTSUP" => 58,
                    "EROFS" => 69,
                    "ESPIPE" => 70,
                    "EXDEV" => 75,
                    "ENOTCAPABLE" => 76,
                    _ => return Err(wasmi::Error::new(error)),
                };
                Ok(code)
            }
        }
    }

    fn syscall(&mut self, name: &str, args: &[Val], memory: &mut [u8]) -> Result<(), String> {
        let a = |index: usize| args[index].i32().unwrap() as u32;
        let wide = |index: usize| args[index].i64().unwrap() as u64;
        let budget = self.budget;
        let check = || budget.check_cancelled();
        let controls = FuseOptions {
            cancel: Some(&budget.cancel_token),
            check: Some(&check),
            ..Default::default()
        };
        if name.starts_with("fd_") {
            self.budget.tick_fs_op()?;
        }
        match name {
            "args_sizes_get" | "environ_sizes_get" => {
                let values = if name == "args_sizes_get" {
                    &self.args
                } else {
                    &self.env
                };
                put(memory, a(0), &(values.len() as u32).to_le_bytes())?;
                put(
                    memory,
                    a(1),
                    &(values.iter().map(|value| value.len() + 1).sum::<usize>() as u32)
                        .to_le_bytes(),
                )?;
            }
            "args_get" | "environ_get" => {
                let values = if name == "args_get" {
                    &self.args
                } else {
                    &self.env
                };
                let mut position = a(1);
                for (index, value) in values.iter().enumerate() {
                    put(memory, a(0) + index as u32 * 4, &position.to_le_bytes())?;
                    put(memory, position, value)?;
                    position += value.len() as u32;
                    put(memory, position, &[0])?;
                    position += 1;
                }
            }
            "proc_exit" => {
                self.exit = Some(a(0) as i32);
                return Err("WASI exited".into());
            }
            "sched_yield" => {
                self.budget.tick_loop()?;
            }
            "random_get" => {
                let range = range(memory, a(0), a(1) as usize)?;
                getrandom::fill(&mut memory[range])
                    .map_err(|error| format!("WASI randomness failed: {error}"))?;
            }
            "clock_res_get" | "clock_time_get" => {
                if name == "clock_res_get" && a(0) == u32::MAX && a(1) == 0 {
                    return Ok(());
                }
                let nanos = if name == "clock_res_get" {
                    1
                } else if a(0) == 0 {
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                        .as_nanos() as u64
                } else if a(0) <= 3 {
                    self.started.elapsed().as_nanos() as u64
                } else {
                    return Err("EINVAL: clock".into());
                };
                put(
                    memory,
                    a(if name == "clock_res_get" { 1 } else { 2 }),
                    &nanos.to_le_bytes(),
                )?;
            }
            "poll_oneoff" => {
                if a(2) != 1 {
                    return Err("ENOTSUP: only clock waits are available".into());
                }
                let subscription = get(memory, a(0), 48)?;
                if subscription[8] != 0 {
                    return Err("ENOTSUP: descriptor polling is unavailable".into());
                }
                let clock = u32::from_le_bytes(subscription[16..20].try_into().unwrap());
                if clock > 1 {
                    return Err("EINVAL: clock".into());
                }
                let timeout = u64::from_le_bytes(subscription[24..32].try_into().unwrap());
                let flags = u16::from_le_bytes(subscription[40..42].try_into().unwrap());
                let elapsed = if clock == 0 {
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap_or_default()
                } else {
                    self.started.elapsed()
                };
                let wait =
                    std::time::Duration::from_nanos(timeout).saturating_sub(if flags & 1 != 0 {
                        elapsed
                    } else {
                        std::time::Duration::ZERO
                    });
                let start = Instant::now();
                while start.elapsed() < wait {
                    self.budget.check_cancelled()?;
                    if self.started.elapsed().as_secs() >= 30 {
                        return Err("WASI execution limit exceeded (30 seconds)".into());
                    }
                    std::thread::sleep(
                        wait.saturating_sub(start.elapsed())
                            .min(std::time::Duration::from_millis(2)),
                    );
                }
                let mut event = [0u8; 32];
                event[..8].copy_from_slice(&subscription[..8]);
                put(memory, a(1), &event)?;
                put(memory, a(3), &1u32.to_le_bytes())?;
            }
            "fd_prestat_get" => {
                if a(0) != 3 {
                    return Err("EBADF: not a preopen".into());
                }
                put(memory, a(1), &[0, 0, 0, 0, 1, 0, 0, 0])?;
            }
            "fd_prestat_dir_name" => {
                if a(0) != 3 {
                    return Err("EBADF: not a preopen".into());
                }
                if a(2) < 1 {
                    return Err("EINVAL: preopen buffer".into());
                }
                put(memory, a(1), b"/")?;
            }
            "fd_fdstat_get" => {
                let kind = match a(0) {
                    0..=2 => 2,
                    fd => match self.descriptors.get(&fd) {
                        Some(Descriptor::Directory { .. }) => 3,
                        Some(Descriptor::File { .. }) => 4,
                        None => return Err("EBADF: descriptor".into()),
                    },
                };
                let mut stat = [0u8; 24];
                stat[0] = kind;
                stat[8..16].copy_from_slice(&0x1fffffffu64.to_le_bytes());
                if kind == 3 {
                    stat[16..24].copy_from_slice(&0x1fffffffu64.to_le_bytes());
                }
                put(memory, a(1), &stat)?;
            }
            "fd_filestat_get" => {
                let (ino, fh) = match self.descriptors.get(&a(0)) {
                    Some(Descriptor::Directory { path, .. }) => (path.entry.ino, None),
                    Some(Descriptor::File { file, .. }) => (file.path.entry.ino, Some(file.fh)),
                    None if a(0) < 3 => {
                        let mut stat = [0u8; 64];
                        stat[16] = 2;
                        put(memory, a(1), &stat)?;
                        return Ok(());
                    }
                    None => return Err("EBADF: descriptor".into()),
                };
                let stat = self.fs.getattr(
                    ino,
                    fh,
                    &FuseGetattrOptions {
                        operation: controls,
                        ..Default::default()
                    },
                )?;
                put(memory, a(1), &filestat(ino, &stat))?;
            }
            "path_filestat_get" => {
                let path = get(memory, a(2), a(3) as usize)?;
                let mut resolved =
                    resolve_fuse_path(self.fs, path, &self.resolution(a(0), path, a(1) & 1 != 0)?)?;
                self.remember_path(&mut resolved)?;
                put(
                    memory,
                    a(4),
                    &filestat(resolved.entry.ino, &resolved.entry.stat),
                )?;
            }
            "fd_filestat_set_times" => {
                let changes = timestamp_attributes(wide(1), wide(2), a(3))?;
                let (ino, fh) = match self.descriptors.get(&a(0)) {
                    Some(Descriptor::Directory { path, .. }) => (path.entry.ino, None),
                    Some(Descriptor::File { file, .. }) => (file.path.entry.ino, Some(file.fh)),
                    None => return Err("EBADF: descriptor".into()),
                };
                run_fuse_future(self.fs.setattr(
                    ino,
                    &changes,
                    fh,
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: controls,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                ))?;
            }
            "path_filestat_set_times" => {
                if a(1) & !1 != 0 {
                    return Err("EINVAL: lookup flags".into());
                }
                let changes = timestamp_attributes(wide(4), wide(5), a(6))?;
                let path = get(memory, a(2), a(3) as usize)?;
                let mut options = self.resolution(a(0), path, a(1) & 1 != 0)?;
                options.operation = controls;
                run_fuse_future(setattr_fuse_path(self.fs, path, &changes, &options))?;
            }
            "path_open" => {
                let slot = (4..256)
                    .find(|fd| !self.descriptors.contains_key(fd))
                    .ok_or("EMFILE: WASI open file limit")?;
                let path = get(memory, a(2), a(3) as usize)?;
                let options = self.resolution(a(0), path, a(1) & 1 != 0)?;
                let oflags = a(4);
                let rights = wide(5);
                let append = a(7) & 1 != 0;
                let directory = oflags & 2 != 0
                    || resolve_fuse_path(self.fs, path, &options).is_ok_and(|entry| {
                        entry.entry.stat.metadata.kind == VfsEntryKind::Directory
                    });
                let descriptor = if directory {
                    if oflags & 9 != 0 {
                        return Err("EISDIR: cannot write directory".into());
                    }
                    let mut path = resolve_fuse_path(self.fs, path, &options)?;
                    self.remember_path(&mut path)?;
                    let handle = self.fs.opendir(path.entry.ino, &controls)?;
                    Descriptor::Directory { path, handle }
                } else {
                    let write = rights & (1 << 6) != 0;
                    let read = rights & (1 << 1) != 0;
                    let access = if write && read {
                        FuseAccess::ReadWrite
                    } else if write {
                        FuseAccess::Write
                    } else {
                        FuseAccess::Read
                    };
                    let write_operation = write.then_some(if append {
                        FuseWriteOperation::Append
                    } else {
                        FuseWriteOperation::Write
                    });
                    let mut file = if oflags & 1 != 0 {
                        run_fuse_future(open_fuse_output(
                            self.fs,
                            path,
                            &OpenFuseOutputOptions {
                                resolution: options,
                                access,
                                write_operation,
                                flag: if oflags & 4 != 0 {
                                    FuseCreateFlag::WriteExclusive
                                } else if oflags & 8 != 0 {
                                    FuseCreateFlag::Write
                                } else {
                                    FuseCreateFlag::Append
                                },
                                ..Default::default()
                            },
                        ))?
                    } else {
                        let file = run_fuse_future(open_fuse_file(
                            self.fs,
                            path,
                            &FuseOpenOptions {
                                access,
                                write_operation,
                                synchronization: None,
                                special: None,
                            },
                            &options,
                        ))?;
                        if oflags & 8 != 0 {
                            run_fuse_future(self.fs.setattr(
                                file.path.entry.ino,
                                &FuseAttributes {
                                    size: Some(0),
                                    ..Default::default()
                                },
                                Some(file.fh),
                                &FuseSetattrOptions {
                                    mutation: FuseMutationOptions {
                                        operation: controls,
                                        ..Default::default()
                                    },
                                    ..Default::default()
                                },
                            ))?;
                        }
                        file
                    };
                    self.remember_path(&mut file.path)?;
                    Descriptor::File {
                        file,
                        position: 0,
                        append,
                    }
                };
                self.descriptors.insert(slot, descriptor);
                put(memory, a(8), &slot.to_le_bytes())?;
            }
            "fd_close" => {
                self.close(a(0))?;
            }
            "fd_read" | "fd_pread" | "fd_write" | "fd_pwrite" => {
                let writing = name.ends_with("write");
                let positioned = name.contains("_p");
                let mut position = if positioned { wide(3) } else { 0 };
                let mut total = 0usize;
                if a(2) > 1024 {
                    return Err("EINVAL: too many iovecs".into());
                }
                'vectors: for index in 0..a(2) {
                    let vector = a(1).checked_add(index * 8).ok_or("EFAULT: iovec")?;
                    let start = u32::from_le_bytes(get(memory, vector, 4)?.try_into().unwrap());
                    let requested =
                        u32::from_le_bytes(get(memory, vector + 4, 4)?.try_into().unwrap())
                            as usize;
                    range(memory, start, requested)?;
                    let mut transferred = 0;
                    while transferred < requested {
                        self.budget.check_cancelled()?;
                        let pointer = start
                            .checked_add(transferred as u32)
                            .ok_or("EFAULT: iovec")?;
                        let length = (requested - transferred).min(TRANSFER);
                        let n = if writing {
                            let bytes = get(memory, pointer, length)?;
                            if a(0) == 1 || a(0) == 2 {
                                self.output = self
                                    .output
                                    .checked_add(bytes.len())
                                    .ok_or("WASI output byte limit exceeded")?;
                                if self.output
                                    > self.budget.remaining_output_bytes().min(1024 * 1024)
                                {
                                    return Err("WASI output byte limit exceeded".into());
                                }
                                self.allocations.reserve(bytes.len())?;
                                if a(0) == 1 {
                                    self.stdout.extend_from_slice(bytes);
                                } else {
                                    self.stderr.extend_from_slice(bytes);
                                }
                                length
                            } else {
                                self.written += length as u64;
                                if self.written > FILE_BYTES {
                                    return Err("WASI file byte limit exceeded".into());
                                }
                                self.budget.add_output_bytes(length)?;
                                let Some(Descriptor::File {
                                    file,
                                    position: offset,
                                    append,
                                }) = self.descriptors.get_mut(&a(0))
                                else {
                                    return Err("EBADF: output descriptor".into());
                                };
                                let at = if *append && !positioned {
                                    self.fs
                                        .getattr(
                                            file.path.entry.ino,
                                            Some(file.fh),
                                            &Default::default(),
                                        )?
                                        .metadata
                                        .size
                                } else if positioned {
                                    position
                                } else {
                                    *offset
                                };
                                if at
                                    .checked_add(length as u64)
                                    .is_none_or(|end| end > FILE_BYTES)
                                {
                                    return Err("WASI file byte limit exceeded".into());
                                }
                                let options = FuseMutationOptions {
                                    operation: controls.clone(),
                                    ..Default::default()
                                };
                                let n = if *append && !positioned {
                                    let result = self.fs.append(
                                        file.path.entry.ino,
                                        file.fh,
                                        bytes,
                                        &options,
                                    )?;
                                    *offset = result.position.unwrap_or(at + result.count as u64);
                                    result.count
                                } else {
                                    self.fs.write(
                                        file.path.entry.ino,
                                        file.fh,
                                        at,
                                        bytes,
                                        &options,
                                    )?
                                };
                                if !positioned && !*append {
                                    *offset = at + n as u64;
                                }
                                n
                            }
                        } else {
                            let bytes = if a(0) == 0 {
                                let end = self
                                    .input_position
                                    .saturating_add(length)
                                    .min(self.input.len());
                                let bytes = self.input[self.input_position..end].to_vec();
                                self.input_position = end;
                                bytes
                            } else {
                                let Some(Descriptor::File {
                                    file,
                                    position: offset,
                                    ..
                                }) = self.descriptors.get_mut(&a(0))
                                else {
                                    return Err("EBADF: input descriptor".into());
                                };
                                let bytes = self.fs.read(
                                    file.path.entry.ino,
                                    file.fh,
                                    if positioned { position } else { *offset },
                                    length,
                                    &controls,
                                )?;
                                if !positioned {
                                    *offset += bytes.len() as u64;
                                }
                                bytes
                            };
                            self.read_bytes += bytes.len();
                            if self.read_bytes
                                > self.budget.limits.max_input_bytes.min(FILE_BYTES as usize)
                            {
                                return Err("WASI input byte limit exceeded".into());
                            }
                            put(memory, pointer, &bytes)?;
                            bytes.len()
                        };
                        total += n;
                        transferred += n;
                        position += n as u64;
                        if n < length {
                            break 'vectors;
                        }
                    }
                }
                put(
                    memory,
                    a(if positioned { 4 } else { 3 }),
                    &(total as u32).to_le_bytes(),
                )?;
            }
            "fd_seek" | "fd_tell" => {
                let Some(Descriptor::File { file, position, .. }) = self.descriptors.get_mut(&a(0))
                else {
                    return Err("ESPIPE: not seekable".into());
                };
                if name == "fd_seek" {
                    let base = match a(2) {
                        0 => 0,
                        1 => *position,
                        2 => {
                            self.fs
                                .getattr(file.path.entry.ino, Some(file.fh), &Default::default())?
                                .metadata
                                .size
                        }
                        _ => return Err("EINVAL: seek whence".into()),
                    };
                    *position = base
                        .checked_add_signed(wide(1) as i64)
                        .ok_or("EINVAL: seek offset")?;
                }
                put(
                    memory,
                    a(if name == "fd_seek" { 3 } else { 1 }),
                    &position.to_le_bytes(),
                )?;
            }
            "fd_filestat_set_size" | "fd_allocate" => {
                let size = if name == "fd_allocate" {
                    wide(1)
                        .checked_add(wide(2))
                        .ok_or("WASI file byte limit exceeded")?
                } else {
                    wide(1)
                };
                if size > FILE_BYTES {
                    return Err("WASI file byte limit exceeded".into());
                }
                self.budget.tick_fs_op()?;
                let Some(Descriptor::File { file, .. }) = self.descriptors.get(&a(0)) else {
                    return Err("EBADF: file descriptor".into());
                };
                let old = self
                    .fs
                    .getattr(file.path.entry.ino, Some(file.fh), &Default::default())?
                    .metadata
                    .size;
                if name == "fd_allocate" && size <= old {
                    return Ok(());
                }
                let growth = size.saturating_sub(old);
                self.written += growth;
                if self.written > FILE_BYTES {
                    return Err("WASI file byte limit exceeded".into());
                }
                self.budget.add_output_bytes(growth as usize)?;
                run_fuse_future(self.fs.setattr(
                    file.path.entry.ino,
                    &FuseAttributes {
                        size: Some(size),
                        ..Default::default()
                    },
                    Some(file.fh),
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: controls,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                ))?;
            }
            "fd_readdir" => {
                let Some(Descriptor::Directory { path, handle }) = self.descriptors.get(&a(0))
                else {
                    return Err("EBADF: directory descriptor".into());
                };
                let parent = path.entry.ino;
                let handle = *handle;
                let mut cookie = wide(3);
                let buffer_range = range(memory, a(1), a(2) as usize)?;
                let buffer = &mut memory[buffer_range];
                let mut used = 0;
                while used < buffer.len() {
                    self.budget.check_cancelled()?;
                    let page = self.fs.readdir(parent, handle, cookie, 128, &controls)?;
                    if page.entries.is_empty() && !page.eof {
                        return Err("EIO: directory page made no progress".into());
                    }
                    for entry in page.entries {
                        if used == buffer.len() {
                            break;
                        }
                        self.budget.tick_fs_op()?;
                        let observed = self.fs.lookup(parent, &entry.name, &controls)?;
                        self.remember_inode(observed.ino)?;
                        let mut header = [0u8; 24];
                        header[0..8].copy_from_slice(&entry.cookie.to_le_bytes());
                        header[8..16].copy_from_slice(&observed.ino.id.to_le_bytes());
                        header[16..20].copy_from_slice(&(entry.name.len() as u32).to_le_bytes());
                        header[20] = filetype(observed.stat.metadata.kind);
                        // A partial dirent fills the buffer; the guest retries it
                        // using the cookie of the last complete entry it consumed.
                        for bytes in [header.as_slice(), entry.name.as_slice()] {
                            let count = bytes.len().min(buffer.len() - used);
                            buffer[used..used + count].copy_from_slice(&bytes[..count]);
                            used += count;
                        }
                        cookie = entry.cookie;
                    }
                    if page.eof || used == buffer.len() {
                        break;
                    }
                    // A short provider page is not guest EOF. The first page is
                    // charged with the syscall; charge each additional page too.
                    self.budget.tick_fs_op()?;
                }
                put(memory, a(4), &(used as u32).to_le_bytes())?;
            }
            "fd_sync" | "fd_datasync" => {
                let Some(Descriptor::File { file, .. }) = self.descriptors.get(&a(0)) else {
                    return Err("EBADF: file descriptor".into());
                };
                self.fs.fsync(
                    file.path.entry.ino,
                    file.fh,
                    name == "fd_datasync",
                    &controls,
                )?;
            }
            "fd_fdstat_set_flags" => {
                let Some(Descriptor::File { append, .. }) = self.descriptors.get_mut(&a(0)) else {
                    return Err("EBADF: file descriptor".into());
                };
                if a(1) & !1 != 0 {
                    return Err("ENOTSUP: descriptor flags".into());
                }
                *append = a(1) & 1 != 0;
            }
            "path_create_directory" | "path_remove_directory" | "path_unlink_file" => {
                let path = get(memory, a(1), a(2) as usize)?;
                let options = self.resolution(a(0), path, false)?;
                match name {
                    "path_create_directory" => {
                        run_fuse_future(mkdir_fuse_path(
                            self.fs,
                            path,
                            &FuseMkdirPathOptions {
                                resolution: options,
                                ..Default::default()
                            },
                        ))?;
                    }
                    "path_remove_directory" => {
                        run_fuse_future(rmdir_fuse_path(self.fs, path, None, &options))?;
                    }
                    _ => {
                        if resolve_fuse_path(self.fs, path, &options)?
                            .entry
                            .stat
                            .metadata
                            .kind
                            == VfsEntryKind::Directory
                        {
                            return Err("EISDIR: cannot unlink directory".into());
                        }
                        run_fuse_future(remove_fuse_path(
                            self.fs,
                            path,
                            &FuseRemovePathOptions {
                                resolution: options,
                                ..Default::default()
                            },
                        ))?;
                    }
                }
            }
            "path_readlink" => {
                let path = get(memory, a(1), a(2) as usize)?;
                let resolved =
                    resolve_fuse_path(self.fs, path, &self.resolution(a(0), path, false)?)?;
                let target = self.fs.readlink(resolved.entry.ino, &controls)?;
                let bytes = &target[..target.len().min(a(4) as usize)];
                put(memory, a(3), bytes)?;
                put(memory, a(5), &(bytes.len() as u32).to_le_bytes())?;
            }
            "path_symlink" => {
                let target = get(memory, a(0), a(1) as usize)?;
                let path = get(memory, a(3), a(4) as usize)?;
                run_fuse_future(symlink_fuse_path(
                    self.fs,
                    target,
                    path,
                    &self.resolution(a(2), path, false)?,
                ))?;
            }
            "path_rename" | "path_link" => {
                let link = name == "path_link";
                let shift = usize::from(link);
                let source = get(memory, a(1 + shift), a(2 + shift) as usize)?;
                let dest = get(memory, a(4 + shift), a(5 + shift) as usize)?;
                let source_options = self.resolution(a(0), source, false)?;
                let dest_options = self.resolution(a(3 + shift), dest, false)?;
                if link {
                    run_fuse_future(link_fuse_path_between(
                        self.fs,
                        source,
                        dest,
                        a(1) & 1 != 0,
                        &source_options,
                        &dest_options,
                    ))?;
                } else {
                    run_fuse_future(rename_fuse_path_between(
                        self.fs,
                        source,
                        dest,
                        false,
                        &source_options,
                        &dest_options,
                    ))?;
                }
            }
            // No sockets, process spawning, inherited host handles, or ambient filesystem.
            _ => return Err("ENOSYS: unsupported WASI operation".into()),
        }
        Ok(())
    }

    fn close(&mut self, fd: u32) -> Result<(), String> {
        match self.descriptors.remove(&fd) {
            Some(Descriptor::File { mut file, .. }) => {
                let flush = self
                    .fs
                    .flush(file.path.entry.ino, file.fh, &Default::default());
                let release = file.release(&FuseReleaseOptions {
                    discard: flush.is_err(),
                });
                flush.and(release)
            }
            Some(Descriptor::Directory { mut path, handle }) => {
                let close = self.fs.releasedir(path.entry.ino, handle);
                let forget = path.forget();
                close.and(forget)
            }
            None if fd < 3 => Ok(()),
            None => Err("EBADF: descriptor".into()),
        }
    }
}
impl Drop for Host<'_> {
    fn drop(&mut self) {
        while let Some(fd) = self.descriptors.keys().next().copied() {
            let _ = self.close(fd);
        }
        for ino in self.inodes.drain() {
            let _ = self.fs.forget(ino, 1);
        }
    }
}

fn range(memory: &[u8], pointer: u32, size: usize) -> Result<std::ops::Range<usize>, String> {
    let start = pointer as usize;
    let end = start
        .checked_add(size)
        .filter(|end| *end <= memory.len())
        .ok_or("EFAULT: guest memory")?;
    Ok(start..end)
}
fn get(memory: &[u8], pointer: u32, size: usize) -> Result<&[u8], String> {
    Ok(&memory[range(memory, pointer, size)?])
}
fn put(memory: &mut [u8], pointer: u32, bytes: &[u8]) -> Result<(), String> {
    let range = range(memory, pointer, bytes.len())?;
    memory[range].copy_from_slice(bytes);
    Ok(())
}
fn filetype(kind: VfsEntryKind) -> u8 {
    match kind {
        VfsEntryKind::Directory => 3,
        VfsEntryKind::File => 4,
        VfsEntryKind::Symlink => 7,
        VfsEntryKind::Character => 2,
        _ => 0,
    }
}
fn timestamp_attributes(atime: u64, mtime: u64, flags: u32) -> Result<FuseAttributes, String> {
    // WASI fstflags: ATIM=1, ATIM_NOW=2, MTIM=4, MTIM_NOW=8.
    if flags & !15 != 0 || flags & 3 == 3 || flags & 12 == 12 {
        return Err("EINVAL: timestamp flags".into());
    }
    let now = if flags & 10 != 0 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as i128
    } else {
        0
    };
    Ok(FuseAttributes {
        atime_ns: if flags & 1 != 0 {
            Some(atime as i128)
        } else if flags & 2 != 0 {
            Some(now)
        } else {
            None
        },
        mtime_ns: if flags & 4 != 0 {
            Some(mtime as i128)
        } else if flags & 8 != 0 {
            Some(now)
        } else {
            None
        },
        ..Default::default()
    })
}
fn filestat(ino: FuseInode, stat: &FuseStat) -> [u8; 64] {
    let mut bytes = [0u8; 64];
    bytes[0..8].copy_from_slice(&ino.scope.to_le_bytes());
    bytes[8..16].copy_from_slice(&ino.id.to_le_bytes());
    bytes[16] = filetype(stat.metadata.kind);
    bytes[24..32].copy_from_slice(&(stat.metadata.nlink.unwrap_or(1) as u64).to_le_bytes());
    bytes[32..40].copy_from_slice(&stat.metadata.size.to_le_bytes());
    for (offset, time) in [
        (40, stat.atime_ns),
        (48, stat.mtime_ns),
        (56, stat.ctime_ns),
    ] {
        bytes[offset..offset + 8].copy_from_slice(&(time.unwrap_or(0).max(0) as u64).to_le_bytes());
    }
    bytes
}
