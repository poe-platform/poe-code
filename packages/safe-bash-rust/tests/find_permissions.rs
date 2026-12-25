use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(mode: u32) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(&format!("printf b >keep; chmod {mode:o} keep"))
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    shell
}

#[test]
fn find_rejects_numeric_plus_permissions_before_actions() {
    // Recorded GNU findutils 4.9.0: exit 1, no output or file mutation.
    for expression in [
        "-perm +111",
        "-perm +111 -delete",
        "-delete -perm +111",
        "-true -o -perm +111 -delete",
        "-exec echo unexpected \\; -perm +111",
        "-perm +000 -delete",
        "-perm +755 -delete",
    ] {
        let mut shell = fixture(0o755);
        let result = shell.exec(&format!("find keep {expression}")).unwrap();
        let operand = expression
            .split("-perm ")
            .nth(1)
            .unwrap()
            .split(' ')
            .next()
            .unwrap();
        assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
        assert_eq!(result.stdout, "", "{expression}");
        assert_eq!(result.stderr, format!("find: invalid mode '{operand}'\n"));
        assert!(!result.used_typescript_bridge);
        let retained = shell.exec("cat keep; stat -c '%a' keep").unwrap();
        assert_eq!(retained.exit_code, 0, "{retained:?}");
        assert_eq!(retained.stdout, "b755\n");
    }
}

#[test]
fn find_preserves_permission_matching_and_lazy_actions() {
    for (operand, mode, matches) in [
        ("/111", 0o755, true),
        ("/111", 0o644, false),
        ("-111", 0o755, true),
        ("-111", 0o100, false),
        ("755", 0o755, true),
        ("755", 0o111, false),
        ("+x", 0o111, true),
        ("+x", 0o755, false),
        ("/+x", 0o100, true),
        ("-+x", 0o755, true),
    ] {
        let mut shell = fixture(mode);
        let result = shell
            .exec(&format!("find keep -perm {operand} -delete"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{operand} on {mode:o}"
        );
        assert!(!result.used_typescript_bridge);
        let exists = shell.exec("test -e keep").unwrap();
        assert_eq!(
            exists.exit_code,
            i32::from(matches),
            "{operand} on {mode:o}"
        );
    }
}
