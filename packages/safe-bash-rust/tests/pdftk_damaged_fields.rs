use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn input(damage: &str) -> Vec<u8> {
    let fields = match damage {
        "root" => "[999 0 R]",
        "fields-array" => "999 0 R",
        "linked" => "[4 0 R]",
        _ => "[5 0 R]",
    };
    let parent = match damage {
        "kids-array" => "<< /Kids 999 0 R >>",
        "widgets" => "<< /T (answer) /FT /Tx /Kids [999 0 R] >>",
        _ => "<< /Kids [999 0 R] >>",
    };
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields {fields} >> >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << >> /Annots [4 0 R] >>".into(),
        "<< /FT /Tx /T (answer) /V (OLD) /Type /Annot /Subtype /Widget /P 3 0 R /Rect [10 10 190 40] >>".into(),
        parent.into(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn damaged_field_trees_preserve_destination_and_inputs() {
    for damage in [
        "root",
        "child",
        "widgets",
        "fields-array",
        "kids-array",
        "linked",
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_memory_bytes: 64 * 1024 * 1024,
            max_output_bytes: 8 * 1024 * 1024,
            ..Default::default()
        });
        let input = input(damage);
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", b"answer=NEW"),
            (b"/out", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell.exec("pdftk /in fill_form /data output /out").unwrap();
        if damage == "linked" {
            assert_eq!(result.exit_code, 0, "{result:?}");
            let widget = shell.exec("qpdf /out --show-object=4").unwrap();
            assert_eq!(widget.exit_code, 0, "{widget:?}");
            assert!(widget.stdout.contains("/V (NEW)"), "{widget:?}");
            let page = shell.exec("qpdf /out --show-object=3").unwrap();
            assert!(page.stdout.contains("/Annots [ 4 0 R ]"), "{page:?}");
            let catalog = shell.exec("qpdf /out --show-object=1").unwrap();
            assert!(catalog.stdout.contains("/Fields [ 4 0 R ]"), "{catalog:?}");
        } else {
            assert_ne!(result.exit_code, 0, "{damage}: {result:?}");
            assert!(result.stderr.contains("invalid PDF form"), "{result:?}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"KEEP"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
            b"answer=NEW"
        );
    }
}
