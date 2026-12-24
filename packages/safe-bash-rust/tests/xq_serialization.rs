use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xq_xml_output_matches_recorded_upstream_results() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded kislyuk/yq xq 3.4.3, xmltodict 1.1.1, jq 1.8.2 results.
    for (input, expected) in [
        (
            "<r><a>1</a><a>2</a></r>",
            "<r>\n  <a>1</a>\n  <a>2</a>\n</r>\n",
        ),
        ("<r id=\"1\">text</r>", "<r id=\"1\">text</r>\n"),
        ("<r>&lt;&amp;&gt;</r>", "<r>&lt;&amp;&gt;</r>\n"),
    ] {
        for option in ["-x", "--xml-output"] {
            let result = shell
                .exec(&format!("printf '%s' '{input}' | xq {option} ."))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{option} {input}: {}", result.stderr);
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn xq_serializes_filtered_values_and_virtual_file_output() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (command, expected) in [
        (
            "printf '<r><a>1</a><a>2</a></r>' | xq -x '{out: {item: .r.a}}'",
            "<out>\n  <item>1</item>\n  <item>2</item>\n</out>\n",
        ),
        (
            "printf '<r/>' | xq -x '{r: {\"@id\": \"<&>\\\"\\n\\t\\r\", \"#text\": \"<&>\\\"\"}}'",
            "<r id=\"&lt;&amp;&gt;&quot;&#10;&#9;&#13;\">&lt;&amp;&gt;\"</r>\n",
        ),
        ("printf '<r/>' | xq -x .", "<r></r>\n"),
        (
            "printf '<r/>' | xq -x '{r: true}, {r: 42}'",
            "<r>true</r>\n<r>42</r>\n",
        ),
        ("printf '<r/>' | xq -x empty", ""),
        (
            "printf '<r>input</r>' > /input.xml; xq --xml-output '{out: .r}' /input.xml > /output.xml; cat /output.xml",
            "<out>input</out>\n",
        ),
        (
            "printf '<r/>' | xq -x --arg value -x '{r: $value}'",
            "<r>-x</r>\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xq_xml_output_is_bounded_and_does_not_enable_xml_in_jq() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    let error = shell
        .exec("printf '<r/>' | xq -x '{r: (\"&\" * 100)}'")
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    let result = shell.exec("printf '<r>ok</r>' | xq -x .").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "<r>ok</r>\n");
    let result = shell.exec("jq -nx .").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("unsupported option"));
}

#[test]
fn xq_rejects_values_that_cannot_be_serialized_as_xml() {
    let (mut shell, _) = Shell::with_memory_fs();
    for filter in [
        ".r",
        "{\"@r\": 1}",
        "{r: {\"bad name\": 1}}",
        "{r: \"\\u0000\"}",
    ] {
        let result = shell
            .exec(&format!("printf '<r>text</r>' | xq -x '{filter}'"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{filter}: {result:?}");
        assert_eq!(result.stdout, "", "{filter}");
        assert!(
            result.stderr.starts_with("xq: "),
            "{filter}: {}",
            result.stderr
        );
    }
}
