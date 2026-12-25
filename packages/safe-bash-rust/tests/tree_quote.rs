use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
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

#[test]
fn quotes_match_recorded_tree_output_and_selection_controls() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; printf zz > r/z.txt; printf cc > r/sub/c.txt").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Primary output recorded with tree 2.2.1, LC_ALL=C and TZ=UTC0.
    for (args, expected) in [
        (
            "-Q r",
            "\"r\"\n|-- \"a.txt\"\n|-- \"b.js\"\n|-- \"empty\"\n|-- \"sub\"\n|   `-- \"c.txt\"\n`-- \"z.txt\"\n\n3 directories, 4 files\n",
        ),
        (
            "r",
            "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
        ),
        (
            "-Qfi --noreport -P '*.txt' r",
            "\"r\"\n\"r/a.txt\"\n\"r/empty\"\n\"r/sub\"\n\"r/sub/c.txt\"\n\"r/z.txt\"\n",
        ),
        (
            "-Qd r",
            "\"r\"\n|-- \"empty\"\n`-- \"sub\"\n\n3 directories\n",
        ),
        (
            "-QL1 r",
            "\"r\"\n|-- \"a.txt\"\n|-- \"b.js\"\n|-- \"empty\"\n|-- \"sub\"\n`-- \"z.txt\"\n\n3 directories, 3 files\n",
        ),
    ] {
        assert_tree(&mut shell, args, expected);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

// Neighboring outputs checked against tree 2.1.1; no host comparator runs in CI.
#[test]
fn quotes_escape_labels_and_symlink_targets() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir -p r/sub; touch 'r/space name' 'r/quote\"name' 'r/slash\\name' 'r/line\nname' 'r/tab\tname' 'r/ctl\x01name' 'r/é'; ln -s 'quote\"name' r/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "-Q r",
        "\"r\"\n|-- \"ctl\\001name\"\n|-- \"line\\nname\"\n|-- \"link\" -> \"quote\\\"name\"\n|-- \"quote\\\"name\"\n|-- \"slash\\\\name\"\n|-- \"space name\"\n|-- \"sub\"\n|-- \"tab\\tname\"\n`-- \"\\303\\251\"\n\n2 directories, 8 files\n",
    );
    assert_tree(
        &mut shell,
        "-Qfi --noreport r",
        "\"r\"\n\"r/ctl\\001name\"\n\"r/line\\nname\"\n\"r/link\" -> \"quote\\\"name\"\n\"r/quote\\\"name\"\n\"r/slash\\\\name\"\n\"r/space name\"\n\"r/sub\"\n\"r/tab\\tname\"\n\"r/\\303\\251\"\n",
    );
    let json = "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"ctl\\u0001name\"},{\"type\":\"file\",\"name\":\"line\\nname\"},{\"type\":\"link\",\"name\":\"link\",\"target\":\"quote\\\"name\"},{\"type\":\"file\",\"name\":\"quote\\\"name\"},{\"type\":\"file\",\"name\":\"slash\\\\name\"},{\"type\":\"file\",\"name\":\"space name\"},{\"type\":\"directory\",\"name\":\"sub\"},{\"type\":\"file\",\"name\":\"tab\\tname\"},{\"type\":\"file\",\"name\":\"é\"}]}]\n";
    for flags in ["-QJi", "-Ji"] {
        assert_tree(&mut shell, &format!("{flags} --noreport r"), json);
    }
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn quotes_apply_to_root_operands_and_leave_annotations_outside() {
    let (_, mut shell) = shell();
    let setup = shell
        .exec("mkdir -p 'root space'; touch 'root space/a' 'root space/b'; ln -s 'root space' link")
        .unwrap();
    assert_eq!(setup.exit_code, 0);
    assert_tree(
        &mut shell,
        "-Q --noreport --filelimit=1 'root space'",
        "\"root space\"  [2 entries exceeds filelimit, not opening dir]\n",
    );
    assert_tree(
        &mut shell,
        "-Q --noreport 'root space/a' link",
        "\"root space/a\"\n\"link\"\n|-- \"a\"\n`-- \"b\"\n",
    );
    let result = shell.exec("LC_ALL=C tree -Q --noreport missing").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        result.stdout,
        "\"missing\"  [no such file or directory, lstat '/missing']\n"
    );
    assert_eq!(
        result.stderr,
        "tree: missing: no such file or directory, lstat '/missing'\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn quoted_output_obeys_output_budget() {
    let (_, mut shell) = shell();
    assert_eq!(shell.exec("touch a").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    assert_tree(&mut shell, "--noreport a", "a\n");
    let error = shell.exec("tree -Q --noreport a").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
