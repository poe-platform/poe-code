use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn tar_transforms_match_single_ascii_collating_and_equivalence_elements() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("printf payload > 'ab-c]_^'").unwrap().exit_code, 0);
    let mut failures = Vec::new();
    // Exact names independently observed in the published tar command.
    for (pattern, expected) in [
        ("[[.a.]]", "Xb-c]_^\n"),
        ("[[=a=]]", "Xb-c]_^\n"),
        ("[[.].]]", "ab-cX_^\n"),
        ("[[.^.]]", "ab-c]_X\n"),
        ("[[.-.]]", "abXc]_^\n"),
    ] {
        for flags in ["g", "gx"] {
            let command = format!("tar -cf archive --transform='s/{pattern}/X/{flags}' 'ab-c]_^' && tar -tf archive");
            let result = shell.exec(&command).unwrap();
            assert!(!result.used_typescript_bridge);
            if (result.exit_code, result.stdout.as_str(), result.stderr.as_str()) != (0, expected, "") {
                failures.push(format!("{command}: {result:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn tar_rejects_invalid_collating_elements_before_replacing_the_archive() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() },
    );
    assert_eq!(shell.exec("printf payload > file; printf original > archive").unwrap().exit_code, 0);
    for pattern in ["[[.ab.]]", "[[.é.]]", "[[=ab=]]"] {
        let result = shell.exec(&format!("tar -cf archive --transform='s/{pattern}/X/g' file")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (2, "", "tar: invalid collation character\n"));
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat archive").unwrap().stdout, "original");
    }
}
