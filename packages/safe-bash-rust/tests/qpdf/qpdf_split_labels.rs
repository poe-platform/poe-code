use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn split_preserves_effective_labels() {
    let tiny = [("u:Part-", "/D", 7.), ("u:Part-", "/D", 8.)];
    let nested = [
        ("u:前言-", "/r", 1.),
        ("u:前言-", "/r", 2.),
        ("u:前言-", "/r", 3.),
        ("b:a720412d", "/D", 7.),
        ("b:a720412d", "/D", 8.),
        ("b:a720412d", "/D", 9.),
        ("b:a720412d", "/D", 10.),
        ("b:a720412d", "/D", 11.),
        ("u:Annex-A-", "/A", 25.),
        ("u:Annex-A-", "/A", 26.),
        ("u:Annex-A-", "/A", 27.),
        ("u:終-A", "", 1.),
    ];
    for (input, labels) in [
        (
            include_bytes!("../fixtures/qpdf-split-labels-tiny.pdf").as_slice(),
            tiny.as_slice(),
        ),
        (
            include_bytes!("../fixtures/qpdf-split-labels-nested.pdf").as_slice(),
            nested.as_slice(),
        ),
    ] {
        for group in [1, 3] {
            for mode in ["plain", "selected-rotated", "removed"] {
                let fs = Arc::new(MemoryVfs::new());
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    input,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let flags = match mode {
                    "selected-rotated" => "--pages . z,1,z -- --rotate=+90:1-z",
                    "removed" => "--remove-page-labels",
                    _ => "",
                };
                let result = shell
                    .exec(&format!(
                        "qpdf in.pdf --split-pages={group} {flags} out.pdf"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let selected = [
                    labels[labels.len() - 1],
                    labels[0],
                    labels[labels.len() - 1],
                ];
                let expected = if mode == "selected-rotated" {
                    selected.as_slice()
                } else {
                    labels
                };
                for start in (0..expected.len()).step_by(group) {
                    let end = (start + group).min(expected.len());
                    let width = expected.len().to_string().len();
                    let first = format!("{:0width$}", start + 1);
                    let range = if group == 1 {
                        first
                    } else {
                        format!("{first}-{end:0width$}")
                    };
                    let report = shell
                        .exec(&format!("qpdf out-{range}.pdf --json --json-key=pages"))
                        .unwrap();
                    assert_eq!(report.exit_code, 0, "{}", report.stderr);
                    let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
                    let Value::Array(pages) = report.get("pages").unwrap() else {
                        panic!("pages")
                    };
                    assert_eq!(pages.len(), end - start);
                    for (page, (prefix, style, number)) in pages.iter().zip(&expected[start..end]) {
                        let label = page.get("label").unwrap();
                        if mode == "removed" {
                            assert_eq!(label, &Value::Null);
                            continue;
                        }
                        assert_eq!(
                            label.get("/P"),
                            Some(&Value::String(prefix.encode_utf16().collect())),
                            "{mode}, {group}, {start}"
                        );
                        assert_eq!(label.get("/St"), Some(&Value::Number(*number)));
                        if style.is_empty() {
                            assert!(label.get("/S").is_none());
                        } else {
                            assert_eq!(
                                label.get("/S"),
                                Some(&Value::String(style.encode_utf16().collect()))
                            );
                        }
                    }
                }
            }
        }
    }
}
