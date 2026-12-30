use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn inline_multiline_anchors_use_nul_record_boundaries_without_u() {
    for redirected in [false, true] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        // Numbered records and replacements recorded against ripgrep 16.0.0.
        // Reuse the shell while changing, emptying and restoring its input.
        for (input, numbered, replaced, count) in [
            ("b\nc\0b\0", "2:b\0", "2:<b>\0", "1"),
            ("skip\0b\né\0b\0", "3:b\0", "3:<b>\0", "1"),
            ("b\nc\0c\nb\0", "", "", ""),
            ("", "", "", ""),
            ("b\nc\0b\0", "2:b\0", "2:<b>\0", "1"),
        ] {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for pattern in ["(?m:^b$)", "(?m)^b$", "^b$"] {
                for (args, expected) in [("", numbered), ("-r '<$0>'", replaced), ("-c", count)] {
                    let command = format!("rg -a --null-data -n {args} '{pattern}'");
                    let (command, options) = if redirected {
                        (format!("{command} < /input"), ExecOptions::default())
                    } else {
                        (
                            command,
                            ExecOptions {
                                stdin: Some(input.into()),
                                ..Default::default()
                            },
                        )
                    };
                    let result = shell.exec_with_options(&command, options).unwrap();
                    assert!(!result.used_typescript_bridge, "{command}");
                    assert_eq!(result.stderr, "", "{command}");
                    assert_eq!(
                        result.exit_code,
                        i32::from(expected.is_empty()),
                        "{command} on {input:?}"
                    );
                    // Count terminators are a separate compatibility issue. Check
                    // the numeric value without recording the old LF as upstream.
                    let stdout = if args == "-c" {
                        result.stdout.trim_end_matches(['\n', '\0'])
                    } else {
                        result.stdout.as_str()
                    };
                    assert_eq!(stdout, expected, "{command} on {input:?}");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            fs.as_ref(),
                            b"/input",
                            &Default::default(),
                        ))
                        .unwrap(),
                        input.as_bytes(),
                        "{command}"
                    );
                }
            }
        }
        // Start/end-only anchors must not match at an embedded LF. Literal and
        // dotall matching retain their behavior within the same NUL record.
        for (input, args, expected) in [
            ("c\nb\0b\nc\0", "--null-data '(?m:^b)'", "2:b\nc\0"),
            ("c\nb\0b\nc\0", "--null-data '(?m:b$)'", "1:c\nb\0"),
            ("b\nc\0b\0", "--null-data b", "1:b\nc\02:b\0"),
            ("b\nc\0b\0", "--null-data '(?s:b.c)'", "1:b\nc\0"),
            ("b\nc\0b\0", "--null-data 'b.c'", ""),
            ("b\nc\nb\n", "'(?m:^b$)'", "1:b\n3:b\n"),
            ("b\nc\nb\n", "'(?m)^b$'", "1:b\n3:b\n"),
        ] {
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let command = format!("rg -a -n {args}");
            let (command, options) = if redirected {
                (format!("{command} < /input"), ExecOptions::default())
            } else {
                (
                    command,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
            };
            let result = shell.exec_with_options(&command, options).unwrap();
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (i32::from(expected.is_empty()), expected, ""),
                "{command} on {input:?}"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(fs.as_ref(), b"/input", &Default::default(),))
                    .unwrap(),
                input.as_bytes(),
                "{command}"
            );
        }
    }
}

#[test]
fn explicit_multiline_anchors_keep_lf_boundaries_inside_nul_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Published-command cases, including the distinct -x whole-record profile.
    for (input, args, expected) in [
        ("b\nc\0", "'^b$'", "1:b\nc\0"),
        ("b\nc\0", "'(?m:^b$)'", "1:b\nc\0"),
        ("b\nc\0", "-r '$0' '^b$'", "1:b\nc\0"),
        ("b\né\0", "'^b$'", "1:b\né\0"),
        ("b\nc\0é\0", "'^b$'", "1:b\nc\0"),
        ("b\nc\0é", "'^b$'", "1:b\nc\0"),
        ("b\nc\0é\0", "-m1 '^b$'", "1:b\nc\0"),
        ("b\nc\0", "-x b", ""),
        ("b\nc\0", "'b$|()'", "1:b\nc\0"),
    ] {
        let command = format!("rg --null-data -Un {args}");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (i32::from(expected.is_empty()), expected, ""),
            "{command} on {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
