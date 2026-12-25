use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs};

const TINT: &str = "<< /FunctionType 2 /Domain [0 1] /C0 [1 1 1] /C1 [1 0 0] /N 1 >>";
const SPACE: &str = "[/Separation /SpotRed /DeviceRGB 6 0 R]";

fn pdf(content: &str, space: &str, function: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /ColorSpace << /Spot 5 0 R >> /XObject << /Fm 7 0 R >> >> /Contents 4 0 R >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        space.to_owned(),
        function.to_owned(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Length 8 >>\nstream\n0 1 0 rg\nendstream".to_owned(),
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str("xref\n0 8\n0000000000 65535 f \n");
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    out.into_bytes()
}

fn render(command: &str, input: &[u8], budget: ExecutionBudget, success: bool) -> Vec<u8> {
    let fs = MemoryVfs::new();
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.png", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let args = ["-r", "72", "-png", "-singlefile", "/in.pdf", "/out"].map(str::to_owned);
    let result = try_run_archive_command(
        command,
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.exit_code == 0, success, "{command}: {result:?}");
    assert!(result.stdout.is_empty());
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    if !success {
        assert_eq!(output, b"KEEP");
    }
    output
}

#[test]
fn separation_and_rgb_control_match_recorded_reference_colors() {
    // Recorded upstream results for a 100x100 white-to-red tint at 0.5:
    // Poppler 26.12.0 and TypeScript [255,128,128], MuPDF 1.28.6 [255,127,127].
    // The equivalent DeviceRGB control has the same interior color. No reference
    // executable or external resource is needed by this test.
    for command in ["pdftoppm", "pdftocairo"] {
        for content in [
            "1 0.5 0.5 rg 10 10 80 80 re f",
            "/Spot cs 0.5 scn 10 10 80 80 re f",
        ] {
            let png = render(
                command,
                &pdf(content, SPACE, TINT),
                ExecutionBudget::default(),
                true,
            );
            let image = terminal_png_rust::png::decode(&png, 1 << 20).unwrap();
            assert_eq!((image.width, image.height), (100, 100));
            let pixel = image.pixels[50 * 100 + 50];
            assert_eq!(pixel[0], 255);
            assert!(
                (127..=128).contains(&pixel[1]) && (127..=128).contains(&pixel[2]),
                "{command}: {pixel:?}"
            );
            assert_eq!(image.pixels[0], [255; 4]);
        }
    }
}

#[test]
fn tint_state_fill_stroke_and_device_color_resets() {
    for (content, expected) in [
        ("/Spot cs 10 10 80 80 re f", [255, 0, 0]),
        (
            "/Spot cs 0.25 sc q 0 1 0 rg Q 0.5 scn 10 10 80 80 re f",
            [255, 128, 128],
        ),
        (
            "/Spot cs 0.25 scn /Fm Do 0.5 sc 10 10 80 80 re f",
            [255, 128, 128],
        ),
        ("/Spot CS 0.5 SCN 20 w 10 50 m 90 50 l S", [255, 128, 128]),
        ("/Spot cs 0.5 scn 0 1 0 rg 10 10 80 80 re f", [0, 255, 0]),
        (
            "/Spot cs 0.5 scn /DeviceRGB cs 0 0 1 scn 10 10 80 80 re f",
            [0, 0, 255],
        ),
        ("/Spot cs -1 scn 10 10 80 80 re f", [255, 255, 255]),
        ("/Spot cs 2 scn 10 10 80 80 re f", [255, 0, 0]),
    ] {
        let png = render(
            "pdftoppm",
            &pdf(content, SPACE, TINT),
            ExecutionBudget::default(),
            true,
        );
        let image = terminal_png_rust::png::decode(&png, 1 << 20).unwrap();
        assert_eq!(&image.pixels[50 * 100 + 50][..3], &expected, "{content}");
    }
}

#[test]
fn tint_functions_keep_exponents_ranges_and_stitching() {
    for (space, function, expected) in [
        (SPACE, TINT.replace("/N 1", "/N 2"), [255, 191, 191]),
        (
            SPACE,
            TINT.replace("/N 1", "/N 1 /Range [0 1 0 0.25 0 0.25]"),
            [255, 64, 64],
        ),
        (
            "[/Separation /Gray /DeviceGray 6 0 R]",
            "<< /FunctionType 2 /Domain [0 1] /N 1 >>".to_owned(),
            [128, 128, 128],
        ),
        (
            SPACE,
            format!(
                "<< /FunctionType 3 /Domain [0 1] /Functions [{TINT}] /Bounds [] /Encode [1 0] >>"
            ),
            [255, 128, 128],
        ),
    ] {
        let png = render(
            "pdftoppm",
            &pdf("/Spot cs 0.5 scn 10 10 80 80 re f", space, &function),
            ExecutionBudget::default(),
            true,
        );
        let image = terminal_png_rust::png::decode(&png, 1 << 20).unwrap();
        assert_eq!(
            &image.pixels[50 * 100 + 50][..3],
            &expected,
            "{space}: {function}"
        );
    }
}

#[test]
fn cmyk_alternate_uses_the_existing_device_conversion() {
    let spot = pdf(
        "/Spot cs 0.5 scn 10 10 80 80 re f",
        "[/Separation /Cyan /DeviceCMYK 6 0 R]",
        "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [1 0 0 0] /N 1 >>",
    );
    let control = pdf("0.5 0 0 0 k 10 10 80 80 re f", SPACE, TINT);
    for command in ["pdftoppm", "pdftocairo"] {
        assert_eq!(
            render(command, &spot, ExecutionBudget::default(), true),
            render(command, &control, ExecutionBudget::default(), true)
        );
    }
}

#[test]
fn unsupported_or_invalid_tints_preserve_output() {
    for (space, function, color) in [
        (
            SPACE.replace("/SpotRed", "/N#6fne"),
            TINT.to_owned(),
            "0.5 scn",
        ),
        (SPACE.to_owned(), TINT.to_owned(), "inf scn"),
        (
            "[/Separation /SpotRed /DeviceRGB]".to_owned(),
            TINT.to_owned(),
            "0.5 scn",
        ),
        (SPACE.replace("/SpotRed", "42"), TINT.to_owned(), "0.5 scn"),
        (
            SPACE.replace("/DeviceRGB", "/Missing"),
            TINT.to_owned(),
            "0.5 scn",
        ),
        (
            SPACE.replace("/SpotRed", "/None"),
            TINT.to_owned(),
            "0.5 scn",
        ),
        (
            SPACE.to_owned(),
            TINT.replace("/FunctionType 2", "/FunctionType 4"),
            "0.5 scn",
        ),
        (
            SPACE.to_owned(),
            TINT.replace("/C1 [1 0 0]", "/C1 [1]"),
            "0.5 scn",
        ),
        (
            SPACE.to_owned(),
            TINT.replace("/Domain [0 1]", "/Domain [1 0]"),
            "0.5 scn",
        ),
        (
            SPACE.to_owned(),
            "<< /FunctionType 3 /Domain [0 1] /Functions [6 0 R] /Bounds [] /Encode [0 1] >>"
                .to_owned(),
            "0.5 scn",
        ),
        (SPACE.to_owned(), TINT.to_owned(), "0.5 0.5 scn"),
    ] {
        render(
            "pdftoppm",
            &pdf(
                &format!("/Spot cs {color} 10 10 80 80 re f"),
                &space,
                &function,
            ),
            ExecutionBudget::default(),
            false,
        );
    }
}

#[test]
fn separation_keeps_admission_and_cancellation() {
    let input = pdf("/Spot cs 0.5 scn 10 10 80 80 re f", SPACE, TINT);
    for command in ["pdftoppm", "pdftocairo"] {
        for failure in ["memory", "input", "output", "work", "cancel"] {
            let mut limits = safe_bash_rust::ShellLimits::default();
            match failure {
                "memory" => limits.max_memory_bytes = 1024,
                "input" => limits.max_input_bytes = input.len() - 1,
                "output" => limits.max_output_bytes = 32,
                "work" => limits.max_input_bytes = 10_000,
                _ => (),
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            render(command, &input, budget, false);
        }
    }
}
