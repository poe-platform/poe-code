use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grep_resolves_long_option_prefixes_and_preserves_exact_names() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"none\nhit\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded GNU grep input and output; no host commands or disk fixtures.
    for (script, stdout) in [
        ("grep --line-n hit /a", "2:hit\n"),
        ("grep --line-number hit /a", "2:hit\n"),
        ("grep --max-c=1 --reg=hit /a", "hit\n"),
        ("grep --max-c 1 --reg hit /a", "hit\n"),
        ("grep --file /a /a", "none\nhit\n"),
        ("grep --null hit /a", "hit\n"),
        ("grep --colo=never hit /a", "hit\n"),
        ("grep --vers", "grep (safe-bash)\n"),
        ("egrep --line-n hit /a", "2:hit\n"),
        ("fgrep --line-n hit /a", "2:hit\n"),
        ("zgrep --line-n hit /a", "2:hit\n"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes(), "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}

#[test]
fn grep_diagnoses_ambiguous_unknown_and_invalid_long_options() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (option, diagnostic) in [
        ("--line", "ambiguous"),
        ("--re", "ambiguous"),
        ("--no", "ambiguous"),
        ("--files-with", "ambiguous"),
        ("--line-unknown", "unrecognized option"),
        ("--=hit", "unrecognized option"),
        ("--line-n=1", "does not take an argument"),
        ("--max-c", "requires an argument"),
    ] {
        let script = format!("grep {option}");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 2, "{script}: {result:?}");
        assert_eq!(result.stdout, "", "{script}");
        assert!(result.stderr.contains(diagnostic), "{script}: {result:?}");
        assert!(!result.used_typescript_bridge, "{script}");
    }
}
