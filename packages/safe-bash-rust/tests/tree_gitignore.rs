use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell(setup: &str) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(setup).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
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

// Primary output recorded with tree 2.2.1; neighboring controls captured with
// tree 2.1.1. Maintained tests execute only the native Rust implementation.
#[test]
fn gitignore_matches_recorded_output_and_is_opt_in() {
    let mut shell = shell(
        "mkdir -p r/empty; printf a > r/a.txt; printf b > r/b.js; printf '*.txt\\n' > r/.gitignore",
    );
    assert_tree(
        &mut shell,
        "--gitignore r",
        "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "r",
        "r\n|-- a.txt\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore --prune r",
        "r\n`-- b.js\n\n1 directory, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore --filelimit=2 r",
        "r\n|-- b.js\n`-- empty\n\n2 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -Ji r",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"b.js\"},{\"type\":\"directory\",\"name\":\"empty\"}]},{\"type\":\"report\",\"directories\":2,\"files\":1}]\n",
    );
    assert_eq!(shell.exec("cat r/.gitignore").unwrap().stdout, "*.txt\n");
}

fn nested_shell() -> Shell {
    shell(
        "mkdir -p r/empty r/sub/deep r/peer r/cache; \
        touch r/a.txt r/b.js r/keep.txt r/sub/a.txt r/sub/local.txt r/sub/drop.js \
        r/sub/deep/secret.js r/sub/deep/keep.txt r/peer/peer.js r/peer/a.txt r/cache/child; \
        printf '# comment\\n*.txt\\n!keep.txt\\n/cache/\\n/sub/drop.js\\nsub/**/secret.js\\n' > r/.gitignore; \
        printf '!local.txt\\n*.js\\n' > r/sub/.gitignore",
    )
}

#[test]
fn nested_rules_inherit_without_leaking_into_siblings() {
    let mut shell = nested_shell();
    assert_tree(
        &mut shell,
        "--gitignore r",
        "r\n|-- b.js\n|-- empty\n|-- keep.txt\n|-- peer\n|   `-- peer.js\n`-- sub\n    |-- deep\n    |   `-- keep.txt\n    `-- local.txt\n\n5 directories, 5 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore --prune r",
        "r\n|-- b.js\n|-- keep.txt\n|-- peer\n|   `-- peer.js\n`-- sub\n    |-- deep\n    |   `-- keep.txt\n    `-- local.txt\n\n4 directories, 5 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -a -i --noreport r",
        "r\n.gitignore\nb.js\nempty\nkeep.txt\npeer\npeer.js\nsub\n.gitignore\ndeep\nkeep.txt\nlocal.txt\n",
    );
}

#[test]
fn nested_exclusions_are_removed_before_visiting_later_siblings() {
    let mut shell = shell(
        "mkdir -p r/a r/z; touch r/a/file.txt r/z/file.txt; printf '*.txt\\n' > r/a/.gitignore",
    );
    assert_tree(
        &mut shell,
        "--gitignore r",
        "r\n|-- a\n`-- z\n    `-- file.txt\n\n3 directories, 1 file\n",
    );
}

#[test]
fn patterns_support_anchors_globstars_directories_and_escaped_literals() {
    let mut shell = shell(
        "mkdir -p r/a/deep r/b r/cache other; \
        touch r/root.js r/keep.txt r/drop.txt r/a/root.js r/a/secret.js r/a/deep/secret.js \
        r/a/deep/keep.js r/b/cache 'r/#literal' 'r/!literal' 'r/space ' other/drop.txt; \
        printf '%s\\n' '!keep.txt' '*.txt' '/root.js' 'a/**/secret.js' 'cache/' '\\#literal' '\\!literal' 'space\\ ' > r/.gitignore",
    );
    assert_tree(
        &mut shell,
        "--gitignore r other",
        "r\n|-- a\n|   |-- deep\n|   |   `-- keep.js\n|   `-- root.js\n|-- b\n|   `-- cache\n`-- keep.txt\nother\n`-- drop.txt\n\n5 directories, 5 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -d r",
        "r\n|-- a\n|   `-- deep\n`-- b\n\n4 directories\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -P '*.txt' r",
        "r\n|-- a\n|   `-- deep\n|-- b\n`-- keep.txt\n\n4 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -I keep.txt r",
        "r\n|-- a\n|   |-- deep\n|   |   `-- keep.js\n|   `-- root.js\n`-- b\n    `-- cache\n\n4 directories, 3 files\n",
    );
}

#[test]
fn gitignore_scopes_follow_directory_links_and_preserve_cycle_detection() {
    let mut shell = shell(
        "mkdir -p r/sub r/peer; touch r/sub/a.txt r/sub/b.js r/sub/c.md r/peer/b.js; \
        printf '*.txt\\n' > r/.gitignore; printf '*.js\\n' > r/sub/.gitignore; \
        ln -s sub r/link; ln -s .. r/sub/up",
    );
    assert_tree(
        &mut shell,
        "--gitignore r",
        "r\n|-- link -> sub\n|-- peer\n|   `-- b.js\n`-- sub\n    |-- c.md\n    `-- up -> ..\n\n5 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--gitignore -l r",
        "r\n|-- link -> sub\n|   |-- c.md\n|   `-- up -> ..  [recursive, not followed]\n|-- peer\n|   `-- b.js\n`-- sub\n    |-- c.md\n    `-- up -> ..  [recursive, not followed]\n\n6 directories, 3 files\n",
    );
}

#[test]
fn gitignore_obeys_filesystem_input_work_and_output_budgets() {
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
                max_input_bytes: 32,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = nested_shell();
        shell.set_limits(limits);
        let error = shell.exec("tree --gitignore --prune r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
