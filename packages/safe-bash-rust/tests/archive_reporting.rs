use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(fs: &MemoryVfs) -> Shell {
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn unzip_reports_only_unmatched_exclusions_without_changing_success_status() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/dir",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/dir/Ä.txt";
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
            b"a",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let mut sh = shell(&fs);
    assert_eq!(sh.exec("zip -0q seed.zip dir/Ä.txt").unwrap().exit_code, 0);
    for (command, status, stdout, stderr) in [
        (
            "unzip -Z -1 seed.zip -x Ä.txt",
            0,
            "dir/Ä.txt\n",
            "caution: excluded filename not matched:  Ä.txt\n",
        ),
        ("unzip -Z -1 -C seed.zip -x 'DIR/ä.*'", 11, "", ""),
        (
            "unzip -Z -1 seed.zip -x '*' 'dir/*'",
            11,
            "",
            "caution: excluded filename not matched:  dir/*\n",
        ),
        (
            "unzip -Z -1 seed.zip missing -x 'dir/*'",
            11,
            "",
            "caution: filename not matched:  missing\ncaution: excluded filename not matched:  dir/*\n",
        ),
        (
            "unzip -tqq seed.zip -x absent",
            0,
            "caution: excluded filename not matched:  absent\n",
            "",
        ),
        (
            "unzip -oq seed.zip -x absent",
            0,
            "",
            "caution: excluded filename not matched:  absent\n",
        ),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (status, stdout, stderr),
            "{command}"
        );
    }
    assert!(
        sh.exec("unzip -l seed.zip -x absent")
            .unwrap()
            .stderr
            .is_empty()
    );
}

#[test]
fn zstd_test_mode_reports_decoded_sizes_and_respects_quiet() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/plain",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/empty.zst",
        &[0x28, 0xb5, 0x2f, 0xfd, 0x30, 0, 1, 0, 0],
        &Default::default(),
    ))
    .unwrap();
    let mut sh = shell(&fs);
    assert_eq!(sh.exec("zstd -c plain > frame.zst").unwrap().exit_code, 0);
    for (command, stderr) in [
        (
            "unzstd --pass-through -t /empty.zst",
            "/empty.zst          : 0 bytes \n",
        ),
        ("zstd -t frame.zst", "frame.zst           : 3 bytes \n"),
        ("zstd -t < frame.zst", "/*stdin*\\           : 3 bytes \n"),
        (
            "zstd -t frame.zst empty.zst",
            "2 files decompressed :   3 bytes total \n",
        ),
        ("zstd -t -q frame.zst", ""),
        ("zstd -qt frame.zst", ""),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(result.stdout.is_empty(), "{command}");
        assert_eq!(result.stderr, stderr, "{command}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/plain", &Default::default())).unwrap(),
        b"abc"
    );
    assert!(
        stat_fuse_path(&fs.fuse(), b"/frame.zst", &Default::default()).is_ok()
            && stat_fuse_path(&fs.fuse(), b"/empty.zst", &Default::default()).is_ok()
    );
}
