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

// Primary output recorded with tree 2.2.1; neighboring controls checked with
// tree 2.1.1. Maintained tests use only the native Rust runtime.
#[test]
fn tab_listing_from_stdin_matches_recorded_output() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for operand in [".", ""] {
        assert_tree(
            &mut shell,
            &format!("printf 'a\\n\\tb\\nz\\n' | LC_ALL=C TZ=UTC0 tree --fromtabfile {operand}"),
            ".\n|-- a\n|   `-- b\n`-- z\n\n2 directories, 2 files\n",
        );
    }
}

#[test]
fn tab_names_merge_duplicates_preserve_slashes_and_accept_crlf() {
    assert_tree(
        &mut shell(),
        "printf 'a/b\\r\\n\\tc\\r\\na/b\\n\\td\\n\\n\\td' | LC_ALL=C tree --fromtabfile .",
        ".\n`-- a/b\n    |-- c\n    `-- d\n\n2 directories, 2 files\n",
    );
}

#[test]
fn last_input_mode_wins_and_missing_list_files_fail() {
    assert_tree(
        &mut shell(),
        "printf 'a/b\\n' | LC_ALL=C tree --fromfile --fromtabfile .",
        ".\n`-- a/b\n\n1 directory, 1 file\n",
    );
    assert_tree(
        &mut shell(),
        "printf 'a/b\\n' | LC_ALL=C tree --fromtabfile --fromfile .",
        ".\n`-- a\n    `-- b\n\n2 directories, 1 file\n",
    );
    let result = shell().exec("tree --fromtabfile missing").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn tab_listing_reads_virtual_files_and_redirected_stdin_without_creating_entries() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("mkdir work; cd work; printf 'a\\n\\tb\\nz\\n' > list")
            .unwrap()
            .exit_code,
        0
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree --fromtabfile list",
        "list\n|-- a\n|   `-- b\n`-- z\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree --fromtabfile . < list",
        ".\n|-- a\n|   `-- b\n`-- z\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree .",
        ".\n`-- list\n\n1 directory, 1 file\n",
    );
}

#[test]
fn nested_tabs_sort_siblings_and_return_to_ancestors() {
    assert_tree(
        &mut shell(),
        "printf 'z\\na\\n\\tc\\n\\tb\\n\\t\\td\\ny\\n' | LC_ALL=C tree --fromtabfile .",
        ".\n|-- a\n|   |-- b\n|   |   `-- d\n|   `-- c\n|-- y\n`-- z\n\n3 directories, 4 files\n",
    );
}

#[test]
fn tab_listing_uses_existing_depth_filtering_and_rendering() {
    for (flags, expected) in [
        ("-L 1", ".\n|-- a\n`-- z\n\n2 directories, 1 file\n"),
        ("-d", ".\n`-- a\n\n2 directories\n"),
        (
            "-f",
            ".\n|-- ./a\n|   `-- ./a/b\n`-- ./z\n\n2 directories, 2 files\n",
        ),
        (
            "-Ji",
            "[{\"type\":\"directory\",\"name\":\".\",\"contents\":[{\"type\":\"directory\",\"name\":\"a\",\"contents\":[{\"type\":\"file\",\"name\":\"b\"}]},{\"type\":\"file\",\"name\":\"z\"}]},{\"type\":\"report\",\"directories\":2,\"files\":2}]\n",
        ),
    ] {
        assert_tree(
            &mut shell(),
            &format!("printf 'a\\n\\tb\\nz\\n' | LC_ALL=C tree --fromtabfile {flags} ."),
            expected,
        );
    }
    assert_tree(
        &mut shell(),
        "printf 'a\\n\\tb.txt\\n\\tc.js\\nz\\n' | LC_ALL=C tree --fromtabfile --prune -P '*.txt' .",
        ".\n`-- a\n    `-- b.txt\n\n2 directories, 1 file\n",
    );
}

#[test]
fn empty_and_flat_listings_match_recorded_output() {
    assert_tree(
        &mut shell(),
        "LC_ALL=C tree --fromtabfile .",
        ".\n\n1 directory, 0 files\n",
    );
    assert_tree(
        &mut shell(),
        "printf 'z\\n.hidden\\na\\n' | LC_ALL=C tree --fromtabfile .",
        ".\n|-- .hidden\n|-- a\n`-- z\n\n1 directory, 3 files\n",
    );
}

#[test]
fn tab_listing_obeys_input_and_output_budgets() {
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
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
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
                max_pathname_components: 1,
                ..Default::default()
            },
            "maxPathnameComponents",
        ),
    ] {
        let mut shell = shell();
        shell.exec("printf 'a\\n\\tb\\nz\\n' > list").unwrap();
        shell.set_limits(limits);
        let error = shell.exec("tree --fromtabfile list").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
