use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn tables_interrupt_paragraphs_at_the_header() {
    for (flags, expected) in [
        ("", "first\n\n| a | b |\n|---|---|\n"),
        ("'P:'", "first\n"),
        ("':-: * :-:'", "| a | b |\n|---|---|\n"),
        (
            "-o json",
            r#"{"items":[{"document":[{"paragraph":"first"},{"table":{"alignments":["none","none"],"rows":[["a","b"]]}}]}]}"#,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("mdq {flags}"),
                ExecOptions {
                    stdin: Some("first\n| a | b |\n| - | - |".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stdout, expected, "{flags}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn plain_selected_inlines_share_a_line_but_html_keeps_block_spacing() {
    for (input, flags, expected) in [
        ("[yes](q) [cell](c)", "'[]()'", "yescell\n"),
        ("[yes](q) [cell](c)", "--br '[]()'", "yescell\n"),
        ("![yes](q) ![cell](c)", "'![]()'", "yescell\n"),
        ("<b>x</b>", "'</>'", "<b>\n</b>\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("mdq -o plain {flags}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stdout, expected, "{flags}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn replacement_offsets_include_earlier_utf8_byte_changes() {
    for (input, query, expected) in [
        ("a**b**c", "P: !s/()/x/", "xa**xb**xcx\n"),
        ("α**β**γ", "P: !s/()/x/", "xα**xβ**xγx\n"),
        ("α**β**γ", "P: !s/./😀/", "😀**😀**😀\n"),
        ("_abc_ **abc** ~~abc~~", "P: !s/abc/A/", "_A_ **A** ~~A~~\n"),
        ("`ab`", "P: !s/()/x/", "`xaxb`x\n"),
        ("aé [é](u) é", "P: !s/é/X/", "aX [X][1] X\n\n[1]: u\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("mdq '{query}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {query}: {result:?}");
        assert_eq!(result.stdout, expected, "{input}: {query}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
    for (format, expected) in [
        ("plain", "aX X X\n"),
        (
            "json",
            r#"{"items":[{"paragraph":"aX [X][1] X"}],"links":{"1":{"url":"u"}}}"#,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("mdq -o {format} 'P: !s/é/X/'"),
                ExecOptions {
                    stdin: Some("aé [é](u) é".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{format}: {result:?}");
        assert_eq!(result.stdout, expected, "{format}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn crlf_regex_flags_control_dots_and_scoped_line_anchors() {
    for (pattern, expected) in [
        ("(?mR)a", "X\rb\r\nc\nd\n"),
        ("(?R).", "X\rX\r\nX\nX\n"),
        ("(?sR).", "XXXXXXXX\n"),
        ("(?mR)^", "Xa\rXb\r\nXc\nXd\n"),
        ("(?mR)$", "aX\rbX\r\ncX\ndX\n"),
        ("(?mR)^b$", "a\rX\r\nc\nd\n"),
        ("(?mR)(?-R:$)", "a\rb\rX\ncX\ndX\n"),
        ("(?R)^", "Xa\rb\r\nc\nd\n"),
        ("(?R)$", "a\rb\r\nc\ndX\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("mdq 'P: !s/{pattern}/X/'"),
                ExecOptions {
                    stdin: Some("a&#13;b&#13;&#10;c\nd".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{pattern}: {result:?}");
        assert_eq!(result.stdout, expected, "{pattern}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
