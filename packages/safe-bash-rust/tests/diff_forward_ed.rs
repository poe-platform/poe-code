use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(old: &str, new: &str) -> Shell {
    let fs = MemoryVfs::new();
    for (path, text) in [(b"/old".as_slice(), old), (b"/new".as_slice(), new)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            text.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn forward_ed_matches_recorded_gnu_diffutils_3_10() {
    // Recorded GNU output; no reference processes or host filesystem fixtures.
    for (name, old, new, stdout) in [
        (
            "reported change",
            "head\nalpha beta\n\nTAIL\n",
            "head\nAlpha  beta\nTAIL\n",
            "c2 3\nAlpha  beta\n.\n",
        ),
        (
            "change and append",
            "a\nb\nc\n",
            "a\nX\nc\nd\n",
            "c2\nX\n.\na3\nd\n.\n",
        ),
        ("delete range", "a\nb\nc\n", "c\n", "d1 2\n"),
        (
            "original addresses",
            "a\nb\nc\nd\n",
            "a\nc\nD\n",
            "d2\nc4\nD\n.\n",
        ),
        ("prepend", "tail\n", "first\ntail\n", "a0\nfirst\n.\n"),
        ("empty old", "", "a\nb\n", "a0\na\nb\n.\n"),
        ("empty new", "a\nb\n", "", "d1 2\n"),
        ("literal dots", "a\n", ".\nx\n.\n", "c1\n.\nx\n.\n.\n"),
        ("identical", "a\n", "a\n", ""),
        ("empty", "", "", ""),
    ] {
        let mut sh = shell(old, new);
        for flag in ["-f", "--forward-ed"] {
            let result = sh.exec(&format!("diff {flag} old new")).unwrap();
            assert_eq!(
                result.exit_code,
                i32::from(old != new),
                "{name}, {flag}: {result:?}"
            );
            assert_eq!(result.stdout, stdout, "{name}, {flag}");
            assert_eq!(result.stderr, "", "{name}, {flag}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn forward_ed_reports_missing_final_newlines() {
    for (old, new, stdout) in [
        ("a", "b\n", "c1\nb\n.\n"),
        ("a\n", "b", "c1\nb\n.\n"),
        ("a", "b", "c1\nb\n.\n"),
        ("a", "a", ""),
        ("a", "a\n", ""),
        ("a\n", "a", ""),
    ] {
        let stderr: String = [("old", old), ("new", new)]
            .into_iter()
            .filter(|(_, text)| !text.ends_with('\n'))
            .map(|(path, _)| format!("diff: {path}: No newline at end of file\n\n"))
            .collect();
        let mut sh = shell(old, new);
        for flag in ["-f", "--forward-ed"] {
            let result = sh.exec(&format!("diff {flag} old new")).unwrap();
            assert_eq!(result.exit_code, 2, "{flag}: {result:?}");
            assert_eq!(result.stdout, stdout, "{flag}, {old:?}, {new:?}");
            assert_eq!(result.stderr, stderr, "{flag}, {old:?}, {new:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn forward_ed_selectors_and_existing_script_formats_stay_distinct() {
    let mut sh = shell("a\nb\nc\n", "a\nX\nc\nd\n");
    for (flags, stdout) in [
        ("-f --forward-ed", "c2\nX\n.\na3\nd\n.\n"),
        ("-af", "c2\nX\n.\na3\nd\n.\n"),
        ("-e", "3a\nd\n.\n2c\nX\n.\n"),
        ("-n", "d2 1\na2 1\nX\na3 1\nd\n"),
        ("--normal", "2c2\n< b\n---\n> X\n3a4\n> d\n"),
    ] {
        let result = sh.exec(&format!("diff {flags} old new")).unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, stdout, "{flags}");
        assert_eq!(result.stderr, "", "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    for flag in ["-f", "--forward-ed"] {
        for other in ["-e", "-n", "-u"] {
            let result = sh.exec(&format!("diff {flag} {other} old new")).unwrap();
            assert_eq!(result.exit_code, 2);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "diff: conflicting output format options\n");
        }
    }
    let mut sh = shell("a", "a");
    let result = sh.exec("diff -fq old new").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
}
