use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const DOCUMENT: &str = r"{\rtf1\ansi Hello world.\par Second paragraph.}";
const TEXT: &str = "Hello world.\nSecond paragraph.";

fn shell(input: &str) -> Shell {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &fs,
        b"/doc.rtf",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        Arc::new(fs),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn text_inline_selects_the_bundled_gnu_personality() {
    // Recorded GNU UnRTF 0.21.10 output; no host reference process is needed.
    let mut shell = shell(DOCUMENT);
    for (flags, expected) in [
        ("--text --inline --quiet", TEXT.to_string()),
        ("--inline --quiet -t text", TEXT.to_string()),
        (
            "--text --inline --quiet --profile=gnu-0.21.10",
            TEXT.to_string(),
        ),
        (
            "--text --inline",
            format!("###  Translation from RTF performed by UnRTF, version 0.21.10 \n{TEXT}"),
        ),
        (
            "--text --quiet --profile=gnu-0.21.10",
            format!("\n-----------------\n{TEXT}"),
        ),
        ("--text --quiet", TEXT.to_string()),
    ] {
        for operand in ["doc.rtf", "- < doc.rtf"] {
            let result = shell.exec(&format!("unrtf {flags} {operand}")).unwrap();
            assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
            assert_eq!(result.stdout, expected, "{flags}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn text_inline_keeps_profile_and_document_validation() {
    for (input, flags, error) in [
        (
            DOCUMENT,
            "--text --inline --profile=standards-strict",
            "E_PROFILE",
        ),
        (DOCUMENT, "--html --inline", "E_PROFILE"),
        (DOCUMENT, "--latex --inline", "E_PROFILE"),
        (DOCUMENT, "--text --inline -P /host -t custom", "E_PROFILE"),
        (r"{\rtf1 unterminated", "--text --inline --quiet", "E_PARSE"),
        (r"{\rtf1\u55296?}", "--text --inline --quiet", "E_ENCODING"),
        (
            r"{\rtf1\ansicpg99999 text}",
            "--text --inline --quiet",
            "E_CODEC",
        ),
    ] {
        let result = shell(input)
            .exec(&format!("unrtf {flags} doc.rtf"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{flags}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains(error), "{flags}: {}", result.stderr);
    }
    let result = shell(
        r#"{\rtf1 Before {\field{\*\fldinst INCLUDETEXT "/secret"}{\fldrslt visible}} after}"#,
    )
    .exec("unrtf --text --inline --quiet doc.rtf")
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "Before visible after");
    assert_eq!(result.stderr, "");
}

#[test]
fn text_inline_preserves_shell_budgets_and_cancellation() {
    let mut bounded = shell(DOCUMENT);
    bounded.set_limits(ShellLimits {
        max_input_bytes: DOCUMENT.len(),
        max_output_bytes: TEXT.len(),
        ..Default::default()
    });
    let result = bounded
        .exec("unrtf --text --inline --quiet doc.rtf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, TEXT);
    for (limits, name) in [
        (
            ShellLimits {
                max_input_bytes: DOCUMENT.len() - 1,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: TEXT.len() - 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        bounded.set_limits(limits);
        let error = bounded
            .exec("unrtf --text --inline --quiet doc.rtf")
            .unwrap_err();
        assert!(error.contains(name), "{name}: {error}");
    }
    let mut large = shell(&format!("{{\\rtf1 {}}}", "x".repeat(262144)));
    large.set_limits(ShellLimits {
        max_memory_bytes: 65536,
        ..Default::default()
    });
    let error = large
        .exec("unrtf --text --inline --quiet doc.rtf")
        .unwrap_err();
    assert!(error.contains("maxMemoryBytes"), "{error}");
    bounded.set_limits(ShellLimits::default());
    let token = CancellationToken::new();
    token.cancel();
    let error = bounded
        .exec_cancellable(
            "unrtf --text --inline --quiet doc.rtf",
            Default::default(),
            token,
        )
        .unwrap_err();
    assert!(error.contains("cancel"), "{error}");
}
