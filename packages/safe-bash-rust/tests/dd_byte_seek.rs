use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::{
    open_fuse_file, read_fuse_file, run_fuse_future, stat_fuse_path,
};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dd_named_byte_seek_matches_recorded_bytes_and_preserves_identity() {
    // Recorded GNU dd 9.7/9.10 results: a sub-block byte seek truncates first;
    // a seek containing a complete output block preserves the existing prefix.
    let cases: &[(&str, &[u8])] = &[
        ("bs=3 seek=1B", b"\0XY"),
        ("bs=3 seek=2B", b"\0\0XY"),
        ("bs=3 seek=1B count=0", b""),
        ("bs=3 seek=2B count=0", b""),
        ("bs=3 seek=1 oflag=seek_bytes", b"\0XY"),
        ("bs=3 seek=2 oflag=seek_bytes", b"\0\0XY"),
        ("ibs=1 obs=3 seek=2B", b"\0\0XY"),
        ("bs=3 seek=0B", b"XY"),
        ("bs=3 seek=3B", b"ABCXY"),
        ("bs=3 seek=4B", b"ABCDXY"),
        ("bs=3 seek=5B", b"ABCDEXY"),
        ("bs=3 seek=1", b"ABCXY"),
        ("bs=3 seek=4B count=0", b"ABCD"),
        ("bs=3 seek=1B conv=notrunc", b"AXYDEFGH"),
        ("bs=3 seek=2B conv=notrunc", b"ABXYEFGH"),
        ("bs=3 seek=2B count=0 conv=notrunc", b"ABCDEFGH"),
    ];
    for &(operands, expected) in cases {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("printf XY >a; printf ABCDEFGH >out; chmod 640 out; ln out alias")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = stat_fuse_path(fs.as_ref(), b"/out", &Default::default()).unwrap();
        let reader = run_fuse_future(open_fuse_file(
            fs.as_ref(),
            b"/out",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                special: None,
                write_operation: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("dd if=a of=out {operands} status=none"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{operands}",
        );
        assert!(!result.used_typescript_bridge, "{operands}");
        assert_eq!(
            fs.read(reader.path.entry.ino, reader.fh, 0, 8, &Default::default())
                .unwrap(),
            expected,
            "{operands}",
        );
        for path in [b"/out".as_slice(), b"/alias"] {
            let bytes =
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap();
            assert_eq!(bytes, expected, "{operands}: {path:?}");
        }
        let after = stat_fuse_path(fs.as_ref(), b"/out", &Default::default()).unwrap();
        assert!(before.metadata.identity.is_some());
        assert_eq!(
            before.metadata.identity, after.metadata.identity,
            "{operands}"
        );
        assert_eq!(after.metadata.mode & 0o7777, 0o640, "{operands}");
        assert_eq!(after.metadata.nlink, Some(2), "{operands}");
    }
}
