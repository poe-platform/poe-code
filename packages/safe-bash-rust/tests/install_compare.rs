use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn install_compare_without_caller_identity_copies_instead_of_skipping() {
    for destination in ["equal", "different", "hardlink"] {
        let memory = MemoryVfs::new();
        let fs = Arc::new(memory.fuse());
        let bytes = b"NEW\0\xff\n";
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/source",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        if destination == "hardlink" {
            run_fuse_future(link_fuse_path(
                fs.as_ref(),
                b"/source",
                b"/out",
                false,
                &Default::default(),
            ))
            .unwrap();
        } else {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/out",
                if destination == "equal" {
                    bytes
                } else {
                    b"OLD\0\xfe\n"
                },
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.use_provided_devices();
        assert_eq!(shell.exec("chmod 644 source out").unwrap().exit_code, 0);
        let before = fs.lookup(fs.root(), b"out", &Default::default()).unwrap();
        let source = fs
            .lookup(fs.root(), b"source", &Default::default())
            .unwrap();
        let result = shell.exec("install -C -m644 source out").unwrap();
        assert_eq!(result.exit_code, 0, "{destination}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        let after = fs.lookup(fs.root(), b"out", &Default::default()).unwrap();
        assert_eq!(after.stat.metadata.mode & 0o7777, 0o644);
        assert_eq!(
            fs.same_inode(before.ino, after.ino, &Default::default())
                .unwrap(),
            Some(false)
        );
        assert_eq!(
            fs.same_inode(source.ino, after.ino, &Default::default())
                .unwrap(),
            Some(false)
        );
        for path in [b"/source".as_slice(), b"/out"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
                bytes
            );
        }
        let unchanged_source = fs
            .lookup(fs.root(), b"source", &Default::default())
            .unwrap();
        assert_eq!(unchanged_source.stat.metadata.mode & 0o7777, 0o644);
        assert_eq!(
            fs.same_inode(source.ino, unchanged_source.ino, &Default::default())
                .unwrap(),
            Some(true)
        );
        for entry in [before, source, after, unchanged_source] {
            fs.forget(entry.ino, 1).unwrap();
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn install_compare_without_caller_identity_refuses_the_same_path() {
    let memory = MemoryVfs::new();
    let fs = Arc::new(memory.fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/source",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.use_provided_devices();
    assert_eq!(shell.exec("chmod 644 source").unwrap().exit_code, 0);
    let before = memory.export_entries().unwrap();
    for destination in ["source", "./source"] {
        let result = shell
            .exec(&format!("install -C -m644 source {destination}"))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(memory.export_entries().unwrap(), before);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
