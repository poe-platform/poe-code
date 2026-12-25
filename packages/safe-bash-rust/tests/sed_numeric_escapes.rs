use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_numeric_and_control_escapes_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 results. No reference process or host files at test time.
    for (script, input, expected) in [
        (r"s/a/\x26/", b"a\n".as_slice(), b"&\n".as_slice()),
        (r"s/a/\x26/", b"a\x01\n", b"&\x01\n"),
        (r"s/a/\o046/", b"a\x01\n", b"&\x01\n"),
        (r"s/a/\d038/", b"a\x01\n", b"&\x01\n"),
        (r"s/a/\cA/", b"a\x01\n", b"\x01\x01\n"),
        (r"s/\x61/X/", b"a\x01\n", b"X\x01\n"),
        (r"s/\o141/X/", b"a\x01\n", b"X\x01\n"),
        (r"s/\d097/X/", b"a\x01\n", b"X\x01\n"),
        (r"s/\cA/X/", b"a\x01\n", b"aX\n"),
        (r"s/a/\x5c1\x26&/", b"a\n", b"\\1&a\n"),
        (r"s/a/\c&/", b"a\n", b"f\n"),
        (r"s/a/\x\o\d/", b"a\n", b"xod\n"),
        (r"s/a/\x414\o1014\d0654/", b"a\n", b"A4A4A4\n"),
        (r"s/a/\o777\d999/", b"a\n", b"\xff\xe7\n"),
        (r"s/\x2e/X/g", b"a.b\n", b"XXX\n"),
        (r"s/\x5c\x2e/X/g", b"a.b\n", b"aXb\n"),
        (r"s/[\x61-\x63]/X/g", b"abcd\n", b"XXXd\n"),
        (r"s/a/\x00\xff\xc3\xa9/", b"a\n", b"\0\xff\xc3\xa9\n"),
        (r"s/\x00\xff/X/", b"\0\xff\n", b"X\n"),
        (r"s/\xc3\xa9/X/", b"\xc3\xa9\n", b"X\n"),
        (r"s/a/\c/", b"a\n", b"\\\n"),
        (r"s/a/\c\\/", b"a\n", b"\x1c\n"),
        (r"s/a/\a\f\n\r\t\v/", b"a\n", b"\x07\x0c\n\r\t\x0b\n"),
        (r"s/a/\ca\cz\c?\c@/", b"a\n", b"\x01\x1a\x7f\0\n"),
        (r"s/a/\x41/2g", b"aaaa\n", b"aAAA\n"),
        (r"s/\\x61/X/", b"\\x61 a\n", b"X a\n"),
        (r"s/a/\\x26/", b"a\n", b"\\x26\n"),
        (r"s/a/\x4Z\o8\dX/", b"a\n", b"\x04Zo8dX\n"),
    ] {
        for flags in ["", "-E"] {
            for locale in ["C", "C.UTF-8"] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec_with_options(
                        &format!("sed {flags} '{script}'"),
                        ExecOptions {
                            stdin: Some(bytes_to_stream_string(input)),
                            env: [("LC_ALL".into(), locale.into())].into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{flags} {script}: {result:?}");
                assert_eq!(result.stderr, "", "{locale} {flags} {script}");
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    stream_string_to_bytes(&result.stdout),
                    expected,
                    "{locale} {flags} {script}"
                );
            }
        }
    }
}

#[test]
fn sed_numeric_escapes_preserve_substitution_controls() {
    for (command, input, expected) in [
        (r"sed 's/\x5c\x28a\x5c\x29/[\1]/'", "a\n", "[a]\n"),
        (r"sed -E 's/\x28a\x29/[\1]/'", "a\n", "[a]\n"),
        (r"sed 's/\(a\)/\U\1\E\&\\\x26/'", "a\n", "A&\\&\n"),
        (r"sed -n '/\x61/p'", "a\nb\n", "a\n"),
        (r"sed -n '\;\o141;p'", "a\nb\n", "a\n"),
        (r"sed -n '/\cA/p'", "a\x01\nb\n", "a\x01\n"),
        (r"sed -n 's/\x61/X/2gp'", "aaaa\n", "aXXX\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{command}");
    }
}
