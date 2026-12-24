use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn xq_wraps_selected_scalar_in_xml_root() {
    // Recorded kislyuk/yq xq 3.4.3 + xmltodict 1.1.1 + jq 1.8.2 output.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("printf '<r><a>v</a></r>' | xq -x --xml-root root .r.a")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "<root>v</root>\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn xq_xml_root_preserves_selected_objects_arrays_and_escaping() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (filter, expected) in [
        (".r", "<root>\n  <a>one</a>\n  <a>two</a>\n</root>\n"),
        (".r.a", "<root>one</root><root>two</root>\n"),
        (".r.a[]", "<root>one</root>\n<root>two</root>\n"),
        ("null", "<root></root>\n"),
        ("false", "<root>false</root>\n"),
        ("-1", "<root>-1</root>\n"),
        ("[]", "\n"),
        ("empty", ""),
        (
            r##"{"@id":"<&>\"\n\t\r", "#text":"<&>é"}"##,
            "<root id=\"&lt;&amp;&gt;&quot;&#10;&#9;&#13;\">&lt;&amp;&gt;é</root>\n",
        ),
    ] {
        for option in ["--xml-root root", "--xml-root=root"] {
            let command =
                format!("printf '<r><a>one</a><a>two</a></r>' | xq -x {option} '{filter}'");
            let result = shell.exec(&command).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!(result.stderr, "", "{command}");
        }
    }
}

#[test]
fn xq_xml_root_respects_option_operands_and_output_mode() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (arguments, expected) in [
        ("-x --xml-root first --xml-root=last .r", "<last>v</last>\n"),
        ("--xml-root root -r .r", "v\n"),
        ("-x --xml-root résultat .r", "<résultat>v</résultat>\n"),
        (
            "-x --xml-root root --arg value --xml-root '$value'",
            "<root>--xml-root</root>\n",
        ),
        ("-x --xml-root root -- .r", "<root>v</root>\n"),
    ] {
        let result = shell
            .exec(&format!("printf '<r>v</r>' | xq {arguments}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{arguments}: {result:?}");
        assert_eq!(result.stdout, expected, "{arguments}");
        assert_eq!(result.stderr, "", "{arguments}");
    }
    let result = shell.exec("printf '<r>v</r>' > /--xml-root; xq -x --xml-root root .r -- --xml-root > /output; cat /output").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "<root>v</root>\n");
    assert_eq!(result.stderr, "");
    let result = shell.exec("jq -n --xml-root root .").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stderr.contains("unsupported option"));
    let result = shell
        .exec("printf '<r/>' | xq -xe --xml-root root false")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "<root>false</root>\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn xq_xml_root_rejects_missing_and_invalid_element_names() {
    let (mut shell, _) = Shell::with_memory_fs();
    for arguments in ["--xml-root", "--xml-root=", "--xml-root ''"] {
        let result = shell.exec(&format!("xq -x {arguments}")).unwrap();
        assert_eq!(result.exit_code, 2, "{arguments}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "xq: --xml-root requires an element name\n");
    }
    for name in ["1root", "bad name", "a/><injected", "bad&name"] {
        let result = shell
            .exec(&format!("printf '<r>v</r>' | xq -x --xml-root '{name}' .r"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{name}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.contains("invalid XML output name"),
            "{result:?}"
        );
    }
}

#[test]
fn xq_xml_root_counts_wrapping_and_escaping_against_output_budget() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell.exec("printf '<r/>' > /input.xml").unwrap().exit_code,
        0
    );
    let expected = "<root>&amp;é</root>\n";
    for limit in [expected.len(), expected.len() - 1] {
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("xq -x --xml-root root '\"&é\"' /input.xml");
        if limit == expected.len() {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
        } else {
            let error = result.unwrap_err();
            assert!(error.contains("maxOutputBytes"), "{error}");
        }
    }
}
