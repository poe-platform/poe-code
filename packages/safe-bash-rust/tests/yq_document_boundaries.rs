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
