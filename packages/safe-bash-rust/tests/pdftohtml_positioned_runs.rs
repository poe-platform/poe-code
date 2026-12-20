use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

fn check_runs(input: &[u8], raised: bool) {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    for (path, bytes) in [
        ("/input.pdf", input),
        ("/keep", b"KEEP".as_slice()),
        ("/out.html", b"KEEP".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            path.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let budget = ExecutionBudget::default();
    let result = try_run_archive_command(
        "pdftohtml",
        &["-c", "-zoom", "1", "/input.pdf", "/out.html"].map(String::from),
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    let read = |path: &str| {
        run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default())).unwrap()
    };
    assert_eq!(read("/input.pdf"), input);
    assert_eq!(read("/keep"), b"KEEP");
    let html = String::from_utf8(read("/out-1.html")).unwrap();
    assert!(
        html.contains("position:relative;width:420px;height:300px;"),
        "{html}"
    );
    assert!(
        html.contains("src=\"out001.png\" width=\"420\" height=\"300\""),
        "{html}"
    );
    let background = read("/out001.png");
    assert_eq!(&background[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(
        u32::from_be_bytes(background[16..20].try_into().unwrap()),
        420
    );
    assert_eq!(
        u32::from_be_bytes(background[20..24].try_into().unwrap()),
        300
    );
    let frames = String::from_utf8(read("/out.html")).unwrap();
    assert!(frames.contains("src=\"out-1.html\""), "{frames}");
    assert!(frames.contains("src=\"out_ind.html\""), "{frames}");
    let index = String::from_utf8(read("/out_ind.html")).unwrap();
    assert!(index.contains("href=\"out-1.html\""), "{index}");

    // A marker stays between its surrounding body runs in the HTML stream too.
    for (before, left, after) in [
        ("Measured", 77, "value."),
        ("Water H", 68, "O sample."),
        ("Area m", 279, "recorded."),
    ] {
        let before = html.find(&format!(">{before}</p>")).unwrap();
        let marker = html.find(&format!("left:{left}px;")).unwrap();
        let after = html.find(&format!(">{after}</p>")).unwrap();
        assert!(
            before < marker && marker < after,
            "Marker at {left}px reordered:\n{html}"
        );
    }

    // Recorded source origins/font sizes and Poppler body/table coordinates.
    // Marker tops follow the source Ts offsets, which Poppler 24 ignores.
    for (text, left, top, size) in [
        ("Measurement notes", 24, 15, 18),
        ("Measured", 24, 53, 12),
        ("1", 77, if raised { 51 } else { 56 }, 8),
        ("value.", 85, 53, 12),
        ("Water H", 24, 77, 12),
        ("2", 68, if raised { 83 } else { 80 }, 8),
        ("O sample.", 72, 77, 12),
        ("Area m", 240, 53, 12),
        ("2", 279, if raised { 51 } else { 56 }, 8),
        ("recorded.", 286, 53, 12),
        ("Second column note.", 240, 77, 12),
        ("1 Calibrated at room temperature.", 24, 115, 10),
        ("Sample", 32, 183, 12),
        ("Value", 296, 183, 12),
        ("Alpha", 32, 207, 12),
        ("12.5", 340, 207, 12),
        ("Beta", 32, 231, 12),
        ("20.0", 340, 231, 12),
    ] {
        let paragraph = html
            .lines()
            .find(|line| {
                line.contains(&format!("top:{top}px;left:{left}px;"))
                    && line.ends_with(&format!(">{text}</p>"))
            })
            .unwrap_or_else(|| panic!("Missing {text:?} at ({left},{top}), {size}px:\n{html}"));
        let class = paragraph
            .split("class=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap();
        assert!(
            html.contains(&format!(
                ".{class}{{font-size:{size}px;font-family:\"Helvetica\";"
            )),
            "{paragraph}\n{html}"
        );
    }
}

#[test]
fn raised_and_lowered_markers_keep_their_fonts_and_columns() {
    check_runs(include_bytes!("fixtures/pdftohtml-positioned.pdf"), true);
}

#[test]
fn same_baseline_markers_keep_their_fonts_and_columns() {
    check_runs(
        include_bytes!("fixtures/pdftohtml-positioned-no-rise.pdf"),
        false,
    );
}
