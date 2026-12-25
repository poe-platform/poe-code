use safe_bash_rust::vfs::fuse_runtime::stat_fuse_path;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn mktemp_unique_prefixes_preserve_creation_and_argument_boundaries() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir -p /workspace/dir").unwrap().exit_code, 0);
    assert_eq!(
        shell
            .exec("export TMPDIR=/workspace/dir")
            .unwrap()
            .exit_code,
        0
    );
    // GNU coreutils 9.7/9.10 observations: check the random name's shape and
    // filesystem effects, without running a host reference command.
    for (args, prefix, suffix, mode) in [
        ("--dir a.XXX", "a.", "", Some(0o40700)),
        ("--directory a.XXX", "a.", "", Some(0o40700)),
        ("--di a.XXX", "a.", "", Some(0o40700)),
        ("--dry a.XXX", "a.", "", None),
        ("--dr a.XXX", "a.", "", None),
        ("--dry-run a.XXX", "a.", "", None),
        (
            "--t=/workspace/dir a.XXX",
            "/workspace/dir/a.",
            "",
            Some(0o100600),
        ),
        (
            "--tmpdir=/workspace/dir a.XXX",
            "/workspace/dir/a.",
            "",
            Some(0o100600),
        ),
        ("--t a.XXX", "/workspace/dir/a.", "", Some(0o100600)),
        ("--s=.txt a.XXX", "a.", ".txt", Some(0o100600)),
        ("--suffix=.txt a.XXX", "a.", ".txt", Some(0o100600)),
        ("a.XXX --s .txt", "a.", ".txt", Some(0o100600)),
        ("--s=.a=b a.XXX", "a.", ".a=b", Some(0o100600)),
        ("--s= a.XXX", "a.", "", Some(0o100600)),
        ("--s --help a.XXX", "a.", "--help", Some(0o100600)),
        ("--s --h a.XXX", "a.", "--h", Some(0o100600)),
        ("--s -- a.XXX", "a.", "--", Some(0o100600)),
        (
            "--suffix --version a.XXX",
            "a.",
            "--version",
            Some(0o100600),
        ),
        ("-- --dir.XXX", "--dir.", "", Some(0o100600)),
        ("-- --h.XXX", "--h.", "", Some(0o100600)),
        ("-d a.XXX", "a.", "", Some(0o40700)),
        ("-u a.XXX", "a.", "", None),
    ] {
        let command = format!("mktemp {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
        let name = result.stdout.strip_suffix('\n').unwrap();
        let random = name
            .strip_prefix(prefix)
            .unwrap()
            .strip_suffix(suffix)
            .unwrap();
        assert_eq!(random.len(), 3, "{command}: {name}");
        assert!(random.bytes().all(|byte| byte.is_ascii_alphanumeric()));
        let path = if name.starts_with('/') {
            name.to_owned()
        } else {
            format!("/workspace/{name}")
        };
        let stat = stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default());
        if let Some(mode) = mode {
            assert_eq!(stat.unwrap().metadata.mode, mode, "{command}");
            assert_eq!(
                shell.exec(&format!("rm -r -- '{path}'")).unwrap().exit_code,
                0
            );
        } else {
            assert!(stat.is_err(), "{command}");
        }
    }
}

#[test]
fn mktemp_quiet_prefix_suppresses_creation_failures() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in ["--q", "--qu", "--quiet", "-q"] {
        let result = shell
            .exec(&format!("mktemp {option} missing/a.XXX"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", ""),
            "{option}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("mktemp missing/a.XXX").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("failed to create"), "{result:?}");
}

#[test]
fn mktemp_rejects_ambiguous_unknown_and_malformed_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, diagnostic) in [
        ("--d a.XXX", "ambiguous"),
        ("--d=yes a.XXX", "ambiguous"),
        ("--unknown a.XXX", "unrecognized option"),
        ("--directories a.XXX", "unrecognized option"),
        ("--di=yes a.XXX", "doesn't allow an argument"),
        ("--directory= a.XXX", "doesn't allow an argument"),
        ("--dry=yes a.XXX", "doesn't allow an argument"),
        ("--q=yes a.XXX", "doesn't allow an argument"),
        ("--h=yes", "doesn't allow an argument"),
        ("--v=", "doesn't allow an argument"),
        ("--s", "requires an argument"),
        ("--suffix", "requires an argument"),
        ("--t /missing a.XXX", "too many templates"),
        ("--s=/bad a.XXX", "suffix must not contain '/'"),
        ("--d --help", "ambiguous"),
        ("--unknown --h", "unrecognized option"),
        ("-- --help", "template must contain"),
    ] {
        let result = shell.exec(&format!("mktemp {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert!(result.stderr.contains(diagnostic), "{args}: {result:?}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn mktemp_information_prefixes_match_full_names_and_option_order() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for full in ["--help", "--version"] {
        let expected = shell.exec(&format!("mktemp {full}")).unwrap();
        assert_eq!(expected.exit_code, 0);
        assert!(!expected.stdout.is_empty());
        for length in 3..=full.len() {
            let prefix = &full[..length];
            for args in [
                format!("{prefix} --unknown"),
                format!("--dir a.XXX {prefix}"),
                format!("--s .txt {prefix}"),
            ] {
                let result = shell.exec(&format!("mktemp {args}")).unwrap();
                assert_eq!(result.exit_code, 0, "{args}: {result:?}");
                assert_eq!(result.stdout, expected.stdout, "{args}");
                assert_eq!(result.stderr, "", "{args}");
                assert!(!result.used_typescript_bridge, "{args}");
            }
        }
    }
}
