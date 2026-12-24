use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn c14n11_canonicalizes_complete_documents_natively() {
    // Recorded libxml2 C14N 1.1 bytes; no host reference tool runs in this test.
    // All ancestors are included: xml:id stays on its owner and relative
    // nonempty xml:base values are preserved, without subset URI fixup.
    for (xml, expected) in [
        (
            "<r z=\"2\" a=\"1\"><b/><!--c--></r>",
            "<r a=\"1\" z=\"2\"><b></b><!--c--></r>",
        ),
        (
            "<r xmlns=\"urn:r\" xmlns:p=\"urn:p\" xml:id=\"root\" xml:base=\"../a/\"><c xml:base=\"../b/\"/><d xmlns=\"\"/></r>",
            "<r xmlns=\"urn:r\" xmlns:p=\"urn:p\" xml:base=\"../a/\" xml:id=\"root\"><c xml:base=\"../b/\"></c><d xmlns=\"\"></d></r>",
        ),
        (
            "<?xml version=\"1.0\"?><?before x?><r><!--hi--><![CDATA[a&b]]></r><?after y?>",
            "<?before x?>\n<r><!--hi-->a&amp;b</r>\n<?after y?>",
        ),
        (
            "<r xmlns:z=\"urn:a\" xmlns:a=\"urn:z\" a:a=\"2\" z:z=\"1\" Z=\"3\" a=\"4\"/>",
            "<r xmlns:a=\"urn:z\" xmlns:z=\"urn:a\" Z=\"3\" a=\"4\" z:z=\"1\" a:a=\"2\"></r>",
        ),
        (
            "<r a=\"&#x9;&#xA;&#xD;&quot;&amp;&lt;>\">café&#xD;&lt;&amp;></r>",
            "<r a=\"&#x9;&#xA;&#xD;&quot;&amp;&lt;>\">café&#xD;&lt;&amp;&gt;</r>",
        ),
        ("<r xml:base=\"\"><c xml:base=\"\"/></r>", "<r><c></c></r>"),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "xmllint --c14n11 -",
                ExecOptions {
                    stdin: Some(xml.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{xml}: {result:?}");
        assert_eq!(result.stdout, expected, "{xml}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c14n11_base_handling_is_distinct_from_older_modes() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (mode, expected) in [
        ("--c14n", "<r xml:base=\"\" xml:id=\"root\"><c></c></r>"),
        ("--exc-c14n", "<r xml:base=\"\" xml:id=\"root\"><c></c></r>"),
        ("--c14n11", "<r xml:id=\"root\"><c></c></r>"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xmllint {mode} -"),
                ExecOptions {
                    stdin: Some("<r xml:base=\"\" xml:id=\"root\"><c/></r>".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
        assert_eq!(result.stdout, expected, "{mode}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c14n11_preserves_xml_validation_and_external_entity_rejection() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (xml, code) in [
        ("<r>", 4),
        ("<r xmlns=\"relative\"/>", 6),
        ("<!DOCTYPE r SYSTEM \"file:///etc/passwd\"><r/>", 4),
        (
            "<!DOCTYPE r [<!ENTITY x SYSTEM \"https://example.com/\">]><r>&x;</r>",
            4,
        ),
    ] {
        let result = shell
            .exec_with_options(
                "xmllint --c14n11 -",
                ExecOptions {
                    stdin: Some(xml.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{xml}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c14n11_uses_virtual_files_and_preserves_inclusive_namespaces() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(shell.exec("printf '%s' '<p:r xmlns=\"urn:d\" xmlns:p=\"urn:p\" xml:id=\"root\"><p:c/></p:r>' > /input").unwrap().exit_code, 0);
    let result = shell
        .exec("xmllint --c14n11 -o /output /input; cat /output")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "<p:r xmlns=\"urn:d\" xmlns:p=\"urn:p\" xml:id=\"root\"><p:c></p:c></p:r>"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    // XPath remains the CLI's separate selection mode, not C14N of a subset.
    let selected = shell
        .exec("xmllint --c14n11 --xpath '//@xml:id' /input")
        .unwrap();
    assert_eq!(selected.exit_code, 0, "{selected:?}");
    assert_eq!(selected.stdout, " xml:id=\"root\"\n");
}

#[test]
fn c14n11_enforces_output_limits_before_replacing_virtual_files() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(shell.exec("printf old > /output").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: 10,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            "xmllint --c14n11 -o /output -",
            ExecOptions {
                stdin: Some("<root/>".into()),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert_eq!(shell.exec("cat /output").unwrap().stdout, "old");
}
