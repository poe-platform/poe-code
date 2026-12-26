use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded Ubuntu glibc 2.39-0ubuntu8.9 C/POSIX output; no host locale lookup.
const C_NAME: &str = concat!(
    "name_fmt=\"%p%t%g%t%m%t%f\"\n",
    "name_gen=\"\"\n",
    "name_mr=\"\"\n",
    "name_mrs=\"\"\n",
    "name_miss=\"\"\n",
    "name_ms=\"\"\n",
    "name-codeset=\"ANSI_X3.4-1968\"\n",
);

#[test]
fn locale_name_matches_recorded_category_keywords_and_neighbor() {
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
        "LC_ALL=C LC_NAME=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_NAME=POSIX LC_CTYPE=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_NAME='' LANG=C",
    ] {
        for (args, expected) in [
            ("-ck LC_NAME", format!("LC_NAME\n{C_NAME}")),
            ("-k LC_NAME", C_NAME.to_owned()),
            (
                "LC_NAME",
                "%p%t%g%t%m%t%f\n\n\n\n\n\nANSI_X3.4-1968\n".into(),
            ),
            (
                "-c LC_NAME",
                "LC_NAME\n%p%t%g%t%m%t%f\n\n\n\n\n\nANSI_X3.4-1968\n".into(),
            ),
        ] {
            let command = format!("{environment} locale {args}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
        }
    }
    for line in C_NAME.lines() {
        let keyword = line.split_once('=').unwrap().0;
        let result = shell
            .exec(&format!("LC_ALL=C locale -ck {keyword}"))
            .unwrap();
        assert_eq!(result.stdout, format!("LC_NAME\n{line}\n"));
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("LC_ALL=C locale -k charmap mb_cur_max").unwrap();
    assert_eq!(result.stdout, "charmap=\"ANSI_X3.4-1968\"\nmb_cur_max=1\n");
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_name_preserves_profile_boundaries_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in ["C.UTF-8", "en_US.UTF-8", "invalid"] {
        for query in ["LC_NAME", "name_fmt", "name-codeset"] {
            let result = shell
                .exec(&format!("LC_ALL={locale} locale -k {query}"))
                .unwrap();
            assert_eq!(result.stdout, "");
            assert_eq!(result.exit_code, 1);
            assert_eq!(
                result.stderr,
                format!("locale: unsupported LC_NAME profile: '{locale}' (expected C or POSIX)\n")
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
            .exec("LC_ALL=C locale -ck LC_NAME")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_NAME")
            .unwrap_err()
            .contains("maxCommands")
    );
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("LC_ALL=C locale -ck LC_NAME", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
