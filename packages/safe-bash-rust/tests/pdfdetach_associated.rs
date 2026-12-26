use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::archive::try_run_archive_command,
};
use std::{fmt::Write, sync::Arc};

// Literal PDF independently validated with QPDF. Poppler 26.12 reports zero
// embedded files; the official 24.08 enumeration likewise excludes /AF.
// SHA-256: 93bc7ff674ea5f70f15f1b90552205dff9d9e18df7004bc65e9f2494fc8259dc
const ASSOCIATED: &[u8] = include_bytes!("fixtures/pdfdetach-associated.pdf");

#[test]
fn associated_only_files_are_absent_from_listing_and_selection() {
    for (args, code, stdout, stderr) in [
        (vec!["-list"], 0, "0 embedded files\n", ""),
        (vec!["-saveall"], 0, "", ""),
        (
            vec!["-save", "1"],
            99,
            "",
            "Command Line Error: Invalid file number\n",
        ),
        (
            vec!["-savefile", "af.bin"],
            99,
            "",
            "Command Line Error: Invalid file name\n",
        ),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [(b"/in.pdf".as_slice(), ASSOCIATED), (b"/saved", b"KEEP")] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let before = fs.export_entries().unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            None,
        );
        let parent = budget.alloc_guard.scope();
        parent.reserve(512).unwrap();
        let args: Vec<_> = args
            .into_iter()
            .chain(["-o", "/saved", "/in.pdf"])
            .map(String::from)
            .collect();
        let result = try_run_archive_command(
            "pdfdetach",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{args:?}"
        );
        assert!(budget.check_exceeded().is_ok());
        assert_eq!(budget.alloc_guard.current_bytes(), 512);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

fn mixed_pdf(aliases: bool) -> Vec<u8> {
    let af = if aliases {
        "4 0 R 6 0 R 8 0 R"
    } else {
        "4 0 R"
    };
    let bodies = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(tree) 6 0 R] >> >> /AF [{af}] >>"
        ),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /AF [{af}] /Annots [<< /Subtype /FileAttachment /FS 8 0 R >>] >>"
        ),
        "<< /Type /Filespec /F (af.bin) /EF << /F 5 0 R >> >>".into(),
        "<< /Type /EmbeddedFile /Length 6 >>\nstream\nAFONLY\nendstream".into(),
        "<< /Type /Filespec /F (tree.bin) /EF << /F 7 0 R >> >>".into(),
        "<< /Type /EmbeddedFile /Length 4 >>\nstream\nTREE\nendstream".into(),
        "<< /Type /Filespec /F (annot.bin) /EF << /F 9 0 R >> >>".into(),
        "<< /Type /EmbeddedFile /Length 5 >>\nstream\nANNOT\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (index, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 10\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size 10 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn supported_locations_and_their_af_aliases_share_the_filtered_inventory() {
    for aliases in [false, true] {
        let fs = Arc::new(MemoryVfs::new());
        let fuse = fs.fuse();
        let pdf = mixed_pdf(aliases);
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), pdf.as_slice()),
            (b"/sentinel", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let before = fs.export_entries().unwrap();
        let result = shell.exec("pdfdetach -list /in.pdf").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "2 embedded files\n1: tree.bin\n2: annot.bin\n", "")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
        for (selection, expected) in [
            ("-save 1", b"TREE".as_slice()),
            ("-save 2", b"ANNOT"),
            ("-savefile annot.bin", b"ANNOT"),
        ] {
            let result = shell
                .exec(&format!("pdfdetach {selection} -o /saved /in.pdf"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "")
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/saved", &Default::default())).unwrap(),
                expected
            );
        }
        let before = fs.export_entries().unwrap();
        for selection in ["-save 3", "-savefile af.bin"] {
            let result = shell
                .exec(&format!("pdfdetach {selection} -o /saved /in.pdf"))
                .unwrap();
            assert_eq!(result.exit_code, 99, "{result:?}");
            assert_eq!(fs.export_entries().unwrap(), before);
        }
        let result = shell.exec("pdfdetach -saveall -o / /in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        for (path, expected) in [
            (b"/tree.bin".as_slice(), b"TREE".as_slice()),
            (b"/annot.bin", b"ANNOT"),
            (b"/sentinel", b"KEEP"),
            (b"/in.pdf", pdf.as_slice()),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
                expected
            );
        }
        assert!(run_fuse_future(read_fuse_file(&fuse, b"/af.bin", &Default::default())).is_err());
    }
}

#[test]
fn attachment_callers_preserve_their_associated_file_policies() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/in.pdf",
        ASSOCIATED,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("qpdf /in.pdf --show-attachment=af.bin").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        // QPDF 12.4.3 selects embedded-file name-tree keys, excluding catalog /AF.
        (2, "", "qpdf: attachment af.bin not found\n")
    );
    let result = shell.exec("pdftk /in.pdf unpack_files output /").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/af.bin", &Default::default())).unwrap(),
        b"AFONLY"
    );
    let result = shell.exec("pdfunite /in.pdf /in.pdf /merged.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("pdfdetach -list /merged.pdf").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "1 embedded files\n1: af.bin\n", "")
    );
}
