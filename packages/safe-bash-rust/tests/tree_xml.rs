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

// Primary output recorded with tree 2.2.1; neighboring controls checked with
// tree 2.1.1. Maintained tests only execute the native Rust implementation.
#[test]
fn xml_matches_recorded_inventory() {
    assert_tree(
        &mut shell(),
        "-X r",
        concat!(
            "<?xml version=\"1.0\"?>\n<tree>\n",
            "  <directory name=\"r\">\n",
            "    <file name=\"a.txt\"></file>\n",
            "    <file name=\"b.js\"></file>\n",
            "    <directory name=\"empty\"></directory>\n",
            "    <directory name=\"sub\">\n",
            "      <file name=\"c.txt\"></file>\n",
            "    </directory>\n",
            "    <file name=\"z.txt\"></file>\n",
            "  </directory>\n",
            "  <report>\n    <directories>3</directories>\n    <files>4</files>\n  </report>\n",
            "</tree>\n",
        ),
    );
}

#[test]
fn xml_compact_filter_depth_and_full_path() {
    assert_tree(
        &mut shell(),
        "-Xif -P '*.txt' -L 1 --noreport r",
        concat!(
            "<?xml version=\"1.0\"?><tree><directory name=\"r\">\n",
            "<file name=\"r/a.txt\"></file><directory name=\"r/empty\"></directory>",
            "<directory name=\"r/sub\"></directory><file name=\"r/z.txt\"></file>",
            "</directory></tree>\n",
        ),
    );
    assert_tree(
        &mut shell(),
        "-Xdi r",
        concat!(
            "<?xml version=\"1.0\"?><tree><directory name=\"r\">\n",
            "<directory name=\"empty\"></directory><directory name=\"sub\"></directory>",
            "</directory><report><directories>3</directories></report></tree>\n",
        ),
    );
}

#[test]
fn xml_escapes_names_and_symlink_targets_and_reports_cycles() {
    let mut shell = shell();
    let setup = shell
        .exec(r#"mkdir special; touch "special/a&<\"'>"; ln -s "a&<\"'>" special/link; ln -s . special/up"#)
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (flags, cycle) in [
        ("-X", ""),
        ("-Xl", "<error>recursive, not followed</error>    "),
    ] {
        assert_tree(
            &mut shell,
            &format!("{flags} special"),
            &format!(
                "<?xml version=\"1.0\"?>\n<tree>\n  <directory name=\"special\">\n    \
                 <file name=\"a&amp;&lt;&quot;'&gt;\"></file>\n    \
                 <link name=\"link\" target=\"a&amp;&lt;&quot;'&gt;\"></link>\n    \
                 <link name=\"up\" target=\".\">{cycle}</link>\n  </directory>\n  \
                 <report>\n    <directories>2</directories>\n    <files>2</files>\n  </report>\n</tree>\n"
            ),
        );
    }
}

#[test]
fn xml_empty_and_multiple_roots_and_charset() {
    assert_tree(
        &mut shell(),
        "-X --noreport --charset=UTF-8 r/empty r/sub",
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<tree>\n",
            "  <directory name=\"r/empty\">\n  </directory>\n",
            "  <directory name=\"r/sub\">\n    <file name=\"c.txt\"></file>\n  </directory>\n",
            "</tree>\n",
        ),
    );
}

#[test]
fn xml_filelimit_reports_error_within_directory() {
    assert_tree(
        &mut shell(),
        "-X --filelimit=1 r",
        concat!(
            "<?xml version=\"1.0\"?>\n<tree>\n",
            "  <directory name=\"r\"><error>5 entries exceeds filelimit, not opening dir</error>\n",
            "  </directory>\n",
            "  <report>\n    <directories>1</directories>\n    <files>0</files>\n  </report>\n",
            "</tree>\n",
        ),
    );
}

#[test]
fn xml_nested_filelimit_preserves_the_document_and_failure_status() {
    let mut shell = shell();
    let setup = shell
        .exec("mkdir -p limited/sub; touch limited/sub/a limited/sub/b")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let result = shell.exec("tree -X --filelimit=1 limited").unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        concat!(
            "<?xml version=\"1.0\"?>\n<tree>\n",
            "  <directory name=\"limited\">\n",
            "    <directory name=\"sub\"><error>2 entries exceeds filelimit, not opening dir</error></directory>\n",
            "  </directory>\n",
            "  <report>\n    <directories>2</directories>\n    <files>0</files>\n  </report>\n",
            "</tree>\n",
        ),
    );
    assert_eq!((result.exit_code, result.stderr.as_str()), (2, ""));
}

#[test]
fn last_format_flag_wins_and_text_and_json_are_unchanged() {
    let mut shell = shell();
    assert_tree(&mut shell, "r/empty", "r/empty\n\n0 directories, 0 files\n");
    for flags in ["-Ji", "-XJi"] {
        assert_tree(
            &mut shell,
            &format!("{flags} r/empty"),
            "[{\"type\":\"directory\",\"name\":\"r/empty\"},{\"type\":\"report\",\"directories\":0,\"files\":0}]\n",
        );
    }
    assert_tree(
        &mut shell,
        "-JXi r/empty",
        "<?xml version=\"1.0\"?><tree><directory name=\"r/empty\">\n</directory><report><directories>0</directories><files>0</files></report></tree>\n",
    );
}

#[test]
fn xml_file_and_missing_roots_keep_document_structure() {
    let mut shell = shell();
    assert_tree(
        &mut shell,
        "-X r/a.txt",
        concat!(
            "<?xml version=\"1.0\"?>\n<tree>\n",
            "  <file name=\"r/a.txt\"><error>error opening dir</error>\n  </file>\n",
            "  <report>\n    <directories>0</directories>\n    <files>1</files>\n  </report>\n",
            "</tree>\n",
        ),
    );
    let result = shell.exec("tree -X 'missing&' r/empty").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (2, ""));
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        result.stdout,
        concat!(
            "<?xml version=\"1.0\"?>\n<tree>\n",
            "  <unknown name=\"missing&amp;\"><error>error opening dir</error>\n  </unknown>\n",
            "  <directory name=\"r/empty\">\n  </directory>\n",
            "  <report>\n    <directories>0</directories>\n    <files>0</files>\n  </report>\n",
            "</tree>\n",
        ),
    );
}

#[test]
fn xml_obeys_filesystem_and_output_budgets() {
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
        let error = shell.exec("tree -X r").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
    }
}
