use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; printf zz > r/z.txt; printf cc > r/sub/c.txt").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

fn assert_tree(shell: &mut Shell, args: &str, expected: &[u8]) {
    let result = shell
        .exec(&format!("LC_ALL=C TZ=UTC0 tree {args}"))
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args}"
    );
    assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{args}");
    assert!(!result.used_typescript_bridge, "{args}");
}

// Primary output recorded with tree 2.2.1; neighboring controls captured with
// tree 2.1.1. Maintained tests run only the native Rust implementation.
#[test]
fn cp437_matches_recorded_bytes_and_charset_selection() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    let expected = b"r\n\xc3\xc4\xc4 a.txt\n\xc3\xc4\xc4 b.js\n\xc3\xc4\xc4 empty\n\xc3\xc4\xc4 sub\n\xb3   \xc0\xc4\xc4 c.txt\n\xc0\xc4\xc4 z.txt\n\n3 directories, 4 files\n";
    for args in [
        "-S r",
        "--charset=IBM437 r",
        "--charset CP437 r",
        "--charset=UTF-8 -S r",
    ] {
        assert_tree(&mut shell, args, expected);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
    for charset in ["IBM437", "cp437"] {
        let result = shell
            .exec(&format!("LC_ALL=C TREE_CHARSET={charset} tree r"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(stream_string_to_bytes(&result.stdout), expected);
        assert!(!result.used_typescript_bridge);
    }
    assert_tree(&mut shell, "-S --charset=UTF-8 r", "r\n├── a.txt\n├── b.js\n├── empty\n├── sub\n│   └── c.txt\n└── z.txt\n\n3 directories, 4 files\n".as_bytes());
    let ascii = b"r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
    for args in ["r", "-S --charset=ASCII r"] {
        assert_tree(&mut shell, args, ascii);
    }
}

#[test]
fn cp437_respects_branchless_output_and_filters() {
    let (_, mut shell) = shell();
    assert_tree(
        &mut shell,
        "-Si r",
        b"r\na.txt\nb.js\nempty\nsub\nc.txt\nz.txt\n\n3 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "-Sd r",
        b"r\n\xc3\xc4\xc4 empty\n\xc0\xc4\xc4 sub\n\n3 directories\n",
    );
    assert_tree(
        &mut shell,
        "-SJi --noreport r/empty",
        b"[{\"type\":\"directory\",\"name\":\"r/empty\"}]\n",
    );
    assert_tree(
        &mut shell,
        "-SX --noreport r/empty",
        b"<?xml version=\"1.0\" encoding=\"IBM437\"?>\n<tree>\n  <directory name=\"r/empty\">\n  </directory>\n</tree>\n",
    );
    for flags in ["-ASd", "-SAd"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport r"),
            b"r\n\x1b(0tqq \x1b(Bempty\n\x1b(0mqq \x1b(Bsub\n",
        );
    }
}

#[test]
fn cp437_survives_pipelines_and_redirection_without_reencoding_labels() {
    let (_, mut shell) = shell();
    assert_eq!(
        shell
            .exec("mkdir names; touch 'names/é├Ã'")
            .unwrap()
            .exit_code,
        0
    );
    let expected = b"\"names\"\n\xc0\xc4\xc4 \"\\303\\251\\342\\224\\234\\303\\203\"\n";
    assert_tree(&mut shell, "-SQ --noreport names", expected);
    assert_tree(&mut shell, "-SQ --noreport names | cat", expected);
    assert_tree(
        &mut shell,
        "-SQ --noreport names > output; cat output",
        expected,
    );
    assert_tree(
        &mut shell,
        "-SJi --noreport names",
        "[{\"type\":\"directory\",\"name\":\"names\",\"contents\":[{\"type\":\"file\",\"name\":\"é├Ã\"}]}]\n".as_bytes(),
    );
}

#[test]
fn cp437_output_budget_counts_raw_bytes() {
    let (_, mut shell) = shell();
    let expected = b"r\n\xc3\xc4\xc4 empty\n\xc0\xc4\xc4 sub\n";
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len(),
        ..Default::default()
    });
    assert_tree(&mut shell, "-Sd --noreport r", expected);
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len() - 1,
        ..Default::default()
    });
    let error = shell.exec("tree -Sd --noreport r").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
