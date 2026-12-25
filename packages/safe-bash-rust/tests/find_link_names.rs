use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn find_link_names_match_stored_targets_and_follow_policy() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir -p /work/tree/dir; cd /work; touch tree/a.txt; ln -s a.txt tree/link-file; ln -s missing tree/broken; ln -s ./a.txt tree/relative; ln -s dir tree/link-dir; ln -s /etc/passwd tree/outside").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));

    // The first two outputs were recorded with GNU find 4.9.0.
    // The remaining cases cover stored spelling, follow policy, and actions.
    for (args, expected) in [
        ("tree -lname 'a*'", "tree/link-file\n"),
        ("tree -ilname 'A*'", "tree/link-file\n"),
        ("tree -lname 'A*'", ""),
        ("tree -lname './a*'", "tree/relative\n"),
        ("tree -lname '*a.txt'", "tree/link-file\ntree/relative\n"),
        ("tree -lname '[a-c].?xt'", "tree/link-file\n"),
        ("tree -lname 'dir'", "tree/link-dir\n"),
        ("tree -lname 'missing'", "tree/broken\n"),
        ("tree -lname '/etc/*'", "tree/outside\n"),
        ("-P tree/link-file -lname '*'", "tree/link-file\n"),
        ("-H tree/link-file -lname '*'", ""),
        ("-H tree -lname 'a*'", "tree/link-file\n"),
        ("-L tree -lname 'a*'", ""),
        ("-L tree -ilname 'MISSING'", "tree/broken\n"),
        ("-L tree/outside -lname '/etc/*'", "tree/outside\n"),
        ("tree -type f -lname '*'", ""),
        (
            "tree -lname 'a*' -a -name 'link-*' -print0",
            "tree/link-file\0",
        ),
        ("tree -false -a -lname '*' -o -name a.txt", "tree/a.txt\n"),
        (
            "tree -lname 'a*' -exec printf '%s\\n' {} \\;",
            "tree/link-file\n",
        ),
        ("tree -lname 'a*' -print -quit", "tree/link-file\n"),
    ] {
        let result = shell.exec(&format!("find {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
    for option in ["-lname", "-ilname"] {
        let result = shell.exec(&format!("find tree {option}")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("find: {option} requires an argument\n")
        );
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: "tree/link-file\n".len() - 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("find tree -lname 'a*'")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn find_link_target_reads_obey_short_circuiting_and_filesystem_budget() {
    use safe_bash_rust::ExecutionBudget;
    use safe_bash_rust::commands::search::try_run_search_command;
    use safe_bash_rust::vfs::fuse_runtime::symlink_fuse_path;
    use std::collections::BTreeMap;

    let fs = MemoryVfs::new().fuse();
    run_fuse_future(symlink_fuse_path(
        &fs,
        b"target",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    for (expression, limit, expected) in [
        (vec!["-true", "-o", "-lname", "*"], 1, "link\n"),
        (vec!["-false", "-a", "-lname", "*"], 1, ""),
        (vec!["-lname", "*"], 2, "link\n"),
        (vec!["-lname", "*"], 1, ""),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_filesystem_operations: limit,
                ..Default::default()
            },
            None,
        );
        let args: Vec<String> = std::iter::once("link")
            .chain(expression.iter().copied())
            .map(String::from)
            .collect();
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
        if expression.len() == 2 && limit == 1 {
            assert_eq!(result.exit_code, 1);
            assert!(
                result.stderr.contains("maxFileSystemOperations"),
                "{result:?}"
            );
        } else {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        }
        assert_eq!(result.stdout, expected, "{args:?}");
    }
    run_fuse_future(fs.destroy()).unwrap();
}
