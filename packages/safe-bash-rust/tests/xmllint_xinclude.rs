use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(files: &[(&str, &str)]) -> Shell {
    let fs = MemoryVfs::new();
    for (path, text) in files {
        let directory = path.rsplit_once('/').unwrap().0;
        if !directory.is_empty() {
            run_fuse_future(mkdir_fuse_path(
                &fs.fuse(),
                directory.as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
        }
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xinclude_expands_virtual_xml_from_stdin() {
    // Recorded libxml2 xmllint 2.13.8 output; no reference process is run here.
    let mut shell = shell(&[("/part.xml", "<child>ok</child>")]);
    let result = shell.exec_with_options("xmllint --xinclude -", ExecOptions {
        stdin: Some("<r xmlns:xi=\"http://www.w3.org/2001/XInclude\"><xi:include href=\"part.xml\"/></r>".into()),
        cwd: Some("/".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "<?xml version=\"1.0\"?>\n<r xmlns:xi=\"http://www.w3.org/2001/XInclude\"><child>ok</child></r>\n",
            ""
        )
    );
}

#[test]
fn xinclude_expands_nested_xml_and_text_before_xpath() {
    let mut shell = shell(&[
        (
            "/input.xml",
            "<r xmlns:i='http://www.w3.org/2001/XInclude'><i:include href='part.xml'/></r>",
        ),
        (
            "/part.xml",
            "<child xmlns='http://www.w3.org/2001/XInclude'><include href='text.txt' parse='text'/></child>",
        ),
        ("/text.txt", "hello & goodbye"),
    ]);
    let result = shell
        .exec("xmllint --xinclude --xpath 'string(/r)' /input.xml")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "hello & goodbye\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xinclude_uses_fallback_for_missing_or_nonlocal_resources() {
    for href in [
        "missing.xml",
        "https://example.com/private.xml",
        "file:///etc/passwd",
        "/etc/passwd",
        "//example.com/private.xml",
    ] {
        let mut shell = shell(&[]);
        let result = shell.exec_with_options("xmllint --xinclude --xpath 'string(/r)' -", ExecOptions {
            stdin: Some(format!("<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='{href}' parse='text'><xi:fallback>safe</xi:fallback></xi:include></r>")),
            ..Default::default()
        }).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "safe\n", ""),
            "{href}"
        );
    }
}

#[test]
fn xinclude_noout_still_checks_missing_files_and_cycles() {
    for href in ["missing.xml", "input.xml"] {
        let xml = format!(
            "<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='{href}'/></r>"
        );
        let mut shell = shell(&[("/input.xml", &xml)]);
        let result = shell.exec("xmllint --xinclude --noout /input.xml").unwrap();
        assert_ne!(result.exit_code, 0, "{href}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
    }
}

#[test]
fn xinclude_charges_repeated_reads_to_one_input_budget_even_with_fallback() {
    let xml = "<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='part.xml'/><xi:include href='part.xml'><xi:fallback>safe</xi:fallback></xi:include></r>";
    let part = "<child>ok</child>";
    let mut shell = shell(&[("/input.xml", xml), ("/part.xml", part)]);
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: xml.len() + part.len(),
        ..Default::default()
    });
    let error = shell
        .exec("xmllint --xinclude --noout /input.xml")
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
}

#[test]
fn xinclude_keeps_unrelated_namespace_elements() {
    let mut shell = shell(&[]);
    let result = shell
        .exec_with_options(
            "xmllint --xinclude --xpath 'count(//*)' -",
            ExecOptions {
                stdin: Some(
                    "<r xmlns:xi='urn:unrelated'><xi:include href='missing.xml'/></r>".into(),
                ),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "2\n", "")
    );
}

#[test]
fn xinclude_resolves_from_the_document_and_xml_base() {
    let mut shell = shell(&[
        (
            "/docs/input.xml",
            "<r xmlns:xi='http://www.w3.org/2001/XInclude' xml:base='parts/'><xi:include href='part.xml'/></r>",
        ),
        (
            "/docs/parts/part.xml",
            "<child xmlns:xi='http://www.w3.org/2001/XInclude' xml:base=''><xi:include href='../text.txt' parse='text'/></child>",
        ),
        ("/docs/text.txt", "relative"),
    ]);
    let result = shell
        .exec("xmllint --xinclude --xpath 'string(/r)' /docs/input.xml")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "relative\n", "")
    );
}

