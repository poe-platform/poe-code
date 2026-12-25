use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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
    let setup = shell
        .exec("mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; printf zz > r/z.txt; printf cc > r/sub/c.txt")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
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

// Primary output recorded with tree 2.2.1; neighboring controls captured with
// tree 2.1.1. Maintained tests run only the native Rust implementation.
#[test]
fn ansi_branches_match_recorded_output_and_override_charset() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    let expected = "r\n\x1b(0tqq \x1b(Ba.txt\n\x1b(0tqq \x1b(Bb.js\n\x1b(0tqq \x1b(Bempty\n\x1b(0tqq \x1b(Bsub\n\x1b(0x   mqq \x1b(Bc.txt\n\x1b(0mqq \x1b(Bz.txt\n\n3 directories, 4 files\n";
    for args in ["-A r", "-A --charset=UTF-8 r", "--charset=UTF-8 -A r"] {
        assert_tree(&mut shell, args, expected);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
    assert_tree(
        &mut shell,
        "r",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "--charset=UTF-8 r",
        "r\n├── a.txt\n├── b.js\n├── empty\n├── sub\n│   └── c.txt\n└── z.txt\n\n3 directories, 4 files\n",
    );
}

#[test]
fn ansi_respects_selection_and_branchless_output() {
    let (_, mut shell) = shell();
    for (args, expected) in [
        (
            "-Ad r",
            "r\n\x1b(0tqq \x1b(Bempty\n\x1b(0mqq \x1b(Bsub\n\n3 directories\n",
        ),
        (
            "-Ai r",
            "r\na.txt\nb.js\nempty\nsub\nc.txt\nz.txt\n\n3 directories, 4 files\n",
        ),
        (
            "-AJi --noreport r",
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"a.txt\"},{\"type\":\"file\",\"name\":\"b.js\"},{\"type\":\"directory\",\"name\":\"empty\"},{\"type\":\"directory\",\"name\":\"sub\",\"contents\":[{\"type\":\"file\",\"name\":\"c.txt\"}]},{\"type\":\"file\",\"name\":\"z.txt\"}]}]\n",
        ),
    ] {
        assert_tree(&mut shell, args, expected);
    }
}
