use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_long_listing_reports_metadata_without_a_typescript_host() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/work/note.txt";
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
            b"shared notes",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/work/note.txt",
        &FuseAttributes {
            mode: Some(0o100640),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"note.txt",
        b"/work/link",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf once >> calls; ls -l note.txt link; printf after")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    assert!(result.stderr.is_empty());
    let file = result
        .stdout
        .lines()
        .find(|line| line.ends_with("note.txt") && line.starts_with('-'))
        .unwrap();
    assert!(file.starts_with("-rw-r----- "), "{file}");
    assert_eq!(file.split_whitespace().nth(4), Some("12"));
    let link = result
        .stdout
        .lines()
        .find(|line| line.starts_with('l'))
        .unwrap();
    assert!(link.ends_with("link -> note.txt"), "{link}");
    assert!(result.stdout.ends_with("\nafter"));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/calls",
            &Default::default()
        ))
        .unwrap(),
        b"once"
    );
    let directory = shell.exec("ls -lad .").unwrap();
    assert_eq!(directory.exit_code, 0, "{}", directory.stderr);
    assert!(directory.stdout.starts_with('d'));
    assert!(!directory.used_typescript_bridge);
    let missing = shell.exec("ls -l missing").unwrap();
    assert_eq!(missing.exit_code, 1);
    assert!(missing.stderr.contains("ENOENT"));
    assert!(!missing.used_typescript_bridge);
}
