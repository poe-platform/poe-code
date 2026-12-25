use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded Ubuntu glibc 2.39-0ubuntu8.9 C/POSIX output; no host locale lookup.
const C_IDENTIFICATION: &str = concat!(
    "title=\"ISO/IEC 14652 i18n FDCC-set\"\n",
    "source=\"ISO/IEC JTC1/SC22/WG20 - internationalization\"\n",
    "address=\"C/o Keld Simonsen, Skt. Jorgens Alle 8, DK-1615 Kobenhavn V\"\n",
    "contact=\"Keld Simonsen\"\n",
    "email=\"keld@dkuug.dk\"\n",
    "tel=\"+45 3122-6543\"\n",
    "fax=\"+45 3325-6543\"\n",
    "language=\"\"\n",
    "territory=\"ISO\"\n",
    "audience=\"\"\n",
    "application=\"\"\n",
    "abbreviation=\"\"\n",
    "revision=\"1.0\"\n",
    "date=\"1997-12-20\"\n",
    "category=\"i18n:1999;ANSI_X3.4-1968;;;;;;;;;;;\"\n",
    "identification-codeset=\"ANSI_X3.4-1968\"\n",
);

#[test]
fn locale_identification_matches_recorded_category_keywords_and_neighbor() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for environment in [
        "LC_ALL=C",
        "LC_ALL=POSIX",
        "LC_ALL=C LC_IDENTIFICATION=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_IDENTIFICATION=POSIX LC_CTYPE=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_IDENTIFICATION='' LANG=C",
    ] {
        let result = shell
            .exec(&format!("{environment} locale -ck LC_IDENTIFICATION"))
            .unwrap();
        assert_eq!(
            result.stdout,
            format!("LC_IDENTIFICATION\n{C_IDENTIFICATION}")
        );
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
    }
    for line in C_IDENTIFICATION.lines() {
        let (keyword, quoted_value) = line.split_once('=').unwrap();
        let value = quoted_value
            .strip_prefix('"')
            .unwrap()
            .strip_suffix('"')
            .unwrap();
        for (args, expected) in [
            (keyword.to_owned(), format!("{value}\n")),
            (format!("-k {keyword}"), format!("{line}\n")),
            (
                format!("-ck {keyword}"),
                format!("LC_IDENTIFICATION\n{line}\n"),
            ),
        ] {
            let result = shell.exec(&format!("LC_ALL=C locale {args}")).unwrap();
            assert_eq!(result.stdout, expected, "{args}");
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
        }
    }
    let result = shell.exec("LC_ALL=C locale -k charmap mb_cur_max").unwrap();
    assert_eq!(result.stdout, "charmap=\"ANSI_X3.4-1968\"\nmb_cur_max=1\n");
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_identification_preserves_profile_boundaries_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in ["C.UTF-8", "en_US.UTF-8", "invalid"] {
        for query in ["LC_IDENTIFICATION", "title", "identification-codeset"] {
            let result = shell
                .exec(&format!("LC_ALL={locale} locale -k {query}"))
                .unwrap();
            assert_eq!(result.stdout, "");
            assert_eq!(result.exit_code, 1);
            assert_eq!(
                result.stderr,
                format!(
                    "locale: unsupported LC_IDENTIFICATION profile: '{locale}' (expected C or POSIX)\n"
                )
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_IDENTIFICATION")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_IDENTIFICATION")
            .unwrap_err()
            .contains("maxCommands")
    );
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "LC_ALL=C locale -ck LC_IDENTIFICATION",
                Default::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
