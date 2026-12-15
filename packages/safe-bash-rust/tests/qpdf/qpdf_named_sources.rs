use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pages(shell: &mut Shell, file: &str) -> Vec<Vec<Value>> {
    let result = shell
        .exec(&format!("qpdf {file} --json --json-stream-data=inline"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let Value::Array(pages) = report.get("pages").unwrap() else {
        panic!("pages")
    };
    let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
        panic!("qpdf")
    };
    let object = |reference: &Value| {
        let Value::String(reference) = reference else {
            panic!("reference")
        };
        qpdf[1]
            .get(&format!("obj:{}", String::from_utf16(reference).unwrap()))
            .unwrap()
    };
    pages
        .iter()
        .map(|page| {
            let dictionary = object(page.get("object").unwrap()).get("value").unwrap();
            let mut signature = ["/MediaBox", "/CropBox", "/Rotate"]
                .map(|key| dictionary.get(key).cloned().unwrap_or(Value::Null))
                .to_vec();
            let Value::Array(contents) = page.get("contents").unwrap() else {
                panic!("contents")
            };
            for content in contents {
                signature.push(
                    object(content)
                        .get("stream")
                        .unwrap()
                        .get("data")
                        .unwrap()
                        .clone(),
                );
            }
            signature
        })
        .collect()
}

#[test]
fn named_page_sources_preserve_order_geometry_content_and_inputs() {
    let fs = Arc::new(MemoryVfs::new());
    let sources = [
        (
            b"/a.pdf".as_slice(),
            include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/omitted-ranges/a.pdf")
                .as_slice(),
        ),
        (
            b"/b.pdf".as_slice(),
            include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/omitted-ranges/b.pdf")
                .as_slice(),
        ),
    ];
    for (path, bytes) in sources {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let mut originals = pages(&mut shell, "a.pdf");
    originals.extend(pages(&mut shell, "b.pdf"));
    // Source-page orders recorded with upstream QPDF 12.4.3.
    for (flags, order) in [
        (
            "--pages --file=. --range=5,1 --file=b.pdf --range=3-1 --",
            vec![4, 0, 7, 6, 5],
        ),
        (
            "--collate=1,2 --pages --file=a.pdf --range=5,1 --file=b.pdf --range=3-1 --",
            vec![4, 7, 6, 0, 5],
        ),
        (
            "--collate=1,2,1 --pages --file=. --range=5,1 --file=b.pdf --range=3-1 --file=. --range=2,2 --",
            vec![4, 7, 6, 1, 0, 5, 1],
        ),
        (
            "--collate=1,2,1 --pages . 5,1 b.pdf 3-1 . 2,2 --",
            vec![4, 7, 6, 1, 0, 5, 1],
        ),
        (
            "--pages --file=. --file=b.pdf --range=3-1 --",
            vec![0, 1, 2, 3, 4, 7, 6, 5],
        ),
        ("--pages --file=b.pdf -- --force-version=1.7", vec![5, 6, 7]),
        ("--pages --file=. --range=99 --", vec![]),
        ("--pages --file=missing.pdf --range=1 --", vec![]),
        ("--collate=1,2 --pages --file=. --range=1 --", vec![]),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("qpdf a.pdf {flags} out.pdf")).unwrap();
        assert_eq!(
            result.exit_code,
            if order.is_empty() { 2 } else { 0 },
            "{flags}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.is_empty());
        if order.is_empty() {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        } else {
            assert!(result.stderr.is_empty(), "{}", result.stderr);
            assert_eq!(
                pages(&mut shell, "out.pdf"),
                order
                    .iter()
                    .map(|&i| originals[i].clone())
                    .collect::<Vec<_>>(),
                "{flags}"
            );
        }
        for (path, bytes) in sources {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}
