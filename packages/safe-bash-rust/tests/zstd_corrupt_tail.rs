use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Zstandard CLI 1.5.5 recorded decoded bytes, including NUL and invalid UTF-8.
const PAYLOAD: &[u8] = b"hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n";
// One raw Zstandard block with content size and XXH64 checksum.
const FRAME: &[u8] = b"\x28\xb5\x2f\xfd\x24\x17\xb9\0\0hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n\xef\x06\x90\xea";

fn shell(input: &[u8]) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.zst",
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
fn corrupt_zstd_tail_retains_decoded_binary_stdout() {
    for (input, error) in [
        (
            FRAME[..FRAME.len() - 2].to_vec(),
            "input.zst : Read error (39) : premature end \n",
        ),
        (
            [FRAME, b"garbage"].concat(),
            "zstd: input.zst: unsupported format \n",
        ),
    ] {
        let (_, mut sh) = shell(&input);
        let result = sh.exec("zstd -dc input.zst").unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD);
        assert_eq!(result.stderr, error);
    }
}

#[test]
fn aliases_and_stdin_retain_completed_frames_before_a_truncated_frame() {
    let input = [FRAME, &FRAME[..FRAME.len() - 2]].concat();
    for command in [
        "unzstd -c input.zst",
        "zstdcat input.zst",
        "zstd -d < input.zst",
    ] {
        let (_, mut sh) = shell(&input);
        let result = sh.exec(command).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD.repeat(2));
    }
}

#[test]
fn corrupt_zstd_tail_does_not_publish_or_replace_file_destinations() {
    for input in [
        FRAME[..FRAME.len() - 2].to_vec(),
        [FRAME, b"garbage"].concat(),
    ] {
        for existing in [false, true] {
            let (fs, mut sh) = shell(&input);
            if existing {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input",
                    b"original",
                    &Default::default(),
                ))
                .unwrap();
            }
            let result = sh.exec("zstd -df --rm input.zst").unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.zst",
                    &Default::default(),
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
}

#[test]
fn zstd_integrity_checks_and_incomplete_headers_have_no_stdout() {
    for (input, command) in [
        (&FRAME[..FRAME.len() - 2], "zstd -t input.zst"),
        (&FRAME[..5], "zstd -dc input.zst"),
    ] {
        let (_, mut sh) = shell(input);
        let result = sh.exec(command).unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
    }
}

#[test]
fn complete_zstd_frame_still_decodes_successfully() {
    let (_, mut sh) = shell(FRAME);
    let result = sh.exec("zstd -dc input.zst").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD);
}

#[test]
fn corrupt_zstd_tail_respects_input_and_cumulative_output_limits() {
    for (input_limit, output_limit, command, error) in [
        (16, 1024, "zstd -dc input.zst", "maxInputBytes"),
        (1024, 128, "zstd -dc input.zst", "maxOutputBytes"),
        (1024, 256, "zstd -dc input.zst input.zst", "maxOutputBytes"),
    ] {
        let input = [FRAME.repeat(8), FRAME[..FRAME.len() - 2].to_vec()].concat();
        let (_, mut sh) = shell(&input);
        sh.set_limits(safe_bash_rust::ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        assert!(sh.exec(command).unwrap_err().contains(error));
    }
}
