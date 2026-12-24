use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU gzip 1.12 decoded bytes, including NUL and invalid UTF-8.
const PAYLOAD: &[u8] = b"hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n";
// One stored DEFLATE block, followed by its CRC32 and ISIZE.
const GZIP: &[u8] = b"\x1f\x8b\x08\0\0\0\0\0\0\xff\x01\x17\0\xe8\xffhello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n\x31\xc6\x73\xec\x17\0\0\0";

fn shell(input: &[u8]) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.gz",
        input,
        &Default::default(),
    ))
    .unwrap();
    let sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, sh)
}

#[test]
fn truncated_gzip_retains_binary_stdout_before_reporting_failure() {
    for (length, expected) in [
        (GZIP.len() - 4, PAYLOAD),
        (GZIP.len() - 10, &PAYLOAD[..PAYLOAD.len() - 2]),
    ] {
        for (command, name) in [
            ("gzip -dc input.gz", "input.gz"),
            ("gunzip -c input.gz", "input.gz"),
            ("zcat input.gz", "input.gz"),
            ("gzip -d < input.gz", "stdin"),
        ] {
            let (_, mut sh) = shell(&GZIP[..length]);
            let result = sh.exec(command).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{command}, length {length}"
            );
            let invoked = command.split_whitespace().next().unwrap();
            assert_eq!(
                result.stderr,
                format!("\n{invoked}: {name}: unexpected end of file\n")
            );
        }
    }
}

#[test]
fn concatenated_gzip_keeps_completed_members_and_the_truncated_prefix() {
    let mut input = GZIP.to_vec();
    input.extend_from_slice(&GZIP[..GZIP.len() - 10]);
    let (_, mut sh) = shell(&input);
    let result = sh.exec("gzip -dc input.gz").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        [PAYLOAD, &PAYLOAD[..PAYLOAD.len() - 2]].concat()
    );
}

#[test]
fn truncated_gzip_does_not_publish_or_replace_file_destinations() {
    for existing in [false, true] {
        let input = &GZIP[..GZIP.len() - 4];
        let (fs, mut sh) = shell(input);
        if existing {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input",
                b"original",
                &Default::default(),
            ))
            .unwrap();
        }
        let result = sh.exec("gzip -df input.gz").unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.gz",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        let destination =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default()));
        if existing {
            assert_eq!(destination.unwrap(), b"original");
        } else {
            assert!(destination.unwrap_err().starts_with("ENOENT:"));
        }
    }
}

#[test]
fn integrity_test_and_incomplete_header_produce_no_stdout() {
    for (input, command) in [
        (&GZIP[..GZIP.len() - 4], "gzip -t input.gz"),
        (&GZIP[..5], "gzip -dc input.gz"),
    ] {
        let (_, mut sh) = shell(input);
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
    }
}

#[test]
fn complete_gzip_decodes_without_an_error() {
    let (_, mut sh) = shell(GZIP);
    let result = sh.exec("gzip -dc input.gz").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD);
}

#[test]
fn truncated_gzip_respects_input_and_output_limits() {
    for (input_limit, output_limit, error) in
        [(16, 1024, "maxInputBytes"), (1024, 16, "maxOutputBytes")]
    {
        let (_, mut sh) = shell(&GZIP[..GZIP.len() - 4]);
        sh.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        assert!(sh.exec("gzip -dc input.gz").unwrap_err().contains(error));
    }
}

#[test]
fn recorded_gnu_truncation_matches_binary_stdout_and_diagnostic() {
    let (_, mut sh) = shell(b"\x1f\x8b\x08\x00\x5f\x43\x2d\x6b\x00\x03\xcb\x48\xcd\xc9\xc9\xe7\x3a\xb7\xeb\x7c\xcf\xf9\xe6\x73\x7b\xce\xed\x3f\xdf\xc4\xc5\xd0\xf0\x9f\x0b\x00\x31\xc6\x73\xec");
    assert_eq!(sh.exec("mv input.gz input").unwrap().exit_code, 0);
    let result = sh.exec("gzip -dc input").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 1);
    assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD);
    assert_eq!(result.stderr, "\ngzip: input: unexpected end of file\n");
}
