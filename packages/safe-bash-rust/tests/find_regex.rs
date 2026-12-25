use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn find_rejects_invalid_regex_before_actions_and_short_circuiting() {
    // Recorded GNU findutils 4.9.0 results; only the executable prefix is normalized.
    for expression in [
        "-delete -regex '['",
        "-true -o -regex '['",
        "-false -a -regex '['",
        "-regex '['",
        "-delete -iregex '['",
        "-print , -regex '['",
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("mkdir tree; printf b >tree/B.TXT").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!("find tree/B.TXT {expression}"))
            .unwrap();
        let retained = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/tree/B.TXT",
            &Default::default(),
        ));
        assert_eq!(
            retained.as_deref(),
            Ok(b"b".as_slice()),
            "{expression}: {result:?}"
        );
        assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
        assert_eq!(result.stdout, "", "{expression}");
        assert_eq!(
            result.stderr,
            "find: failed to compile regular expression '[': Invalid regular expression\n",
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn find_valid_regex_preserves_matching_actions_and_short_circuiting() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir tree; printf b >tree/B.TXT")
            .unwrap()
            .exit_code,
        0
    );
    for (expression, expected) in [
        ("-regex 'tree/[A-Z]\\.TXT'", "tree/B.TXT\n"),
        ("-iregex 'tree/b\\.txt' -print", "tree/B.TXT\n"),
        ("-regex 'B\\.TXT'", ""),
        ("-true -o -delete", ""),
        ("-false -a -delete", ""),
        ("-regex 'missing' -a -delete", ""),
        ("-regex 'tree/.*' -a -print", "tree/B.TXT\n"),
        ("-regex 'tree/.*' -delete", ""),
    ] {
        let result = shell
            .exec(&format!("find tree/B.TXT {expression}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test ! -e tree/B.TXT").unwrap().exit_code, 0);
}

