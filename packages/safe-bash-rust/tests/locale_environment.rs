use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_reports_empty_category_without_changing_effective_data() {
    // Recorded glibc 2.39 environment report, with the virtual LANGUAGE omission.
    let inherited_categories = concat!(
        "LC_NUMERIC=\"C.UTF-8\"\n",
        "LC_TIME=\"C.UTF-8\"\n",
        "LC_COLLATE=\"C.UTF-8\"\n",
        "LC_MONETARY=\"C.UTF-8\"\n",
        "LC_MESSAGES=\"C.UTF-8\"\n",
        "LC_PAPER=\"C.UTF-8\"\n",
        "LC_NAME=\"C.UTF-8\"\n",
        "LC_ADDRESS=\"C.UTF-8\"\n",
        "LC_TELEPHONE=\"C.UTF-8\"\n",
        "LC_MEASUREMENT=\"C.UTF-8\"\n",
        "LC_IDENTIFICATION=\"C.UTF-8\"\n",
        "LC_ALL=\n",
    );
    for (ctype, charmap) in [("", "UTF-8"), ("C", "ANSI_X3.4-1968")] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("LANG".into(), "C.UTF-8".into()),
                    ("LC_CTYPE".into(), ctype.into()),
                ]
                .into(),
                ..Default::default()
            },
        );
        for (command, expected) in [
            (
                "locale",
                format!("LANG=C.UTF-8\nLC_CTYPE={ctype}\n{inherited_categories}"),
            ),
            ("locale charmap", format!("{charmap}\n")),
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, expected, "LC_CTYPE={ctype:?} {command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn locale_reports_lang_without_inventing_an_environment_value() {
    // Recorded no-argument report, correcting absent LANG to an empty assignment.
    // Preserve the virtual C.UTF-8 category defaults and omission of LANGUAGE.
    // These cases use only in-memory state, never the host's locale command.
    let categories = concat!(
        "LC_CTYPE=\"C.UTF-8\"\n",
        "LC_NUMERIC=\"C.UTF-8\"\n",
        "LC_TIME=\"C.UTF-8\"\n",
        "LC_COLLATE=\"C.UTF-8\"\n",
        "LC_MONETARY=\"C.UTF-8\"\n",
        "LC_MESSAGES=\"C.UTF-8\"\n",
        "LC_PAPER=\"C.UTF-8\"\n",
        "LC_NAME=\"C.UTF-8\"\n",
        "LC_ADDRESS=\"C.UTF-8\"\n",
        "LC_TELEPHONE=\"C.UTF-8\"\n",
        "LC_MEASUREMENT=\"C.UTF-8\"\n",
        "LC_IDENTIFICATION=\"C.UTF-8\"\n",
        "LC_ALL=\n",
    );
    for lang in [None, Some(""), Some("C.UTF-8")] {
        let mut options = ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        };
        if let Some(lang) = lang {
            options.env.insert("LANG".into(), lang.into());
        }
        let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), options);
        let result = shell.exec("locale").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            format!("LANG={}\n{categories}", lang.unwrap_or("")),
            "LANG={lang:?}",
        );
        assert!(!result.used_typescript_bridge);
    }
}
