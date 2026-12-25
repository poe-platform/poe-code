use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn hexdump_reads_format_lines_in_option_order() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            r##"mkdir -p /work; cd /work
printf ABC >a
printf '%s\n' '' '  # ignored' '  ' '2/1 "%02x " "\n"' >formats
printf '%s\n' '2/1 "%1c" "\n"' >chars
printf '%s' '"end=%_Ax\n"' >end
printf '%s' '# only a comment' >empty
: >zero
printf '%s' '1/1 "#%02x\n"' >hash
"##,
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // Recorded util-linux output, including padding for the final partial block.
    for (options, expected) in [
        ("-f formats", "41 42\n43   \n"),
        ("-f /work/formats", "41 42\n43   \n"),
        ("-fformats", "41 42\n43   \n"),
        ("--format-file formats", "41 42\n43   \n"),
        ("--format-file=formats", "41 42\n43   \n"),
        ("--format-f=formats", "41 42\n43   \n"),
        ("-n2 -f formats", "41 42\n"),
        ("-s1 -n2 -f formats", "42 43\n"),
        (r#"-e '1/1 "%02x\n"' -f formats"#, "41\n41 42\n43\n43   \n"),
        (r#"-f formats -e '1/1 "%02x\n"'"#, "41 42\n41\n43   \n43\n"),
        (
            "-f formats -f chars -f end",
            "41 42\nAB\n43   \nC \nend=3\n",
        ),
        ("-f hash", "#41\n#42\n#43\n"),
        ("-f empty -f formats", "41 42\n43   \n"),
    ] {
        let command = format!("printf Q | hexdump {options} a");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }

    let setup = shell
        .exec(
            r#"printf '%s\r\n' '' '  # ignored' '2/1 "%02x" "\n"' >lines
printf '%s' '2/1 "%1c" "\n"' >>lines"#,
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let result = shell.exec("hexdump -f lines a").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "4142\nAB\n43  \nC \n", "")
    );

    for (file, inline) in [
        ("hexdump -f empty a", "hexdump a"),
        ("hexdump -f zero a", "hexdump a"),
        ("hd -f formats a", r#"hd -e '2/1 "%02x " "\n"' a"#),
    ] {
        let actual = shell.exec(file).unwrap();
        let expected = shell.exec(inline).unwrap();
        assert_eq!(
            (actual.exit_code, actual.stdout, actual.stderr),
            (expected.exit_code, expected.stdout, expected.stderr)
        );
        assert!(!actual.used_typescript_bridge);
    }
}

#[test]
fn hexdump_rejects_invalid_format_files_without_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(r#"printf '%s\n' '1/1 "%02x\n"' invalid >bad"#)
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (options, diagnostic) in [
        ("-f", "requires an argument"),
        ("--format-file", "requires an argument"),
        ("-f missing", "missing: No such file or directory"),
        ("-f /", "Is a directory"),
        ("-f bad", "bad format: invalid"),
        ("-n0 -f bad", "bad format: invalid"),
    ] {
        let result = shell
            .exec(&format!("printf ABC | hexdump {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert!(result.stdout.is_empty(), "{options}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn hexdump_format_files_and_streams_respect_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(r#"printf '%s' '2/1 "%02x " "\n"' >formats"#)
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let format_bytes = r#"2/1 "%02x " "\n""#.len();
    for (input_limit, output_limit, input, diagnostic) in [
        // The output budget includes three bytes from head and twelve from hexdump.
        (format_bytes, 15, b"ABC".to_vec(), None),
        (format_bytes - 1, 15, b"ABC".to_vec(), Some("maxInputBytes")),
        (format_bytes, 14, b"ABC".to_vec(), Some("maxOutputBytes")),
        (
            format_bytes,
            100,
            vec![b'A'; format_bytes + 1],
            Some("maxInputBytes"),
        ),
    ] {
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let chunks: Vec<_> = input.chunks(2).map(|chunk| Ok(chunk.to_vec())).collect();
        let command = format!("head -c{} | hexdump -f formats", format_bytes + 1);
        let result = shell.exec_with_stream(&command, chunks.into_iter());
        if let Some(diagnostic) = diagnostic {
            let error = result.unwrap_err();
            assert!(error.contains(diagnostic), "{error}");
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "41 42\n43   \n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
