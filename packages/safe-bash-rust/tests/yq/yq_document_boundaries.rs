use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_inplace_array_append_preserves_each_invoice() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/report.yaml",
        b"invoice: A\nitems: [1]\n---\ninvoice: B\nitems: [2]\n",
        &Default::default(),
    ))
    .unwrap();

    let result = shell.exec("yq -i '.items += [3]' /report.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/report.yaml",
                &Default::default()
            ))
            .unwrap()
        )
        .unwrap(),
        "invoice: A\nitems: [1, 3]\n---\ninvoice: B\nitems: [2, 3]\n"
    );
}

#[test]
fn yq_array_and_object_expressions_preserve_document_boundaries() {
    for (expression, separates) in [
        (".items += [3]", true),
        (".items = [3]", true),
        (".items |= . + [3]", true),
        (r#".items = {"value": 3}"#, true),
        (r#"{"invoice": .invoice}"#, true),
        (". = [3]", true),
        (".items[0]", true),
        ("(.items += [3])", true),
        (". | .items += [3]", true),
        ("[.invoice]", false),
        (". | [.invoice]", false),
        ("([.invoice])", false),
    ] {
        for flags in ["", "-N", "--no-doc"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq {flags} '{expression}'"),
                    ExecOptions {
                        stdin: Some("invoice: A\nitems: [1]\n---\ninvoice: B\nitems: [2]\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.stdout.lines().filter(|line| *line == "---").count(),
                usize::from(flags.is_empty() && separates),
                "{flags} {expression}: {}",
                result.stdout
            );
        }
    }
}

#[test]
fn yq_directive_headers_belong_to_the_following_document() {
    for header in [
        "",
        "# header\n",
        "---\n",
        "%YAML 1.2\n---\n",
        "%YAML 1.1\n---\n",
        "%TAG !e! tag:example.com,2026:\n---\n",
        "%YAML 1.2\n# header\n%TAG !e! tag:example.com,2026:\n---\n",
        "%YAML 1.2\r\n---\r\n",
    ] {
        for (body, identity, indices, all) in [
            ("a: 1\n", "{\"a\":1}\n", "0\n", "[{\"a\":1}]\n"),
            (
                "a: 1\n---\na: 2\n",
                "{\"a\":1}\n{\"a\":2}\n",
                "0\n1\n",
                "[{\"a\":1},{\"a\":2}]\n",
            ),
            ("null\n", "null\n", "0\n", "[null]\n"),
            ("", "null\n", "0\n", "[null]\n"),
        ] {
            let input = format!("{header}{body}");
            for operand in ["-", "/input.yaml"] {
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input.yaml",
                    input.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                for (mode, expression, expected) in [
                    ("", ".", identity),
                    ("", "documentIndex", indices),
                    ("eval-all", "[.]", all),
                ] {
                    let result = shell
                        .exec_with_options(
                            &format!("yq {mode} -o=json -I=0 '{expression}' {operand}"),
                            ExecOptions {
                                stdin: Some(input.clone()),
                                ..Default::default()
                            },
                        )
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{input:?}: {result:?}");
                    assert_eq!(result.stderr, "", "{input:?}");
                    assert_eq!(
                        result.stdout, expected,
                        "{input:?} {mode} {expression} {operand}"
                    );
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}

#[test]
fn yq_directives_preserve_tags_and_document_local_service_aliases() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (input, expression, expected) in [
        (
            "%TAG !e! tag:example.com,2026:\n---\nvalue: !e!service api\n",
            ".value | tag",
            "\"tag:example.com,2026:service\"\n",
        ),
        (
            "%YAML 1.2\n---\ndefaults: &config {port: 8080}\nservices:\n  api: *config\n---\ndefaults: &config {port: 9090}\nservices:\n  worker: *config\n",
            ".services.api.port // .services.worker.port",
            "8080\n9090\n",
        ),
        (
            "%YAML 1.2\n---\ntext: |\n  %YAML 1.1\n  %TAG !e! tag:example.com,2026:\n",
            ".text",
            "\"%YAML 1.1\\n%TAG !e! tag:example.com,2026:\\n\"\n",
        ),
    ] {
        let result = shell
            .exec_with_options(
                &format!("yq -o=json -I=0 '{expression}' -"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}
