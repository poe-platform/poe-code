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

// The reproduction is recorded tree 2.2.1 output. Neighboring controls were
// captured with tree 2.1.1; maintained tests run only the native Rust runtime.
#[test]
fn matchdirs_retains_selected_directory_and_its_files() {
    let mut shell = shell();
    let selected = "r\n`-- sub\n    `-- c.txt\n\n2 directories, 1 file\n";
    for args in [
        "--matchdirs --prune -P 'sub/' r",
        "--prune -P 'sub/' --matchdirs r",
        "--matchdirs --prune -P sub r",
        "--matchdirs --prune --ignore-case -P 'SUB/' r",
    ] {
        assert_tree(&mut shell, args, selected);
    }
    for args in [
        "--prune -P 'sub/' r",
        "--matchdirs --prune -P 'SUB/' r",
        "--matchdirs --prune -P 'r/' r",
    ] {
        assert_tree(&mut shell, args, "r\n\n0 directories, 0 files\n");
    }
    assert_tree(
        &mut shell,
        "--matchdirs --prune -P 'sub/|empty/' r",
        "r\n|-- empty\n`-- sub\n    `-- c.txt\n\n3 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--matchdirs --prune -P 'sub/' -J -i r",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"directory\",\"name\":\"sub\",\"contents\":[{\"type\":\"file\",\"name\":\"c.txt\"}]}]},{\"type\":\"report\",\"directories\":2,\"files\":1}]\n",
    );
}

#[test]
fn matchdirs_selects_immediate_files_without_leaking_to_descendants_or_siblings() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("mkdir -p r/sub/deep r/other; touch r/sub/deep/x.txt r/other/sub r/other/x.txt r/sub/.hidden")
            .unwrap()
            .exit_code,
        0
    );
    assert_tree(
        &mut shell,
        "--matchdirs --prune -P 'sub/' r",
        "r\n`-- sub\n    `-- c.txt\n\n2 directories, 1 file\n",
    );
    assert_tree(
        &mut shell,
        "--matchdirs --prune -P sub r",
        "r\n|-- other\n|   `-- sub\n`-- sub\n    `-- c.txt\n\n3 directories, 2 files\n",
    );
    assert_tree(
        &mut shell,
        "--matchdirs -P 'sub/' r",
        "r\n|-- empty\n|-- other\n`-- sub\n    |-- c.txt\n    `-- deep\n\n5 directories, 1 file\n",
    );
}

#[test]
fn matchdirs_preserves_exclusions_hidden_filtering_and_depth_limits() {
    let mut shell = shell();
    for flags in ["-I c.txt", "-L 1"] {
        assert_tree(
            &mut shell,
            &format!("--matchdirs --prune -P 'sub/' {flags} r"),
            "r\n`-- sub\n\n2 directories, 0 files\n",
        );
    }
    assert_tree(
        &mut shell,
        "--matchdirs --prune -P 'sub/' -I sub r",
        "r\n\n0 directories, 0 files\n",
    );
    assert_eq!(shell.exec("touch r/sub/.hidden").unwrap().exit_code, 0);
    assert_tree(
        &mut shell,
        "--matchdirs --prune -a -P 'sub/' r",
        "r\n`-- sub\n    |-- .hidden\n    `-- c.txt\n\n2 directories, 2 files\n",
    );
}

#[test]
fn matchdirs_retains_directory_links_without_selecting_their_targets_files() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("mkdir target; touch target/file; ln -s ../target r/link")
            .unwrap()
            .exit_code,
        0
    );
    for flags in ["-P link/", "-P link/ -l", "-P link", "-P link -l"] {
        assert_tree(
            &mut shell,
            &format!("--matchdirs --prune {flags} r"),
            "r\n`-- link -> ../target\n\n2 directories, 0 files\n",
        );
    }
}

#[test]
fn matchdirs_obeys_filesystem_and_output_budgets() {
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
        let error = shell
            .exec("tree --matchdirs --prune -P 'sub/' r")
            .unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
