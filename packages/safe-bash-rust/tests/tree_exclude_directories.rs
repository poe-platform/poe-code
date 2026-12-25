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

fn assert_tree(shell: &mut Shell, flags: &str, expected: &str) {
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

// Reproduction recorded with tree 2.2.1; neighboring outputs captured with
// tree 2.1.1. Maintained tests execute only the native Rust runtime.
#[test]
fn directory_exclusions_match_basenames_and_pattern_alternatives() {
    let mut shell = shell();
    let without_sub = "r\n|-- a.txt\n|-- b.js\n|-- empty\n`-- z.txt\n\n2 directories, 3 files\n";
    for flags in [
        "-I sub/",
        "-I sub",
        "-I 's*/'",
        "--ignore-case -I SUB/",
        "-I SUB/ --ignore-case",
        "--filelimit=4 -I sub/",
    ] {
        assert_tree(&mut shell, flags, without_sub);
    }
    for flags in ["-I 'sub/|*.js'", "-I '*.js|sub/'", "-I sub/ -I '*.js'"] {
        assert_tree(
            &mut shell,
            flags,
            "r\n|-- a.txt\n|-- empty\n`-- z.txt\n\n2 directories, 2 files\n",
        );
    }
    for flags in ["-I '*/'", "--prune -I sub/"] {
        assert_tree(
            &mut shell,
            flags,
            "r\n|-- a.txt\n|-- b.js\n`-- z.txt\n\n1 directory, 3 files\n",
        );
    }
}

#[test]
fn directory_exclusions_do_not_normalize_paths_or_match_regular_files() {
    let mut shell = shell();
    let all = "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
    for pattern in ["*.txt/", "r/sub/", "sub/c.txt", "sub//", "/sub/", "SUB/"] {
        assert_tree(&mut shell, &format!("-I '{pattern}'"), all);
    }
    let setup = shell
        .exec("mkdir -p r/empty/nested/sub; touch r/empty/sub r/empty/nested/sub/hidden")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    assert_tree(
        &mut shell,
        "-I sub/",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|   |-- nested\n|   `-- sub\n`-- z.txt\n\n3 directories, 4 files\n",
    );
    assert_tree(
        &mut shell,
        "-I sub",
        "r\n|-- a.txt\n|-- b.js\n|-- empty\n|   `-- nested\n`-- z.txt\n\n3 directories, 3 files\n",
    );
}

#[test]
fn directory_exclusions_use_symlink_target_type_without_requiring_traversal() {
    let mut shell = shell();
    let setup = shell
        .exec("ln -s sub r/link; ln -s a.txt r/filelink; ln -s missing r/broken")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for flags in ["", "-l"] {
        assert_tree(
            &mut shell,
            &format!("{flags} -I 'link/|filelink/|broken/'"),
            "r\n|-- a.txt\n|-- b.js\n|-- broken -> missing\n|-- empty\n|-- filelink -> a.txt\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 6 files\n",
        );
    }
}

#[test]
fn directory_exclusions_update_structured_output_and_report_counts() {
    assert_tree(
        &mut shell(),
        "-Ji -I sub/",
        "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"a.txt\"},{\"type\":\"file\",\"name\":\"b.js\"},{\"type\":\"directory\",\"name\":\"empty\"},{\"type\":\"file\",\"name\":\"z.txt\"}]},{\"type\":\"report\",\"directories\":2,\"files\":3}]\n",
    );
}
