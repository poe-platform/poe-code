use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn render(input: &[u8], command: &str) -> Vec<u8> {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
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
    let result = shell
        .exec(&format!(
            "{command} -png -r 72 -singlefile /input.pdf /out && convert /out.png /out.ppm"
        ))
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &Default::default()
        ))
        .unwrap(),
        input
    );
    let ppm =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap();
    ppm[ppm.len() - 100 * 60 * 3..].to_vec()
}

#[test]
fn supplied_default_off_and_on_layers_keep_the_visible_neighbor() {
    for (input, visible) in [
        (
            include_bytes!("fixtures/optional-content/plain17-off.pdf").as_slice(),
            false,
        ),
        (
            include_bytes!("fixtures/optional-content/plain17-on.pdf").as_slice(),
            true,
        ),
    ] {
        let pixels = render(input, "pdftoppm");
        // Complete RGB geometry agrees with the recorded Poppler and PDFium images.
        for (i, pixel) in pixels.as_chunks::<3>().0.iter().enumerate() {
            let (x, y) = (i % 100, i / 100);
            let expected = if (30..50).contains(&y) && (10..30).contains(&x) {
                [0, 0, 255]
            } else if visible && (30..50).contains(&y) && (50..70).contains(&x) {
                [255, 0, 0]
            } else {
                [255, 255, 255]
            };
            assert_eq!(*pixel, expected, "visible={visible}, ({x}, {y})");
        }
        // Both aliases share layer evaluation, with independent raster backends.
        assert_eq!(render(input, "pdftocairo"), pixels);
    }
}

fn fixture(config: &str, content: &str, form: &str) -> Vec<u8> {
    let stream = |dict: &str, body: &str| {
        format!(
            "<< {dict} /Length {} >>\nstream\n{body}\nendstream",
            body.len()
        )
    };
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [5 0 R 6 0 R] /D << {config} >> >> >>"),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Contents 4 0 R /Resources << /Properties << /Layer 5 0 R /Other 6 0 R >> /Font << /F1 7 0 R >> /XObject << /Fm 8 0 R >> >> >>".into(),
        stream("", content),
        "<< /Type /OCG /Name (Same name) >>".into(),
        "<< /Type /OCG /Name (Same name) >>".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        stream("/Type /XObject /Subtype /Form /BBox [0 0 100 60] /Resources << /Properties << /Layer 6 0 R >> >>", form),
    ];
    let mut out = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

#[test]
fn default_base_state_overrides_and_group_identity() {
    let content = "0 0 1 rg 5 5 20 20 re f /OC /Layer BDC 1 0 0 rg 35 5 20 20 re f EMC /OC /Other BDC 0 1 0 rg 65 5 20 20 re f EMC";
    for (config, red, green) in [
        ("", 400, 400),
        ("/BaseState /ON", 400, 400),
        ("/BaseState /OFF", 0, 0),
        ("/BaseState /OFF /ON [5 0 R]", 400, 0),
        ("/BaseState /ON /OFF [5 0 R]", 0, 400),
        ("/OFF [5 0 R]", 0, 400),
    ] {
        let pixels = render(&fixture(config, content, ""), "pdftoppm");
        for (color, count) in [([255, 0, 0], red), ([0, 255, 0], green), ([0, 0, 255], 400)] {
            assert_eq!(
                pixels
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .filter(|p| **p == color)
                    .count(),
                count,
                "{config}"
            );
        }
    }
}

#[test]
fn nested_spans_do_not_reenable_a_hidden_parent_or_save_graphics_state() {
    let hidden = fixture(
        "/OFF [5 0 R]",
        "/OC /Layer BDC /Span BMC /OC /Other BDC 1 0 0 rg 5 5 20 20 re f EMC EMC 1 0 0 1 30 0 cm EMC /Span << /ActualText (shape) >> BDC 0 0 1 rg 5 5 20 20 re f EMC",
        "",
    );
    let expected = fixture("", "0 0 1 rg 35 5 20 20 re f", "");
    assert_eq!(render(&hidden, "pdftoppm"), render(&expected, "pdftoppm"));
}

#[test]
fn hidden_paints_still_end_paths_apply_clips_and_advance_text() {
    for (hidden, expected) in [
        (
            "/OC /Layer BDC 0 0 20 20 re f EMC 0 0 1 rg 40 0 20 20 re f",
            "0 0 1 rg 40 0 20 20 re f",
        ),
        (
            "/OC /Layer BDC 0 0 20 20 re W f EMC 0 0 1 rg 0 0 100 60 re f",
            "0 0 1 rg 0 0 20 20 re f",
        ),
        (
            "BT /F1 12 Tf 5 5 Td /OC /Layer BDC (A) Tj EMC (B) Tj ET",
            "BT /F1 12 Tf 5 5 Td 3 Tr (A) Tj 0 Tr (B) Tj ET",
        ),
        (
            "/OC /Layer BDC q 20 0 0 20 5 5 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID ff0000> EI Q EMC 0 0 1 rg 40 0 20 20 re f",
            "0 0 1 rg 40 0 20 20 re f",
        ),
    ] {
        assert_eq!(
            render(&fixture("/OFF [5 0 R]", hidden, ""), "pdftoppm"),
            render(&fixture("", expected, ""), "pdftoppm"),
            "{hidden}"
        );
    }
}

#[test]
fn forms_inherit_visibility_and_keep_their_own_marked_content_scope() {
    let input = fixture(
        "/OFF [5 0 R]",
        "/OC /Layer BDC /Fm Do 1 0 0 rg 35 5 20 20 re f EMC /Fm Do 0 0 1 rg 65 5 20 20 re f",
        "EMC /OC /Layer BDC 0 1 0 rg 5 5 20 20 re f",
    );
    let expected = fixture("", "0 1 0 rg 5 5 20 20 re f 0 0 1 rg 65 5 20 20 re f", "");
    assert_eq!(render(&input, "pdftoppm"), render(&expected, "pdftoppm"));
}

#[test]
fn resource_failures_preserve_destination_and_release_admission() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    let input = fixture(
        "/OFF [5 0 R]",
        "/OC /Layer BDC 1 0 0 rg 5 5 20 20 re f EMC 0 0 1 rg 35 5 20 20 re f",
        "",
    );
    for failure in ["memory", "output", "cancel", "none"] {
        let fs = MemoryVfs::new();
        for (path, bytes) in [
            (b"/input.pdf".as_slice(), input.as_slice()),
            (b"/out.png", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut limits = ShellLimits::default();
        match failure {
            "memory" => limits.max_memory_bytes = 32,
            "output" => limits.max_output_bytes = 32,
            _ => (),
        }
        let budget = ExecutionBudget::new(limits, None);
        if failure == "cancel" {
            budget.cancel_token.cancel();
        }
        let args = ["-png", "-r", "72", "-singlefile", "/input.pdf", "/out"].map(str::to_owned);
        let result = try_run_archive_command(
            "pdftoppm",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            failure == "none",
            "{failure}: {result:?}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap()
                == b"KEEP",
            failure != "none"
        );
    }
}
