use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn double_spacing_on_a_one_line_page_matches_gnu() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC0".into())].into(),
            ..Default::default()
        },
    );
    // Recorded GNU pr output with LC_ALL=C and TZ=UTC0.
    for (input, extra, expected) in [
        ("", "", ""),
        ("x\\n", "", "x\n\n"),
        ("x\\ny\\n", "", "x\n\ny\n\n"),
        ("", "-2", ""),
        ("x\\ny\\n", "-2", "x\t\t\t\t    y\n\n"),
    ] {
        let command = format!("printf '{input}' | pr -d -l 1 {extra}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
