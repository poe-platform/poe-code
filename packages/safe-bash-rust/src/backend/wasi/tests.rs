use super::*;
use crate::{MemoryVfs, ShellLimits};

mod readdir;
mod rename_link;
mod times;

fn stat(host: &mut Host<'_>, path: &[u8]) -> (u64, u64) {
    let mut memory = [0; 1024];
    memory[..path.len()].copy_from_slice(path);
    host.syscall(
        "path_filestat_get",
        &[
            Val::I32(3),
            Val::I32(1),
            Val::I32(0),
            Val::I32(path.len() as i32),
            Val::I32(256),
        ],
        &mut memory,
    )
    .unwrap();
    (
        u64::from_le_bytes(memory[256..264].try_into().unwrap()),
        u64::from_le_bytes(memory[264..272].try_into().unwrap()),
    )
}

#[test]
fn metadata_qualifies_provider_scopes_and_retains_identity_until_host_drop() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    let other = storage.fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"A", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(&fs, b"/b", b"B", &Default::default())).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let original = stat(&mut host, b"a");
    let allocated = budget.alloc_guard.current_bytes();
    assert_eq!(stat(&mut host, b"a"), original);
    assert_eq!(budget.alloc_guard.current_bytes(), allocated);
    assert_ne!(stat(&mut host, b"b"), original);
    assert_eq!(original.0, fs.root().scope);

    let mut memory = [0; 1024];
    memory[0] = b'a';
    host.syscall(
        "path_open",
        &[
            Val::I32(3),
            Val::I32(1),
            Val::I32(0),
            Val::I32(1),
            Val::I32(0),
            Val::I64(2),
            Val::I64(0),
            Val::I32(0),
            Val::I32(128),
        ],
        &mut memory,
    )
    .unwrap();
    let fd = i32::from_le_bytes(memory[128..132].try_into().unwrap());
    host.syscall(
        "fd_filestat_get",
        &[Val::I32(fd), Val::I32(256)],
        &mut memory,
    )
    .unwrap();
    assert_eq!(
        u64::from_le_bytes(memory[256..264].try_into().unwrap()),
        original.0
    );
    assert_eq!(
        u64::from_le_bytes(memory[264..272].try_into().unwrap()),
        original.1
    );
    host.close(fd as u32).unwrap();
    assert_eq!(stat(&mut host, b"a"), original);

    let mut other_host = Host::new(&other, &budget, "", vec![]).unwrap();
    let local_root = stat(&mut host, b".");
    let foreign_root = stat(&mut other_host, b".");
    assert_eq!(foreign_root.1, local_root.1);
    assert_ne!(foreign_root.0, local_root.0);

    let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    assert_eq!(original, (entry.ino.scope, entry.ino.id));
    fs.forget(entry.ino, 1).unwrap();
    assert!(fs.getattr(entry.ino, None, &Default::default()).is_ok());
    drop(host);
    assert!(
        fs.getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(other_host);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}

#[test]
fn readdir_captures_inode_before_replacement_and_matches_stat() {
    let storage = MemoryVfs::new();
    let fs = storage.fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"A", &Default::default())).unwrap();
    let budget = ExecutionBudget::new(ShellLimits::default(), None);
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let mut memory = [0; 1024];
    host.syscall(
        "fd_readdir",
        &[
            Val::I32(3),
            Val::I32(0),
            Val::I32(512),
            Val::I64(0),
            Val::I32(512),
        ],
        &mut memory,
    )
    .unwrap();
    let inode = u64::from_le_bytes(memory[8..16].try_into().unwrap());
    assert_ne!(inode, 0);
    assert_eq!(&memory[24..25], b"a");
    assert_eq!(inode, stat(&mut host, b"a").1);
    run_fuse_future(remove_fuse_path(&fs, b"/a", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/a",
        b"replacement",
        &Default::default(),
    ))
    .unwrap();
    assert_ne!(inode, stat(&mut host, b"a").1);
    assert_eq!(u64::from_le_bytes(memory[8..16].try_into().unwrap()), inode);
}

#[test]
fn readdir_identity_lookups_obey_operation_budget() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"A", &Default::default())).unwrap();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_filesystem_operations: 2, // Root resolution and readdir leave no lookup allowance.
            ..Default::default()
        },
        None,
    );
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let error = host
        .syscall(
            "fd_readdir",
            &[
                Val::I32(3),
                Val::I32(0),
                Val::I32(512),
                Val::I64(0),
                Val::I32(512),
            ],
            &mut [0; 1024],
        )
        .unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}

#[test]
fn identity_memory_limit_releases_rejected_lookup() {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/a", b"A", &Default::default())).unwrap();
    let entry = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: TRANSFER,
            ..Default::default()
        },
        None,
    );
    let mut host = Host::new(&fs, &budget, "", vec![]).unwrap();
    let mut memory = [0; 1024];
    memory[0] = b'a';
    let error = host
        .syscall(
            "path_filestat_get",
            &[
                Val::I32(3),
                Val::I32(1),
                Val::I32(0),
                Val::I32(1),
                Val::I32(256),
            ],
            &mut memory,
        )
        .unwrap_err();
    assert!(error.contains("Memory budget exceeded"), "{error}");
    fs.forget(entry.ino, 1).unwrap();
    assert!(
        fs.getattr(entry.ino, None, &Default::default())
            .unwrap_err()
            .starts_with("EBADF:")
    );
    drop(host);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
}
