use safe_bash_rust::vfs::fuse::FuseAttributes;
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
fn zip_preserves_access_time_only_in_local_timestamp_metadata() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"a",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/file",
        &FuseAttributes {
            atime_ns: Some(((1_700_000_002_000.) * 1_000_000.) as i128),
            mtime_ns: Some(((1_700_000_000_000.) * 1_000_000.) as i128),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let mut sh = shell(&fs);
    let result = sh.exec("zip -0q out.zip file").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.zip", &Default::default())).unwrap();
    let local = 30 + 4;
    assert_eq!(&bytes[local..local + 5], b"UT\x09\0\x03");
    assert_eq!(
        &bytes[local + 5..local + 9],
        &1_700_000_000u32.to_le_bytes()
    );
    assert_eq!(
        &bytes[local + 9..local + 13],
        &1_700_000_002u32.to_le_bytes()
    );
    let central = bytes.windows(4).position(|b| b == b"PK\x01\x02").unwrap() + 46 + 4;
    assert_eq!(&bytes[central..central + 5], b"UT\x05\0\x01");
    assert_eq!(sh.exec("unzip -t out.zip").unwrap().exit_code, 0);
}

#[test]
fn unzip_listing_uses_month_day_year() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"a",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/file",
        &FuseAttributes {
            atime_ns: None,
            mtime_ns: Some(((1_700_000_000_000.) * 1_000_000.) as i128),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let mut sh = shell(&fs);
    assert_eq!(sh.exec("zip -0q out.zip file").unwrap().exit_code, 0);
    for option in ["-l", "-v"] {
        let result = sh.exec(&format!("unzip {option} out.zip")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            result.stdout.contains("11-14-2023 22:13"),
            "{}",
            result.stdout
        );
    }
}

#[test]
fn unzip_updates_use_extended_timestamp_precision_when_available() {
    let fs = MemoryVfs::new();
    let mut sh = shell(&fs);
    for (extra, expected) in [("", &b"new"[..]), ("-X", &b"old"[..])] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/file",
            b"new",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            b"/file",
            &FuseAttributes {
                atime_ns: None,
                mtime_ns: Some(((1_700_000_000_000.) * 1_000_000.) as i128),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
        .unwrap();
        let result = sh.exec(&format!("zip -0q {extra} out.zip file")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/file",
            b"old",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &fs.fuse(),
            b"/file",
            &FuseAttributes {
                atime_ns: None,
                mtime_ns: Some(((1_699_999_999_999.) * 1_000_000.) as i128),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
        .unwrap();
        let result = sh.exec("unzip -ouq out.zip").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/file", &Default::default())).unwrap(),
            expected,
            "extra={extra}"
        );
        assert_eq!(sh.exec("rm out.zip").unwrap().exit_code, 0);
    }
}

#[test]
fn compression_errors_identify_named_and_standard_input() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = shell(&fs);
    for (command, source, code) in [
        ("bunzip2 -c /input", "/input", 2),
        ("bunzip2 < /input", "(stdin)", 2),
        ("zstdcat /input", "/input", 1),
        ("zstdcat < /input", "stdin", 1),
    ] {
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, code, "{command}");
        let name = command.split_whitespace().next().unwrap();
        assert_eq!(
            result.stderr,
            format!("{name}: {source}: unexpected end of file\n")
        );
    }
}

#[test]
fn bzip2_distinguishes_unrecognized_input_from_corrupt_data() {
    let fs = MemoryVfs::new();
    let mut sh = shell(&fs);
    for (input, message) in [
        (
            &b"plain"[..],
            "bad magic number (file not created by bzip2)",
        ),
        (&b"BZh9\0\0\0\0\0\0"[..], "data integrity (CRC) error"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input,
            &Default::default(),
        ))
        .unwrap();
        let result = sh.exec("bunzip2 -c /input").unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stderr, format!("bunzip2: /input: {message}\n"));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn tar_ignores_unknown_pax_metadata_but_rejects_unsupported_member_semantics() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/file",
        b"a",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = shell(&fs);
    assert_eq!(
        sh.exec("tar --format=ustar -cf seed file")
            .unwrap()
            .exit_code,
        0
    );
    let seed = run_fuse_future(read_fuse_file(&fs.fuse(), b"/seed", &Default::default())).unwrap();
    for (value, error) in [
        ("alien=x\n", None),
        ("GNU.sparse.size=1\n", Some("GNU.sparse.size")),
        ("SCHILY.realsize=1\n", Some("SCHILY.realsize")),
    ] {
        // Derive PAX framing from the key/value rather than assuming digit count.
        let mut size = value.len() + 2;
        loop {
            let next = value.len() + size.to_string().len() + 1;
            if next == size {
                break;
            }
            size = next;
        }
        let record = format!("{size} {value}");
        let mut head = seed[..512].to_vec();
        head[156] = b'x';
        head[124..136].copy_from_slice(format!("{:011o}\0", record.len()).as_bytes());
        head[148..156].fill(b' ');
        let sum: u32 = head.iter().map(|&b| u32::from(b)).sum();
        head[148..156].copy_from_slice(format!("{sum:06o}\0 ").as_bytes());
        let mut input = head;
        input.extend_from_slice(record.as_bytes());
        input.resize(1024, 0);
        input.extend_from_slice(&seed);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = sh.exec("tar rf out file").unwrap();
        if let Some(key) = error {
            assert_eq!(result.exit_code, 2);
            assert_eq!(
                result.stderr,
                format!("tar: unsupported PAX keyword: {key}\n")
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                input
            );
        } else {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                    .unwrap()
                    .starts_with(&input[..2048])
            );
        }
    }
}
