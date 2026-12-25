use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn files_first_matches_recorded_tree_output_and_neighboring_orders() {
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
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 output with LC_ALL=C and TZ=UTC0.
    let files_first = "r\n|-- a.txt\n|-- b.js\n|-- z.txt\n|-- empty\n`-- sub\n    `-- c.txt\n\n3 directories, 4 files\n";
    let dirs_first = "r\n|-- empty\n|-- sub\n|   `-- c.txt\n|-- a.txt\n|-- b.js\n`-- z.txt\n\n3 directories, 4 files\n";
    let name_order = "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
    for (flags, expected) in [
        ("--filesfirst", files_first),
        ("--dirsfirst --filesfirst", files_first),
        ("--filesfirst --dirsfirst", dirs_first),
        ("--dirsfirst", dirs_first),
        ("", name_order),
        (
            "--filesfirst -r",
            "r\n|-- z.txt\n|-- b.js\n|-- a.txt\n|-- sub\n|   `-- c.txt\n`-- empty\n\n3 directories, 4 files\n",
        ),
        (
            "--dirsfirst -r",
            "r\n|-- sub\n|   `-- c.txt\n|-- empty\n|-- z.txt\n|-- b.js\n`-- a.txt\n\n3 directories, 4 files\n",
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
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
    let unsorted = shell.exec("LC_ALL=C tree -U r").unwrap();
    assert_eq!((unsorted.exit_code, unsorted.stderr.as_str()), (0, ""));
    for flags in [
        "--filesfirst -U -r",
        "-U --filesfirst",
        "--dirsfirst --sort=none -r",
        "--sort=none --dirsfirst",
    ] {
        let result = shell.exec(&format!("LC_ALL=C tree {flags} r")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, unsorted.stdout, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{flags}");
    }
}

#[test]
fn files_first_applies_to_nested_text_and_json_with_version_sorting() {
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
        .exec("mkdir -p r/dir10/empty r/dir2; touch r/file10 r/file2 r/dir10/file10 r/dir10/file2")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (flags, expected) in [
        (
            "--filesfirst -v",
            "r\n|-- file2\n|-- file10\n|-- dir2\n`-- dir10\n    |-- file2\n    |-- file10\n    `-- empty\n\n4 directories, 4 files\n",
        ),
        (
            "--filesfirst -v -Ji --noreport",
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"file2\"},{\"type\":\"file\",\"name\":\"file10\"},{\"type\":\"directory\",\"name\":\"dir2\"},{\"type\":\"directory\",\"name\":\"dir10\",\"contents\":[{\"type\":\"file\",\"name\":\"file2\"},{\"type\":\"file\",\"name\":\"file10\"},{\"type\":\"directory\",\"name\":\"empty\"}]}]}]\n",
        ),
    ] {
        let result = shell.exec(&format!("LC_ALL=C tree {flags} r")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
}
