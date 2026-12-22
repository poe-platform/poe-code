use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_retries_trailing_empty_context_once() {
    // Recorded Safe Bash 1.0.359 results, including the five trailing-empty cases.
    for (input, body, expected, code) in [
        ("a\nb\n", "@@\n-b\n+B\n ", "a\nB\n", 0),
        ("a\nb\n", "@@\n-b\n+B\n \n*** End of File", "a\nB\n", 0),
        ("a\nb\n\n", "@@\n-b\n+B\n ", "a\nB\n\n", 0),
        ("a\nb\n", "@@\n-b\n-\n+B", "a\nB\n", 0),
        ("a\nb\n", "@@\n-b\n \n+B", "a\n\nB\n", 0),
        ("b\nnext\nb\n\n", "@@\n-b\n+B\n ", "b\nnext\nB\n\n", 0),
        ("b\nnext\n b \n \n", "@@\n-b\n+B\n ", "b\nnext\nB\n \n", 0),
        ("b\nnext\n“b”\n\n", "@@\n-\"b\"\n+B\n ", "b\nnext\nB\n\n", 0),
        ("b\n", "@@\n-b\n-\n+B\n+", "B\n", 0),
        ("b\n", "@@\n-b\n-", "", 0),
        ("b\n", "@@\n-b\n+\n ", "\n", 0),
        ("b\n", "@@\n-b\n \n+B\n+", "\nB\n", 0),
        ("b\r\n", "@@\n-b\n+B\n ", "B\r\n", 0),
        ("", "@@\n \n+B", "\nB\n", 0),
        ("", "@@\n ", "", 0),
        ("b\n", "@@\n \n+B\n*** End of File", "\nB\nb\n", 0),
        ("a\nb\n", "@@ a\n-b\n+B\n ", "a\nB\n", 0),
        ("a\nb\n", "@@ b\n-b\n+B\n ", "a\nB\n", 0),
        ("a\nb\n", "@@ b\n \n+B", "a\nb\n\nB\n", 0),
        ("a\nb\n", "@@\n-a\n \n+A\n@@\n-b\n+B", "\nA\nB\n", 0),
        (
            "b\nnext\n",
            "@@\n-b\n+B\n \n*** End of File",
            "b\nnext\n",
            1,
        ),
        ("b\n", "@@\n-b\n+B\n \n ", "b\n", 1),
        ("b\n", "@@\n-b\n+B\n  ", "b\n", 1),
        ("other\n", "@@\n-b\n+B\n ", "other\n", 1),
        ("a\nb\n", "@@\n-a\n+A\n@@\n-missing\n+M\n ", "a\nb\n", 1),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let seed = shell
            .exec_with_options(
                "cat > /input",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!(
                        "*** Begin Patch\n*** Update File: /input\n{body}\n*** End Patch\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            result.exit_code, code,
            "{input:?}, {body:?}: {}",
            result.stderr
        );
        assert_eq!(
            result.stdout,
            if code == 0 {
                "Success. Updated the following files:\nM /input\n"
            } else {
                ""
            }
        );
        assert_eq!(
            result.stderr,
            if code == 0 {
                ""
            } else {
                "apply_patch: expected context not found: /input\n"
            }
        );
        let actual = shell.exec("cat /input").unwrap();
        assert_eq!(actual.exit_code, 0);
        assert_eq!(
            actual.stdout,
            if code == 0 { expected } else { input },
            "{input:?}, {body:?}"
        );
    }
}

#[test]
fn apply_patch_failed_retry_does_not_publish_prior_files() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf 'old\n' > /first; printf 'other\n' > /second")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec_with_options("apply_patch", ExecOptions {
        stdin: Some("*** Begin Patch\n*** Update File: /first\n@@\n-old\n+new\n \n*** Update File: /second\n@@\n-old\n+new\n \n*** End Patch\n".into()),
        ..Default::default()
    }).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "apply_patch: expected context not found: /second\n"
    );
    assert_eq!(
        shell.exec("cat /first /second").unwrap().stdout,
        "old\nother\n"
    );
}
