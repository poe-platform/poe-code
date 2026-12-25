use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded from Ubuntu glibc 2.39-0ubuntu8.9, LC_ALL=C, on x86_64 Linux.
// The fixture is the declared C/POSIX profile, not host-dependent locale data.
const C_TIME: &str = include_str!("fixtures/locale-time-c.txt");

#[test]
fn locale_time_category_and_every_keyword_match_recorded_c_bytes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (options, expected) in [
        ("-k", C_TIME.to_owned()),
        ("-ck", format!("LC_TIME\n{C_TIME}")),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C locale {options} LC_TIME"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    for line in C_TIME.lines() {
        let (keyword, value) = line.split_once('=').unwrap();
        let raw = value
            .strip_prefix('"')
            .and_then(|v| v.strip_suffix('"'))
            .unwrap_or(value);
        for (options, expected) in [
            ("", format!("{raw}\n")),
            ("-k", format!("{line}\n")),
            ("-ck", format!("LC_TIME\n{line}\n")),
        ] {
            let command = format!("LC_ALL=C locale {options} {keyword}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{command}"
            );
            assert_eq!(result.stdout, expected, "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_time_uses_category_precedence_and_preserves_neighboring_c_keywords() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for environment in [
        "LC_ALL=C LC_TIME=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_TIME=POSIX LANG=en_US.UTF-8",
        "LC_ALL='' LC_TIME='' LANG=C",
    ] {
        let result = shell
            .exec(&format!("{environment} locale -k LC_TIME"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, C_TIME, "{environment}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec("LC_ALL=C locale -k charmap mb_cur_max decimal_point thousands_sep grouping")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "charmap=\"ANSI_X3.4-1968\"\nmb_cur_max=1\ndecimal_point=\".\"\nthousands_sep=\"\"\ngrouping=-1\n"
    );
    assert!(!result.used_typescript_bridge);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_time_does_not_invent_other_locale_profiles() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in ["C.UTF-8", "en_US.UTF-8", "invalid"] {
        for name in ["LC_TIME", "time-codeset", "time-era-entries", "d_fmt"] {
            let result = shell
                .exec(&format!("LC_ALL={locale} locale -k {name}"))
                .unwrap();
            assert_eq!(result.exit_code, 1);
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!("locale: unsupported LC_TIME profile: '{locale}' (expected C or POSIX)\n")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_time_keeps_output_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -k LC_TIME")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("LC_ALL=C locale -k LC_TIME", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
