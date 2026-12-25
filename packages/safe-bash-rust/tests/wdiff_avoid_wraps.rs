use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wdiff_avoid_wraps_closes_and_reopens_changed_lines() {
    // GNU wdiff 1.2.2, LC_ALL=C. Only LF splits the marker span;
    // leading/trailing whitespace and marker contents are emitted verbatim.
    for (old, new, options, expected, status) in [
        ("a\nb", "c\nd", "-n", "[-a-]\n[-b-]{+c+}\n{+d+}", 1),
        (
            "a\nb",
            "c\nd",
            "--avoid-wraps",
            "[-a-]\n[-b-]{+c+}\n{+d+}",
            1,
        ),
        ("a\nb", "c\nd", "", "[-a\nb-]{+c\nd+}", 1),
        (
            "a\nb",
            "c\nd",
            "-n -w '<' -x '>' -y '[' -z ']'",
            "<a>\n<b>[c]\n[d]",
            1,
        ),
        (
            "a\nb",
            "c\nd",
            "--avoid-wraps --start-delete= --end-delete= --start-insert= --end-insert=",
            "a\nbc\nd",
            1,
        ),
        ("a\r\n\n\tb", "", "-n", "[-a\r-]\n[--]\n[-\tb-]", 1),
        ("", "\n c\n\n d\n", "-n", "\n {+c+}\n{++}\n{+ d+}\n", 1),
        (
            "a\tb\rc\u{000b}d\u{000c}e",
            "",
            "-n",
            "[-a\tb\rc\u{000b}d\u{000c}e-]",
            1,
        ),
        (
            "same\nold\nwords\nend",
            "same\nnew\nwords\nend",
            "-n",
            "same\n[-old-]\n{+new+}\nwords\nend",
            1,
        ),
        ("same\nwords\n", "same\nwords\n", "-n", "same\nwords\n", 0),
        ("", "", "-n", "", 0),
        (
            "a\nb",
            "c\nd",
            "'-nnw<' -x '>' -y '[' -z ']'",
            "<a>\n<b>[c]\n[d]",
            1,
        ),
        ("a\nb", "c\nd", "-n1", "{+c+}\n{+d+}", 1),
        ("a\nb", "c\nd", "-2n", "[-a-]\n[-b-]", 1),
        ("a\nb", "c\nd", "-n123", "", 1),
        ("a\nb", "", "-n -w '«\n' -x '»'", "«\na»\n«\nb»", 1),
    ] {
        let fs = MemoryVfs::new();
        for (path, content) in [("/old", old), ("/new", new)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                content.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("wdiff {options} old new")).unwrap();
        assert_eq!(result.exit_code, status, "{options}: {result:?}");
        assert_eq!(
            result.stdout, expected,
            "{options}: old={old:?}, new={new:?}"
        );
        assert_eq!(result.stderr, "", "{options}");
        assert!(!result.used_typescript_bridge);
    }
}
