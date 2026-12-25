use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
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

// The reproduction is recorded tree 2.2.1 output; neighboring controls were
// captured with tree 2.1.1. Maintained tests use only the native Rust runtime.
#[test]
fn classify_appends_slashes_to_directories_and_leaves_regular_files_alone() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "-F r",
        "r/\n|-- a.txt\n|-- b.js\n|-- empty/\n|-- sub/\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "r",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
    );
}

#[test]
fn classify_preserves_paths_and_respects_output_modes() {
    let mut shell = shell();
    for (args, expected) in [
        (
            "-Ffi r",
            "r/\nr/a.txt\nr/b.js\nr/empty/\nr/sub/\nr/sub/c.txt\nr/z.txt\n\n3 directories, 4 files\n",
        ),
        ("-Fd r", "r\n|-- empty\n`-- sub\n\n3 directories\n"),
        (
            "-F r/",
            "r//\n|-- a.txt\n|-- b.js\n|-- empty/\n|-- sub/\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n",
        ),
        (
            "-FJi r",
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"a.txt\"},{\"type\":\"file\",\"name\":\"b.js\"},{\"type\":\"directory\",\"name\":\"empty\"},{\"type\":\"directory\",\"name\":\"sub\",\"contents\":[{\"type\":\"file\",\"name\":\"c.txt\"}]},{\"type\":\"file\",\"name\":\"z.txt\"}]},{\"type\":\"report\",\"directories\":3,\"files\":4}]\n",
        ),
    ] {
        assert_tree(&mut shell, args, expected);
    }
}

#[test]
fn classify_places_directory_link_suffix_after_the_target() {
    let mut shell = shell();
    let setup = shell
        .exec("ln -s sub r/link; ln -s a.txt r/file-link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    assert_tree(
        &mut shell,
        "-F r",
        "r/\n|-- a.txt\n|-- b.js\n|-- empty/\n|-- file-link -> a.txt\n|-- link -> sub/\n|-- sub/\n|   `-- c.txt\n`-- z.txt\n\n4 directories, 5 files\n",
    );
}
