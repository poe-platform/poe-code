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
    let setup = shell
        .exec(
            "mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; \
         printf zz > r/z.txt; printf cc > r/sub/c.txt",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    shell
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

// The primary output was recorded with tree 2.2.1; neighboring controls
// were also checked against tree 2.1.1. CI uses only the native Rust runtime.
#[test]
fn prune_matches_recorded_filtered_tree_output() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' r",
        "r\n|-- a.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n2 directories, 3 files\n",
    );
    assert_tree(
        &mut shell,
        "-P '*.txt' r",
        "r\n|-- a.txt\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 3 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune r",
        "r\n|-- a.txt\n|-- b.js\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n2 directories, 4 files\n",
    );
}

#[test]
fn prune_removes_empty_ancestors_and_respects_exclusions_and_hidden_files() {
    let mut shell = shell();
    let setup = shell
        .exec("mkdir -p r/dead/deeper; touch r/dead/deeper/x.js r/empty/.hidden.txt")
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' r",
        "r\n|-- a.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n2 directories, 3 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' -I c.txt r",
        "r\n|-- a.txt\n`-- z.txt\n\n1 directory, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune -a -P '*.txt' r",
        "r\n|-- a.txt\n|-- empty\n|   `-- .hidden.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune -P '*.none' r",
        "r\n\n0 directories, 0 files\n",
    );
}

#[test]
fn prune_respects_depth_and_directory_only_mode() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "--prune -L 1 -P '*.txt' r",
        "r\n|-- a.txt\n`-- z.txt\n\n1 directory, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--prune -d r",
        "r\n|-- empty\n`-- sub\n\n3 directories\n",
    );
}

#[test]
fn prune_renders_json_and_last_branch_after_filtering() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' -J -i r",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"a.txt\"},{\"type\":\"directory\",\"name\":\"sub\",\"contents\":[{\"type\":\"file\",\"name\":\"c.txt\"}]},{\"type\":\"file\",\"name\":\"z.txt\"}]},{\"type\":\"report\",\"directories\":2,\"files\":3}]\n",
    );
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' -I 'a.txt|z.txt' r",
        "r\n`-- sub\n    `-- c.txt\n\n2 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--prune -P '*.txt' -r -f -i --noreport r",
        "r\nr/z.txt\nr/sub\nr/sub/c.txt\nr/a.txt\n",
    );
}

#[test]
fn prune_handles_directory_symlinks_and_cycles() {
    let mut shell = shell();
    let setup = shell
        .exec("ln -s empty r/link.txt; ln -s .. r/sub/up.txt")
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    for flags in ["", "-l"] {
        assert_tree(
            &mut shell,
            &format!("--prune {flags} -P '*.txt' r"),
            "r\n|-- a.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n2 directories, 3 files\n",
        );
    }
}

#[test]
fn prune_obeys_filesystem_and_output_budgets() {
    for (limits, diagnostic) in [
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
        let error = shell.exec("tree --prune -P '*.txt' r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
