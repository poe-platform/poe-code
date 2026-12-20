use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] = include_bytes!("fixtures/pdftocairo-vectors.pdf");

fn render_input(input: &[u8], flags: &[&str], limit: usize, memory: usize) -> (i32, String) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [("/in.pdf", input), ("/out", b"KEEP"), ("/out.ps", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: limit,
            max_memory_bytes: memory,
            ..Default::default()
        },
        None,
    );
    let result = try_run_archive_command(
        "pdftocairo",
        &[&["-ps"][..], flags, &["/in.pdf", "/out"]]
            .concat()
            .into_iter()
            .map(str::to_owned)
            .collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, bytes) in [("/in.pdf", input), ("/out.ps", b"KEEP")] {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            bytes
        );
    }
    let output = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
    (result.exit_code, String::from_utf8(output).unwrap())
}

fn render(dpi: &str, limit: usize) -> (i32, String) {
    render_input(INPUT, &["-r", dpi, "-f", "1", "-l", "1"], limit, 64 << 20)
}

#[test]
fn opaque_paths_and_standard_text_are_scalable_at_both_resolutions() {
    // Recorded Poppler 24.02.0: one 240x180 pt page, red rectangle and PAGE 1,
    // no executed image, identical PostScript at 72 and 144 DPI.
    let mut outputs = Vec::new();
    for dpi in ["72", "144"] {
        let (code, output) = render(dpi, 4 << 20);
        assert_eq!(code, 0);
        assert!(
            !output.contains("colorimage"),
            "ordinary artwork must stay vector"
        );
        assert!(output.contains("/PageSize [240 180]"));
        assert!(output.contains("%%Pages: 1\n"));
        assert_eq!(output.matches("showpage\n").count(), 1);
        assert!(output.contains("1 0 0 setrgbcolor"));
        assert!(
            output.matches("fill\n").count() >= 6,
            "rectangle and glyph outlines"
        );
        outputs.push(output);
    }
    assert_eq!(outputs[0], outputs[1]);
    let (code, exact) = render("72", outputs[0].len());
    assert_eq!(code, 0);
    assert_eq!(exact, outputs[0]);
    assert_eq!(render("72", outputs[0].len() - 1), (1, "KEEP".into()));
}

#[test]
fn rejected_working_memory_preserves_destination() {
    assert_eq!(
        render_input(INPUT, &["-r", "72"], 4 << 20, 128),
        (1, "KEEP".into())
    );
}

fn pdf(content: &str, graphics: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 30] /Resources << /ExtGState << /G << {graphics} >> >> >> /Contents 4 0 R >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
    ];
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", i + 1).as_bytes());
    }
    let xref = bytes.len();
    bytes.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        bytes.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    bytes.extend_from_slice(
        format!("trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    bytes
}

#[test]
fn transparent_paint_restarts_the_entire_page_as_a_bounded_raster() {
    let input = pdf(
        "1 0 0 rg 0 0 40 30 re f /G gs 0 0 1 rg 0 0 20 30 re f",
        "/ca 0.5",
    );
    let (code, output) = render_input(&input, &["-r", "72"], 4 << 20, 64 << 20);
    assert_eq!(code, 0);
    assert!(output.contains("40 30 8 [40 0 0 -30 0 30]"));
    let pixels = output
        .split("colorimage\n")
        .nth(1)
        .unwrap()
        .split("\ngrestore")
        .next()
        .unwrap();
    // Existing native compositing: opaque red background, half-blue left foreground.
    assert!(pixels.starts_with(&"800080".repeat(20)));
    assert!(pixels.ends_with(&"ff0000".repeat(20)));
    assert_eq!(output.matches("colorimage").count(), 1);
    assert!(
        !output.contains("setrgbcolor"),
        "no partial vector page may leak"
    );
    assert_eq!(
        render_input(&input, &["-r", "72"], output.len(), 64 << 20),
        (0, output.clone())
    );
    assert_eq!(
        render_input(&input, &["-r", "72"], output.len() - 1, 64 << 20),
        (1, "KEEP".into())
    );
}

#[test]
fn paths_keep_curves_clipping_saved_colors_and_transformed_pens() {
    let input = pdf(
        "1 0 0 rg q 0 1 0 rg 0 0 40 30 re W n 2 0 0 3 0 0 cm 2 w [2 1] 0 d 1 1 m 4 8 8 8 10 1 c B Q 2 2 4 4 re f",
        "",
    );
    let (code, output) = render_input(&input, &["-r", "72"], 1 << 20, 64 << 20);
    assert_eq!(code, 0);
    assert!(!output.contains("colorimage"));
    assert!(output.contains("clip\nnewpath\n"));
    assert!(output.contains("8 24 16 24 20 3 curveto"));
    assert!(output.contains("[2 0 0 3 0 0] concat\nstroke"));
    assert!(output.contains("0 1 0 setrgbcolor"));
    assert!(output.contains("1 0 0 setrgbcolor"));
}

#[test]
fn vector_pages_do_not_allocate_the_requested_dpi_bitmap() {
    let (code, output) = render("7200", 64 << 10);
    assert_eq!(code, 0);
    assert_eq!(output, render("72", 64 << 10).1);
}

#[test]
fn selected_vector_pages_keep_order_and_publish_atomically() {
    let flags = ["-r", "144", "-f", "2", "-l", "3"];
    let (code, output) = render_input(INPUT, &flags, 4 << 20, 64 << 20);
    assert_eq!(code, 0);
    assert!(output.contains("%%Pages: 2\n"));
    assert_eq!(output.matches("showpage\n").count(), 2);
    assert!(!output.contains("1 0 0 setrgbcolor"));
    assert!(output.find("0 1 0 setrgbcolor").unwrap() < output.find("0 0 1 setrgbcolor").unwrap());
    assert_eq!(
        render_input(INPUT, &flags, output.len(), 64 << 20),
        (0, output.clone())
    );
    assert_eq!(
        render_input(INPUT, &flags, output.len() - 1, 64 << 20),
        (1, "KEEP".into())
    );
}
