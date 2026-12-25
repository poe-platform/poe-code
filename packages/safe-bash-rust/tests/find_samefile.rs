use safe_bash_rust::vfs::EntryIdentity;
use safe_bash_rust::vfs::fuse_runtime::resolve_fuse_path;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn samefile_selects_hard_links_by_identity() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf same >tree/a.txt; ln tree/a.txt tree/hard; printf same >tree/copy",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Recorded GNU findutils 4.9.0 output from the hard-link audit fixture.
    let result = shell.exec("find tree -samefile tree/a.txt").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "tree/a.txt\ntree/hard\n");
    assert!(!result.used_typescript_bridge);

    for (expression, expected) in [
        (
            "-samefile tree/hard -links 2 -type f -size 4c -print0",
            "tree/a.txt\0tree/hard\0",
        ),
        ("-type f ! -samefile tree/a.txt", "tree/copy\n"),
        ("-true -o \\( -samefile tree/a.txt -delete \\)", ""),
        ("-false -a -samefile tree/a.txt -print", ""),
        ("-samefile tree/a.txt -print -quit", "tree/a.txt\n"),
        (
            "-samefile tree/a.txt -delete -print",
            "tree/a.txt\ntree/hard\n",
        ),
        ("-type f -print", "tree/copy\n"),
    ] {
        let result = shell.exec(&format!("find tree {expression}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{expression}"
        );
        assert_eq!(result.stdout, expected, "{expression}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn samefile_observes_reference_and_candidate_symlink_modes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; touch tree/a; ln tree/a tree/hard; ln -s a tree/link; \
         ln -s missing tree/broken; ln -s loop loop",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (arguments, expected) in [
        ("-P tree -samefile tree/link", "tree/link\n"),
        ("-H tree -samefile tree/link", "tree/a\ntree/hard\n"),
        (
            "-L tree -samefile tree/link",
            "tree/a\ntree/hard\ntree/link\n",
        ),
        ("-H tree/link -samefile tree/a", "tree/link\n"),
        ("-P tree/link -samefile tree/a", ""),
        ("-P tree -samefile tree/broken", "tree/broken\n"),
        ("-L tree -samefile tree/broken", "tree/broken\n"),
        ("-P loop -samefile loop", "loop\n"),
    ] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{arguments}"
        );
        assert_eq!(result.stdout, expected, "{arguments}");
        assert!(!result.used_typescript_bridge);
    }
    for (arguments, code, error) in [
        ("tree -samefile", 2, "requires an argument"),
        ("tree -false -a -samefile missing", 1, "ENOENT"),
        ("-L tree -samefile loop", 1, "ELOOP"),
        ("tree -samefile /etc/passwd", 1, "ENOENT"),
    ] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(result.exit_code, code, "{arguments}: {result:?}");
        assert!(result.stderr.contains(error), "{arguments}: {result:?}");
        assert!(result.stdout.is_empty());
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find tree -samefile tree/a")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    let error = shell.exec("find tree -samefile tree/a").unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}

#[test]
fn samefile_distinguishes_storage_with_colliding_inode_numbers() {
    let storage = MemoryVfs::new();
    let first = Arc::new(storage.fuse());
    let separate = Arc::new(MemoryVfs::new().fuse());
    let fs = Arc::new(
        MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/first".into(),
                core: first,
                read_only: false,
            },
            FuseMount {
                path: "/alias".into(),
                core: Arc::new(storage.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/separate".into(),
                core: separate,
                read_only: false,
            },
        ])
        .unwrap(),
    );
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("touch /first/file /separate/file")
            .unwrap()
            .exit_code,
        0
    );
    let mut identities = Vec::new();
    for path in [b"/first/file".as_slice(), b"/separate/file".as_slice()] {
        let mut entry = resolve_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
        identities.push(entry.entry.stat.metadata.identity.clone().unwrap());
        entry.forget().unwrap();
    }
    let [
        EntryIdentity::Memory(first_device, first_inode),
        EntryIdentity::Memory(other_device, other_inode),
    ] = identities.as_slice()
    else {
        panic!("expected memory identities: {identities:?}");
    };
    assert_eq!(first_inode, other_inode);
    assert_ne!(first_device, other_device);
    let result = shell
        .exec("find /first /alias /separate -samefile /first/file")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "/first/file\n/alias/file\n");
    assert!(!result.used_typescript_bridge);
}
