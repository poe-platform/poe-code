use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecutionBudget, Shell, ShellLimits};

// Inputs and expected reports recorded with PDFtk 3.3.3; no native oracle is run.
const NORMAL: &[u8] = include_bytes!("fixtures/pdftk-annotation-names/uri-normal.pdf");
const ESCAPED: &[u8] = include_bytes!("fixtures/pdftk-annotation-names/uri-escaped.pdf");
const REPORT: &str = include_str!("fixtures/pdftk-annotation-names/uri-normal.txt");

fn report(input: &[u8], operation: &str, limit: usize) -> String {
    let (mut shell, fs) = Shell::with_memory_fs();
    let fuse = fs.fuse();
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.txt", b"KEEP")] {
        run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
    }
    assert_eq!(shell.exec("mkdir /scratch").unwrap().exit_code, 0);
    let before = shell.exec("find / -type f").unwrap().stdout;
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        },
        None,
    );
    let result = try_run_archive_command(
        "pdftk",
        &["/in.pdf", operation, "output", "/out.txt"].map(str::to_owned),
        "",
        "/",
        &[("TMPDIR".into(), "/scratch".into())].into(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert!(result.stdout.is_empty());
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    let output = run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap();
    if limit == 32 {
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("PDF output byte limit exceeded"),
            "{result:?}"
        );
        assert_eq!(output, b"KEEP");
    } else {
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
    }
    String::from_utf8(output).unwrap()
}

#[test]
fn escaped_uri_action_matches_normal_name_and_original_pdftk() {
    for operation in ["dump_data_annots", "dump_data_annots_utf8"] {
        for input in [NORMAL, ESCAPED] {
            assert_eq!(report(input, operation, 4096), REPORT);
            report(input, operation, 32);
        }
    }
}

#[test]
fn uri_encodings_escaped_subtypes_and_named_destinations_match_original_pdftk() {
    let expected = include_str!("fixtures/pdftk-annotation-names/base.txt");
    for input in [
        include_bytes!("fixtures/pdftk-annotation-names/base.pdf").as_slice(),
        include_bytes!("fixtures/pdftk-annotation-names/escaped-names.pdf"),
    ] {
        assert_eq!(report(input, "dump_data_annots", 4096), expected);
        assert_eq!(
            report(input, "dump_data_annots_utf8", 4096),
            expected.replace("&amp;", "&")
        );
    }
}

#[test]
fn action_subtype_strings_are_not_names() {
    for kind in ["(URI)", "(/URI)", "(U#52I)", "<555249>", "/U#2352I"] {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 240] /Annots [4 0 R] >>".into(),
            format!(
                "<< /Subtype /Link /Rect [20 20 120 40] /A << /S {kind} /URI (https://example.test/link) >> >>"
            ),
        ];
        let mut pdf = "%PDF-1.3\n".to_owned();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
        }
        let xref = pdf.len();
        pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
        for offset in offsets {
            pdf.push_str(&format!("{offset:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
        ));
        assert_eq!(
            report(pdf.as_bytes(), "dump_data_annots", 4096),
            REPORT.split_once("AnnotActionSubtype:").unwrap().0,
            "{kind}"
        );
    }
}
