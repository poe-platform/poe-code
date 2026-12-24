use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell_with_input(input: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn gzip_keeps_binary_output_and_warns_about_trailing_garbage() {
    // Recorded GNU gzip 1.12 output, including NUL and invalid UTF-8 bytes.
    let payload = b"hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n";
    let mut input = gzip_compress(payload);
    input.extend_from_slice(b"garbage");
    let (mut shell, _) = shell_with_input(&input);
    let result = shell.exec("gzip -dc input").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 2, "{result:?}");
    assert_eq!(stream_string_to_bytes(&result.stdout), payload);
    assert_eq!(
        result.stderr,
        "\ngzip: input: decompression OK, trailing garbage ignored\n"
    );
}

#[test]
fn gzip_validates_member_boundaries_before_classifying_trailing_bytes() {
    let mut members = gzip_compress(b"first");
    members.extend(gzip_compress(b"second"));
    // Recorded GNU gzip 1.12 statuses. A single nonzero byte is a truncated header.
    for (tail, code) in [
        (b"".as_slice(), 0),
        (b"\0", 0),
        (b"\0\0", 0),
        (b"garbage", 2),
        (b"\0x", 2),
        (b"\x1fX", 2),
        (b"x", 1),
        (b"\x1f", 1),
        (b"\x1f\x8b", 1),
    ] {
        let mut input = members.clone();
        input.extend_from_slice(tail);
        let (mut shell, _) = shell_with_input(&input);
        let result = shell.exec("gzip -dc input").unwrap();
        assert_eq!(result.exit_code, code, "{tail:?}: {result:?}");
        if code != 1 {
            assert_eq!(result.stdout, "firstsecond");
        }
        assert_eq!(result.stderr.contains("trailing garbage"), code == 2);
    }
    let member = gzip_compress(b"damaged");
    for offset in [2, 3, member.len() - 8, member.len() - 4] {
        let mut corrupt = member.clone();
        corrupt[offset] ^= 0xff;
        for prefix in [b"".as_slice(), members.as_slice()] {
            let mut input = prefix.to_vec();
            input.extend_from_slice(&corrupt);
            input.extend_from_slice(b"garbage");
            let (mut shell, _) = shell_with_input(&input);
            let result = shell.exec("gzip -dc input").unwrap();
            assert_eq!(result.exit_code, 1, "offset {offset}: {result:?}");
            assert!(!result.stderr.contains("trailing garbage"));
        }
    }
}

#[test]
fn gzip_aliases_stdin_test_and_quiet_modes_keep_warning_status() {
    let mut input = gzip_compress(b"data\n");
    input.extend_from_slice(b"garbage");
    let (mut shell, fs) = shell_with_input(&input);
    for (command, stdout, stderr) in [
        (
            "gunzip -c input",
            "data\n",
            "\ngunzip: input: decompression OK, trailing garbage ignored\n",
        ),
        (
            "zcat input",
            "data\n",
            "\nzcat: input: decompression OK, trailing garbage ignored\n",
        ),
        (
            "gzip -dc < input",
            "data\n",
            "\ngzip: stdin: decompression OK, trailing garbage ignored\n",
        ),
        (
            "gzip -t input",
            "",
            "\ngzip: input: decompression OK, trailing garbage ignored\n",
        ),
        ("gzip -qdc input", "data\n", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (2, stdout, stderr),
            "{command}"
        );
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/corrupt",
        b"not gzip",
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "gzip -dc input missing",
        "gzip -dc missing input",
        "gzip -dc input corrupt",
        "gzip -dc corrupt input",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "data\n");
    }
}

#[test]
fn gzip_publishes_valid_output_on_warning_but_retains_corrupt_sources() {
    let mut input = gzip_compress(b"data\n");
    input.extend_from_slice(b"garbage");
    for keep in [false, true] {
        let (mut shell, fs) = shell_with_input(&input);
        assert_eq!(shell.exec("mv input input.gz").unwrap().exit_code, 0);
        let result = shell
            .exec(if keep {
                "gunzip -k input.gz"
            } else {
                "gunzip input.gz"
            })
            .unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default())).unwrap(),
            b"data\n"
        );
        assert_eq!(
            stat_fuse_path(&fs.fuse(), b"/input.gz", &Default::default()).is_ok(),
            keep
        );
    }
    let mut corrupt = gzip_compress(b"bad");
    corrupt.truncate(corrupt.len() - 1);
    let (mut shell, fs) = shell_with_input(&corrupt);
    shell.exec("mv input input.gz").unwrap();
    assert_eq!(shell.exec("gunzip input.gz").unwrap().exit_code, 1);
    assert!(stat_fuse_path(&fs.fuse(), b"/input", &Default::default()).is_err());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.gz",
            &Default::default()
        ))
        .unwrap(),
        corrupt
    );
}

#[test]
fn gzip_trailing_garbage_does_not_bypass_input_or_output_limits() {
    let mut input = gzip_compress(&vec![b'x'; 4096]);
    input.extend_from_slice(b"garbage");
    let (mut shell, _) = shell_with_input(&input);
    for (limits, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_input_bytes: input.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_output_bytes: 4095,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("gzip -dc input").unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}