#[test]
fn xinclude_preserves_an_unqualified_root_beneath_a_default_namespace() {
    let mut shell = shell(&[("/part.xml", "<child/>")]);
    let result = shell.exec_with_options("xmllint --xinclude --c14n -", ExecOptions {
        stdin: Some("<r xmlns='urn:root' xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='/part.xml'/></r>".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        result.stdout.contains("<child xmlns=\"\"></child>"),
        "{}",
        result.stdout
    );
}

#[test]
fn xinclude_limits_nested_documents_and_output() {
    let mut shell = shell(&[
        (
            "/input.xml",
            "<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='part.xml'/></r>",
        ),
        (
            "/part.xml",
            "<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='text.txt' parse='text'/></r>",
        ),
        ("/text.txt", "some included text"),
    ]);
    for (limits, expected) in [
        (
            safe_bash_rust::ShellLimits {
                max_function_depth: 1,
                ..Default::default()
            },
            "maxFunctionDepth",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_output_bytes: 10,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            safe_bash_rust::ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("xmllint --xinclude /input.xml").unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn xinclude_rejects_malformed_xml_without_publishing_output() {
    let mut shell = shell(&[
        (
            "/input.xml",
            "<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='part.xml'/></r>",
        ),
        ("/part.xml", "<broken>"),
        ("/output.xml", "keep"),
    ]);
    let result = shell
        .exec("xmllint --xinclude --output /output.xml /input.xml")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(result.stdout, "");
    assert_eq!(shell.exec("cat /output.xml").unwrap().stdout, "keep");
}

#[test]
fn xinclude_rejects_unsupported_selectors_and_text_encodings() {
    for option in [
        "xpointer='xpointer(/child)'",
        "parse='text' encoding='ISO-8859-1'",
        "parse='other'",
    ] {
        let mut shell = shell(&[("/part.xml", "<child>ok</child>")]);
        let result = shell.exec_with_options("xmllint --xinclude --noout -", ExecOptions {
            stdin: Some(format!("<r xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='/part.xml' {option}/></r>")),
            ..Default::default()
        }).unwrap();
        assert_ne!(result.exit_code, 0, "{option}");
        assert_eq!(result.stdout, "");
    }
}

#[test]
fn xinclude_keeps_unqualified_descendants_of_a_prefixed_root() {
    let mut shell = shell(&[(
        "/part.xml",
        "<p:child xmlns:p='urn:child'><inner/></p:child>",
    )]);
    let result = shell.exec_with_options("xmllint --xinclude - | xmllint --xpath 'count(//*[namespace-uri()=\"\"])' -", ExecOptions {
        stdin: Some("<r xmlns='urn:root' xmlns:xi='http://www.w3.org/2001/XInclude'><xi:include href='/part.xml'/></r>".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1\n", "")
    );
}

#[test]
fn xinclude_fallback_retains_its_namespace_declarations_and_base() {
    let mut shell = shell(&[("/parts/text.txt", "fallback")]);
    let result = shell.exec_with_options("xmllint --xinclude - | xmllint --xpath 'string(/*)' -", ExecOptions {
        stdin: Some("<r><xi:include xmlns:xi='http://www.w3.org/2001/XInclude' href='/missing'><xi:fallback xmlns:p='urn:fallback' xml:base='/parts/'><p:child><xi:include href='text.txt' parse='text'/></p:child></xi:fallback></xi:include></r>".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "fallback\n", "")
    );
}
