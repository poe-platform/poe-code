use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const OVERLAP: &str = "q\n1 0 0 0 k 4 8 32 40 re f\n/On gs 0 1 0 0 k 16 20 24 32 re f\nQ\nq\n/Off gs 1 0 0 0 k 52 8 32 40 re f\n0 1 0 0 k 64 20 24 32 re f\nQ\n";

fn pdf(on: &str, off: &str, content: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 96 64] /Resources << /ExtGState << /On << {on} >> /Off << {off} >> >> >> /Contents 4 0 R >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}endstream",
            content.len()
        ),
    ];
    let mut data = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(data.len());
        data.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = data.len();
    data.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        data.push_str(&format!("{offset:010} 00000 n \n"));
    }
    data.push_str(&format!(
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    data.into_bytes()
}

fn render(input: &[u8], overprint: bool, limits: ShellLimits) -> (i32, Vec<u8>) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), input),
        (b"/page.ppm", b"OLD"),
        (b"/keep", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut args = vec!["-r", "72", "-singlefile"];
    if overprint {
        args.push("-overprint");
    }
    args.extend(["/input.pdf", "/page"]);
    let budget = ExecutionBudget::new(limits, None);
    let result = try_run_archive_command(
        "pdftoppm",
        &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.stdout, "");
    if result.exit_code == 0 {
        assert_eq!(result.stderr, "");
    } else {
        assert!(result.stderr.contains("limit"), "{}", result.stderr);
    }
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, expected) in [(b"/input.pdf".as_slice(), input), (b"/keep", b"KEEP")] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            expected
        );
    }
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.ppm",
        &Default::default(),
    ))
    .unwrap();
    if result.exit_code != 0 {
        assert_eq!(output, b"OLD");
    }
    (result.exit_code, output)
}

fn pixels(output: &[u8]) -> &[u8] {
    let header = b"P6\n96 64\n255\n";
    assert!(output.starts_with(header));
    assert_eq!(output.len(), header.len() + 96 * 64 * 3);
    &output[header.len()..]
}

#[test]
fn overprint_preserves_zero_process_components_only_for_enabled_nonstroking_paint() {
    // Recorded Poppler 24.02.0: left overlap [236,0,140] -> [46,49,145];
    // right control [236,0,140] -> [236,0,139]. Our existing SWOP conversion
    // uses the values below; the large scoped ink change is the contract.
    let input = pdf(
        "/op true /OP false /OPM 1",
        "/op false /OP false /OPM 1",
        OVERLAP,
    );
    let (code, plain) = render(&input, false, ShellLimits::default());
    assert_eq!(code, 0);
    let (code, simulated) = render(&input, true, ShellLimits::default());
    assert_eq!(code, 0);
    let (plain, simulated) = (pixels(&plain), pixels(&simulated));
    let pixel = |bytes: &[u8], x: usize, y: usize| -> [u8; 3] {
        bytes[(y * 96 + x) * 3..][..3].try_into().unwrap()
    };
    assert_eq!(pixel(plain, 24, 32), [251, 49, 153]);
    assert_eq!(pixel(simulated, 24, 32), [16, 38, 148]);
    assert_eq!(pixel(simulated, 72, 32), pixel(plain, 72, 32));
    assert_eq!(pixel(simulated, 8, 32), [0, 185, 242]);
    assert_eq!(pixel(simulated, 38, 32), [251, 49, 153]);
    assert_eq!(
        plain
            .as_chunks::<3>()
            .0
            .iter()
            .zip(simulated.as_chunks::<3>().0.iter())
            .filter(|(a, b)| a != b)
            .count(),
        560
    );
}

#[test]
fn overprint_mode_and_saved_graphics_state_control_ink_preservation() {
    for (on, expected) in [
        ("/op true /OP false /OPM 1", [16, 38, 148]),
        ("/OP true /OPM 1", [16, 38, 148]),
        ("/op false /OP true /OPM 1", [251, 49, 153]),
        ("/op true /OPM 0", [251, 49, 153]),
        ("/op true", [251, 49, 153]),
    ] {
        // Empty Off inherits the state restored by Q, including op and OPM.
        let (code, output) = render(&pdf(on, "", OVERLAP), true, ShellLimits::default());
        assert_eq!(code, 0);
        let pixels = pixels(&output);
        assert_eq!(&pixels[(32 * 96 + 24) * 3..][..3], expected, "{on}");
        assert_eq!(&pixels[(32 * 96 + 72) * 3..][..3], [251, 49, 153], "{on}");
    }
}

#[test]
fn overprint_respects_output_and_working_memory_limits() {
    let input = pdf("/op true /OPM 1", "", OVERLAP);
    let bounded = ShellLimits {
        max_input_bytes: 96 * 64 * 4,
        ..Default::default()
    };
    assert_eq!(render(&input, false, bounded.clone()).0, 0);
    assert_ne!(render(&input, true, bounded).0, 0);
    for limits in [
        ShellLimits {
            max_output_bytes: 100,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
    ] {
        assert_ne!(render(&input, true, limits).0, 0);
    }
}

#[test]
fn overprint_tracks_color_restoration_rgb_knockout_and_separate_stroke_state() {
    for (state, content, expected) in [
        (
            "/op true /OP false /OPM 1",
            "1 0 0 0 k 4 8 32 40 re f /On gs 0 1 0 0 k q 0 0 1 rg Q 16 20 24 32 re f",
            [16, 38, 148],
        ),
        (
            "/op true /OPM 1",
            "/DeviceCMYK cs 1 0 0 0 sc 4 8 32 40 re f /On gs 0 1 0 0 scn 16 20 24 32 re f",
            [16, 38, 148],
        ),
        (
            "/op true /OPM 1",
            "1 0 0 0 k 4 8 32 40 re f q 1 1 1 rg 16 20 24 32 re f Q /On gs 0 1 0 0 k 16 20 24 32 re f",
            [251, 49, 153],
        ),
        (
            "/op true /OP false /OPM 1",
            "1 0 0 0 k 4 8 32 40 re f /On gs 0 1 0 0 K 12 w 16 32 m 40 32 l S",
            [251, 49, 153],
        ),
        (
            "/op false /OP true /OPM 1",
            "1 0 0 0 k 4 8 32 40 re f /On gs 0 1 0 0 K 12 w 16 32 m 40 32 l S",
            [16, 38, 148],
        ),
    ] {
        let (code, output) = render(&pdf(state, "", content), true, ShellLimits::default());
        assert_eq!(code, 0);
        assert_eq!(
            &pixels(&output)[(32 * 96 + 24) * 3..][..3],
            expected,
            "{content}"
        );
    }
}

#[test]
fn simulation_preserves_rgb_groups_and_soft_masks() {
    for input in [
        include_bytes!("fixtures/group-nested-true.pdf").as_slice(),
        include_bytes!("fixtures/group-backdrop-false.pdf").as_slice(),
        include_bytes!("fixtures/mask-nested.pdf").as_slice(),
        include_bytes!("fixtures/mask-image.pdf").as_slice(),
    ] {
        let (code, plain) = render(input, false, ShellLimits::default());
        assert_eq!(code, 0);
        let (code, simulated) = render(input, true, ShellLimits::default());
        assert_eq!(code, 0);
        assert_eq!(simulated, plain);
    }
}
