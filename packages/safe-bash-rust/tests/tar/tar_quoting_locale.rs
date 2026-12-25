use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> Shell {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell
        .exec("mkdir dir && printf payload > 'dir/文🙂.txt' && tar cf names.tar 'dir/文🙂.txt'")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    assert!(!setup.used_typescript_bridge);
    shell
}

#[test]
fn tar_filename_quoting_matches_recorded_gnu_locale_controls() {
    let mut shell = fixture();
    // Recorded GNU tar 1.35 output; no host tar or locale dependency in this test.
    for (locale, style, expected) in [
        (
            "C",
            "escape",
            "dir/\\346\\226\\207\\360\\237\\231\\202.txt\n",
        ),
        (
            "C",
            "c",
            "\"dir/\\346\\226\\207\\360\\237\\231\\202.txt\"\n",
        ),
        ("C", "literal", "dir/文🙂.txt\n"),
        ("C.UTF-8", "escape", "dir/文🙂.txt\n"),
        ("C.UTF-8", "c", "\"dir/文🙂.txt\"\n"),
        ("C.UTF-8", "literal", "dir/文🙂.txt\n"),
    ] {
        let command = format!("LC_ALL={locale} tar tf names.tar --quoting-style={style}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{command}");
    }
}

#[test]
fn tar_quoting_selects_the_first_nonempty_ctype_locale() {
    let mut shell = fixture();
    for (env, expected) in [
        (
            "LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
            "dir/\\346\\226\\207\\360\\237\\231\\202.txt\n",
        ),
        (
            "LC_ALL= LC_CTYPE=POSIX LANG=C.UTF-8",
            "dir/\\346\\226\\207\\360\\237\\231\\202.txt\n",
        ),
        (
            "LC_ALL= LC_CTYPE= LANG=C",
            "dir/\\346\\226\\207\\360\\237\\231\\202.txt\n",
        ),
        (
            "LC_ALL= LC_CTYPE= LANG=",
            "dir/\\346\\226\\207\\360\\237\\231\\202.txt\n",
        ),
        ("LC_ALL=C.utf8 LC_CTYPE=C LANG=C", "dir/文🙂.txt\n"),
        ("LC_ALL= LC_CTYPE=C.UTF-8 LANG=C", "dir/文🙂.txt\n"),
        ("LC_ALL= LC_CTYPE= LANG=C.UTF-8", "dir/文🙂.txt\n"),
    ] {
        let result = shell.exec(&format!("{env} tar tf names.tar")).unwrap();
        assert_eq!(result.exit_code, 0, "{env}: {result:?}");
        assert_eq!(result.stdout, expected, "{env}");
        assert_eq!(result.stderr, "", "{env}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn tar_verbose_names_link_targets_and_diagnostics_use_the_locale() {
    let mut shell = fixture();
    let setup = shell
        .exec("ln -s 'dir/文🙂.txt' link && tar rf names.tar link")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (locale, name) in [
        ("C", "dir/\\346\\226\\207\\360\\237\\231\\202.txt"),
        ("C.UTF-8", "dir/文🙂.txt"),
    ] {
        let listing = shell
            .exec(&format!("LC_ALL={locale} tar tvf names.tar link"))
            .unwrap();
        assert_eq!(listing.exit_code, 0, "{listing:?}");
        assert!(
            listing.stdout.ends_with(&format!("link -> {name}\n")),
            "{listing:?}"
        );
        let extract = shell
            .exec(&format!(
                "LC_ALL={locale} tar xvOf names.tar 'dir/文🙂.txt'"
            ))
            .unwrap();
        assert_eq!(extract.exit_code, 0, "{extract:?}");
        assert_eq!(extract.stdout, "payload");
        assert_eq!(extract.stderr, format!("{name}\n"));
        let missing = shell
            .exec(&format!(
                "LC_ALL={locale} tar cf missing.tar 'dir/文🙂.txt-missing'"
            ))
            .unwrap();
        assert_eq!(missing.exit_code, 2, "{missing:?}");
        assert_eq!(
            missing.stderr,
            format!(
                "tar: {name}-missing: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors\n"
            )
        );
        for result in [listing, extract, missing] {
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn tar_expanded_quoting_keeps_output_and_diagnostic_limits() {
    let mut shell = fixture();
    shell.set_limits(ShellLimits {
        max_output_bytes: 20,
        ..Default::default()
    });
    let literal = shell
        .exec("LC_ALL=C tar tf names.tar --quoting-style=literal")
        .unwrap();
    assert_eq!(literal.stdout, "dir/文🙂.txt\n");
    for command in [
        "LC_ALL=C tar tf names.tar",
        "LC_ALL=C tar xvOf names.tar 'dir/文🙂.txt'",
        "LC_ALL=C tar cf missing.tar 'dir/文🙂.txt-missing'",
    ] {
        let error = shell.exec(command).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{command}: {error}");
    }
}
