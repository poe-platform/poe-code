use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// GNU tar 1.35: printf 'hello\n' > f; tar -cf v7.tar -b1 --format=v7
// --mtime=@1 --numeric-owner --owner=0 --group=0 --mode=644 f
const GNU_V7: &[u8] = include_bytes!("fixtures/tar-v7.tar");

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
fn v7_creation_matches_recorded_gnu_bytes() {
    for option in ["--format=v7", "--format v7"] {
        let fs = MemoryVfs::new();
        let mut sh = shell(&fs);
        let result = sh.exec(&format!(
            "printf 'hello\\n' > f; tar -cf a.tar -b1 {option} --mtime=@1 --numeric-owner --owner=0 --group=0 --mode=644 f"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap(),
            GNU_V7
        );
    }
}

#[test]
fn v7_recorded_archive_lists_and_extracts() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.tar",
        GNU_V7,
        &Default::default(),
    ))
    .unwrap();
    let mut sh = shell(&fs);
    for (command, output) in [
        ("tar -tf a.tar", "f\n"),
        ("tar -xOf a.tar", "hello\n"),
        ("cat a.tar | tar -xOf -", "hello\n"),
        (
            "tar -xf a.tar; cat f; stat -c '%a %u %g %Y' f",
            "hello\n644 0 0 1\n",
        ),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, output, "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn v7_creation_preserves_directories_links_and_full_width_names() {
    let fs = MemoryVfs::new();
    let mut sh = shell(&fs);
    let name = "é".repeat(50);
    let result = sh.exec(&format!(
        "mkdir dir empty restored; printf data > dir/{name}; ln dir/{name} hard; ln -s '{name}' dir/link; tar --format=v7 -cf a.tar -C dir '{name}' link -C / hard empty; tar -xf a.tar -C restored; cat restored/{name}; readlink restored/link; test -d restored/empty"
    )).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, format!("data{name}\n"));
    assert!(!result.used_typescript_bridge);
    let first = stat_fuse_path(
        &fs.fuse(),
        format!("/restored/{name}").as_bytes(),
        &Default::default(),
    )
    .unwrap();
    let hard = stat_fuse_path(&fs.fuse(), b"/restored/hard", &Default::default()).unwrap();
    assert!(first.metadata.identity.is_some());
    assert_eq!(first.metadata.identity, hard.metadata.identity);
}

#[test]
fn v7_numeric_boundaries_remain_representable() {
    let fs = MemoryVfs::new();
    let result = shell(&fs).exec(
        "printf data > f; tar --format=v7 -cf a.tar --owner=2097151 --group=2097151 --mtime=@8589934591.75 f && tar -xf a.tar && stat -c %Y f"
    ).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "8589934591\n");
    assert!(!result.used_typescript_bridge);
    let archive =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
    assert_eq!(&archive[108..124], b"7777777\x007777777\0");
}

#[test]
fn v7_unused_header_tail_is_not_ustar_metadata() {
    let mut archive = GNU_V7.to_vec();
    archive[265..512].fill(0xff);
    archive[148..156].fill(b' ');
    let sum: u32 = archive[..512].iter().map(|&b| u32::from(b)).sum();
    archive[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.tar",
        &archive,
        &Default::default(),
    ))
    .unwrap();
    let result = shell(&fs).exec("tar -tf a.tar && tar -xOf a.tar").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "f\nhello\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn v7_unrepresentable_fields_do_not_replace_archive() {
    let long = "a".repeat(101);
    let nested = format!("dir/{}", "a".repeat(97));
    for (setup, option, name, diagnostic) in [
        (format!("printf data > {long}"), "", long, "V7"),
        (
            format!("mkdir dir; printf data > {nested}"),
            "",
            nested,
            "V7",
        ),
        (
            format!("ln -s '{}' f", "x".repeat(101)),
            "",
            "f".into(),
            "V7",
        ),
        (
            "printf data > f".into(),
            "--owner=2097152",
            "f".into(),
            "metadata requires PAX",
        ),
        (
            "printf data > f".into(),
            "--group=2097152",
            "f".into(),
            "metadata requires PAX",
        ),
        (
            "printf data > f".into(),
            "--mtime=@8589934592",
            "f".into(),
            "metadata requires PAX",
        ),
        (
            "printf data > f".into(),
            "--mtime=@-1",
            "f".into(),
            "metadata requires PAX",
        ),
    ] {
        let fs = MemoryVfs::new();
        let result = shell(&fs)
            .exec(&format!(
                "{setup}; printf keep > a.tar; tar --format=v7 -cf a.tar {option} {name}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{option} {name}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap(),
            b"keep"
        );
    }
}

#[test]
fn v7_malformed_headers_remain_rejected() {
    for (defect, diagnostic) in [
        ("checksum", "header checksum mismatch"),
        ("magic", "unsupported archive format"),
        ("mode", "invalid archive permission bits"),
        ("numeric", "invalid octal numeric field"),
        ("size", "invalid or oversized numeric field"),
        ("truncated", "truncated archive body"),
    ] {
        let mut archive = GNU_V7.to_vec();
        match defect {
            "magic" => archive[257] = 1,
            "mode" => archive[100..108].copy_from_slice(b"0010000\0"),
            "numeric" => archive[108] = b'9',
            "size" => archive[124..136].fill(0xff),
            "truncated" => archive.truncate(515),
            _ => {}
        }
        archive[148..156].fill(b' ');
        let sum: u32 = archive[..512].iter().map(|&b| u32::from(b)).sum();
        archive[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        if defect == "checksum" {
            archive[0] = b'x';
        }
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/a.tar",
            &archive,
            &Default::default(),
        ))
        .unwrap();
        let result = shell(&fs).exec("tar -xOf a.tar").unwrap();
        assert_eq!(result.exit_code, 2, "{defect}: {result:?}");
        assert!(
            result.stderr.contains(diagnostic),
            "{defect}: {}",
            result.stderr
        );
        if defect != "truncated" {
            assert!(result.stdout.is_empty(), "{defect}: {}", result.stdout);
        }
        assert!(!result.used_typescript_bridge);
    }
}
