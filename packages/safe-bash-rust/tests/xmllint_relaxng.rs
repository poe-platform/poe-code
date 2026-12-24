#![cfg(not(target_arch = "wasm32"))]

use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SCHEMA: &str =
    r#"<element xmlns="http://relaxng.org/ns/structure/1.0" name="r"><text/></element>"#;

#[test]
fn relaxng_recorded_valid_and_invalid_documents() {
    // libxml2 xmllint 2.13.8: valid=0, invalid=3, schema error=5.
    for (input, code, message) in [
        ("<r>ok</r>", 0, "- validates\n"),
        ("<r/>", 0, "- validates\n"),
        ("<wrong/>", 3, "- fails to validate\n"),
        ("<r><child/></r>", 3, "- fails to validate\n"),
        ("<r extra='no'/>", 3, "- fails to validate\n"),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/schema.rng",
            SCHEMA.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "xmllint --relaxng schema.rng --noout -",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.ends_with(message), "{input}: {result:?}");
        if code == 0 {
            assert_eq!(result.stderr, message);
        }
        assert!(!result.used_typescript_bridge);
    }
}

fn run(schema: &str, input: &str) -> Result<safe_bash_rust::ExecOutput, String> {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/schema.rng",
        schema.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.exec_with_options(
        "xmllint --relaxng schema.rng --noout -",
        ExecOptions {
            stdin: Some(input.into()),
            ..Default::default()
        },
    )
}

