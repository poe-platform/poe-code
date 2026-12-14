use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_eval_keeps_projection_origins_and_resets_constructed_roots() {
    for (expression, expected) in [
        (".a, .b", "1\n10\n---\n2\n20\n"),
        (".a | [.]", "- 1\n---\n- 2\n"),
        (".a | []", "[]\n---\n[]\n"),
        ("[.a]", "- 1\n- 2\n"),
        (". | [.a]", "- 1\n- 2\n"),
        ("[]", "[]\n[]\n"),
        (".a + 1", "2\n---\n3\n"),
        (".a | type", "!!int\n---\n!!int\n"),
        ("documentIndex", "0\n1\n"),
        (".a as $x | [$x]", "- 1\n- 2\n"),
        (".a as $x | .b + $x", "11\n---\n22\n"),
        ("1", "1\n1\n"),
        ("select(.a == 2) | .a, 0", "0\n---\n2\n---\n0\n"),
    ] {
        for flag in ["", "-N"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq eval -r {flag} '{expression}'"),
                    ExecOptions {
                        stdin: Some("a: 1\nb: 10\n---\na: 2\nb: 20\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{expression}: {result:?}");
            assert_eq!(
                result.stdout,
                if flag.is_empty() {
                    expected.into()
                } else {
                    expected.replace("---\n", "")
                },
                "{flag} {expression}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_inplace_projected_arrays_remain_separate_documents() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.yml",
        b"a: 1\n---\na: 2\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i '.a | [.]' /data.yml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/data.yml",
            &Default::default()
        ))
        .unwrap(),
        b"- 1\n---\n- 2\n"
    );
}
