use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn xpath_preserves_document_nodes() {
    for (xml, query, expected) in [
        ("<r/>", "count(//.)", "2\n"),
        ("<!--before--><r/>", "count(//.)", "3\n"),
        ("<r/><?after done?>", "count(//.)", "3\n"),
        ("<!--before--><r/><?after done?>", "count(//.)", "4\n"),
        ("<r><!--inside--><?pi body?></r>", "count(//.)", "4\n"),
        (
            "<?xml version=\"1.0\"?><!--a--><?b c?><r/><!--d--><?e f?>",
            "count(//.)",
            "6\n",
        ),
        (
            "<!--a--><?b c?><r/><!--d--><?e f?>",
            "count(/node()/parent::node())",
            "1\n",
        ),
        (
            "<!--a--><?b c?><r/><!--d--><?e f?>",
            "count(/descendant::node())",
            "5\n",
        ),
        (
            "<!--a--><?b c?><r/><!--d--><?e f?>",
            "/node()",
            "<!--a-->\n<?b c?>\n<r/>\n<!--d-->\n<?e f?>\n",
        ),
        ("<!--a--><?b c?><r/><!--d--><?e f?>", "/r", "<r/>\n"),
        (
            "<!--a--><r/><?b c?>",
            "/",
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!--a-->\n<r/>\n<?b c?>\n\n",
        ),
        (
            "<!--a--><?b c?><r/><!--d--><?e f?>",
            "/r/preceding-sibling::node()[1]",
            "<?b c?>\n",
        ),
        (
            "<!--a--><?b c?><r/><!--d--><?e f?>",
            "/r/following-sibling::node()[1]",
            "<!--d-->\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("xmllint --xpath '{query}' -"),
                ExecOptions {
                    stdin: Some(xml.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{xml}: {query}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn root_xpath_does_not_accept_missing_path_steps() {
    let (mut shell, _) = Shell::with_memory_fs();
    for query in ["//", "/r/", "/ |", ""] {
        let result = shell
            .exec_with_options(
                &format!("xmllint --xpath '{query}' -"),
                ExecOptions {
                    stdin: Some("<r/>".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 10, "{query}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}


#[test]
fn empty_xpath_sets_keep_the_current_native_status() {
    let (mut shell, _) = Shell::with_memory_fs();
    for query in ["//missing", "//@id/child::node()", "(//r)[0]"] {
        let result = shell
            .exec_with_options(
                &format!("xmllint --xpath '{query}' -"),
                ExecOptions {
                    stdin: Some("<r id=\"a\"/>".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        // libxml2 2.15.4 distinguishes an empty result from an invalid query (10).
        assert_eq!(result.exit_code, 11, "{query}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "xmllint: XPath set is empty\n");
        assert!(!result.used_typescript_bridge);
    }
}
