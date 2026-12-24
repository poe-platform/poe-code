use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn greek_script_and_complement_preserve_utf8_spans_in_native_rg() {
    // Original rg regression: abc\nαβ\n with \\p{Greek}+ prints αβ\n, exit 0.
    // Outputs include ripgrep 16.0.0 multiline prefixes; tests never run an external rg.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (args, input, expected, code) in [
        (r"'\p{Greek}+'", "abc\nαβ\n", "αβ\n", 0),
        (r"'\P{Greek}+'", "abc\nαβ\n", "abc\n", 0),
        (r"-bo '\p{Greek}+'", "éαβ!Ω\n", "2:αβ\n7:Ω\n", 0),
        (r"-bo '\P{Greek}+'", "αé🦊β\n", "2:é🦊\n", 0),
        (r"-o '[\p{Greek}]+'", "xαβ!Ω\n", "αβ\nΩ\n", 0),
        (r"-o '[^\p{Greek}]+'", "αé🦊β\n", "é🦊\n", 0),
        (r"-o '[\P{Greek}]+'", "αé🦊β\n", "é🦊\n", 0),
        (
            r"-U -bo '\p{Greek}+\n\p{Greek}+'",
            "éα\nβ\n",
            "2:α\n2:β\n",
            0,
        ),
        (r"-o -r '<$1>' '(\p{Greek}+)'", "éαβ!Ω\n", "<αβ>\n<Ω>\n", 0),
        (r"-i -o '\p{Greek}+'", "Σσς\n", "Σσς\n", 0),
        (r"-o '\p{Greek}+'", "abc\n", "", 1),
        (r"-F '\p{Greek}+'", "\\p{Greek}+\n", "\\p{Greek}+\n", 0),
        (r"-o '\p{Greek}+'", "ἀ𐅀\n", "ἀ𐅀\n", 0),
    ] {
        let result = shell
            .exec_with_options(
                &format!("rg {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, expected, ""),
            "rg {args}, input {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn invalid_rg_property_is_a_command_error() {
    let (mut shell, _) = Shell::with_memory_fs();
    for pattern in [r"\p{NotAScript}", r"\p{Greek", r"[\p{NotAScript}]"] {
        let result = shell.exec(&format!("echo α | rg '{pattern}'")).unwrap();
        assert_eq!(result.exit_code, 2, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("rg: "), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}
