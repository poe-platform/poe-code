use mcp_protocol_rust::json;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn commonmark_destinations_preserve_pandoc_ast_text() {
    let cases = [
        // Recorded original Pandoc 3.15, CommonMark example 603.
        (
            "<https://example.com?find=\\*>\n",
            r#"[{"t":"Para","c":[{"t":"Link","c":[["",[],[]],[{"t":"Str","c":"https://example.com?find=\\*"}],["https://example.com?find=\\*",""]]}]}]"#,
        ),
        (
            r#"[link](<é space "quote" \x%20%5C>)"#,
            r#"[{"t":"Para","c":[{"t":"Link","c":[["",[],[]],[{"t":"Str","c":"link"}],["é space \"quote\" \\x%20%5C",""]]}]}]"#,
        ),
        (
            "[link][ref]\n\n[ref]: <é space &quot;quote&quot; \\x%20%5C>",
            r#"[{"t":"Para","c":[{"t":"Link","c":[["",[],[]],[{"t":"Str","c":"link"}],["é space \"quote\" \\x%20%5C",""]]}]}]"#,
        ),
        (
            r#"![image](<é space &quot;quote&quot; \x%20%5C>)"#,
            r#"[{"t":"Para","c":[{"t":"Image","c":[["",[],[]],[{"t":"Str","c":"image"}],["é space \"quote\" \\x%20%5C",""]]}]}]"#,
        ),
        (
            r#"[link](a\*b&amp;c%20d)"#,
            r#"[{"t":"Para","c":[{"t":"Link","c":[["",[],[]],[{"t":"Str","c":"link"}],["a*b&c%20d",""]]}]}]"#,
        ),
    ];
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (source, expected) in cases {
        let output = shell
            .exec_with_options(
                "pandoc -f commonmark -t json",
                ExecOptions {
                    stdin: Some(source.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(output.exit_code, 0, "{}", output.stderr);
        assert!(!output.used_typescript_bridge);
        let actual = json::parse(output.stdout.as_bytes(), Default::default()).unwrap();
        let expected = json::parse(expected.as_bytes(), Default::default()).unwrap();
        assert_eq!(actual.get("blocks"), Some(&expected), "{source:?}");
        assert_eq!(
            actual.get("meta"),
            Some(&json::parse(b"{}", Default::default()).unwrap())
        );
    }
}


#[test]
fn html_writer_escapes_destinations_after_commonmark_reading() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() },
    );
    for (source, expected) in [
        (r#"[link](<https://example.test/é a?x="q"&y=%20>)"#,
         "<p><a href=\"https://example.test/é%20a?x=%22q%22&amp;y=%20\">link</a></p>\n"),
        (r#"![image](<é a"b%20.png>)"#,
         "<p><img src=\"é%20a%22b%20.png\" alt=\"image\" /></p>\n"),
    ] {
        let output = shell.exec_with_options("pandoc -f commonmark -t html5", ExecOptions {
            stdin: Some(source.into()), ..Default::default()
        }).unwrap();
        assert_eq!(output.exit_code, 0, "{}", output.stderr);
        assert!(!output.used_typescript_bridge);
        assert_eq!(output.stdout, expected);
    }
}
