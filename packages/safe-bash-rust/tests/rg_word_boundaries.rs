use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn whole_word_matching_checks_neighbors_in_each_matcher() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions {
        mode: BackendMode::NativeOnly, ..Default::default()
    });
    // Recorded published-command results, including VM and delegated batches.
    for (input, args, status, expected) in [
        ("x.\n.\n", "-w '^'", 0, ".\n"),
        ("x.\n.\n", "-aw '^'", 0, ".\n"),
        ("x.\n", "-w '(?i:x.)'", 0, "x.\n"),
        ("x.\né\n", "-w 'x.'", 0, "x.\n"),
        ("x.\né", "-w 'x.'", 0, "x.\n"),
        ("x.\né\n", "-w -m1 'x.'", 0, "x.\n"),
        ("x.\né\n", "-wx 'x.'", 0, "x.\n"),
        ("x.\né\n", "-aw -o '.*'", 0, "x.\né\n"),
        ("ééaé\n", "-w é", 1, ""),
    ] {
        let command = format!("rg {args}");
        let result = shell.exec_with_options(&command, ExecOptions { stdin: Some(input.into()), ..Default::default() }).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (status, expected, ""), "{command} on {input:?}");
        assert!(!result.used_typescript_bridge);
    }
}
