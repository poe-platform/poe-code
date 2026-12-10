use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn typescript_bridge_preserves_modes_and_unreadable_entries() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/work/private",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/work/plain.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"plain content",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/work/private/locked.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"private content",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/work/tool";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"executable content",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &vfs.fuse(),
        b"plain.txt",
        b"/work/link",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work/plain.txt",
        &FuseAttributes {
            mode: Some(0o100640),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work/private/locked.txt",
        &FuseAttributes {
            mode: Some(0o100000),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work/private",
        &FuseAttributes {
            mode: Some(0o40000),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work/tool",
        &FuseAttributes {
            mode: Some(0o100755),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work",
        &FuseAttributes {
            mode: Some(0o40750),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let original = vfs.export_entries().unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::TypeScriptOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf bridge").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "bridge");
    assert_eq!(vfs.export_entries().unwrap(), original);

    let result = shell.exec("chmod 400 plain.txt").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        stat_fuse_path(&vfs.fuse(), b"/work/plain.txt", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0o400
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/work/plain.txt",
            &Default::default()
        ))
        .unwrap(),
        b"plain content"
    );
    assert_eq!(
        stat_fuse_path(&vfs.fuse(), b"/work/private", &Default::default())
            .map(|stat| stat.metadata)
            .unwrap()
            .mode
            & 0o7777,
        0
    );
}