#[test]
fn relaxng_composes_patterns_attributes_namespaces_and_references() {
    for (body, valid, invalid) in [
        (
            r#"<attribute name="id"><text/></attribute><empty/>"#,
            "<r id='yes'/>",
            "<r/>",
        ),
        (
            r#"<attribute name="a"/><attribute name="b"/>"#,
            "<r b='2' a='1'/>",
            "<r a='1' c='2'/>",
        ),
        (
            r#"<choice><element name="a"><empty/></element><element name="b"><empty/></element></choice>"#,
            "<r><b/></r>",
            "<r><a/><b/></r>",
        ),
        (
            r#"<zeroOrMore><element name="a"><text/></element></zeroOrMore>"#,
            "<r><a/><a>ok</a></r>",
            "<r><b/></r>",
        ),
        (
            r#"<oneOrMore><element name="a"><empty/></element></oneOrMore>"#,
            "<r><a/></r>",
            "<r/>",
        ),
        (
            r#"<optional><element name="a"><empty/></element></optional>"#,
            "<r/>",
            "<r><a/><a/></r>",
        ),
        (
            r#"<interleave><element name="a"><empty/></element><element name="b"><empty/></element></interleave>"#,
            "<r><b/> <a/></r>",
            "<r><b/><b/></r>",
        ),
        (
            r#"<element name="a"><empty/></element><element name="b"><empty/></element>"#,
            "<r><a/><!--c--><b/></r>",
            "<r><b/><a/></r>",
        ),
        (
            r#"<value>hello world</value>"#,
            "<r> hello <!--c--> world </r>",
            "<r>other</r>",
        ),
        (
            r#"<data type="integer" datatypeLibrary="http://www.w3.org/2001/XMLSchema-datatypes"/>"#,
            "<r>-123456789012345678901234567890</r>",
            "<r>1.5</r>",
        ),
        (
            r#"<list><oneOrMore><value>ok</value></oneOrMore></list>"#,
            "<r>ok ok</r>",
            "<r>ok no</r>",
        ),
        (
            r#"<mixed><element name="a"><empty/></element></mixed>"#,
            "<r>before<a/>after</r>",
            "<r>text</r>",
        ),
        (
            r#"<element><nsName ns="urn:child"/><text/></element>"#,
            "<r><c:x xmlns:c='urn:child'/></r>",
            "<r><x/></r>",
        ),
        (
            r#"<element><anyName><except><name>bad</name></except></anyName><empty/></element>"#,
            "<r><good/></r>",
            "<r><bad/></r>",
        ),
    ] {
        let schema = format!(
            r#"<element xmlns="http://relaxng.org/ns/structure/1.0" name="r">{body}</element>"#
        );
        for (input, expected) in [(valid, 0), (invalid, 3)] {
            let result = run(&schema, input).unwrap();
            assert_eq!(result.exit_code, expected, "{schema}: {input}: {result:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
    let schema = r#"<grammar xmlns="http://relaxng.org/ns/structure/1.0"><start><ref name="node"/></start><define name="node"><element name="r"><zeroOrMore><ref name="node"/></zeroOrMore></element></define></grammar>"#;
    assert_eq!(run(schema, "<r><r><r/></r></r>").unwrap().exit_code, 0);
    assert_eq!(run(schema, "<r><wrong/></r>").unwrap().exit_code, 3);
    let schema = r#"<element xmlns="http://relaxng.org/ns/structure/1.0" xmlns:p="urn:test" name="p:r"><attribute name="p:id"/></element>"#;
    assert_eq!(
        run(schema, "<q:r xmlns:q='urn:test' q:id='1'/>")
            .unwrap()
            .exit_code,
        0
    );
    assert_eq!(
        run(schema, "<q:r xmlns:q='urn:test' id='1'/>")
            .unwrap()
            .exit_code,
        3
    );
}

#[test]
fn relaxng_schema_errors_do_not_silently_pass() {
    for schema in [
        "<broken/>",
        "<broken>",
        r#"<element xmlns="http://relaxng.org/ns/structure/1.0" name="r"/>"#,
        r#"<ref xmlns="http://relaxng.org/ns/structure/1.0" name="missing"/>"#,
        r#"<externalRef xmlns="http://relaxng.org/ns/structure/1.0" href="https://example.org/schema.rng"/>"#,
        r#"<externalRef xmlns="http://relaxng.org/ns/structure/1.0" href="/etc/passwd"/>"#,
        r#"<element xmlns="http://relaxng.org/ns/structure/1.0" name="r"><unknown/></element>"#,
    ] {
        let result = run(schema, "<r/>").unwrap();
        assert_eq!(result.exit_code, 5, "{schema}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.contains(" validates"));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn relaxng_external_references_use_virtual_paths_and_share_input_budget() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(mkdir_fuse_path(
        &fuse,
        b"/schemas",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    let external =
        r#"<externalRef xmlns="http://relaxng.org/ns/structure/1.0" href="element.rng"/>"#;
    for (path, content) in [
        ("/schemas/root.rng", external),
        ("/schemas/element.rng", SCHEMA),
        ("/input.xml", "<r>ok</r>"),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            path.as_bytes(),
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fuse),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("xmllint --relaxng /schemas/root.rng --noout /input.xml")
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, "/input.xml validates\n")
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: external.len() + SCHEMA.len() + 3,
        ..Default::default()
    });
    let result = shell
        .exec("xmllint --relaxng /schemas/root.rng --noout /input.xml")
        .unwrap_err();
    assert!(result.contains("maxInputBytes"), "{result:?}");
}

#[test]
fn relaxng_rejects_unguarded_reference_cycles() {
    let schema = r#"<grammar xmlns="http://relaxng.org/ns/structure/1.0"><start><ref name="loop"/></start><define name="loop"><ref name="loop"/></define></grammar>"#;
    let result = run(schema, "<r/>").unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    let external =
        r#"<externalRef xmlns="http://relaxng.org/ns/structure/1.0" href="schema.rng"/>"#;
    let result = run(external, "<r/>").unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
}

#[test]
fn relaxng_reports_each_document_and_preserves_rendering() {
    let fs = MemoryVfs::new();
    for (path, content) in [
        ("/schema.rng", SCHEMA),
        ("/valid", "<r>ok</r>"),
        ("/invalid", "<wrong/>"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            content.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("xmllint --relaxng schema.rng --noout /invalid /valid")
        .unwrap();
    assert_eq!(result.exit_code, 3);
    assert_eq!(result.stdout, "");
    assert!(
        result
            .stderr
            .ends_with("/invalid fails to validate\n/valid validates\n"),
        "{result:?}"
    );
    let result = shell.exec("xmllint --relaxng schema.rng /valid").unwrap();
    assert_eq!(result.exit_code, 0);
    assert!(result.stdout.ends_with("<r>ok</r>\n"), "{result:?}");
    assert_eq!(result.stderr, "/valid validates\n");
    assert_eq!(shell.exec("xmllint --relaxng").unwrap().exit_code, 2);
    assert_eq!(
        shell
            .exec("xmllint --relaxng /missing --noout /valid")
            .unwrap()
            .exit_code,
        5
    );
    let result = shell
        .exec_with_options(
            "xmllint --relaxng schema.rng --noout -",
            ExecOptions {
                stdin: Some("<r>".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
}

#[test]
fn relaxng_enforces_work_memory_and_output_limits() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/schema.rng",
        SCHEMA.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (limits, diagnostic) in [
        (
            safe_bash_rust::ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "xmllint --relaxng schema.rng --noout -",
            ExecOptions {
                stdin: Some("<r/>".into()),
                ..Default::default()
            },
        );
        let error = match result {
            Ok(output) => {
                assert_eq!(output.exit_code, 5, "{diagnostic}: {output:?}");
                output.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(diagnostic), "{diagnostic}: {error}");
    }
}
