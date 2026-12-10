use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

// Expected YAML spellings checked against Mike yq 4.54.3.
#[test]
fn yq_yaml_escapes_preserve_values_and_keys() {
    for (code, escaped) in [
        (0, "\\0"),
        (1, "\\x01"),
        (7, "\\a"),
        (8, "\\b"),
        (9, "\\t"),
        (10, "\\n"),
        (11, "\\v"),
        (12, "\\f"),
        (13, "\\r"),
        (27, "\\e"),
        (31, "\\x1F"),
        (127, "\\x7F"),
        (128, "\\x80"),
        (133, "\\N"),
        (159, "\\x9F"),
        (0x2028, "\\L"),
        (0x2029, "\\P"),
        (0xfeff, "\\uFEFF"),
        (0xfffe, "\\uFFFE"),
        (0xffff, "\\uFFFF"),
        (0x1f600, "\\U0001F600"),
        (0x10ffff, "\\U0010FFFF"),
    ] {
        let value = format!("a{}b", char::from_u32(code).unwrap());
        let scalar = format!("\"a\\U{code:08X}b\"");
        let expected = format!("\"a{escaped}b\"");
        let (mut shell, _) = Shell::with_memory_fs();
        for (input, output) in [
            (scalar.clone(), expected.clone()),
            (format!("a: {scalar}"), format!("a: {expected}")),
            (
                format!("{scalar}: 1"),
                if matches!(code, 10 | 13 | 133 | 0x2028 | 0x2029) {
                    format!("? {expected}\n: 1")
                } else {
                    format!("{expected}: 1")
                },
            ),
            (format!("a:\n  - {scalar}"), format!("a:\n  - {expected}")),
        ] {
            let result = shell
                .exec_with_options(
                    "yq --unwrapScalar=false .",
                    ExecOptions {
                        stdin: Some(format!("{input}\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "U+{code:04X}: {result:?}");
            assert_eq!(result.stdout, format!("{output}\n"), "U+{code:04X}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        for (command, expected) in [
            ("yq --unwrapScalar=false .a", format!("{expected}\n")),
            ("yq -0 --unwrapScalar=false .a", format!("{expected}\0")),
            ("yq .a", format!("{value}\n")),
        ] {
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(format!("a: {scalar}\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected, "U+{code:04X}: {command}");
        }
    }
}

#[test]
fn yq_saved_yaml_escapes_round_trip() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.yml",
        b"a: \"a\\Nb\"\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i . /doc.yml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/doc.yml", &Default::default())).unwrap(),
        b"a: \"a\\Nb\"\n"
    );
    let result = shell.exec("yq .a /doc.yml").unwrap();
    assert_eq!(result.stdout, "a\u{85}b\n");
    for (value, escaped) in [
        ("a\u{7f}b", "a\\x7Fb"),
        ("a\u{feff}b", "a\\uFEFFb"),
        ("a😀b", "a\\U0001F600b"),
    ] {
        let result = shell
            .exec_with_options(
                "yq .",
                ExecOptions {
                    stdin: Some(format!("a: {value}\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("a: \"{escaped}\"\n"));
    }
}
