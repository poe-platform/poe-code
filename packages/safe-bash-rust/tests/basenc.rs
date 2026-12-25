use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn base_usage_errors_match_recorded_gnu_status() {
    // Recorded GNU coreutils 9.7 statuses for empty input. No host tools run here.
    for command in ["base64", "base32"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        for (args, diagnostic) in [
            ("-w bad", "invalid number 'bad'"),
            ("--wrap=-1", "invalid number '-1'"),
            ("-wbad", "invalid number 'bad'"),
            ("one two", "extra operand 'two'"),
            ("--wrap", "option '--wrap' requires an argument"),
            ("-w", "option requires an argument -- 'w'"),
            ("--unknown", "unrecognized option '--unknown'"),
            ("-x", "invalid option -- 'x'"),
            (
                "--decode=yes",
                "option '--decode' does not take an argument",
            ),
        ] {
            let script = format!("{command} {args}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 1, "{script}: {result:?}");
            assert_eq!(result.stdout, "", "{script}");
            assert_eq!(
                result.stderr,
                format!("{command}: {diagnostic}\n"),
                "{script}"
            );
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn base_success_and_invalid_data_keep_recorded_gnu_status() {
    // Recorded GNU coreutils 9.7 output and status for neighboring valid inputs.
    for (command, encoded) in [("base64", "QQ=="), ("base32", "IE======")] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        for (script, stdout, status) in [
            (format!("printf A | {command} --wrap=0"), encoded, 0),
            (format!("printf {encoded} | {command} --decode"), "A", 0),
            (format!("printf '!invalid' | {command} --decode"), "", 1),
        ] {
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, status, "{script}: {result:?}");
            assert_eq!(result.stdout, stdout, "{script}");
            assert_eq!(
                result.stderr,
                if status == 0 {
                    String::new()
                } else {
                    format!("{command}: invalid input\n")
                },
                "{script}"
            );
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn basenc_encodings_match_gnu_and_round_trip_binary() {
    for (encoding, expected) in [
        ("base64", "AAH+/w=="),
        ("base64url", "AAH-_w=="),
        ("base32", "AAA757Y="),
        ("base32hex", "000VTVO="),
        ("base16", "0001FEFF"),
        ("base2msbf", "00000000000000011111111011111111"),
        ("base2lsbf", "00000000100000000111111111111111"),
        ("z85", "00i90"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf '\\000\\001\\376\\377' | basenc --{encoding} -w0"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{encoding}: {result:?}");
        assert_eq!(result.stdout, expected, "{encoding}");
        let decoded = shell
            .exec(&format!(
                "printf '%s' '{expected}' | basenc --{encoding} -d | basenc --base16 -w0"
            ))
            .unwrap();
        assert_eq!(decoded.exit_code, 0, "{encoding}: {decoded:?}");
        assert_eq!(decoded.stdout, "0001FEFF", "{encoding}");
    }
}

#[test]
fn basenc_hex_is_case_insensitive_and_does_not_discard_valid_digits() {
    for (input, options, expected) in [
        ("ff", "-d", "FF"),
        ("aAbBcCdDeEfF", "-d", "AABBCCDDEEFF"),
        ("a!b:c?d", "-di", "ABCD"),
        ("0a\nFf\r12", "-di", "0AFF12"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("set -o pipefail; printf '%s' '{input}' | basenc --base16 {options} | basenc --base16 -w0")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn basenc_reports_partial_invalid_input_and_requires_an_encoding() {
    for (script, stdout, status) in [
        ("printf hello | basenc", "", 1),
        (
            "printf 00FFz | basenc --base16 -d | basenc --base16 -w0",
            "00FF",
            1,
        ),
        ("printf F | basenc --base16 -d", "", 1),
        ("printf 0110000 | basenc --base2msbf -d", "", 1),
        ("printf '#####' | basenc --z85 -d", "", 1),
        ("printf hello | basenc --z85 -w0", "", 1),
        ("printf abc | basenc --base16 -w3", "616\n263\n", 0),
        ("printf ab | basenc --base16 --base64 -w0", "YWI=", 0),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("set -o pipefail; {script}")).unwrap();
        assert_eq!(result.exit_code, status, "{script}: {result:?}");
        assert_eq!(result.stdout, stdout, "{script}");
    }
}

#[test]
fn z85_rejects_incomplete_final_blocks_without_emitting_them() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for size in [4, 5, 30719, 30720, 30721, 30724, 61439, 61440, 61441] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/data",
            &vec![b'a'; size],
            &Default::default(),
        ))
        .unwrap();
        for wrap in [0, 1, 76] {
            let result = shell.exec(&format!("basenc --z85 -w{wrap} /data")).unwrap();
            let valid = size % 4 == 0;
            let encoded_bytes = if valid { size } else { size / 30720 * 30720 };
            let encoded = "vprOM".repeat(encoded_bytes / 4);
            let expected = if wrap == 0 {
                encoded
            } else {
                let mut wrapped = encoded
                    .as_bytes()
                    .chunks(wrap)
                    .map(|line| std::str::from_utf8(line).unwrap())
                    .collect::<Vec<_>>()
                    .join("\n");
                if valid && !wrapped.is_empty() {
                    wrapped.push('\n');
                }
                wrapped
            };
            assert_eq!(
                result.exit_code,
                if valid { 0 } else { 1 },
                "size={size}, wrap={wrap}"
            );
            assert_eq!(result.stdout, expected, "size={size}, wrap={wrap}");
        }
    }
}

#[test]
fn basenc_files_information_and_limits() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        b"abcd",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("basenc --base16 /data").unwrap();
    assert_eq!(
        (result.exit_code, result.stdout.as_str()),
        (0, "61626364\n")
    );
    for option in ["--help", "--version"] {
        let result = shell.exec(&format!("basenc {option}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.contains("basenc"));
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/garbage",
        b"~~~",
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 2,
        ..Default::default()
    });
    for encoding in ["base64", "base16", "base32hex", "base2lsbf", "z85"] {
        let result = shell.exec(&format!("basenc --{encoding} -di /garbage"));
        assert!(result.unwrap_err().contains("maxInputBytes"), "{encoding}");
    }
}

#[test]
fn z85_decode_rejects_nul_even_when_ignoring_garbage() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-base-encoding-engine/src/z85-decode-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let bytes = |value: &Value| {
        let Value::Array(values) = value else {
            panic!("bytes")
        };
        values
            .iter()
            .map(|value| {
                let Value::Number(value) = value else {
                    panic!("byte")
                };
                value.to_string().parse::<u8>().unwrap()
            })
            .collect::<Vec<_>>()
    };
    let (mut shell, fs) = Shell::with_memory_fs();
    for case in cases {
        let input = bytes(case.get("input").unwrap());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/encoded",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let flags = if case.get("ignore") == Some(&Value::Bool(true)) {
            "-di"
        } else {
            "-d"
        };
        let result = shell
            .exec(&format!("basenc --z85 {flags} /encoded"))
            .unwrap();
        let expected = bytes(case.get("stdout").unwrap());
        let Value::String(stderr) = case.get("stderr").unwrap() else {
            panic!("stderr")
        };
        let stderr = String::from_utf16(stderr).unwrap();
        assert_eq!(
            result.exit_code,
            if stderr.is_empty() { 0 } else { 1 },
            "{input:?}, {flags}"
        );
        assert_eq!(result.stdout.as_bytes(), expected, "{input:?}, {flags}");
        assert_eq!(result.stderr, stderr, "{input:?}, {flags}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn base_long_option_prefixes() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) =
        json::parse(include_bytes!("base-option-cases.json"), Default::default()).unwrap()
    else {
        panic!("cases")
    };
    for case in cases {
        let Value::String(script) = case.get("script").unwrap() else {
            panic!("script")
        };
        let Value::String(stdout) = case.get("stdout").unwrap() else {
            panic!("stdout")
        };
        let script = String::from_utf16(script).unwrap();
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&script).unwrap();
        assert_eq!(
            result.exit_code == 0,
            case.get("success") == Some(&Value::Bool(true)),
            "{script}: {result:?}"
        );
        assert_eq!(
            result.stdout,
            String::from_utf16(stdout).unwrap(),
            "{script}"
        );
        if case.get("success") == Some(&Value::Bool(false)) {
            assert_eq!(result.exit_code, 1, "{script}");
        }
        assert_eq!(result.stderr.is_empty(), result.exit_code == 0, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn checksum_base64_verification_keeps_canonical_padding_rules() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"abc",
        &Default::default(),
    ))
    .unwrap();
    for (encoded, valid) in [
        ("kAFQmDzST7DWlj99KOF/cg==", true),
        ("kAFQmDzST7DWlj99KOF/cg", false),
        ("kAFQmDzST7DWlj99KOF/ch==", false),
        ("kAFQmDzST7DWlj99KOF/cg===", false),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/sums",
            format!("MD5 (/input) = {encoded}\n").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("cksum --check /sums").unwrap();
        assert_eq!(result.exit_code, if valid { 0 } else { 1 }, "{result:?}");
        assert_eq!(result.stdout, if valid { "/input: OK\n" } else { "" });
        assert!(!result.used_typescript_bridge);
    }
}
