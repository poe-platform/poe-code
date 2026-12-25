use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn tree_ignore_case_filters_inclusions_and_exclusions_without_changing_names() {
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

    // Recorded tree 2.2.1 output in the C locale; no host comparator runs in CI.
    let text_files =
        "r\n|-- a.txt\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 3 files\n";
    let all_files = "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
    let directories = "r\n|-- empty\n`-- sub\n\n3 directories, 0 files\n";
    for (flags, expected) in [
        ("--ignore-case -P '*.TXT'", text_files),
        ("-P '*.TXT' --ignore-case", text_files),
        ("-P '*.TXT'", directories),
        ("-P '*.txt'", text_files),
        ("--ignore-case -P '[A-Z].T?T'", text_files),
        ("--ignore-case -P '*.TXT|*.JS'", all_files),
        ("--ignore-case", all_files),
        (
            "--ignore-case -I '*.TXT'",
            "r\n|-- b.js\n|-- empty\n`-- sub\n\n3 directories, 1 file\n",
        ),
        ("-I '*.TXT'", all_files),
        (
            "--ignore-case -P '*.TXT' -I 'SUB|Z.TXT'",
            "r\n|-- a.txt\n`-- empty\n\n2 directories, 1 file\n",
        ),
        (
            "--ignore-case -I 'EMPTY|SUB'",
            "r\n|-- a.txt\n|-- b.js\n`-- z.txt\n\n1 directory, 3 files\n",
        ),
        (
            "--ignore-case -Ji -P '*.TXT'",
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"a.txt\"},{\"type\":\"directory\",\"name\":\"empty\"},{\"type\":\"directory\",\"name\":\"sub\",\"contents\":[{\"type\":\"file\",\"name\":\"c.txt\"}]},{\"type\":\"file\",\"name\":\"z.txt\"}]},{\"type\":\"report\",\"directories\":3,\"files\":3}]\n",
        ),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC0 tree {flags} r"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge, "{flags}");
    }

    let setup = shell.exec("printf A > r/A.TXT").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let result = shell
        .exec("LC_ALL=C TZ=UTC0 tree --ignore-case -P a.txt r")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "r\n|-- A.TXT\n|-- a.txt\n|-- empty\n`-- sub\n\n3 directories, 2 files\n"
    );
    assert!(!result.used_typescript_bridge);
}
