use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn no_highlight_matches_recorded_upstream_html() {
    // Recorded Pandoc 3.15 output; maintained tests never invoke a reference CLI.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "pandoc -f markdown -t html --no-highlight",
            ExecOptions {
                stdin: Some("```js\nconst x = '<&>';\n```\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "<pre class=\"js\"><code>const x = &#39;&lt;&amp;&gt;&#39;;</code></pre>\n"
    );
}

#[test]
fn no_highlight_reports_the_upstream_deprecation_warning() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Keep the recorded warning separate from the rendered document assertion.
    for output in ["", "-o /result.html"] {
        let result = shell
            .exec_with_options(
                &format!("pandoc -f markdown -t html --no-highlight {output}"),
                ExecOptions {
                    stdin: Some("```js\nconst x = '<&>';\n```\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            result.stderr,
            "[WARNING] Deprecated: --no-highlight. Use --syntax-highlighting=none instead.\n"
        );
    }
}

#[test]
fn no_highlight_retains_output_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "pandoc -f markdown -t html --no-highlight";
    let options = ExecOptions {
        stdin: Some("```js\nconst x = '<&>';\n```\n".into()),
        ..Default::default()
    };
    // Each stream fits separately; their combined output exceeds this budget.
    shell.set_limits(ShellLimits {
        max_output_bytes: 100,
        ..Default::default()
    });
    assert!(
        shell
            .exec_with_options(command, options.clone())
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(Default::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(command, options, cancel)
            .unwrap_err()
            .contains("cancelled")
    );
}

#[test]
fn fenced_code_info_decodes_once_without_changing_the_code_body() {
    // Expected language tokens match the public JavaScript reader. CommonMark
    // and GFM also match Pandoc, apart from its escaped-entity double decoding.
    for (info, language) in [
        ("f&ouml;", "fö"),
        ("f&amp;ouml;", "f&ouml;"),
        (r"f\*oo", "f*oo"),
        ("&#x66;oo", "foo"),
        ("a&#32;b rest", "a"),
        (r"f\&ouml;", "f&ouml;"),
    ] {
        for from in ["commonmark", "gfm", "markdown"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let code = "x &amp; \\*";
            let result = shell
                .exec_with_options(
                    &format!("pandoc -f {from} -t json"),
                    ExecOptions {
                        stdin: Some(format!("``` {info}\n{code}\n```\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let actual = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let expected = Value::Array(vec![Value::Object(vec![
                (
                    "t".encode_utf16().collect(),
                    Value::String("CodeBlock".encode_utf16().collect()),
                ),
                (
                    "c".encode_utf16().collect(),
                    Value::Array(vec![
                        Value::Array(vec![
                            Value::String(Vec::new()),
                            Value::Array(vec![Value::String(language.encode_utf16().collect())]),
                            Value::Array(Vec::new()),
                        ]),
                        Value::String(code.encode_utf16().collect()),
                    ]),
                ),
            ])]);
            assert_eq!(actual.get("blocks"), Some(&expected), "{from}: {info}");
        }
    }
}
