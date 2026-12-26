use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};

#[test]
fn select_rejects_the_first_unequal_record_and_preserves_output() {
    // First case recorded from xan 0.62.0-rc.2 release commit
    // 402b12355c991033e2bc275ac08564e4f57b8963. No native tool is run here.
    for (args, input, stdout, record, offset, fields) in [
        ("n", "name,n\na\nb,2,3\n", "n\n", 2, 7, 1),
        ("n", "name,n\na,1\nb,2,3\nc,4\n", "n\n1\n", 3, 11, 3),
        ("-n 1", "a,1\nb\nc,3\n", "1\n", 2, 4, 1),
        ("n", "name,n\n\"é\n猫\",1\nb", "n\n1\n", 3, 18, 1),
        ("-d ';' n", "name;n\na;1\nb;2;3", "n\n1\n", 3, 11, 3),
        (
            "-e 'n as value'",
            "name,n\na,1\nb\n",
            "value\n1\n",
            3,
            11,
            1,
        ),
    ] {
        let mut shell = Shell::new(
            std::sync::Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("xan select {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, stdout, "{args}: {result:?}");
        assert_eq!(
            result.stderr,
            format!(
                "xan select: CSV error: record {record} (byte: {offset}): found record with {fields} fields, but the previous record has 2 fields\n"
            )
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn select_keeps_partial_output_in_the_virtual_output_file() {
    for (selection, header) in [("n", "n"), ("-e 'n as value'", "value")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("xan select {selection} -o selected.csv"),
                ExecOptions {
                    stdin: Some("name,n\na,1\nb\nc,3\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "xan select: CSV error: record 3 (byte: 11): found record with 1 fields, but the previous record has 2 fields\n"
        );
        assert_eq!(
            shell.exec("cat selected.csv").unwrap().stdout,
            format!("{header}\n1\n")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn select_accepts_equal_width_records_with_quoted_delimiters_and_blank_lines() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "xan select n",
            ExecOptions {
                stdin: Some("\u{feff}name,n\r\n\r\n\"a,b\",1\r\n\"a\"\"b\",\r\n\"a\nb\",3".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "n\n1\n\"\"\n3\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
