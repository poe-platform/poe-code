use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded Ubuntu glibc 2.39-0ubuntu8.9 C/POSIX output; no host locale lookup.
const C_ADDRESS: &str = concat!(
    "postal_fmt=\"%a%N%f%N%d%N%b%N%s %h %e %r%N%C-%z %T%N%c%N\"\n",
    "country_name=\"\"\n",
    "country_post=\"\"\n",
    "country_ab2=\"\"\n",
    "country_ab3=\"\"\n",
    "country_car=\"\"\n",
    "country_num=0\n",
    "country_isbn=\"\"\n",
    "lang_name=\"\"\n",
    "lang_ab=\"\"\n",
    "lang_term=\"\"\n",
    "lang_lib=\"\"\n",
    "address-codeset=\"ANSI_X3.4-1968\"\n",
);

#[test]
fn locale_address_matches_recorded_category_and_neighbor() {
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
        "LC_ALL=C LC_ADDRESS=en_US.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL=POSIX",
        "LC_ALL='' LC_ADDRESS=POSIX LC_CTYPE=C.UTF-8 LANG=en_US.UTF-8",
        "LC_ALL='' LC_ADDRESS='' LANG=C",
    ] {
        for (args, expected) in [
            ("-ck LC_ADDRESS", format!("LC_ADDRESS\n{C_ADDRESS}")),
            ("-k LC_ADDRESS", C_ADDRESS.to_owned()),
            (
                "LC_ADDRESS",
                "%a%N%f%N%d%N%b%N%s %h %e %r%N%C-%z %T%N%c%N\n\n\n\n\n\n0\n\n\n\n\n\nANSI_X3.4-1968\n".into(),
            ),
            (
                "-ck country_num address-codeset",
                "LC_ADDRESS\ncountry_num=0\nLC_ADDRESS\naddress-codeset=\"ANSI_X3.4-1968\"\n".into(),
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
fn locale_address_preserves_profile_boundaries_limits_and_cancellation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for locale in ["C.UTF-8", "en_US.UTF-8", "invalid"] {
        for query in ["LC_ADDRESS", "postal_fmt", "address-codeset"] {
            let result = shell
                .exec(&format!("LC_ALL={locale} locale -k {query}"))
                .unwrap();
            assert_eq!(result.stdout, "");
            assert_eq!(result.exit_code, 1);
            assert!(result.stderr.contains("unsupported LC_ADDRESS profile"));
            assert!(!result.used_typescript_bridge);
        }
    }
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_ADDRESS")
            .unwrap_err()
            .contains("maxCommands")
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -ck LC_ADDRESS")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("LC_ALL=C locale -ck LC_ADDRESS", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
