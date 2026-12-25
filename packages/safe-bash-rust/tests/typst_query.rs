use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const DOCUMENT: &str = "= First\n\nHello.\n\n= Second\n\nWorld.\n";
const EXPECTED: &str =
    "[{\"func\":\"text\",\"text\":\"First\"},{\"func\":\"text\",\"text\":\"Second\"}]\n";

fn shell(source: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/document.typ",
        source,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn native_heading_bodies_match_recorded_typst_0142() {
    for (source, options, expected) in [
        (DOCUMENT, "", EXPECTED),
        (
            "= First\n",
            "--one",
            "{\"func\":\"text\",\"text\":\"First\"}\n",
        ),
        ("No headings.\n", "", "[]\n"),
        // Recorded typst.ts 0.7.0 / Typst 0.14.2 values, compact CLI encoding.
        (
            "== café 世界\n",
            "",
            "[{\"func\":\"text\",\"text\":\"café 世界\"}]\n",
        ),
        (
            "=  First   heading  \n",
            "",
            "[{\"func\":\"sequence\",\"children\":[{\"func\":\"text\",\"text\":\"First\"},{\"func\":\"space\"},{\"func\":\"text\",\"text\":\"heading\"}]}]\n",
        ),
        (
            "= A: B!\n",
            "",
            "[{\"func\":\"sequence\",\"children\":[{\"func\":\"text\",\"text\":\"A\"},{\"func\":\"text\",\"text\":\":\"},{\"func\":\"space\"},{\"func\":\"text\",\"text\":\"B!\"}]}]\n",
        ),
        ("= \n", "", "[{\"func\":\"sequence\",\"children\":[]}]\n"),
        (
            " = Indented\n",
            "",
            "[{\"func\":\"text\",\"text\":\"Indented\"}]\n",
        ),
    ] {
        let result = shell(source.as_bytes())
            .exec(&format!(
                "typst query document.typ heading --field body {options}"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, "")
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn query_discovers_native_command_and_reads_split_stdin() {
    let mut shell = shell(b"");
    for command in ["command -v typst", "which typst", "type typst"] {
        assert_eq!(shell.exec(command).unwrap().exit_code, 0, "{command}");
    }
    let result = shell
        .exec_with_stream(
            "typst query --field=body --format=json - heading",
            DOCUMENT.bytes().map(|b| Ok(vec![b])),
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, EXPECTED, "")
    );
}

#[test]
fn rejects_unsupported_options_and_documents_without_partial_json() {
    for (source, command, message) in [
        (DOCUMENT, "typst compile document.typ", "unsupported action"),
        (
            DOCUMENT,
            "typst query document.typ heading --field body --root /",
            "unsupported option",
        ),
        (
            DOCUMENT,
            "typst query document.typ heading --field",
            "missing value",
        ),
        (
            DOCUMENT,
            "typst query document.typ heading --field level",
            "--field body",
        ),
        (DOCUMENT, "typst query document.typ heading", "--field body"),
        (
            DOCUMENT,
            "typst query document.typ text --field body",
            "heading selector",
        ),
        (
            DOCUMENT,
            "typst query document.typ heading --field body --format yaml",
            "unsupported query format",
        ),
        (
            DOCUMENT,
            "typst query document.typ heading --field body --one",
            "found 2",
        ),
        (
            "No headings.",
            "typst query document.typ heading --field body --one",
            "found 0",
        ),
        (
            "= First\n#heading[Hidden]\n",
            "typst query document.typ heading --field body",
            "unsupported document syntax",
        ),
        (
            "= *Bold*\n",
            "typst query document.typ heading --field body",
            "unsupported document syntax",
        ),
        (
            DOCUMENT,
            "typst query missing.typ heading --field body",
            "ENOENT",
        ),
    ] {
        let result = shell(source.as_bytes()).exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{command}: {result:?}"
        );
        assert!(result.stderr.contains(message), "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell(&[255])
        .exec("typst query document.typ heading --field body")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("UTF-8"));
}

#[test]
fn query_obeys_execution_budgets_and_cancellation() {
    for (limits, message) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 64,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 8,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 12,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = shell(DOCUMENT.as_bytes());
        shell.set_limits(limits);
        let error = shell
            .exec("typst query document.typ heading --field body")
            .unwrap_err();
        assert!(error.contains(message), "{error}");
    }
    let token = CancellationToken::new();
    token.cancel();
    let error = shell(DOCUMENT.as_bytes())
        .exec_cancellable(
            "typst query document.typ heading --field body",
            Default::default(),
            token,
        )
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}

#[test]
fn query_does_not_pull_input_for_invalid_options() {
    let mut shell = shell(b"");
    let result = shell
        .exec_with_stream(
            "typst query - heading --field body --root /",
            std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                panic!("read before argument validation")
            }),
        )
        .unwrap();
    assert_eq!(result.exit_code, 1);
}

#[test]
fn bounds_upstream_parsing_and_preserves_exact_output_boundary() {
    let result = shell("x".repeat(65537).as_bytes())
        .exec("typst query document.typ heading --field body")
        .unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
    assert!(result.stderr.contains("source limit"));
    for source in ["#[".repeat(4096), "- ".repeat(4096), "$_".repeat(4096)] {
        let result = shell(source.as_bytes())
            .exec("typst query document.typ heading --field body")
            .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
        assert!(result.stderr.contains("unsupported document syntax"));
    }
    let mut shell = shell(DOCUMENT.as_bytes());
    shell.set_limits(ShellLimits {
        max_output_bytes: EXPECTED.len(),
        ..Default::default()
    });
    assert_eq!(
        shell
            .exec("typst query document.typ heading --field body")
            .unwrap()
            .stdout,
        EXPECTED
    );
}
