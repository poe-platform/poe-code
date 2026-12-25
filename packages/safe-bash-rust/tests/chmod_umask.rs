use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn chmod_reports_extra_permissions_only_for_leading_minus_options() {
    // Recorded GNU behavior: -- disables the warning; -f does not suppress it.
    // Permissions omitted by the umask are only a warning if extra bits remain.
    for (args, initial, umask, mode, warning) in [
        ("-w a", "666", "022", "466", true),
        ("-v a -w", "666", "022", "466", true),
        ("-f -w a", "666", "022", "466", true),
        ("-- -w a", "666", "022", "466", false),
        ("a-w a", "666", "022", "444", false),
        ("-w a", "666", "000", "444", false),
        ("-w a", "444", "022", "444", false),
        ("-022 a", "666", "022", "644", false),
        ("-w,+x a", "666", "111", "444", false),
    ] {
        let mut shell = shell();
        let setup = shell
            .exec(&format!("umask {umask}; touch a; chmod {initial} a"))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("chmod {args}")).unwrap();
        let actual_mode = shell.exec("stat -c %a a").unwrap();
        assert_eq!(actual_mode.exit_code, 0, "{actual_mode:?}");
        assert_eq!(actual_mode.stdout, format!("{mode}\n"), "{args}");
        assert_eq!(result.exit_code, i32::from(warning), "{args}: {result:?}");
        assert_eq!(
            result.stderr,
            if warning {
                "chmod: 'a': new permissions are r--rw-rw-, not r--r--r--\n"
            } else {
                ""
            },
            "{args}"
        );
        assert_eq!(
            result.stdout,
            if args.starts_with("-v") {
                "mode of 'a' changed from 0666 (rw-rw-rw-) to 0466 (r--rw-rw-)\n"
            } else {
                ""
            },
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
        assert_eq!(shell.exec("umask").unwrap().stdout, format!("0{umask}\n"));
    }
}

#[test]
fn chmod_reports_recursive_surprises_and_continues_to_later_operands() {
    let mut shell = shell();
    let setup = shell
        .exec("umask 022; mkdir tree; touch tree/file later; chmod 777 tree; chmod 666 tree/file later")
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell.exec("chmod -R -w tree later").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "chmod: 'tree/file': new permissions are r--rw-rw-, not r--r--r--\n\
         chmod: 'tree': new permissions are r-xrwxrwx, not r-xr-xr-x\n\
         chmod: 'later': new permissions are r--rw-rw-, not r--r--r--\n"
    );
    assert!(!result.used_typescript_bridge);
    let modes = shell.exec("stat -c %a tree tree/file later").unwrap();
    assert_eq!(modes.exit_code, 0, "{modes:?}");
    assert_eq!(modes.stdout, "577\n466\n466\n");
}
