use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn touch_accepts_unique_long_option_prefixes_and_exact_names() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch -d @42 reference").unwrap().exit_code, 0);
    for option in [
        "--date",
        "--reference",
        "--time",
        "--no-create",
        "--no-dereference",
    ] {
        let minimum = if option.starts_with("--no-") { 6 } else { 3 };
        for length in minimum..=option.len() {
            let prefix = &option[..length];
            for separator in ["=", " "] {
                let (args, expected_a, expected_m) = match option {
                    "--date" => (format!("{prefix}{separator}@42"), 42, 42),
                    "--reference" => (format!("{prefix}{separator}reference"), 42, 42),
                    "--time" => (format!("--date=@42 {prefix}{separator}access"), 42, 11),
                    "--no-create" => (format!("--date=@42 {prefix}"), 42, 42),
                    "--no-dereference" => (format!("--date=@42 {prefix}"), 42, 42),
                    _ => unreachable!(),
                };
                assert_eq!(shell.exec("touch -d @11 target").unwrap().exit_code, 0);
                let operands = if option == "--no-dereference" {
                    ""
                } else {
                    "absent"
                };
                let command = format!("touch target {args} {operands}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stdout, "");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
                assert_eq!(stat.atime_ns, Some(expected_a * 1_000_000_000), "{command}");
                assert_eq!(stat.mtime_ns, Some(expected_m * 1_000_000_000), "{command}");
                let absent = stat_fuse_path(fs.as_ref(), b"/absent", &Default::default());
                if matches!(option, "--no-create" | "--no-dereference") {
                    assert!(absent.is_err(), "{command}");
                } else {
                    assert!(absent.is_ok(), "{command}");
                    assert_eq!(shell.exec("rm absent").unwrap().exit_code, 0);
                }
                if option.starts_with("--no-") {
                    break;
                }
            }
        }
    }
    let result = shell.exec("touch --date=@42 -- --dat=@99").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let literal = stat_fuse_path(fs.as_ref(), b"/--dat=@99", &Default::default()).unwrap();
    assert_eq!(literal.mtime_ns, Some(42_000_000_000));
    for option in ["--help", "--version"] {
        let exact = shell.exec(&format!("touch {option}")).unwrap();
        assert_eq!(exact.exit_code, 0, "{exact:?}");
        for length in 3..option.len() {
            let prefix = &option[..length];
            let result = shell.exec(&format!("touch {prefix} absent")).unwrap();
            assert_eq!(result.exit_code, 0, "{prefix}: {result:?}");
            assert_eq!(result.stdout, exact.stdout);
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert!(stat_fuse_path(fs.as_ref(), b"/absent", &Default::default()).is_err());
        }
    }
}

#[test]
fn touch_rejects_ambiguous_unknown_and_malformed_options_without_mutation() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf original > target; touch -d @11 target")
            .unwrap()
            .exit_code,
        0
    );
    for option in [
        "--n",
        "--no",
        "--no-",
        "--no=@42",
        "--unknown",
        "--dates=@42",
        "--=42",
        "--no-c=yes",
        "--no-d=yes",
        "--no-create=yes",
        "--no-dereference=yes",
        "--dat",
        "--ref",
        "--tim",
        "--date",
        "--reference",
        "--time",
    ] {
        let command = format!("touch -d @42 target absent {option}");
        let result = shell.exec(&command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        if matches!(option, "--n" | "--no" | "--no-" | "--no=@42") {
            assert!(result.stderr.contains("ambiguous"), "{result:?}");
        }
        let stat = stat_fuse_path(fs.as_ref(), b"/target", &Default::default()).unwrap();
        assert_eq!(stat.atime_ns, Some(11_000_000_000), "{command}");
        assert_eq!(stat.mtime_ns, Some(11_000_000_000), "{command}");
        assert!(stat_fuse_path(fs.as_ref(), b"/absent", &Default::default()).is_err());
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(fs.as_ref(), b"/target", &Default::default())).unwrap(),
        b"original"
    );
}
