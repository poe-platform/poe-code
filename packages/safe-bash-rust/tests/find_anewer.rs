use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn anewer_compares_candidate_access_time_to_reference_modification_time() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; touch -d @100 tree/a.txt; touch -d @200 tree/B.TXT; \
             touch -a -d @50 tree/B.TXT; touch -m -d @50 tree/a.txt; \
             touch -d @100 reference; touch -a -d @300 reference; \
             touch -d @101 accessed; touch -m -d @10 accessed; \
             ln -s reference ref-link; ln -s accessed candidate-link",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    for (arguments, expected) in [
        // Distinct access/modify times catch accidentally reusing -newer.
        ("tree/a.txt tree/B.TXT -anewer tree/a.txt", "tree/a.txt\n"),
        ("tree/a.txt tree/B.TXT -newer tree/a.txt", "tree/B.TXT\n"),
        ("tree/a.txt accessed -anewer reference", "accessed\n"),
        ("tree/a.txt accessed -newer reference", ""),
        ("-P accessed -anewer ref-link", ""),
        ("-L accessed -anewer ref-link", "accessed\n"),
        ("-H accessed -anewer ref-link", "accessed\n"),
        ("-L candidate-link -anewer reference", "candidate-link\n"),
        (
            "accessed -type f -anewer reference -printf '%f\\n'",
            "accessed\n",
        ),
        ("accessed -anewer reference -print0", "accessed\0"),
        ("accessed -false -a -anewer reference -delete", ""),
        ("accessed -true -o -anewer reference -delete", ""),
        ("accessed ! -anewer reference -delete", ""),
    ] {
        let result = shell.exec(&format!("find {arguments}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{arguments}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test -f accessed").unwrap().exit_code, 0);

    // Compact recorded GNU findutils 4.9.0 audit result, with atime == mtime.
    assert_eq!(
        shell
            .exec("touch -d @100 tree/a.txt; touch -d @200 tree/B.TXT")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell
        .exec("find tree/a.txt tree/B.TXT -anewer tree/a.txt")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "tree/B.TXT\n", "")
    );
    assert!(!result.used_typescript_bridge);
    let result = shell
        .exec("find tree/a.txt tree/B.TXT -anewer reference -delete")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    assert_eq!(
        shell
            .exec("test -f tree/a.txt && test ! -e tree/B.TXT")
            .unwrap()
            .exit_code,
        0
    );
}

#[test]
fn anewer_validates_references_in_the_virtual_filesystem_and_preserves_budgets() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("touch -d @1 reference; touch -d @2 candidate")
            .unwrap()
            .exit_code,
        0
    );
    for (expression, code, message) in [
        ("-anewer", 2, "requires an argument"),
        ("-delete -anewer /etc/passwd", 1, "ENOENT"),
        ("-true -o -anewer missing", 1, "ENOENT"),
    ] {
        let result = shell.exec(&format!("find candidate {expression}")).unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains(message), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test -f candidate").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find candidate -anewer reference")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find candidate -anewer reference")
            .unwrap_err()
            .contains("maxFileSystemOperations")
    );
}
