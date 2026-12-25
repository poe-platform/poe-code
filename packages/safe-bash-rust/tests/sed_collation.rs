use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn c_locale_elements_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9, LC_ALL=C. No reference binary runs in this suite.
    for (options, program, input, expected) in [
        ("", "s/[[=a=]]/X/g", "aba\n", "XbX\n"),
        ("", "s/[[.a.]]/X/g", "aba\n", "XbX\n"),
        ("-E", "s/[[.a.]b]/X/g", "aba\n", "XXX\n"),
        ("", "s/[^[:digit:][=a=]]/X/g", "ab1\n", "aX1\n"),
        ("", "s/[[.a.]-[.c.]]/X/g", "abcd\n", "XXXd\n"),
        (
            "",
            r"s/[[.].][.^.][.-.][.[.][.\.]]/X/g",
            "]^-\\[a\n",
            "XXXXXa\n",
        ),
        ("", "s/[[=a=]]/X/gi", "Aaé\0a\n", "XXé\0X\n"),
        ("-n", "/[[.a.]]/p", "a\nb\n", "a\n"),
        ("", "s/[[=a=]]/X/g", "éa\0a\n", "éX\0X\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("sed {options} '{program}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{program}");
        assert_eq!(result.stderr, "", "{program}");
        assert!(!result.used_typescript_bridge, "{program}");
    }
}

#[test]
fn invalid_elements_preserve_in_place_files_and_backups() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'aba\\n' >input; chmod 640 input; printf 'previous\\n' >input.bak")
            .unwrap()
            .exit_code,
        0
    );
    let before = shell
        .exec("stat -c '%i %a %s' input input.bak; ls -1A")
        .unwrap();
    assert_eq!(before.exit_code, 0);
    // GNU sed 4.9 rejects these with status 1 before publishing any output.
    for pattern in [
        "[[.aa.]]",
        "[[=aa=]]",
        "[[..]]",
        "[[==]]",
        "[[.é.]]",
        "[[.a]]",
        "[[=a]]",
        "[[=a=]-c]",
        "[a-[=c=]]",
        "[[.z.]-[.a.]]",
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C sed -i.bak 's/{pattern}/X/g' input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "", "{pattern}");
        assert!(result.stderr.starts_with("sed: "), "{pattern}: {result:?}");
        assert!(!result.used_typescript_bridge, "{pattern}");
        let after = shell
            .exec("stat -c '%i %a %s' input input.bak; ls -1A")
            .unwrap();
        assert_eq!(after.exit_code, 0);
        assert_eq!(after.stdout, before.stdout, "{pattern}");
        assert_eq!(
            shell.exec("cat input input.bak").unwrap().stdout,
            "aba\nprevious\n",
            "{pattern}"
        );
    }
}
