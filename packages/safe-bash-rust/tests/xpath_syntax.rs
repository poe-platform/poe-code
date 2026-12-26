use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn xpath_comment_nodes_and_spaced_predicates_match_published_results() {
    let (mut shell, _) = Shell::with_memory_fs();
    let input = r#"<!--before--><r a="attr">text<!--inside--><a n="2"/><a n="4"/><?pi data?></r><!--after-->"#;
    let mut failures = Vec::new();
    // Recorded published runtime results, including malformed-query controls.
    for (query, status, output, error) in [
        (
            " //comment()",
            0,
            "<!--before-->\n<!--inside-->\n<!--after-->\n",
            "",
        ),
        ("count(//comment())", 0, "3\n", ""),
        ("string(/comment()[1])", 0, "before\n", ""),
        ("count(/r/comment())", 0, "1\n", ""),
        ("count(/r/attribute::comment())", 0, "0\n", ""),
        ("count(/r/namespace::comment())", 0, "0\n", ""),
        ("count(/r/self::comment())", 0, "0\n", ""),
        ("count(//a[comment()])", 0, "0\n", ""),
        ("count( /r / a [ position() = last() ] )", 0, "1\n", ""),
        ("count(/r/a [1] [position() = last()])", 0, "1\n", ""),
        ("count(/r/a\t[ @n = 4 ])", 0, "1\n", ""),
        ("count(/r/a [1]) + count(/r/a [2])", 0, "2\n", ""),
        (
            "//comment(1)",
            10,
            "",
            "xmllint: unsupported XPath syntax at offset 10\n",
        ),
        (
            "//a [1",
            10,
            "",
            "xmllint: unsupported XPath syntax at offset 6\n",
        ),
        (
            "count(/r/a [1]) trailing",
            10,
            "",
            "xmllint: unsupported XPath predicate at offset 24\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xmllint --xpath '{query}' -"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (status, output, error)
        {
            failures.push(format!(
                "{query}: {result:?}; expected {status} {output:?} {error:?}"
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
