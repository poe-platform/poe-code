use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(setup: &str) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(setup).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn parents_copies_nested_relative_files_into_new_and_existing_ancestors() {
    for existing in [false, true] {
        for command in ["cp --parents src/a dest", "cp --parents -t dest src/a"] {
            let (mut shell, fs) = fixture("mkdir src dest; printf 'x\\000y' >src/a");
            if existing {
                assert_eq!(
                    shell
                        .exec("mkdir dest/src; printf keep >dest/src/keep")
                        .unwrap()
                        .exit_code,
                    0
                );
            }
            let result = shell.exec(command).unwrap();
            // Recorded GNU coreutils 9.7 layout; no host reference command.
            assert_eq!(
                result.exit_code, 0,
                "{command}, existing={existing}: {result:?}"
            );
            assert!(!result.used_typescript_bridge);
            for path in [b"/src/a".as_slice(), b"/dest/src/a"] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    b"x\0y"
                );
            }
            assert!(stat_fuse_path(&fs.fuse(), b"/dest/a", &Default::default()).is_err());
            if existing {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/dest/src/keep",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"keep"
                );
            }
        }
    }
}

#[test]
fn parents_missing_source_does_not_create_ancestors() {
    let (mut shell, fs) = fixture("mkdir src dest");
    let result = shell.exec("cp --parents src/missing dest").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert!(stat_fuse_path(&fs.fuse(), b"/dest/src", &Default::default()).is_err());
}

#[test]
fn parents_requires_a_directory_target_without_changing_files() {
    for command in [
        "cp --parents src/a missing",
        "cp --parents src/a file",
        "cp --parents -T src/a dest",
    ] {
        let (mut shell, fs) = fixture("mkdir src dest; printf x >src/a; printf keep >file");
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(stat_fuse_path(&fs.fuse(), b"/missing", &Default::default()).is_err());
        assert!(stat_fuse_path(&fs.fuse(), b"/dest/src", &Default::default()).is_err());
        for (path, bytes) in [(b"/src/a".as_slice(), b"x".as_slice()), (b"/file", b"keep")] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn parents_creates_multiple_ancestors_without_flattening_the_operand() {
    let (mut shell, fs) =
        fixture("mkdir -p work/src/nested work/dest; printf x >work/src/nested/a; cd work");
    let result = shell.exec("cp --parents src/nested/a dest").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/dest/src/nested/a",
            &Default::default()
        ))
        .unwrap(),
        b"x"
    );
    assert!(stat_fuse_path(&fs.fuse(), b"/work/dest/work", &Default::default()).is_err());
}

#[test]
fn parents_preserves_files_blocking_ancestor_creation() {
    let (mut shell, fs) = fixture("mkdir src dest; printf x >src/a; printf keep >dest/src");
    let result = shell.exec("cp --parents src/a dest").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/src",
            &Default::default()
        ))
        .unwrap(),
        b"keep"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/src/a", &Default::default())).unwrap(),
        b"x"
    );
}

#[test]
fn parents_cannot_create_ancestors_on_a_read_only_mount() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};

    let (_, source) = fixture("mkdir src; printf x >src/a");
    let destination = MemoryVfs::new();
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(source.fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/dest".into(),
            core: Arc::new(destination.fuse()),
            read_only: true,
        },
    ])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("cp --parents src/a dest").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert!(stat_fuse_path(&destination.fuse(), b"/src", &Default::default()).is_err());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &source.fuse(),
            b"/src/a",
            &Default::default()
        ))
        .unwrap(),
        b"x"
    );
}
