use mcp_protocol_rust::json;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn commonmark_spaces_match_recorded_pandoc_3_15() {
    // Original upstream Pandoc 3.15, CommonMark 0.31.2 example 13.
    let cases = [
        (
            "\\\t\\A\\a\\ \\3\\φ\\«\n",
            r#"[{"t":"Para","c":[{"t":"Str","c":"\\"},{"t":"Space"},{"t":"Str","c":"\\A\\a\\"},{"t":"Space"},{"t":"Str","c":"\\3\\φ\\«"}]}]"#,
        ),
        (
            "*a   b* [c   d](url) `e   f`  \ng\\\nh\ni\n\n```\nj   k\n```\n",
            r#"[{"t":"Para","c":[{"t":"Emph","c":[{"t":"Str","c":"a"},{"t":"Space"},{"t":"Str","c":"b"}]},{"t":"Space"},{"t":"Link","c":[["",[],[]],[{"t":"Str","c":"c"},{"t":"Space"},{"t":"Str","c":"d"}],["url",""]]},{"t":"Space"},{"t":"Code","c":[["",[],[]],"e   f"]},{"t":"LineBreak"},{"t":"Str","c":"g"},{"t":"LineBreak"},{"t":"Str","c":"h"},{"t":"SoftBreak"},{"t":"Str","c":"i"}]},{"t":"CodeBlock","c":[["",[],[]],"j   k"]}]"#,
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
