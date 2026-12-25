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

fn assert_tree(shell: &mut Shell, command: &str, expected: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, expected, "{command}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn default_matches_recorded_tree_221_control_name_outputs() {
    let (fs, mut shell) = shell();
    let setup = shell
        .exec("mkdir r; touch 'r/a\nb' 'r/a\tb' 'r/a\\b' 'r/a\"b' 'r/a\x1bb' 'r/é'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded tree 2.2.1 escaped-0 and escaped-7 outputs, LC_ALL=C, TZ=UTC0.
    for (flags, expected) in [
        (
            "",
            "r\n|-- a\\tb\n|-- a\\nb\n|-- a\\033b\n|-- a\"b\n|-- a\\\\b\n`-- \\303\\251\n\n1 directory, 6 files\n",
        ),
        (
            "--charset=UTF-8",
            "r\n├── a\\tb\n├── a\\nb\n├── a\\033b\n├── a\"b\n├── a\\\\b\n└── \\303\\251\n\n1 directory, 6 files\n",
        ),
    ] {
        assert_tree(
            &mut shell,
            &format!("LC_ALL=C TZ=UTC0 tree {flags} r"),
            expected,
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn default_escapes_named_and_octal_controls_in_both_locales() {
    let (_, mut shell) = shell();
    let setup = shell
        .exec("mkdir r; touch 'r/a\x07\x08\t\n\x0b\x0c\r\x01\x1b\x7f\\\"z' 'r/é'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for (locale, expected) in [
        (
            "C",
            "r\na\\a\\b\\t\\n\\v\\f\\r\\001\\033\\177\\\\\"z\n\\303\\251\n",
        ),
        (
            "C.UTF-8",
            "r\na\\a\\b\\t\\n\\v\\f\\r\\001\\033\\177\\\\\"z\né\n",
        ),
    ] {
        assert_tree(
            &mut shell,
            &format!("LC_ALL={locale} tree -i --noreport r"),
            expected,
        );
    }
}

#[test]
fn default_escapes_root_full_paths_and_targets_without_changing_lookup() {
    let (fs, mut shell) = shell();
    let setup = shell
        .exec("mkdir -p 'root\nname/dir\tname'; touch 'root\nname/dir\tname/a\\b'; ln -s 'dir\tname/a\\b' 'root\nname/link'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    assert_tree(
        &mut shell,
        "LC_ALL=C tree -fi --noreport 'root\nname'",
        "root\\nname\nroot\\nname/dir\\tname\nroot\\nname/dir\\tname/a\\\\b\nroot\\nname/link -> dir\\tname/a\\\\b\n",
    );
    assert_tree(
        &mut shell,
        "LC_ALL=C tree -fi --noreport -P 'a*' -I link 'root\nname'",
        "root\\nname\nroot\\nname/dir\\tname\nroot\\nname/dir\\tname/a\\\\b\n",
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn default_control_escape_expansion_counts_toward_output_budget() {
    let (_, mut shell) = shell();
    assert_eq!(shell.exec("touch 'a\x1b'").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    assert_tree(&mut shell, "tree -N --noreport 'a\x1b'", "a\x1b\n");
    let error = shell.exec("tree --noreport 'a\x1b'").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
