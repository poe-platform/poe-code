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
fn question_matches_recorded_unicode_locale_outputs() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir r; printf a > r/é; printf b > r/界").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 unicode-C--qi output and C.UTF8 control.
    for (locale, expected) in [("C", "r\n??\n???\n"), ("C.UTF8", "r\né\n界\n")] {
        let result = shell.exec(&format!("LC_ALL={locale} TZ=UTC0 tree -qi --noreport r")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{locale}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn question_preserves_utf8_root_paths_and_link_targets() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir é; printf a > é/界; ln -s 界 é/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (env, expected) in [
        ("LC_ALL=C TREE_CHARSET=UTF-8", "\"??\"\n\"??/link\" -> \"???\"\n\"??/???\"\n"),
        ("LC_ALL=C.UTF8 TREE_CHARSET=ASCII", "\"é\"\n\"é/link\" -> \"界\"\n\"é/界\"\n"),
    ] {
        let result = shell.exec(&format!("{env} tree -qQfi --noreport é")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn question_matches_recorded_tree_output_and_selection_controls() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir -p r/empty r/sub; printf a > r/a.txt; printf bbbb > r/b.js; printf zz > r/z.txt; printf cc > r/sub/c.txt").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Primary output recorded with tree 2.2.1, LC_ALL=C and TZ=UTC0.
    let expected = "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
    for args in ["-q r", "r"] {
        assert_tree(&mut shell, args, expected);
    }
    assert_tree(
        &mut shell,
        "-qfi --noreport -P '*.txt' r",
        "r\nr/a.txt\nr/empty\nr/sub\nr/sub/c.txt\nr/z.txt\n",
    );
    assert_tree(
        &mut shell,
        "-qd r",
        "r\n|-- empty\n`-- sub\n\n3 directories\n",
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

// Neighboring outputs recorded with tree 2.1.1; no host comparator runs in CI.
#[test]
fn question_renders_c_bytes_and_combines_with_quotes() {
    let (fs, mut shell) = shell();
    let setup = shell.exec("mkdir r; touch 'r/bell\x07name' 'r/ctl\x01name' 'r/del\x7fname' 'r/line\nname' 'r/tab\tname' 'r/é' 'r/quote\"name' 'r/slash\\name' 'r/space name'; ln -s 'line\nname' r/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "-q --noreport r",
        "r\n|-- bell\\aname\n|-- ctl?name\n|-- del?name\n|-- line\\nname\n|-- link -> line\\nname\n|-- quote\"name\n|-- slash\\\\name\n|-- space\\ name\n|-- tab\\tname\n`-- ??\n",
    );
    for flags in ["-qQ", "-Qq", "-q -Q", "-Q -q"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport r"),
            "\"r\"\n|-- \"bell\\aname\"\n|-- \"ctl?name\"\n|-- \"del?name\"\n|-- \"line\\nname\"\n|-- \"link\" -> \"line\\nname\"\n|-- \"quote\\\"name\"\n|-- \"slash\\\\name\"\n|-- \"space name\"\n|-- \"tab\\tname\"\n`-- \"??\"\n",
        );
    }
    assert_tree(
        &mut shell,
        "-qfi --noreport r",
        "r\nr/bell\\aname\nr/ctl?name\nr/del?name\nr/line\\nname\nr/link -> line\\nname\nr/quote\"name\nr/slash\\\\name\nr/space\\ name\nr/tab\\tname\nr/??\n",
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn question_renders_root_names_and_targets_but_preserves_structured_output() {
    let (_, mut shell) = shell();
    assert_eq!(
        shell
            .exec("mkdir 'r\x01'; touch 'r\x01/é'; ln -s 'é' 'r\x01/link'")
            .unwrap()
            .exit_code,
        0
    );
    assert_tree(
        &mut shell,
        "-q --noreport 'r\x01'",
        "r?\n|-- link -> ??\n`-- ??\n",
    );
    assert_tree(
        &mut shell,
        "-q --noreport --filelimit=1 'r\x01'",
        "r?  [2 entries exceeds filelimit, not opening dir]\n",
    );
    for flags in ["-qJi", "-qQJi", "-Ji"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport 'r\x01'"),
            "[{\"type\":\"directory\",\"name\":\"r\\u0001\",\"contents\":[{\"type\":\"link\",\"name\":\"link\",\"target\":\"é\"},{\"type\":\"file\",\"name\":\"é\"}]}]\n",
        );
    }
    for flags in ["-qXi", "-qQXi", "-Xi"] {
        assert_tree(
            &mut shell,
            &format!("{flags} --noreport 'r\x01'"),
            "<?xml version=\"1.0\"?><tree><directory name=\"r\x01\">\n<link name=\"link\" target=\"é\"></link><file name=\"é\"></file></directory></tree>\n",
        );
    }
    // Keep the native missing-path diagnostic, but render its label with -q.
    let result = shell.exec("tree -q --noreport 'missing\x01'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        result.stdout,
        "missing?  [no such file or directory, lstat '/missing\x01']\n"
    );
    assert_eq!(
        result.stderr,
        "tree: missing\x01: no such file or directory, lstat '/missing\x01'\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn question_output_obeys_output_budget() {
    let (_, mut shell) = shell();
    assert_eq!(shell.exec("touch 'a b'").unwrap().exit_code, 0);
    assert_tree(&mut shell, "-q --noreport 'a b'", "a\\ b\n");
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert_tree(&mut shell, "--noreport 'a b'", "a b\n");
    let error = shell.exec("tree -q --noreport 'a b'").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
