use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(mark_info: &str, structure: bool) -> Vec<u8> {
    let tree = if structure {
        "/StructTreeRoot 5 0 R"
    } else {
        ""
    };
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R {mark_info} {tree} >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>".into(),
        "<< /Marked true >>".into(),
        "<< /Type /StructTreeRoot /K [] >>".into(),
        "true".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 7\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn tagged_reports_mark_info_boolean_independently_of_structure_tree() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (mark_info, expected) in [
        ("/MarkInfo << /Marked true >>", "yes"),
        ("/MarkInfo 4 0 R", "yes"),
        ("/MarkInfo << /Marked 6 0 R >>", "yes"),
        ("/MarkInfo << /Marked false >>", "no"),
        ("/MarkInfo << >>", "no"),
        ("", "no"),
        ("/MarkInfo << /Marked /true >>", "no"),
    ] {
        for structure in [false, true] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &pdf(mark_info, structure),
                &Default::default(),
            ))
            .unwrap();
            for flags in ["", "-box", "-isodates", "-rawdates"] {
                let result = shell.exec(&format!("pdfinfo {flags} /in.pdf")).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(result.stderr.is_empty(), "{}", result.stderr);
                assert!(!result.used_typescript_bridge);
                assert!(
                    result
                        .stdout
                        .contains(&format!("Tagged:          {expected}\n")),
                    "{mark_info}, structure={structure}, {flags}: {}",
                    result.stdout
                );
                assert!(result.stdout.contains("Pages:           1\n"));
            }
        }
    }
}
