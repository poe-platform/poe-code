use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded XZ Utils/liblzma 5.4.5 output, including NUL and invalid UTF-8.
const PAYLOAD: &[u8] = b"hello\n\xce\xba\xcf\x8c\xcf\x83\xce\xbc\xce\xbf\xcf\x82\n\0\x80\xff\n";
// Independent liblzma streams, with and without a delta filter.
const STREAMS: [&str; 2] = [
    "fd377a585a000004e6d6b4460200210116000000742fe5a301001668656c6c6f0acebacf8ccf83cebccebfcf820a0080ff0a0000f0d8bf583bde3a4a00012f17810849b11fb6f37d010000000004595a",
    "fd377a585a000004e6d6b44602010301002101167920c4ee01001668fd0700039bc4ec15bd43b44bee12f110b388f6807f0b0000f0d8bf583bde3a4a00012f17810849b11fb6f37d010000000004595a",
];

#[test]
fn xz_retains_decoded_stdout_on_incomplete_tails_without_publishing_files() {
    for hex in STREAMS {
        let original: Vec<_> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        for tail in ["footer", "check", "garbage", "next-stream"] {
            let mut input = original.clone();
            match tail {
                "footer" => input.truncate(input.len() - 1),
                "check" => input.truncate(55),
                "garbage" => input.extend_from_slice(b"garbage"),
                "next-stream" => input.extend_from_slice(&original[..8]),
                _ => unreachable!(),
            }
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.xz",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for (command, stdout, source) in [
                ("xz -dc input.xz", PAYLOAD, "input.xz"),
                ("xz --format=xz -dc input.xz", PAYLOAD, "input.xz"),
                ("xzcat input.xz", PAYLOAD, "input.xz"),
                ("unxz -c input.xz", PAYLOAD, "input.xz"),
                ("xz -dc < input.xz", PAYLOAD, "(stdin)"),
                ("xz -t input.xz", &b""[..], "input.xz"),
                ("xz -d input.xz", &b""[..], "input.xz"),
            ] {
                let result = shell.exec(command).unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(result.exit_code, 1, "{command}, {tail}: {result:?}");
                assert_eq!(
                    stream_string_to_bytes(&result.stdout),
                    stdout,
                    "{command}, {tail}"
                );
                let invoked = command.split_whitespace().next().unwrap();
                assert_eq!(
                    result.stderr,
                    format!("{invoked}: {source}: Unexpected end of input\n")
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/input.xz",
                        &Default::default(),
                    ))
                    .unwrap(),
                    input
                );
                assert!(stat_fuse_path(&fs.fuse(), b"/input", &Default::default()).is_err());
            }
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input",
                b"keep existing output",
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec("xz -df input.xz").unwrap();
            assert_eq!(result.exit_code, 1);
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default(),))
                    .unwrap(),
                b"keep existing output"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.xz",
                    &Default::default(),
                ))
                .unwrap(),
                input
            );
        }
    }
}

#[test]
fn xz_retains_concatenated_streams_and_obeys_execution_limits() {
    let original: Vec<_> = (0..STREAMS[0].len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&STREAMS[0][i..i + 2], 16).unwrap())
        .collect();
    let fs = MemoryVfs::new();
    let mut input = original.repeat(2);
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for truncated in [false, true] {
        if truncated {
            input.pop();
        }
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.xz",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("xz -dc /input.xz").unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, i32::from(truncated));
        assert_eq!(stream_string_to_bytes(&result.stdout), PAYLOAD.repeat(2));
        assert_eq!(
            result.stderr,
            if truncated {
                "xz: /input.xz: Unexpected end of input\n"
            } else {
                ""
            }
        );
    }
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "input",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "output",
        ),
        (
            ShellLimits {
                max_commands: 0,
                ..Default::default()
            },
            "command",
        ),
    ] {
        shell.set_limits(limits);
        let error = match shell.exec("xz -dc /input.xz") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert!(result.stdout.is_empty());
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.to_lowercase().contains(expected), "{error}");
    }
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("xz -dc /input.xz", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}

#[test]
fn xz_caps_retained_block_output_at_the_declared_unpacked_size() {
    // Recorded with XZ Utils 5.4.5: literal, LZMA2, delta, and x86 blocks.
    let cases: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/xz-block-limits.json")).unwrap();
    let bytes = |hex: &str| -> Vec<u8> {
        (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect()
    };
    for case in cases.as_array().unwrap() {
        for concatenate in [false, true] {
            let name = case["name"].as_str().unwrap();
            let mut input = if concatenate { bytes(STREAMS[0]) } else { Vec::new() };
            input.extend(bytes(case["archive"].as_str().unwrap()));
            let mut expected = if concatenate { PAYLOAD.to_vec() } else { Vec::new() };
            expected.extend(bytes(case["stdout"].as_str().unwrap()));
            let exit_code = case["exitCode"].as_i64().unwrap() as i32;
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/input.xz", &input, &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/input", b"preserve", &Default::default())).unwrap();
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            });
            let result = shell.exec("xz -dc /input.xz").unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, exit_code, "{name}: {result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{name}, concatenated={concatenate}");
            assert_eq!(result.stderr, if exit_code == 0 { "" } else { "xz: invalid compressed data or codec memory limit exceeded\n" });
            if exit_code != 0 {
                let result = shell.exec("xz -df /input.xz").unwrap();
                assert_eq!(result.exit_code, 1, "{name}");
                assert!(result.stdout.is_empty());
                assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default())).unwrap(), b"preserve");
            }
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/input.xz", &Default::default())).unwrap(), input);
        }
    }
}
