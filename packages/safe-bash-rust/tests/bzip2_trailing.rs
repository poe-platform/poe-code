use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

// Recorded bzip2 1.0.8 member; the decoded bytes include invalid UTF-8.
const MEMBER: &[u8] = &[
    0x42, 0x5a, 0x68, 0x39, 0x31, 0x41, 0x59, 0x26, 0x53, 0x59, 0x1d, 0xdc, 0x14, 0x66, 0x00, 0x00,
    0x02, 0xc1, 0x4c, 0xc0, 0x10, 0x02, 0x44, 0xd8, 0x04, 0x00, 0x14, 0x80, 0x01, 0x80, 0x00, 0xa0,
    0x00, 0x31, 0x4c, 0x00, 0x13, 0x42, 0xb4, 0x19, 0xa8, 0x0d, 0xea, 0x95, 0x42, 0x8c, 0x42, 0xa2,
    0x18, 0x67, 0xe4, 0x92, 0x1f, 0x17, 0x72, 0x45, 0x38, 0x50, 0x90, 0x1d, 0xdc, 0x14, 0x66,
];
const PAYLOAD: &[u8] = b"hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n";

fn shell(input: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.bz2",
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
fn bzip2_trailing_garbage_preserves_bytes_and_warns() {
    for tail in [b"garbage".as_slice(), b"BZh0", b"\0\xff"] {
        for mode in ["-dc", "-dk", "-t"] {
            let input = [MEMBER, tail].concat();
            let (mut sh, fs) = shell(&input);
            let result = sh.exec(&format!("bzip2 {mode} input.bz2")).unwrap();
            assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
            assert_eq!(
                result.stderr,
                "\nbzip2: input.bz2: trailing garbage after EOF ignored\n"
            );
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                if mode == "-dc" { PAYLOAD } else { b"" }
            );
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default()));
            if mode == "-dk" {
                assert_eq!(output.unwrap(), PAYLOAD);
            } else {
                assert!(output.unwrap_err().starts_with("ENOENT:"));
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.bz2",
                    &Default::default()
                ))
                .unwrap(),
                input
            );
        }
    }
}

#[test]
fn bzip2_concatenated_members_and_aliases_preserve_bytes() {
    for (command, source) in [
        ("bzip2 -dc input.bz2", "input.bz2"),
        ("bunzip2 -c input.bz2", "input.bz2"),
        ("bzcat < input.bz2", "(stdin)"),
    ] {
        for tail in [b"".as_slice(), b"junk"] {
            let (mut sh, _) = shell(&[MEMBER, MEMBER, tail].concat());
            let result = sh.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD.repeat(2));
            let invoked = command.split_whitespace().next().unwrap();
            assert_eq!(
                result.stderr,
                if tail.is_empty() {
                    String::new()
                } else {
                    format!("\n{invoked}: {source}: trailing garbage after EOF ignored\n")
                }
            );
        }
    }
}

#[test]
fn bzip2_truncated_or_corrupt_members_remain_errors() {
    let mut corrupt = MEMBER.to_vec();
    corrupt[10] ^= 1;
    for tail in [b"B".as_slice(), b"BZ", b"BZh", b"BZh9", &corrupt] {
        let (mut sh, _) = shell(&[MEMBER, tail].concat());
        let result = sh.exec("bzip2 -dc input.bz2").unwrap();
        assert_eq!(result.exit_code, 2, "{tail:?}: {result:?}");
        assert!(!result.stderr.contains("trailing garbage"));
    }
    let (mut sh, _) = shell(b"garbage");
    let result = sh.exec("bzip2 -dc input.bz2").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("bad magic number"));
}

#[test]
fn bzip2_empty_member_still_makes_trailing_garbage_a_warning() {
    let (mut sh, _) = shell(b"BZh9\x17rE8P\x90\0\0\0\0junk");
    let result = sh.exec("bzip2 -dc input.bz2").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "\nbzip2: input.bz2: trailing garbage after EOF ignored\n"
    );
}

#[test]
fn bzip2_trailing_garbage_does_not_bypass_limits_or_cancellation() {
    let input = [MEMBER, b"junk"].concat();
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: MEMBER.len(),
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: PAYLOAD.len() - 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_commands: 0,
                ..Default::default()
            },
            "maxCommands",
        ),
    ] {
        for mode in ["-dc", "-d"] {
            let (mut sh, fs) = shell(&input);
            sh.set_limits(limits.clone());
            let error = sh.exec(&format!("bzip2 {mode} input.bz2")).unwrap_err();
            assert!(error.contains(expected), "{mode}: {error}");
            assert!(stat_fuse_path(&fs.fuse(), b"/input", &Default::default()).is_err());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.bz2",
                    &Default::default()
                ))
                .unwrap(),
                input
            );
        }
    }
    let (mut sh, fs) = shell(&input);
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        sh.exec_cancellable("bzip2 -d input.bz2", ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    assert!(stat_fuse_path(&fs.fuse(), b"/input", &Default::default()).is_err());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.bz2",
            &Default::default()
        ))
        .unwrap(),
        input
    );
}
