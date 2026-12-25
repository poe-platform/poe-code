use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn setup() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    // GNU tar 1.35 recording shared with safe-bash-command-tar's interop suite:
    // FIFO, character and block devices (1,3), regular file. The unrelated
    // GNU incremental directory record is omitted; retained bytes are unchanged.
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.gz",
        include_bytes!("../fixtures/tar-special.tar.gz"),
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = sh.exec("gzip -dc input.gz > archive; mkdir dest").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    (fs, sh)
}

#[test]
fn special_headers_list_and_allow_later_regular_member_selection() {
    let (fs, mut sh) = setup();
    for (command, expected) in [
        ("tar -tf archive", "pipe\ncharacter\nblock\nregular\n"),
        ("tar -xOf archive regular", "neighbor\n"),
        ("tar -xOf archive", "neighbor\n"),
        ("tar -xf archive -C dest regular", ""),
        (
            "tar -xf archive -C dest --exclude=pipe --exclude=character --exclude=block",
            "",
        ),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{command}");
        assert!(result.stderr.is_empty(), "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/dest/regular",
            &Default::default()
        ))
        .unwrap(),
        b"neighbor\n"
    );
    let detailed = sh.exec("tar -tvf archive").unwrap();
    assert_eq!(detailed.exit_code, 0, "{}", detailed.stderr);
    assert_eq!(
        detailed
            .stdout
            .lines()
            .map(|line| line.as_bytes()[0])
            .collect::<Vec<_>>(),
        b"pcb-"
    );
    assert!(detailed.stdout.contains("1,3"), "{}", detailed.stdout);
    assert_eq!(
        detailed.stdout.matches("1,3").count(),
        2,
        "{}",
        detailed.stdout
    );
    assert!(!detailed.used_typescript_bridge);
}

#[test]
fn selected_special_nodes_are_refused_before_filesystem_changes() {
    let (fs, mut sh) = setup();
    for (member, kind) in [
        ("pipe", "FIFO"),
        ("character", "device"),
        ("block", "device"),
    ] {
        for transform in ["", "--transform=s,^,new/,"] {
            let command = format!("tar -xf archive -C dest {transform} {member}");
            let result = sh.exec(&command).unwrap();
            assert_eq!(result.exit_code, 2, "{command}: {result:?}");
            assert!(
                result.stderr.contains(&format!(
                    "filesystem does not support extracting {kind} entries"
                )),
                "{}",
                result.stderr
            );
            assert!(result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
            assert!(
                stat_fuse_path(
                    &fs.fuse(),
                    format!("/dest/{member}").as_bytes(),
                    &Default::default()
                )
                .is_err()
            );
            assert!(stat_fuse_path(&fs.fuse(), b"/dest/new", &Default::default()).is_err());
        }
    }
}

#[test]
fn skipped_special_headers_still_validate_payload_and_type() {
    let (fs, mut sh) = setup();
    let archive =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
    for (offset, value, diagnostic) in [
        (124, b'1', "non-file entry has a nonzero payload size"),
        (512 + 124, b'1', "non-file entry has a nonzero payload size"),
        (
            1024 + 124,
            b'1',
            "non-file entry has a nonzero payload size",
        ),
        (512 + 329, b'9', "invalid octal numeric field"),
        (1024 + 337, b'9', "invalid octal numeric field"),
        (156, b'7', "unsupported archive entry type: 7"),
    ] {
        let mut malformed = archive.clone();
        malformed[offset] = value;
        let start = offset / 512 * 512;
        malformed[start + 148..start + 156].fill(b' ');
        let checksum: u32 = malformed[start..start + 512]
            .iter()
            .map(|&b| u32::from(b))
            .sum();
        malformed[start + 148..start + 156]
            .copy_from_slice(format!("{checksum:06o}\0 ").as_bytes());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/archive",
            &malformed,
            &Default::default(),
        ))
        .unwrap();
        let result = sh.exec("tar -xOf archive regular").unwrap();
        assert_eq!(result.exit_code, 2, "offset {offset}: {result:?}");
        assert!(
            result.stderr.contains(diagnostic),
            "offset {offset}: {}",
            result.stderr
        );
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn special_headers_survive_mutation_and_are_not_compared_as_regular_files() {
    let (fs, mut sh) = setup();
    let archive =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
    let deleted = sh.exec("tar --delete -f archive regular").unwrap();
    assert_eq!(deleted.exit_code, 0, "{}", deleted.stderr);
    assert!(!deleted.used_typescript_bridge);
    let retained =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
    assert_eq!(&retained[..3 * 512], &archive[..3 * 512]);
    let listed = sh.exec("tar -tf archive").unwrap();
    assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
    assert_eq!(listed.stdout, "pipe\ncharacter\nblock\n");
    for member in ["pipe", "character", "block"] {
        let result = sh.exec(&format!("tar -df archive {member}")).unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert!(
            result
                .stderr
                .contains("comparison of FIFO or device entries is unsupported"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
