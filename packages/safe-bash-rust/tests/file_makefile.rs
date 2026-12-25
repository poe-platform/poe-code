use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(content: &str) -> Shell {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec(&format!("printf '%s' '{content}' >a"))
            .unwrap()
            .exit_code,
        0
    );
    shell
}

#[test]
fn file_recognizes_makefile_content_from_path_and_stdin() {
    // Recorded file/libmagic 5.45 output, LC_ALL=C, TZ=UTC.
    let mut shell = shell("all:\n\techo hi\n");
    for input in ["a", "- <a"] {
        for (args, expected) in [
            ("-b", "makefile script, ASCII text\n"),
            ("-bi", "text/x-makefile; charset=us-ascii\n"),
            ("-b --mime-type", "text/x-makefile\n"),
            ("-b --mime-encoding", "us-ascii\n"),
            ("-bi -e soft", "text/plain; charset=us-ascii\n"),
        ] {
            let command = format!("file {args} {input}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stdout, expected, "{command}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn file_makefile_signature_is_anchored_and_limited_to_100_lines() {
    for (content, expected) in [
        (
            "# build\nall: a\n\techo hi\n".to_string(),
            "text/x-makefile",
        ),
        ("#\n".repeat(99) + "all:\n\techo hi\n", "text/x-makefile"),
        ("#\n".repeat(100) + "all:\n\techo hi\n", "text/plain"),
        (" all:\n\techo hi\n".to_string(), "text/plain"),
        ("small:\n\techo hi\n".to_string(), "text/plain"),
        ("text all:\n\techo hi\n".to_string(), "text/plain"),
    ] {
        let result = shell(&content).exec("file -b --mime-type a").unwrap();
        assert_eq!(result.exit_code, 0, "{content}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{content}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
