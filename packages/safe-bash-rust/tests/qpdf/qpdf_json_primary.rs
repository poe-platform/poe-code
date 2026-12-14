use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn selects_imported_primary_json_without_reopening_json_as_pdf() {
    for (input, flags, pages) in [
        ("in.json", "--json-input", 1),
        ("in.json", "--json-input --pages . 1,1 --", 2),
        ("in.pdf", "--pages . 1,1 --", 2),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (
                b"/in.json".as_slice(),
                include_bytes!("../fixtures/qpdf-json-primary.json").as_slice(),
            ),
            (
                b"/in.pdf",
                include_bytes!("../fixtures/qpdf-json-primary.pdf").as_slice(),
            ),
            (b"/out.pdf", b"KEEP".as_slice()),
        ] {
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
        let command = format!("qpdf {input} {flags} out.pdf");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, String::new(), String::new()),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let count = shell.exec("qpdf out.pdf --show-npages").unwrap();
        assert_eq!((count.exit_code, count.stdout), (0, format!("{pages}\n")));
        let text = shell.exec("pdftotext out.pdf -").unwrap();
        assert_eq!(text.exit_code, 0, "{}", text.stderr);
        assert_eq!(text.stdout.matches("Round trip").count(), pages);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.json", &Default::default())).unwrap(),
            include_bytes!("../fixtures/qpdf-json-primary.json")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            include_bytes!("../fixtures/qpdf-json-primary.pdf")
        );
    }
}
