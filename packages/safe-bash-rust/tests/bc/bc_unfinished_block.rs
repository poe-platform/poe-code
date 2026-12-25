use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_rejects_unfinished_blocks_without_evaluating_them() {
    // Recorded GNU bc 1.07.1 result for `1\nif(1){2` at EOF.
    for input in [
        "1\nif(1){2",
        "1\nif(0){2",
        "1\n{2",
        "1\nif(1){if(1){2}",
        "1\ndefine f(){2",
        "1\nwhile(1){2",
        "1\nfor(i=0;i<2;i++){2",
        "1\nif(1){2} else {3",
        "1\nif(1){\"}\"",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("printf '%s' '{input}' | bc")).unwrap();
        assert_eq!(result.stdout, "1\n", "{input:?}");
        assert_eq!(
            result.stderr, "(standard_in) 1: syntax error\n",
            "{input:?}"
        );
        assert_eq!(result.exit_code, 0, "{input:?}");
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}

#[test]
fn bc_complete_blocks_and_quoted_or_commented_braces_still_work() {
    for (input, expected) in [
        ("1\nif(1){2}\n", "1\n2\n"),
        ("if(1){if(1){2}}\n", "2\n"),
        ("define f(){return(3)}\nf()\n", "3\n"),
        ("if(1){\"{\";2}\n", "{2\n"),
        ("1 /* { */\nif(1){2} # {\n", "1\n2\n"),
        ("1\nhalt\nif(1){2", "1\n"),
        ("1\nif(1){quit", "1\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell.exec(&format!("printf '%s' '{input}' | bc")).unwrap();
        assert_eq!(result.stdout, expected, "{input:?}");
        assert_eq!(result.stderr, "", "{input:?}");
        assert_eq!(result.exit_code, 0, "{input:?}");
        assert!(!result.used_typescript_bridge, "{input:?}");
    }
}
