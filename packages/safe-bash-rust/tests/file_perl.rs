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
    let result = shell.exec(&format!("printf '%s' '{content}' >a")).unwrap();
    assert_eq!(result.exit_code, 0);
    shell
}

#[test]
fn file_identifies_perl_shebang_from_path_and_stdin() {
    // Recorded file/libmagic 5.45 MIME result for this exact script.
    // Human output uses the native classifier's short description profile.
    let mut shell = shell("#!/usr/bin/perl\nprint \"hi\\n\";\n");
    for input in ["a", "- <a"] {
        for (args, expected) in [
            ("-bi", "text/x-perl; charset=us-ascii\n"),
            ("-b --mime-type", "text/x-perl\n"),
            ("-b --mime-encoding", "us-ascii\n"),
            ("-b", "Perl script, ASCII text\n"),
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
fn file_perl_detection_uses_the_shebang_interpreter() {
    for (content, expected) in [
        ("#!/usr/bin/env perl\nprint 1;\n", "text/x-perl"),
        ("#!/usr/bin/perl -w\nprint 1;\n", "text/x-perl"),
        ("#!\t/usr/bin/perl\t-w\nprint 1;\n", "text/x-perl"),
        ("#!/usr/bin/perlish\nprint 1;\n", "text/plain"),
        ("#!/usr/bin/env perlish\nprint 1;\n", "text/plain"),
        ("#!/usr/bin/unknown perl\nprint 1;\n", "text/plain"),
        ("print 1; # /usr/bin/perl\n", "text/plain"),
        ("#!/bin/sh\necho perl\n", "text/x-shellscript"),
        ("#!/usr/bin/python3\nprint(1)\n", "text/x-script.python"),
    ] {
        let result = shell(content).exec("file -b --mime-type a").unwrap();
        assert_eq!(result.exit_code, 0, "{content}: {result:?}");
        assert_eq!(result.stdout, format!("{expected}\n"), "{content}");
        assert_eq!(result.stderr, "", "{content}");
        assert!(!result.used_typescript_bridge);
    }
}
