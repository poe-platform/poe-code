use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded Ubuntu glibc 2.39-0ubuntu8.9 C/POSIX output; no host locale lookup.
const C_TELEPHONE: &str = concat!(
    "tel_int_fmt=\"+%c %a %l\"\n",
    "tel_dom_fmt=\"\"\n",
    "int_select=\"\"\n",
    "int_prefix=\"\"\n",
    "telephone-codeset=\"ANSI_X3.4-1968\"\n",
);

#[test]
fn locale_telephone_matches_recorded_category_and_neighbor() {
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
        "LC_ALL=C LC_TELEPHONE=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL=POSIX",
        "LC_ALL='' LC_TELEPHONE=POSIX LANG=en_US.UTF-8",
        "LC_ALL='' LC_TELEPHONE='' LANG=C",
    ] {
        for (args, expected) in [
            ("-ck LC_TELEPHONE", format!("LC_TELEPHONE\n{C_TELEPHONE}")),
            ("-k LC_TELEPHONE", C_TELEPHONE.to_owned()),
            ("LC_TELEPHONE", "+%c %a %l\n\n\n\nANSI_X3.4-1968\n".into()),
            (
                "-c LC_TELEPHONE",
                "LC_TELEPHONE\n+%c %a %l\n\n\n\nANSI_X3.4-1968\n".into(),
            ),
            (
                "-ck tel_int_fmt int_prefix",
                "LC_TELEPHONE\ntel_int_fmt=\"+%c %a %l\"\nLC_TELEPHONE\nint_prefix=\"\"\n".into(),
            ),
        ] {
            let command = format!("{environment} locale {args}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.stdout, expected, "{command}");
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
fn locale_telephone_preserves_profile_boundaries_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in ["C.UTF-8", "en_US.UTF-8", "invalid"] {
        for query in ["LC_TELEPHONE", "tel_int_fmt", "telephone-codeset"] {
            let result = shell
                .exec(&format!("LC_ALL={locale} locale -k {query}"))
                .unwrap();
            assert_eq!(result.stdout, "");
            assert_eq!(result.exit_code, 1);
            assert!(result.stderr.contains("unsupported LC_TELEPHONE profile"));
            assert!(!result.used_typescript_bridge);
        }
    }
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_TELEPHONE")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "LC_ALL=C locale -ck LC_TELEPHONE",
                Default::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
