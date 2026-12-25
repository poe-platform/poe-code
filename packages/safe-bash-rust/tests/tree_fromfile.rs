use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

fn assert_tree(shell: &mut Shell, command: &str, expected: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{command}"
    );
    assert_eq!(result.stdout, expected, "{command}");
    assert!(!result.used_typescript_bridge);
}

// Reproductions record tree 2.2.1; neighboring outputs were captured with 2.1.1.
// Maintained tests execute only the native Rust runtime.
#[test]
fn absolute_and_trailing_slash_lists_build_a_tree_without_filesystem_access() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for (input, expected) in [
        ("/a/c\\n", ".\n`-- a\n    `-- c\n\n2 directories, 1 file\n"),
        (
            "a/\\na/b\\n",
            ".\n`-- a\n    `-- b\n\n2 directories, 1 file\n",
        ),
    ] {
        assert_tree(
            &mut shell,
            &format!("printf '{input}' | LC_ALL=C tree --fromfile ."),
            expected,
        );
    }
}

#[test]
fn path_lists_filter_hidden_names_only_below_the_root() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for (input, flags, expected) in [
        (
            "./a\\n",
            "",
            ".\n`-- .\n    `-- a\n\n2 directories, 1 file\n",
        ),
        (
            "../b\\n",
            "",
            ".\n`-- ..\n    `-- b\n\n2 directories, 1 file\n",
        ),
        (
            "./a\\n../b\\n/a/c\\n",
            "",
            ".\n|-- .\n|   `-- a\n|-- ..\n|   `-- b\n`-- a\n    `-- c\n\n4 directories, 3 files\n",
        ),
        (
            ".a/b\\n",
            "",
            ".\n`-- .a\n    `-- b\n\n2 directories, 1 file\n",
        ),
        (
            ".hidden\\na/.b\\na/visible\\n",
            "",
            ".\n|-- .hidden\n`-- a\n    `-- visible\n\n2 directories, 2 files\n",
        ),
        (
            ".hidden\\na/.b\\na/visible\\n",
            "-a",
            ".\n|-- .hidden\n`-- a\n    |-- .b\n    `-- visible\n\n2 directories, 3 files\n",
        ),
        (
            ".a/b\\nvisible\\n",
            "-I .a",
            ".\n`-- visible\n\n1 directory, 1 file\n",
        ),
        (
            ".a/.b\\nvisible\\n",
            "--prune",
            ".\n`-- visible\n\n1 directory, 1 file\n",
        ),
    ] {
        assert_tree(
            &mut shell,
            &format!("printf '{input}' | LC_ALL=C TZ=UTC0 tree --fromfile {flags} ."),
            expected,
        );
    }
}

#[test]
fn lists_merge_duplicates_and_preserve_hidden_and_dot_components() {
    assert_tree(
        &mut shell(),
        "printf 'z\\na/b\\na\\na/b\\nempty/\\n.hidden\\n' | LC_ALL=C tree --fromfile",
        ".\n|-- .hidden\n|-- a\n|   `-- b\n|-- empty\n`-- z\n\n3 directories, 3 files\n",
    );
    assert_tree(
        &mut shell(),
        "printf './a//b\\n../c\\n/\\n\\n' | LC_ALL=C tree --fromfile .",
        ".\n|-- .\n|   `-- a\n|       `-- b\n`-- ..\n    `-- c\n\n4 directories, 2 files\n",
    );
    assert_tree(
        &mut shell(),
        "tree --fromfile .",
        ".\n\n1 directory, 0 files\n",
    );
}

#[test]
fn list_operands_and_redirected_stdin_are_read_without_inspecting_listed_paths() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("printf 'a/b\\r\\na/c' > list; mkdir a; touch a/unlisted")
            .unwrap()
            .exit_code,
        0
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree --fromfile list",
        "list\n`-- a\n    |-- b\n    `-- c\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree --fromfile . < list",
        ".\n`-- a\n    |-- b\n    `-- c\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree a",
        "a\n`-- unlisted\n\n1 directory, 1 file\n",
    );
    let missing = shell.exec("tree --fromfile missing").unwrap();
    assert_ne!(missing.exit_code, 0);
    assert!(!missing.used_typescript_bridge);
}

#[test]
fn path_lists_share_selection_and_rendering() {
    for (flags, expected) in [
        ("-L 1", ".\n|-- a\n`-- empty\n\n3 directories, 0 files\n"),
        ("-d", ".\n|-- a\n`-- empty\n\n3 directories\n"),
        (
            "--prune -P b",
            ".\n`-- a\n    `-- b\n\n2 directories, 1 file\n",
        ),
        (
            "-I b",
            ".\n|-- a\n|   `-- c\n`-- empty\n\n3 directories, 1 file\n",
        ),
        (
            "-rf --noreport",
            ".\n|-- ./empty\n`-- ./a\n    |-- ./a/c\n    `-- ./a/b\n",
        ),
        (
            "-Ji",
            "[{\"type\":\"directory\",\"name\":\".\",\"contents\":[{\"type\":\"directory\",\"name\":\"a\",\"contents\":[{\"type\":\"file\",\"name\":\"b\"},{\"type\":\"file\",\"name\":\"c\"}]},{\"type\":\"directory\",\"name\":\"empty\"}]},{\"type\":\"report\",\"directories\":3,\"files\":2}]\n",
        ),
    ] {
        assert_tree(
            &mut shell(),
            &format!("printf 'a/b\\na/c\\nempty/\\n' | LC_ALL=C tree --fromfile {flags} ."),
            expected,
        );
    }
}

#[test]
fn path_list_parsing_and_output_obey_execution_limits() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 12,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        let error = shell
            .exec("printf 'a/b/c/d\\n' | tree --fromfile .")
            .unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}

#[test]
fn path_lists_bound_retained_memory_and_depth() {
    let mut shell = shell();
    let input: String = (0..100).map(|n| format!("file{n}\\n")).collect();
    assert_eq!(
        shell
            .exec(&format!("printf '{input}' > list"))
            .unwrap()
            .exit_code,
        0
    );
    shell.set_limits(ShellLimits {
        max_memory_bytes: 16 * 1024,
        ..Default::default()
    });
    let error = shell.exec("tree --fromfile list").unwrap_err();
    assert!(error.contains("Memory budget exceeded"), "{error}");

    shell.set_limits(ShellLimits {
        max_pathname_components: 2,
        ..Default::default()
    });
    let result = shell.exec("printf 'a/b/c\\n' | tree --fromfile .").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("ENAMETOOLONG"), "{}", result.stderr);
}
