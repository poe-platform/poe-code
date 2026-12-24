#![cfg(not(target_arch = "wasm32"))]

use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const SCHEMA: &str = r#"<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="r" type="xs:int"/></xs:schema>"#;

#[test]
fn native_schema_matches_recorded_libxml_diagnostics() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/schema.xsd",
        SCHEMA.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded libxml2 2.13.8 results; no reference executable is used by tests.
    for (input, code, diagnostic) in [
        ("<r>4</r>", 0, "- validates\n"),
        (
            "<r>abc</r>",
            3,
            "-:1: Schemas validity error : Element 'r': 'abc' is not a valid value of the atomic type 'xs:int'.\n- fails to validate\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                "xmllint --schema schema.xsd --noout -",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, diagnostic);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_schema_reads_relative_includes_and_checks_complex_types() {
    let fs = MemoryVfs::new();
    run_fuse_future(safe_bash_rust::vfs::fuse_runtime::mkdir_fuse_path(
        &fs.fuse(),
        b"/work",
        &Default::default(),
    ))
    .unwrap();
    for (path, text) in [
        (
            "/work/schema.xsd",
            r#"<x:schema xmlns:x="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:test" xmlns:t="urn:test" elementFormDefault="qualified"><x:include schemaLocation="types.xsd"/><x:element name="r" type="t:Record"/></x:schema>"#,
        ),
        (
            "/work/types.xsd",
            r#"<x:schema xmlns:x="http://www.w3.org/2001/XMLSchema" targetNamespace="urn:test" elementFormDefault="qualified"><x:complexType name="Record"><x:sequence><x:element name="n" type="x:int" maxOccurs="2"/></x:sequence><x:attribute name="id" type="x:int" use="required"/></x:complexType></x:schema>"#,
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (input, code) in [
        ("<r xmlns='urn:test' id='1'><n>4</n><n>5</n></r>", 0),
        ("<r xmlns='urn:test' id='1'><n>abc</n></r>", 3),
        ("<r xmlns='urn:test'><n>4</n></r>", 3),
        ("<r xmlns='urn:other' id='1'><n>4</n></r>", 3),
        ("<r xmlns='urn:test' id='1'><n>4</n><n>5</n><n>6</n></r>", 3),
    ] {
        let result = shell
            .exec_with_options(
                "xmllint --schema schema.xsd --noout -",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{input}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_schema_preserves_file_labels_rendering_and_output_files() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, text) in [
        ("/schema.xsd", SCHEMA),
        ("/good.xml", "<r>4</r>"),
        ("/bad.xml", "<r>abc</r>"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell
        .exec("xmllint --schema /schema.xsd --noout /good.xml /bad.xml")
        .unwrap();
    assert_eq!(result.exit_code, 3, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(
        result
            .stderr
            .starts_with("/good.xml validates\n/bad.xml:1: Schemas validity error :"),
        "{result:?}"
    );
    assert!(result.stderr.ends_with("/bad.xml fails to validate\n"));
    for flag in ["", "--format", "-o /output.xml"] {
        let result = shell
            .exec(&format!("xmllint --schema /schema.xsd {flag} /good.xml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "/good.xml validates\n");
        assert!(!result.used_typescript_bridge);
        if flag.starts_with("-o") {
            assert_eq!(result.stdout, "");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/output.xml",
                    &Default::default()
                ))
                .unwrap(),
                b"<?xml version=\"1.0\"?>\n<r>4</r>\n"
            );
        } else {
            assert_eq!(result.stdout, "<?xml version=\"1.0\"?>\n<r>4</r>\n");
        }
    }
}

#[test]
fn native_schema_cannot_load_host_files_or_network_schemas() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for schema in [
        "file:///etc/passwd",
        "https://example.invalid/schema.xsd",
        "missing.xsd",
    ] {
        let result = shell
            .exec_with_options(
                &format!("xmllint --schema {schema} --noout -"),
                ExecOptions {
                    stdin: Some("<r>4</r>".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 5, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
    for schema in [
        "<broken>",
        "<r/>",
        r#"<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:include schemaLocation="file:///etc/passwd"/></xs:schema>"#,
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/schema.xsd",
            schema.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec_with_options(
                "xmllint --schema /schema.xsd --noout -",
                ExecOptions {
                    stdin: Some("<r>4</r>".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 5, "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_schema_shares_input_output_memory_and_work_limits() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/schema.xsd",
        SCHEMA.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: SCHEMA.len() + 7,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 5,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024 * 1024,
                ..Default::default()
            },
            "memory",
        ),
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec_with_options(
            "xmllint --schema /schema.xsd --noout -",
            ExecOptions {
                stdin: Some("<r>4</r>".into()),
                ..Default::default()
            },
        );
        assert!(
            format!("{result:?}")
                .to_lowercase()
                .contains(&expected.to_lowercase()),
            "{result:?}"
        );
    }
}

#[test]
fn native_schema_consumes_stdin_only_when_selected() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, text) in [("/schema.xsd", SCHEMA), ("/good.xml", "<r>4</r>")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell
        .exec_with_stream(
            "xmllint --schema /schema.xsd --noout /good.xml",
            std::iter::from_fn(|| panic!("named input must not consume stdin")),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    for command in [
        "xmllint --schema /schema.xsd --noout",
        "xmllint --schema /schema.xsd --noout -",
    ] {
        let result = shell
            .exec_with_stream(
                command,
                [Ok(b"<r>".to_vec()), Ok(b"4</r>".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "- validates\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_schema_output_limits_preserve_the_destination() {
    use safe_bash_rust::vfs::fuse_runtime::read_fuse_file;
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, text) in [
        ("/schema.xsd", SCHEMA),
        ("/good.xml", "<r>4</r>"),
        ("/output.xml", "keep me"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 20,
        ..Default::default()
    });
    let error = shell
        .exec("xmllint --schema /schema.xsd -o /output.xml /good.xml")
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output.xml",
            &Default::default()
        ))
        .unwrap(),
        b"keep me"
    );
}

#[test]
fn native_schema_cancellation_interrupts_validation() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/schema.xsd",
        SCHEMA.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    // Warm the shared interpreter before starting the cancellation clock.
    let result = shell
        .exec_with_options(
            "xmllint --schema /schema.xsd --noout -",
            ExecOptions {
                stdin: Some("<r>4</r>".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let input = format!("<r>{}</r>", "<n>1</n>".repeat(100_000));
    let token = safe_bash_rust::CancellationToken::new();
    let cancellation = token.clone();
    let worker = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(10));
        cancellation.cancel();
    });
    let result = shell.exec_cancellable(
        "xmllint --schema /schema.xsd --noout -",
        ExecOptions {
            stdin: Some(input),
            timeout_ms: Some(1_000),
            ..Default::default()
        },
        token,
    );
    worker.join().unwrap();
    assert!(format!("{result:?}").contains("cancelled"), "{result:?}");
}
