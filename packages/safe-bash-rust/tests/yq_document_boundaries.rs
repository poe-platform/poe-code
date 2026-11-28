use safe_bash_rust::{ExecOptions, SafeBashFs, Shell};

#[test]
fn yq_inplace_array_append_preserves_each_invoice() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file(
        "/report.yaml",
        b"invoice: A\nitems: [1]\n---\ninvoice: B\nitems: [2]\n",
    )
    .unwrap();

    let result = shell.exec("yq -i '.items += [3]' /report.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        String::from_utf8(fs.read_file("/report.yaml").unwrap()).unwrap(),
        "invoice: A\nitems:\n  - 1\n  - 3\n---\ninvoice: B\nitems:\n  - 2\n  - 3\n"
    );
}

#[test]
fn yq_array_and_object_expressions_preserve_document_boundaries() {
    for (expression, separates) in [
        (".items += [3]", true),
        (".items = [3]", true),
        (".items |= . + [3]", true),
        (".items = {value: 3}", true),
        ("{invoice: .invoice}", true),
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
