use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zip_progress_preserves_printable_unicode_and_escapes_control_bytes() {
    let mut failures = Vec::new();
    // Recorded published ZIP display policy, including redaction controls.
    for (name, status, output, error) in [
        ("é", 0, "  adding: é (stored 0%)\n", ""),
        (" ", 0, "  adding:   (stored 0%)\n", ""),
        ("🌱", 0, "  adding: 🌱 (stored 0%)\n", ""),
        ("", 0, "  adding: \\302\\200 (stored 0%)\n", ""),
        ("", 0, "  adding: \\302\\237 (stored 0%)\n", ""),
        ("a\tb", 0, "  adding: a\\tb (stored 0%)\n", ""),
        ("a\nb", 0, "  adding: a\\nb (stored 0%)\n", ""),
        ("a\\b", 0, "  adding: a\\\\b (stored 0%)\n", ""),
        ("a\"b", 0, "  adding: a\"b (stored 0%)\n", ""),
        ("token=test", 0, "  adding: [redacted] (stored 0%)\n", ""),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{name}").as_bytes(),
            b"A",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("zip -0 out.zip '{name}'")).unwrap();
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (status, output, error)
        {
            failures.push(format!(
                "{name:?}: {result:?}; expected {status} {output:?} {error:?}"
            ));
        }
        assert!(!result.used_typescript_bridge);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
