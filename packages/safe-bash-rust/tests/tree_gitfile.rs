use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    setup(
        &mut shell,
        "mkdir -p r/empty; printf a > r/a.txt; printf b > r/b.js; printf '*.txt\n' > ignore",
    );
    shell
}

fn setup(shell: &mut Shell, command: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
}

fn assert_tree(shell: &mut Shell, args: &str, expected: &str) {
    let result = shell
        .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    assert_eq!(result.stdout, expected, "{args}");
    assert!(!result.used_typescript_bridge, "{args}");
}

// Outputs captured with the independent tree 2.2.1 reference. Maintained
// tests execute only the Rust implementation against a virtual filesystem.
#[test]
fn explicit_gitfile_matches_recorded_output_and_leaves_default_unfiltered() {
    let mut shell = shell();
    for args in [
        "--gitfile=ignore r",
        "--gitfile ignore r",
        "--gitfile=ignore --filelimit=2 r",
    ] {
        assert_tree(
            &mut shell,
            args,
            "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
        );
    }
    assert_tree(
        &mut shell,
        "r",
        "r\n|-- a.txt\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
    );
    assert_eq!(shell.exec("cat ignore").unwrap().stdout, "*.txt\n");
}

#[test]
fn explicit_rules_apply_to_each_root_and_keep_their_file_base() {
    let mut shell = shell();
    setup(&mut shell, "mkdir s; touch s/a.txt s/b.js");
    assert_tree(
        &mut shell,
        "--gitfile=ignore r s",
        "r\n|-- b.js\n`-- empty\ns\n`-- b.js\n\n3 directories, 2 files\n",
    );
    // tree bases anchored explicit rules on the supplied file path, rather
    // than rebasing them onto each operand or the file's parent directory.
    setup(&mut shell, "printf '/a.txt\nr/a.txt\n' > ignore");
    assert_tree(
        &mut shell,
        "--gitfile=ignore r",
        "r\n|-- a.txt\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
    );
    setup(&mut shell, "printf '/a.txt\n' > r/.gitignore");
    assert_tree(
        &mut shell,
        "--gitfile=r r",
        "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
    );
}

#[test]
fn explicit_rules_combine_with_virtual_git_dir_excludes() {
    let mut shell = shell();
    setup(
        &mut shell,
        "mkdir -p git/info; printf '*.js\n' > git/info/exclude",
    );
    let result = shell
        .exec("GIT_DIR=git LC_ALL=C tree --gitfile=ignore r")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "r\n`-- empty\n\n2 directories, 0 files\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn gitfile_filters_before_pruning_and_structured_output() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "--gitfile ignore --prune r",
        "r\n`-- b.js\n\n1 directory, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--gitfile=ignore -Ji r",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"b.js\"},{\"type\":\"directory\",\"name\":\"empty\"}]},{\"type\":\"report\",\"directories\":2,\"files\":1}]\n",
    );
}

#[test]
fn exceptions_override_exclusions_in_either_file_order() {
    let mut shell = shell();
    setup(&mut shell, "printf '!a.txt\nempty/\n' > exceptions");
    for args in [
        "--gitfile ignore --gitfile exceptions r",
        "--gitfile exceptions --gitfile ignore r",
    ] {
        assert_tree(
            &mut shell,
            args,
            "r\n|-- a.txt\n`-- b.js\n\n1 directory, 2 files\n",
        );
    }
    setup(&mut shell, "printf '!a.txt\n*.txt\nempty/\n' > ignore");
    assert_tree(
        &mut shell,
        "--gitfile=ignore r",
        "r\n|-- a.txt\n`-- b.js\n\n1 directory, 2 files\n",
    );
}

#[test]
fn gitfile_enables_scoped_local_rules_without_leaking_between_siblings() {
    let mut shell = shell();
    setup(
        &mut shell,
        "mkdir r/sub r/other; touch r/sub/a.txt r/sub/b.js r/other/b.js; printf 'b.js\n' > r/sub/.gitignore; printf '!a.txt\n' > r/.gitignore",
    );
    assert_tree(
        &mut shell,
        "--gitfile=ignore r",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- other\n|   `-- b.js\n`-- sub\n    `-- a.txt\n\n4 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitfile=ignore --prune r",
        "r\n|-- a.txt\n|-- b.js\n|-- other\n|   `-- b.js\n`-- sub\n    `-- a.txt\n\n3 directories, 4 files\n",
    );
}

#[test]
fn gitfile_parses_comments_spaces_directory_patterns_and_case() {
    let mut shell = shell();
    setup(
        &mut shell,
        "mkdir r/cache; touch r/cache/data r/C.TXT; printf '# comment\n\n*.txt   \ncache/\n' > ignore",
    );
    assert_tree(
        &mut shell,
        "--gitfile=ignore r",
        "r\n|-- C.TXT\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitfile=ignore --ignore-case r",
        "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
    );
}

#[test]
fn gitfile_reports_missing_file_and_missing_argument_before_output() {
    let mut shell = shell();
    for (args, diagnostic) in [
        (
            "--gitfile=missing r",
            "tree: Could not load gitignore file\n",
        ),
        (
            "-Ji --gitfile missing r",
            "tree: Could not load gitignore file\n",
        ),
        ("--gitfile", "tree: Missing argument to --gitfile\n"),
    ] {
        let result = shell.exec(&format!("tree {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", diagnostic)
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn gitfile_reads_obey_input_and_filesystem_budgets() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        let error = shell.exec("tree --gitfile=ignore r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
