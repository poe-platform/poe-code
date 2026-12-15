use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::collections::BTreeMap;

const INPUT: &[u8] = include_bytes!("fixtures/qpdf-last-update.pdf");
const FIRST: &[u8] = br#"{"qpdf":[{"jsonversion":2},{"obj:7 0 R":{"stream":{"dict":{},"data":"cSAxIDAgMCByZyAxMCAxMCA0MCAzMCByZSBmIFEK"}},"obj:14 0 R":{"value":{"/Title":"u:FIRST"}}}]}"#;
const LAST: &[u8] = br#"{"qpdf":[{"jsonversion":2},{"obj:14 0 R":{"value":{"/Title":"u:LAST"}}}]}"#;

fn update(options: &str, limits: ShellLimits, expected_error: Option<&str>) -> Vec<u8> {
    let fs = MemoryVfs::new();
    let files: [(&[u8], &[u8]); 6] = [
        (b"/input.pdf", INPUT),
        (b"/args", b"\n"),
        (b"/first.json", FIRST),
        (b"/last.json", LAST),
        (b"/bad.json", b"{\"qpdf\":"),
        (b"/out.pdf", b"KEEP"),
    ];
    for (path, bytes) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
    let args = format!("input.pdf {options} --stream-data=uncompress out.pdf");
    let result = try_run_archive_command(
        "qpdf",
        &args
            .split_whitespace()
            .map(String::from)
            .collect::<Vec<_>>(),
        "",
        "/",
        &BTreeMap::new(),
        &fs.fuse(),
        &ExecutionBudget::new(limits, None),
    )
    .unwrap();
    assert_eq!(
        result.exit_code,
        if expected_error.is_some() { 2 } else { 0 },
        "{options}: {}",
        result.stderr
    );
    if let Some(error) = expected_error {
        assert!(
            result.stderr.contains(error),
            "{options}: {}",
            result.stderr
        );
    }
    assert_eq!(
        read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
        before
    );
    for (path, bytes) in files {
        if path != b"/out.pdf" || expected_error.is_some() {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap()
}

#[test]
fn only_final_json_update_is_planned_and_applied() {
    let last = update("--update-from-json=last.json", Default::default(), None);
    // Decoded page content and title independently verified with original QPDF 12.4.2.
    let text = String::from_utf8_lossy(&last);
    assert!(text.contains("0.1 0.4 0.8 rg 20 20 100 30 re f"));
    assert!(text.contains("(LAST)"));
    for superseded in ["first.json", "missing.json", "bad.json", "-"] {
        let options = format!("--update-from-json={superseded} --update-from-json=last.json");
        assert_eq!(
            update(&options, Default::default(), None),
            last,
            "{superseded}"
        );
        // The superseded operand must not consume even the input-planning allowance.
        assert_eq!(
            update(
                &format!("@args {options}"),
                ShellLimits {
                    max_input_bytes: 1 + INPUT.len() + LAST.len(),
                    ..Default::default()
                },
                None
            ),
            last,
            "{superseded} with exact input allowance"
        );
    }
    let first = update("--update-from-json=first.json", Default::default(), None);
    assert_eq!(
        update(
            "--update-from-json=last.json --update-from-json=first.json",
            Default::default(),
            None
        ),
        first
    );
    let text = String::from_utf8_lossy(&first);
    assert!(text.contains("q 1 0 0 rg 10 10 40 30 re f Q"));
    assert!(text.contains("(FIRST)"));
}

#[test]
fn final_json_update_errors_preserve_inputs_and_destination() {
    for (path, error) in [("missing.json", "cannot open"), ("bad.json", "qpdf:")] {
        update(
            &format!("--update-from-json=first.json --update-from-json={path}"),
            Default::default(),
            Some(error),
        );
    }
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: INPUT.len() + LAST.len() - 1,
                ..Default::default()
            },
            "input byte limit exceeded",
        ),
        (
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
            "output byte limit exceeded",
        ),
    ] {
        update(
            "--update-from-json=first.json --update-from-json=last.json",
            limits,
            Some(error),
        );
    }
}
