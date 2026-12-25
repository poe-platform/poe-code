use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

const SOURCE: &str = "#include <stdio.h>\nint main(void) { puts(\"hi\"); return 0; }\n";

#[test]
fn c_source_matches_recorded_file_5_45_results() {
    // Recorded file/libmagic 5.45 outputs for this extensionless C source.
    // Native tools are not needed to run these regressions.
    for (args, expected) in [
        ("-b", "C source, ASCII text\n"),
        ("-bi", "text/x-c; charset=us-ascii\n"),
    ] {
        let (base, _) = Shell::with_memory_fs();
        let mut shell = Shell::new(
            base.fs().clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.exec(&format!("printf '%s' '{SOURCE}' >a")).unwrap();
        for operand in ["a", "- <a"] {
            let output = shell.exec(&format!("file {args} {operand}")).unwrap();
            assert_eq!(output.exit_code, 0, "{args} {operand}: {output:?}");
            assert_eq!(output.stdout, expected, "{args} {operand}");
            assert_eq!(output.stderr, "");
            assert!(!output.used_typescript_bridge);
        }
    }
}

#[test]
fn c_source_detection_is_bounded_and_preserves_exclusions() {
    for (content, args, expected) in [
        (SOURCE.to_owned(), "", "text/x-c; charset=us-ascii\n"),
        (
            "#include \"header.h\"\n".to_owned(),
            "",
            "text/x-c; charset=us-ascii\n",
        ),
        (
            "Discuss #include <stdio.h> here.\n".to_owned(),
            "",
            "text/plain; charset=us-ascii\n",
        ),
        (
            format!("{}\n{SOURCE}", " ".repeat(8192)),
            "",
            "text/plain; charset=us-ascii\n",
        ),
        // The byte boundary can fall inside a UTF-8 character.
        (
            format!("{}é\n{SOURCE}", " ".repeat(8191)),
            "",
            "text/plain; charset=utf-8\n",
        ),
        (
            SOURCE.to_owned(),
            "-Pbytes=7",
            "text/plain; charset=us-ascii\n",
        ),
        (
            SOURCE.to_owned(),
            "-e soft",
            "text/plain; charset=us-ascii\n",
        ),
        (
            SOURCE.to_owned(),
            "-e text",
            "application/octet-stream; charset=us-ascii\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let output = shell
            .exec_with_stream(
                &format!("file -bi {args} -"),
                [Ok(content.into_bytes())].into_iter(),
            )
            .unwrap();
        assert_eq!(output.exit_code, 0, "{args}: {output:?}");
        assert_eq!(output.stdout, expected, "{args}");
        assert_eq!(output.stderr, "");
        assert!(!output.used_typescript_bridge);
    }
}

#[test]
fn c_source_detection_preserves_resource_limits() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let error = shell
            .exec_with_stream("file -bi -", [Ok(SOURCE.as_bytes().to_vec())].into_iter())
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}
