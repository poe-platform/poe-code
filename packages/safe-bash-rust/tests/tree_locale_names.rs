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
    let setup = shell
        .exec("mkdir r; printf a > r/é; printf b > r/界")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

fn assert_tree(shell: &mut Shell, command: &str, expected: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, expected, "{command}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn c_locale_matches_recorded_tree_221_unicode_output() {
    let (fs, mut shell) = shell();
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 unicode-C--i reproduction and C.UTF8 control.
    for (locale, expected) in [
        ("C", "r\n\\303\\251\n\\347\\225\\214\n"),
        ("C.UTF8", "r\né\n界\n"),
    ] {
        assert_tree(
            &mut shell,
            &format!("LC_ALL={locale} TZ=UTC0 tree -i --noreport r"),
            expected,
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn filename_locale_precedence_is_independent_of_branch_charset() {
    let (_, mut shell) = shell();
    for env in [
        "LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
        "LC_ALL= LC_CTYPE=C LANG=C.UTF-8",
        "LC_ALL= LC_CTYPE= LANG=POSIX",
        "LC_ALL= LC_CTYPE= LANG=",
        "LC_ALL=C TREE_CHARSET=UTF-8",
    ] {
        assert_tree(
            &mut shell,
            &format!("{env} tree -i --charset=UTF-8 --noreport r"),
            "r\n\\303\\251\n\\347\\225\\214\n",
        );
    }
    for env in [
        "LC_ALL=C.UTF-8 LC_CTYPE=C LANG=C",
        "LC_ALL= LC_CTYPE=C.UTF8 LANG=C",
        "LC_ALL= LC_CTYPE= LANG=en_US.UTF-8@modifier",
        "LC_ALL=C.UTF8 TREE_CHARSET=ASCII",
    ] {
        assert_tree(
            &mut shell,
            &format!("{env} tree -i --charset=ASCII --noreport r"),
            "r\né\n界\n",
        );
    }
}

#[test]
fn escaping_preserves_unicode_root_lookup_filtering_and_symlink_targets() {
    let (fs, mut shell) = shell();
    let setup = shell
        .exec("mkdir -p é/sub; printf a > é/sub/界; ln -s sub/界 é/link")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "LC_ALL=C tree -fi --noreport é",
        "\\303\\251\n\\303\\251/link -> sub/\\347\\225\\214\n\\303\\251/sub\n\\303\\251/sub/\\347\\225\\214\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree -fi --noreport -P '界' -I link é",
        "\\303\\251\n\\303\\251/sub\n\\303\\251/sub/\\347\\225\\214\n",
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn literal_question_quoted_and_json_controls_keep_their_rendering() {
    let (_, mut shell) = shell();
    for (flags, expected) in [
        ("-Ni", "r\né\n界\n"),
        ("-qi", "r\n??\n???\n"),
        ("-Qi", "\"r\"\n\"\\303\\251\"\n\"\\347\\225\\214\"\n"),
        (
            "-Ji",
            "[{\"type\":\"directory\",\"name\":\"r\",\"contents\":[{\"type\":\"file\",\"name\":\"é\"},{\"type\":\"file\",\"name\":\"界\"}]}]\n",
        ),
    ] {
        assert_tree(
            &mut shell,
            &format!("LC_ALL=C tree {flags} --noreport r"),
            expected,
        );
    }
}

#[test]
fn octal_expansion_counts_toward_the_output_budget() {
    let (_, mut shell) = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 5,
        ..Default::default()
    });
    assert_tree(&mut shell, "LC_ALL=C tree -N --noreport r/é", "r/é\n");
    let error = shell.exec("LC_ALL=C tree --noreport r/é").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
