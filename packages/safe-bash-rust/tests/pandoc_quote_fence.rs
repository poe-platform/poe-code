use mcp_protocol_rust::json;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn quoted_eof_fences_match_recorded_pandoc_3_15() {
    // Original upstream Pandoc 3.15; shared with both TypeScript storage paths.
    let json::Value::Array(cases) = json::parse(
        include_bytes!("../../safe-bash-command-pandoc/src/fixtures/commonmark-quote-eof.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected recorded cases");
    };
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for from in ["commonmark", "gfm"] {
        for case in &cases {
            let json::Value::String(source) = case.get("source").unwrap() else {
                panic!("expected recorded source");
            };
            let source = String::from_utf16(source).unwrap();
            let output = shell
                .exec_with_options(
                    &format!("pandoc -f {from} -t json"),
                    ExecOptions {
                        stdin: Some(source.clone()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(output.exit_code, 0, "{}", output.stderr);
            assert!(output.stderr.is_empty());
            assert!(!output.used_typescript_bridge);
            let actual = json::parse(output.stdout.as_bytes(), Default::default()).unwrap();
            assert_eq!(
                actual.get("blocks"),
                case.get("blocks"),
                "{from}: {source:?}"
            );
            assert_eq!(actual.get("meta"), Some(&json::Value::Object(vec![])));
        }
    }
}

#[test]
fn quoted_fences_match_recorded_pandoc_3_15() {
    // Original upstream Pandoc 3.15, CommonMark 0.31.2 example 128.
    let cases = [
        ("> ```\n> aaa\n\nbbb\n", "aaa"),
        ("> ```\n> aaa\n>\n>\n\nbbb\n", "aaa\n\n"),
        ("> ```\n> aaa\n>\n> ```\n\nbbb\n", "aaa\n"),
        ("> ```\n\nbbb\n", ""),
    ];
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (source, literal) in cases {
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
        let expected = format!(
            r#"{{"meta":{{}},"blocks":[{{"t":"BlockQuote","c":[{{"t":"CodeBlock","c":[["",[],[]],{}]}}]}},{{"t":"Para","c":[{{"t":"Str","c":"bbb"}}]}}]}}"#,
            json::stringify(&json::Value::String(literal.encode_utf16().collect()))
        );
        let expected = json::parse(expected.as_bytes(), Default::default()).unwrap();
        assert_eq!(actual.get("blocks"), expected.get("blocks"), "{source:?}");
        assert_eq!(actual.get("meta"), expected.get("meta"));
    }
}
