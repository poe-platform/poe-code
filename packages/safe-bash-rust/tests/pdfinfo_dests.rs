use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::{fmt::Write, sync::Arc};

fn inspect(bytes: &[u8], flags: &str) -> (i32, String, String) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        bytes,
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
    let result = shell.exec(&format!("pdfinfo {flags} /in.pdf")).unwrap();
    assert!(!result.used_typescript_bridge);
    (result.exit_code, result.stdout, result.stderr)
}

#[test]
fn recorded_poppler_and_typescript_destinations() {
    let Value::Array(cases) = json::parse(
        include_bytes!("fixtures/pdfinfo-dests-parity.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for case in cases {
        let text = |key| {
            let Value::String(value) = case.get(key).unwrap() else {
                panic!()
            };
            String::from_utf16(value).unwrap()
        };
        assert_eq!(
            inspect(&base64_decode(&text("pdf")).unwrap(), &text("args")),
            (0, text("stdout"), String::new()),
            "{}",
            text("name")
        );
    }
}

fn pdf(catalog: &str) -> Vec<u8> {
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R {catalog} >>"),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>".into(),
        "500".into(),
        "<< /Names [(chapter 2) [3 0 R /XYZ null 5 0 R 1.5] (chapter 1) << /D [3 0 R /XYZ 72 700 null] >>] >>".into(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn destination_types_indirection_sorting_and_page_filters() {
    let bytes = pdf(
        "/Dests << /aaa [4 0 R /Fit] /zero [3 0 R /XYZ -1.5 2.5 0] /named1 [3 0 R /FitH 5 0 R] /named2 << /D [3 0 R /FitR 1 2 3 4] >> /fit [3 0 R /Fit] /fitv [3 0 R /FitV 33] /bound [3 0 R /FitB] /boundh [3 0 R /FitBH null] /boundv [3 0 R /FitBV 22] >> /Names << /Dests << /Kids [6 0 R] >> >>",
    );
    let header = "Page  Destination                 Name\n";
    let page1 = concat!(
        "   1 [ FitB                    ] \"bound\"\n",
        "   1 [ FitBH null              ] \"boundh\"\n",
        "   1 [ FitBV   22              ] \"boundv\"\n",
        "   1 [ XYZ   72  700 null      ] \"chapter 1\"\n",
        "   1 [ XYZ null  500 1.50      ] \"chapter 2\"\n",
        "   1 [ Fit                     ] \"fit\"\n",
        "   1 [ FitV   33               ] \"fitv\"\n",
        "   1 [ FitH  500               ] \"named1\"\n",
        "   1 [ FitR    1    2    3    4] \"named2\"\n",
        "   1 [ XYZ   -2    3 null      ] \"zero\"\n",
    );
    let page2 = "   2 [ Fit                     ] \"aaa\"\n";
    for (flags, expected) in [
        ("-dests", format!("{header}{page1}{page2}")),
        ("-dests -l 1", format!("{header}{page1}")),
        ("-dests -f 2", format!("{header}{page2}")),
        ("-dests -f 2 -l 2", format!("{header}{page2}")),
        ("-dests -f 2 -l 0", format!("{header}{page2}")),
    ] {
        assert_eq!(
            inspect(&bytes, flags),
            (0, expected, String::new()),
            "{flags}"
        );
    }
    assert_eq!(
        inspect(&pdf("/Names << /Dests << /Names [] >> >>"), "-dests"),
        (0, header.into(), String::new())
    );
    assert_eq!(
        inspect(&pdf("/Dests << /only [3 0 R /Fit] >>"), "-dests -f 2"),
        (0, header.into(), String::new())
    );
}

#[test]
fn malformed_destinations_never_emit_a_partial_report() {
    for bytes in [
        b"%PDF-1.7\ninvalid".to_vec(),
        pdf("/Dests << /aaa [3 0 R /Fit] /bad << /D [4 0 R /XYZ 1 (bad) 1] >> >>"),
        pdf("/Dests << /aaa [3 0 R /Fit] /bad [99 0 R /Fit] >>"),
        pdf("/Dests << /bad [3 0 R /FitR 1 2] >>"),
    ] {
        let (code, stdout, stderr) = inspect(&bytes, "-dests");
        assert_ne!(code, 0);
        assert!(stdout.is_empty(), "{stdout}");
        assert!(!stderr.is_empty());
    }
}

#[test]
fn destination_report_respects_output_limit_without_partial_stdout() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &pdf("/Dests << /target [3 0 R /Fit] >>"),
        &Default::default(),
    ))
    .unwrap();
    for limit in [0, 38, 39, 70] {
        let budget = safe_bash_rust::ExecutionBudget::new(
            safe_bash_rust::ShellLimits {
                max_output_bytes: limit,
                ..Default::default()
            },
            None,
        );
        let result = safe_bash_rust::commands::archive::try_run_archive_command(
            "pdfinfo",
            &["-dests".into(), "/in.pdf".into()],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "limit {limit}");
        assert!(result.stdout.is_empty(), "limit {limit}: {}", result.stdout);
    }
}
