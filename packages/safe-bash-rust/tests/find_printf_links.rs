use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir tree tree/dir; printf a >tree/a.txt; ln -s a.txt tree/link-file; ln -s dir tree/link-dir; ln -s missing tree/dangling; ln -s a.txt/child tree/notdir; ln -s loop tree/loop; ln -s link-file tree/chain; ln -s /etc/passwd tree/outside").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
}

#[test]
fn find_printf_link_text_and_target_type() {
    let mut shell = fixture();
    // Recorded GNU findutils 4.9.0 behavior; no host reference tool is invoked.
    for (arguments, expected) in [
        ("tree/link-file -printf '%l\\n'", "a.txt\n"),
        ("tree/link-file -printf '%Y\\n'", "f\n"),
        ("tree/a.txt -printf '%y|%l|%Y\\n'", "f||f\n"),
        ("tree/dir -printf '%y|%l|%Y\\n'", "d||d\n"),
        ("tree/link-dir -printf '%y|%l|%Y\\n'", "l|dir|d\n"),
        ("tree/chain -printf '%y|%l|%Y\\n'", "l|link-file|f\n"),
        ("tree/dangling -printf '%y|%l|%Y\\n'", "l|missing|N\n"),
        ("tree/notdir -printf '%y|%l|%Y\\n'", "l|a.txt/child|N\n"),
        ("tree/loop -printf '%y|%l|%Y\\n'", "l|loop|L\n"),
        ("tree/outside -printf '%y|%l|%Y\\n'", "l|/etc/passwd|N\n"),
        ("-H tree/link-file -printf '%y|%l|%Y\\n'", "f||f\n"),
        ("-L tree/link-file -printf '%y|%l|%Y\\n'", "f||f\n"),
        ("-L tree/dangling -printf '%y|%l|%Y\\n'", "l|missing|N\n"),
        (
            "-H tree -name link-file -printf '%y|%l|%Y\\n'",
            "l|a.txt|f\n",
        ),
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
}

#[test]
fn find_printf_links_preserve_actions_and_short_circuiting() {
    let mut shell = fixture();
    for (arguments, expected) in [
        (
            "tree/link-file -type l -lname a.txt -printf '%p|%f|%y|%l|%Y|%%\\0' -quit -print",
            "tree/link-file|link-file|l|a.txt|f|%\0",
        ),
        ("tree/loop -false -a -printf '%Y%l'", ""),
        ("tree/loop -true -o -printf '%Y%l'", ""),
        (
            "tree/link-file -printf '%l' , -print",
            "a.txttree/link-file\n",
        ),
        ("tree/loop -printf '%%Y\\c%Y%l'", "%Y"),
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
    for (path, error) in [("loop", "ELOOP"), ("notdir", "ENOTDIR")] {
        let result = shell
            .exec(&format!("find -L tree/{path} -printf '%Y'"))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains(error));
    }
}

#[test]
fn find_printf_links_obey_budgets() {
    let mut shell = fixture();
    shell.set_limits(ShellLimits {
        max_output_bytes: 2,
        ..Default::default()
    });
    let error = shell.exec("find tree/link-file -printf '%l'").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 1,
        ..Default::default()
    });
    let error = shell.exec("find tree/link-file -printf '%Y'").unwrap_err();
    assert!(error.contains("maxFileSystemOperations"), "{error}");
}

#[test]
fn find_printf_resolves_links_only_when_the_directive_is_reached() {
    use safe_bash_rust::ExecutionBudget;
    use safe_bash_rust::commands::search::try_run_search_command;
    use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, symlink_fuse_path};
    use std::collections::BTreeMap;

    let fs = MemoryVfs::new().fuse();
    run_fuse_future(symlink_fuse_path(
        &fs,
        b"missing",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    for (expression, limit, expected, exit_code) in [
        (vec!["-false", "-a", "-printf", "%l%Y"], 1, "", 0),
        (vec!["-true", "-o", "-printf", "%l%Y"], 1, "", 0),
        (vec!["-printf", "%%l%%Y"], 1, "%l%Y", 0),
        (vec!["-printf", "stop\\c%l%Y"], 1, "stop", 0),
        (vec!["-printf", "%l"], 2, "missing", 0),
        (vec!["-printf", "%Y"], 2, "N", 0),
        (vec!["-printf", "%l"], 1, "", 1),
        (vec!["-printf", "%Y"], 1, "", 1),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_filesystem_operations: limit,
                ..Default::default()
            },
            None,
        );
        let args = std::iter::once("link")
            .chain(expression)
            .map(String::from)
            .collect::<Vec<_>>();
        let result = try_run_search_command(
            "find",
            &args,
            "",
            &mut "/".into(),
            &mut BTreeMap::new(),
            &fs,
            &budget,
            |_, _, _, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (exit_code, expected),
            "{args:?}: {result:?}"
        );
        if exit_code == 0 {
            assert!(result.stderr.is_empty(), "{result:?}");
        } else {
            assert!(
                result.stderr.contains("maxFileSystemOperations"),
                "{result:?}"
            );
        }
    }
}
