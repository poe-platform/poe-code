use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_repeated_paths_follow_patch_order() {
    for (setup, body, summary, expected) in [
        (
            "",
            "*** Add File: a\n+first\n*** Update File: ./a\n@@\n-first\n+second",
            "A a\nM ./a\n",
            "second\n",
        ),
        (
            "printf 'first\\n' > /a",
            "*** Update File: a\n@@\n-first\n+second\n*** Update File: /a\n@@\n-second\n+third",
            "M a\nM /a\n",
            "third\n",
        ),
        (
            "",
            "*** Add File: a\n+first\n*** Delete File: a\n*** Add File: /a\n+second",
            "A a\nA /a\nD a\n",
            "second\n",
        ),
        (
            "printf 'first\\n' > /a",
            "*** Delete File: a\n*** Add File: ./a\n+second\n*** Update File: a\n@@\n-second\n+third",
            "A ./a\nM a\nD a\n",
            "third\n",
        ),
        (
            "printf 'first\\n' > /b",
            "*** Update File: b\n*** Move to: a\n@@\n-first\n+second\n*** Update File: ./a\n@@\n-second\n+third",
            "M a\nM ./a\n",
            "third\n",
        ),
        (
            "",
            "*** Add File: b\n+first\n*** Update File: b\n*** Move to: a\n*** Update File: a\n@@\n-first\n+second",
            "A b\nM a\nM a\n",
            "second\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec(setup).unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!("*** Begin Patch\n{body}\n*** End Patch\n")),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{body}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            format!("Success. Updated the following files:\n{summary}")
        );
        assert_eq!(shell.exec("cat /a").unwrap().stdout, expected);
        assert_eq!(shell.exec("test ! -e /b").unwrap().exit_code, 0);
    }
}

#[test]
fn apply_patch_repeated_paths_preserve_identity_until_deletion() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'first\\n' > /a; ln /a /alias")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec_with_options("apply_patch", ExecOptions {
        stdin: Some("*** Begin Patch\n*** Update File: a\n@@\n-first\n+second\n*** Delete File: ./a\n*** Add File: /a\n+third\n*** Delete File: a\n*** End Patch\n".into()),
        ..Default::default()
    }).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(shell.exec("test ! -e /a").unwrap().exit_code, 0);
    assert_eq!(shell.exec("cat /alias").unwrap().stdout, "second\n");
}

#[test]
fn apply_patch_repeated_path_admission_failures_publish_nothing() {
    for (body, error) in [
        (
            "*** Add File: a\n+first\n*** Update File: a\n@@\n-missing\n+second",
            "expected context not found",
        ),
        (
            "*** Delete File: a\n*** Update File: ./a\n@@\n-old\n+second",
            "missing target",
        ),
        ("*** Delete File: a\n*** Delete File: /a", "missing target"),
        (
            "*** Update File: a\n*** Move to: b\n*** Update File: a\n@@\n-old\n+second",
            "missing target",
        ),
        (
            "*** Add File: a\n+first\n*** Update File: a\n@@\n-first\n+second\n*** Delete File: alias",
            "same backing entry",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf 'old\\n' > /a; ln /a /alias")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec_with_options("apply_patch", ExecOptions {
            stdin: Some(format!("*** Begin Patch\n*** Add File: first\n+unpublished\n{body}\n*** End Patch\n")),
            ..Default::default()
        }).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 1, "{body}: {}", result.stderr);
        assert!(result.stderr.contains(error), "{body}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(shell.exec("cat /a /alias").unwrap().stdout, "old\nold\n");
        assert_eq!(
            shell
                .exec("test ! -e /first && test ! -e /b")
                .unwrap()
                .exit_code,
            0
        );
    }
}