#[test]
fn find_validates_default_gnu_regex_syntax_before_short_circuiting() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // In GNU find's default dialect, groups are escaped and braces are literal.
    for (pattern, expected) in [
        ("[abc", 1),
        ("[]", 1),
        ("[^]", 1),
        ("[[.a]]", 1),
        ("[[=a]]", 1),
        ("[[.unknown.]]", 1),
        ("[[=aa=]]", 1),
        ("[[..]]", 1),
        ("[z-a]", 0),
        (r"\", 1),
        (r"\(", 1),
        (r"\)", 1),
        ("(", 0),
        (")", 0),
        ("{", 0),
        ("+", 0),
        ("*", 0),
        (r"\(a\|b\)", 0),
        (r"\[", 0),
        (r"[\]", 0),
        ("[]a-]", 0),
        ("[^]]", 0),
        ("[a-z]", 0),
        ("[[.a.]]", 0),
        ("[[=a=]]", 0),
        ("[[...]]", 0),
        ("[[:unknown:]]", 0),
    ] {
        let result = shell
            .exec(&format!("find / -maxdepth 0 -true -o -regex '{pattern}'"))
            .unwrap();
        assert_eq!(result.exit_code, expected, "{pattern}: {result:?}");
        assert_eq!(
            result.stdout,
            if expected == 0 { "/\n" } else { "" },
            "{pattern}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn find_posix_extended_regex_selection_is_positional() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p tree/sub; touch tree/a.txt tree/sub/c.txt tree/B.TXT 'tree/(a).txt'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // GNU findutils 4.9.0 recorded a.txt and sub/c.txt for this selector.
    // Sort results because filesystem directory order is not part of the predicate.
    for (expression, expected) in [
        (
            r"-regextype posix-extended -regex '.*/(a|c)\.txt'",
            "tree/a.txt\ntree/sub/c.txt\n",
        ),
        (
            r"-regextype posix-extended -iregex '.*/(a|b|c)\.txt'",
            "tree/B.TXT\ntree/a.txt\ntree/sub/c.txt\n",
        ),
        (r"-regextype posix-extended -regex '(a|c)\.txt'", ""),
        (
            r"-regextype posix-extended -regex '.*/\(a\)\.txt'",
            "tree/(a).txt\n",
        ),
        (
            r"-regextype posix-extended -regex '.*/[ac]{1}\.txt' -type f -print0",
            "tree/a.txt\0tree/sub/c.txt\0",
        ),
        (
            r"-regex 'tree/a\.txt' -o -regextype posix-extended -regex '.*/(c)\.txt'",
            "tree/a.txt\ntree/sub/c.txt\n",
        ),
        (
            r"-regextype posix-extended -regex '.*/(a)\.txt' -o -regextype emacs -regex '.*/\(c\)\.txt'",
            "tree/a.txt\ntree/sub/c.txt\n",
        ),
        (
            r"-false -a -regextype posix-extended -regex '.*/(a)\.txt' -o -regex '.*/(c)\.txt'",
            "tree/sub/c.txt\n",
        ),
        (r"-regextype posix-extended -true -o -delete", ""),
        (r"-regextype posix-extended -false -a -delete", ""),
        (
            r"-regextype posix-extended -regex '.*/(a|c)\.txt' -exec printf '%s\n' {} \;",
            "tree/a.txt\ntree/sub/c.txt\n",
        ),
    ] {
        let result = shell.exec(&format!("find tree {expression}")).unwrap();
        let delimiter = if expected.contains('\0') { '\0' } else { '\n' };
        let mut paths: Vec<_> = result.stdout.split_terminator(delimiter).collect();
        paths.sort_unstable();
        let actual = if paths.is_empty() {
            String::new()
        } else {
            paths.join(&delimiter.to_string()) + &delimiter.to_string()
        };
        assert_eq!(
            (result.exit_code, actual.as_str(), result.stderr.as_str()),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test -f tree/a.txt").unwrap().exit_code, 0);
}

#[test]
fn find_regextype_errors_precede_traversal_and_actions() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch keep").unwrap().exit_code, 0);
    for expression in [
        "-regextype",
        "-regextype unknown",
        "-delete -regextype posix-extended -regex '('",
        "-true -o -regextype posix-extended -iregex '['",
        "-false -a -regextype posix-extended -regex 'a{2,1}'",
    ] {
        let result = shell.exec(&format!("find keep {expression}")).unwrap();
        assert_ne!(result.exit_code, 0, "{expression}: {result:?}");
        assert_eq!(result.stdout, "", "{expression}");
        assert!(result.stderr.starts_with("find: "), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("test -f keep").unwrap().exit_code, 0);
    }
}

#[test]
fn find_extended_regex_obeys_budgets_without_charging_skipped_matches() {
    use safe_bash_rust::commands::search::try_run_search_command;
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    use std::collections::BTreeMap;

    let fs = MemoryVfs::new().fuse();
    for (expression, expected, limited) in [
        (vec!["-true", "-o", "-regex", ".*"], "/\n", false),
        (vec!["-false", "-a", "-regex", ".*"], "", false),
        (vec!["-regex", ".*"], "", true),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                // Visiting the root costs one iteration; regex matching gets none.
                max_loop_iterations: 1,
                ..Default::default()
            },
            None,
        );
        let args: Vec<String> = ["/", "-maxdepth", "0", "-regextype", "posix-extended"]
            .into_iter()
            .chain(expression)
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
        assert_eq!(result.stdout, expected, "{args:?}: {result:?}");
        if limited {
            assert!(
                budget
                    .check_exceeded()
                    .unwrap_err()
                    .contains("maxLoopIterations")
            );
        } else {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            budget.check_exceeded().unwrap();
        }
    }
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        assert!(
            shell
                .exec("find / -maxdepth 0 -regextype posix-extended -regex '.*'")
                .unwrap_err()
                .contains(error)
        );
    }
}
