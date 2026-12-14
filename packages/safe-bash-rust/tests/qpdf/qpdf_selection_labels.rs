use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn merge(flags: &str) -> String {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.pdf",
        include_bytes!("../fixtures/qpdf-labels-a.pdf"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/b.pdf",
        include_bytes!("../fixtures/qpdf-labels-b.pdf"),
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
    let result = shell
        .exec(&format!("qpdf --empty {flags} result.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let report = shell.exec("qpdf result.pdf --json").unwrap();
    assert_eq!(report.exit_code, 0, "{}", report.stderr);
    report.stdout
}

type PageLabel = (&'static str, &'static str, f64);

const CASES: &[(&str, &[PageLabel])] = &[
    (
        "--pages a.pdf 1-3 b.pdf 1-2 --",
        &[
            ("A-", "/r", 4.),
            ("A-", "/D", 10.),
            ("A-", "/D", 11.),
            ("B-", "/r", 4.),
            ("B-", "/D", 10.),
        ],
    ),
    (
        "--pages a.pdf 3,1,3 b.pdf 2 --",
        &[
            ("A-", "/D", 11.),
            ("A-", "/r", 4.),
            ("A-", "/D", 11.),
            ("B-", "/D", 10.),
        ],
    ),
    (
        "--collate=1,2 --pages a.pdf 1-3 b.pdf 1-2 --",
        &[
            ("A-", "/r", 4.),
            ("B-", "/r", 4.),
            ("B-", "/D", 10.),
            ("A-", "/D", 10.),
            ("A-", "/D", 11.),
        ],
    ),
    (
        "--collate --pages a.pdf 1-3 b.pdf 1-2 --",
        &[
            ("A-", "/r", 4.),
            ("B-", "/r", 4.),
            ("A-", "/D", 10.),
            ("B-", "/D", 10.),
            ("A-", "/D", 11.),
        ],
    ),
];

#[test]
fn selections_preserve_page_label_ranges() {
    for (flags, expected) in CASES {
        let report = merge(flags);
        let report = json::parse(report.as_bytes(), Default::default()).unwrap();
        let Value::Array(pages) = report.get("pages").unwrap() else {
            panic!("pages")
        };
        assert_eq!(pages.len(), expected.len());
        for (page, (prefix, style, start)) in pages.iter().zip(*expected) {
            let label = page.get("label").unwrap();
            assert_eq!(
                label.get("/P"),
                Some(&Value::String(
                    format!("u:{prefix}").encode_utf16().collect()
                )),
                "{flags}"
            );
            assert_eq!(
                label.get("/S"),
                Some(&Value::String(style.encode_utf16().collect())),
                "{flags}"
            );
            assert_eq!(label.get("/St"), Some(&Value::Number(*start)), "{flags}");
        }
    }
}
