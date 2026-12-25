use safe_bash_rust::vfs::fuse::{FuseAccess, FuseFileSystem, FuseOpenOptions};
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

// Native sed deliberately snapshots backups; the TypeScript plugin retains the
// original inode instead. See safe-bash/src/contracts/filesystem-output.md.
#[test]
fn native_backup_snapshot_is_independent_of_original_inode_and_retained_handles() {
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "memory" => memory,
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory,
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
            _ => unreachable!(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("printf 'old\n' >a; ln a alias; printf 'previous\n' >a.bak")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{profile}: {setup:?}");
        let original = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
        let previous = fs.lookup(fs.root(), b"a.bak", &Default::default()).unwrap();
        let open = FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            write_operation: None,
            special: None,
        };
        let input_handle =
            run_fuse_future(fs.open(original.ino, &open, &Default::default())).unwrap();
        let backup_handle =
            run_fuse_future(fs.open(previous.ino, &open, &Default::default())).unwrap();

        let result = shell.exec("sed -i.bak 's/old/new/' a").unwrap();
        assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
        assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
        assert!(!result.used_typescript_bridge);
        let backup = fs.lookup(fs.root(), b"a.bak", &Default::default()).unwrap();
        let edited = fs.lookup(fs.root(), b"a", &Default::default()).unwrap();
        let alias = fs.lookup(fs.root(), b"alias", &Default::default()).unwrap();
        assert_eq!(
            fs.same_inode(alias.ino, original.ino, &Default::default())
                .unwrap(),
            Some(true),
            "{profile}"
        );
        assert_eq!(
            fs.same_inode(backup.ino, original.ino, &Default::default())
                .unwrap(),
            Some(false),
            "{profile}"
        );
        assert_eq!(
            fs.same_inode(backup.ino, previous.ino, &Default::default())
                .unwrap(),
            Some(false),
            "{profile}"
        );
        assert_eq!(
            fs.same_inode(edited.ino, original.ino, &Default::default())
                .unwrap(),
            Some(false),
            "{profile}"
        );
        assert_eq!(
            fs.same_inode(edited.ino, backup.ino, &Default::default())
                .unwrap(),
            Some(false),
            "{profile}"
        );
        assert_eq!(
            fs.read(original.ino, input_handle, 0, 64, &Default::default())
                .unwrap(),
            b"old\n"
        );
        assert_eq!(
            fs.read(previous.ino, backup_handle, 0, 64, &Default::default())
                .unwrap(),
            b"previous\n"
        );
        assert_eq!(
            fs.write(original.ino, input_handle, 0, b"x", &Default::default())
                .unwrap(),
            1
        );
        assert_eq!(
            fs.write(previous.ino, backup_handle, 0, b"z", &Default::default())
                .unwrap(),
            1
        );
        let files = shell.exec("cat a a.bak alias").unwrap();
        assert_eq!(files.exit_code, 0, "{profile}: {files:?}");
        assert_eq!(files.stderr, "");
        assert_eq!(files.stdout, "new\nold\nxld\n", "{profile}");
        fs.release(original.ino, input_handle, &Default::default())
            .unwrap();
        fs.release(previous.ino, backup_handle, &Default::default())
            .unwrap();
    }
}
