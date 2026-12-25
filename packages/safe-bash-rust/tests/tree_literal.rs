use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
fn literal_matches_recorded_output_and_selection_controls() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; printf zz > r/z.txt; printf cc > r/sub/c.txt").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Primary output recorded with tree 2.2.1, LC_ALL=C and TZ=UTC0.
    for (args, expected) in [
        (
            "-N r",
            "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
        ),
        (
            "r",
            "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
        ),
        (
            "-Nfi --noreport -P '*.txt' r",
            "r\nr/a.txt\nr/empty\nr/sub\nr/sub/c.txt\nr/z.txt\n",
        ),
        ("-Nd r", "r\n|-- empty\n`-- sub\n\n3 directories\n"),
        (
            "-NL1 r",
            "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n`-- z.txt\n\n3 directories, 3 files\n",
        ),
    ] {
        assert_tree(&mut shell, args, expected);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

// Neighboring outputs captured with tree 2.1.1; CI uses only the Rust runtime.
#[test]
fn literal_preserves_names_and_targets_even_inside_quotes() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir r; touch 'r/line\nname' 'r/tab\tname' 'r/quote\"name' 'r/slash\\name' 'r/é'; ln -s 'line\nname' r/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "-N --noreport r",
        "r\n|-- line\nname\n|-- link -> line\nname\n|-- quote\"name\n|-- slash\\name\n|-- tab\tname\n`-- é\n",
    );
    for flags in ["-NQ", "-QN", "-N -Q", "-Q -N", "-NqQ", "-qNQ"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport r"),
            "\"r\"\n|-- \"line\nname\"\n|-- \"link\" -> \"line\nname\"\n|-- \"quote\"name\"\n|-- \"slash\\name\"\n|-- \"tab\tname\"\n`-- \"é\"\n",
        );
    }
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn literal_keeps_raw_paths_for_filtering_and_lookup() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir -p 'root\nname/dir\tname'; touch 'root\nname/dir\tname/a\"b'; ln -s 'dir\tname' 'root\nname/link'").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "-Nfi --noreport -P 'a\"b' -I link 'root\nname'",
        "root\nname\nroot\nname/dir\tname\nroot\nname/dir\tname/a\"b\n",
    );
    assert_tree(
        &mut shell,
        "-NQ --noreport 'root\nname/dir\tname/a\"b'",
        "\"root\nname/dir\tname/a\"b\"\n",
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn literal_does_not_disable_json_escaping() {
    let (_, mut shell) = shell();
    assert_eq!(
        shell
            .exec("mkdir r; touch 'r/line\nname'; ln -s 'line\nname' r/link")
            .unwrap()
            .exit_code,
        0
    );
    for flags in ["-Ji", "-NJi", "-JNi", "-NQJi"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport r"),
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"line\\nname\"},{\"type\":\"link\",\"name\":\"link\",\"target\":\"line\\nname\"}]}]\n",
        );
    }
}
