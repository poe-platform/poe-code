use super::*;

fn directory(count: usize, width: usize) -> MemoryVfs {
    let storage = MemoryVfs::new();
    storage.set_devices(crate::vfs::memory::Devices::None);
    let fs = storage.fuse();
    for index in 0..count {
        run_fuse_future(write_fuse_file(
            &fs,
            format!("/f{index:0digits$}", digits = width - 1).as_bytes(),
            b"",
            &Default::default(),
        ))
        .unwrap();
    }
    storage
}

fn read(host: &mut Host<'_>, cookie: u64, capacity: usize) -> Result<Vec<u8>, String> {
    let mut memory = vec![0xa5; capacity + 4];
    host.syscall(
        "fd_readdir",
        &[
            Val::I32(3),
            Val::I32(4),
            Val::I32(capacity as i32),
            Val::I64(cookie as i64),
            Val::I32(0),
        ],
        &mut memory,
    )?;
    let used = u32::from_le_bytes(memory[..4].try_into().unwrap()) as usize;
    assert!(used <= capacity);
    assert!(memory[4 + used..].iter().all(|byte| *byte == 0xa5));
    Ok(memory[4..4 + used].to_vec())
}

#[test]
fn fills_guest_buffers_until_actual_eof_across_provider_pages() {
    for count in [0, 1, 127, 128, 129, 1000, 3000] {
        for width in [5, 80] {
            let storage = directory(count, width);
            let fs = storage.fuse();
            for capacity in [4096, TRANSFER + 4096] {
                let budget = ExecutionBudget::new(ShellLimits::default(), None);
                let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
                let mut cookie = 0;
                let mut names = Vec::new();
                loop {
                    let bytes = read(&mut host, cookie, capacity).unwrap();
                    for entry in bytes.chunks_exact(24 + width) {
                        cookie = u64::from_le_bytes(entry[..8].try_into().unwrap());
                        assert_ne!(u64::from_le_bytes(entry[8..16].try_into().unwrap()), 0);
                        assert_eq!(
                            u32::from_le_bytes(entry[16..20].try_into().unwrap()) as usize,
                            width
                        );
                        assert_eq!(entry[20], 4);
                        names.push(String::from_utf8(entry[24..].to_vec()).unwrap());
                    }
                    assert!(names.len() <= count, "duplicated entries");
                    if bytes.len() < capacity {
                        break;
                    }
                }
                let expected: Vec<_> = (0..count)
                    .map(|index| format!("f{index:0digits$}", digits = width - 1))
                    .collect();
                assert_eq!(
                    names, expected,
                    "count={count}, width={width}, capacity={capacity}"
                );
                assert!(read(&mut host, cookie, capacity).unwrap().is_empty());
                drop(host);
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
        }
    }
}

#[test]
fn partial_headers_and_names_resume_from_the_last_complete_entry() {
    let storage = directory(129, 5);
    let fs = storage.fuse();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let full = read(&mut host, 0, 8192).unwrap();
    assert_eq!(full.len(), 129 * 29);
    for capacity in [
        0, 1, 8, 23, 24, 26, 28, 29, 30, 3711, 3712, 3713, 3736, 3740, 3741,
    ] {
        let bytes = read(&mut host, 0, capacity).unwrap();
        assert_eq!(bytes, full[..capacity], "capacity={capacity}");
        let completed = capacity / 29 * 29;
        let cookie = if completed == 0 {
            0
        } else {
            u64::from_le_bytes(bytes[completed - 29..completed - 21].try_into().unwrap())
        };
        assert_eq!(read(&mut host, cookie, 8192).unwrap(), full[completed..]);
    }
}

#[test]
fn additional_provider_pages_charge_the_operation_budget() {
    let storage = directory(129, 5);
    let fs = storage.fuse();
    let budget = ExecutionBudget::new(
        ShellLimits {
            // Root resolution and 129 lookups leave room for only one page.
            max_filesystem_operations: 131,
            ..Default::default()
        },
        None,
    );
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let error = read(&mut host, 0, 8192).unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}

#[test]
fn resumed_directory_reads_obey_cancellation() {
    let storage = directory(129, 5);
    let fs = storage.fuse();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let bytes = read(&mut host, 0, 128 * 29).unwrap();
    let cookie = u64::from_le_bytes(bytes[127 * 29..127 * 29 + 8].try_into().unwrap());
    budget.cancel_token.cancel();
    let error = read(&mut host, cookie, 8192).unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
