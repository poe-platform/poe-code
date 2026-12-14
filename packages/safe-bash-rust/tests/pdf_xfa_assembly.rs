use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] = include_bytes!("../../../tests/fixtures/media/xfa-empty-fields.pdf");

#[test]
fn xfa_assembly_refuses_without_changing_inputs_or_outputs() {
    for command in [
        "qpdf /in.pdf --pages . z-1 -- /out.pdf",
        "qpdf /in.pdf --pages . 1 -- --replace-input",
        "qpdf /in.pdf --split-pages /out.pdf",
        "pdftk /in.pdf cat 1 output /out.pdf",
        "pdftk /in.pdf shuffle 1 output /out.pdf",
        "pdfunite /in.pdf /out.pdf",
        "pdfseparate /in.pdf /out.pdf",
    ] {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), INPUT),
            (b"/out.pdf", b"keep destination"),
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
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(
            result
                .stderr
                .contains("PDF page assembly with XFA forms is unsupported"),
            "{command}: {result:?}"
        );
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            INPUT
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"keep destination"
        );
        let files = shell.exec("find / -type f").unwrap();
        assert_eq!(
            files
                .stdout
                .lines()
                .collect::<std::collections::BTreeSet<_>>(),
            std::collections::BTreeSet::from(["/in.pdf", "/out.pdf"])
        );
    }
}

#[test]
fn xfa_rewrite_and_rotation_remain_available() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        INPUT,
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
    for options in ["", "--rotate=+90:1", "--rotate=+270:1"] {
        let result = shell
            .exec(&format!("qpdf /in.pdf {options} /out.pdf"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let report = shell.exec("qpdf /out.pdf --json").unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        assert!(report.stdout.contains("\"/XFA\""));
        assert!(report.stdout.contains("\"/Fields\": []"));
    }
}
