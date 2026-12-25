use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn hexdump_custom_char_preserves_bytes_and_padding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // The first two cases record util-linux 2.39.3 C-locale output.
    for (command, expected) in [
        (
            r#"printf '\200A\n' | LC_ALL=C hexdump -e '4/1 "%c" "\n"'"#,
            b"\x80A\n\n".as_slice(),
        ),
        (
            r#"printf '\200\000' | LC_ALL=C hexdump -e '1/1 "%c"'"#,
            b"\x80\0".as_slice(),
        ),
        (
            r#"printf '\200\377' | LC_ALL=C hexdump -e '1/1 "[%3c]"'"#,
            b"[  \x80][  \xff]".as_slice(),
        ),
        (
            r#"printf '\200\377' | LC_ALL=C hexdump -e '1/1 "[%-3c]"'"#,
            b"[\x80  ][\xff  ]".as_slice(),
        ),
        (
            r#"printf '\200A\n' | LC_ALL=C hexdump -e '4/1 "[%2c]"'"#,
            b"[ \x80][ A][ \n][  ]".as_slice(),
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
        assert!(!result.used_typescript_bridge, "{command}");
    }

    let input: String = (0..=255).map(|byte| format!("\\{byte:03o}")).collect();
    let result = shell
        .exec(&format!(
            r#"printf '{input}' | LC_ALL=C hexdump -v -e '1/1 "%c"'"#
        ))
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        stream_string_to_bytes(&result.stdout),
        (0..=255).collect::<Vec<u8>>()
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn hexdump_custom_char_preserves_stream_output_limits() {
    for (output_limit, error) in [(4, None), (3, Some("maxOutputBytes"))] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [("LC_ALL".into(), "C".into())].into(),
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            r#"hexdump -e '4/1 "%c" "\n"'"#,
            [Ok(vec![0x80]), Ok(vec![b'A']), Ok(vec![b'\n'])].into_iter(),
        );
        if let Some(error) = error {
            let actual = result.expect_err(error);
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(stream_string_to_bytes(&result.stdout), b"\x80A\n\n");
            assert!(!result.used_typescript_bridge);
        }
    }
}
