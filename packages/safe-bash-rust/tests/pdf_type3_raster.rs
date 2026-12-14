use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const INPUT: &[u8] = include_bytes!("fixtures/type3-raster/input.pdf");

fn put(fs: &MemoryVfs, path: &[u8], bytes: &[u8]) {
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        path,
        bytes,
        &Default::default(),
    ))
    .unwrap();
}
fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}
fn run(shell: &mut Shell, command: &str) {
    let result = shell.exec(command).unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{command}"
    );
}
fn setup(input: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    put(&fs, b"/input.pdf", input);
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn attached_type3_matches_both_recorded_oracles_and_preserves_controls() {
    let (mut shell, fs) = setup(INPUT);
    for (path, data) in [
        (
            b"/poppler.png".as_slice(),
            include_bytes!("fixtures/type3-raster/poppler.png").as_slice(),
        ),
        (
            b"/pdfium.png",
            include_bytes!("fixtures/type3-raster/pdfium.png").as_slice(),
        ),
    ] {
        put(&fs, path, data);
    }
    for command in ["pdftoppm", "pdftocairo"] {
        for page in [1, 2, 3] {
            put(&fs, b"/out.png", b"KEEP");
            run(
                &mut shell,
                &format!("{command} -png -r 72 -singlefile -f {page} -l {page} /input.pdf /out"),
            );
            assert_ne!(read(&fs, b"/out.png"), b"KEEP");
            assert_eq!(read(&fs, b"/input.pdf"), INPUT);
            if page != 3 {
                // Exact outputs recorded from the pre-Type3 native renderer.
                let expected = match (command, page) {
                    ("pdftoppm", 1) => {
                        "311f90aa5996415ef9b316d11c5c7174766e565b0b000f5cfed23bad5f4e5c11"
                    }
                    ("pdftoppm", 2) => {
                        "94e500ca887d774a7ed0ad2662cc078f739e99f1faa4f816459a80e35df50c65"
                    }
                    ("pdftocairo", 1) => {
                        "ecda77dba7903fb49b9fb6c01875e36b3d7bd97c98d0acf203acbfb2bc706dea"
                    }
                    ("pdftocairo", 2) => {
                        "f371894d48289596008022fff724dc22118212c5d3cbd2b13d383ecfc890b06c"
                    }
                    _ => unreachable!(),
                };
                let hash = shell.exec("sha256sum /out.png").unwrap();
                assert_eq!(hash.exit_code, 0);
                assert_eq!(hash.stdout.split_whitespace().next(), Some(expected));
                continue;
            }
            for (oracle, dpi, side) in [("pdfium", 72, 80), ("poppler", 360, 400)] {
                run(
                    &mut shell,
                    &format!(
                        "{command} -png -r {dpi} -singlefile -f 3 -l 3 /input.pdf /out && convert /out.png /out.ppm"
                    ),
                );
                let actual = read(&fs, b"/out.ppm");
                let pixels = &actual[actual.len() - side * side * 3..];
                run(&mut shell, &format!("convert /{oracle}.png /oracle.ppm"));
                let expected = read(&fs, b"/oracle.ppm");
                let expected = &expected[expected.len() - side * side * 3..];
                let mismatches = pixels
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .zip(expected.as_chunks::<3>().0)
                    .enumerate()
                    .filter(|(i, (a, b))| {
                        if a == b {
                            return false;
                        }
                        let (x, y) = (i % side, i / side);
                        // Poppler's Type3 glyph cache adds a 1/8-coverage fringe
                        // outside the rectangle. Preserve exact interior pixels
                        // and allow only that recorded, one-pixel AA boundary.
                        let fringe = oracle == "poppler"
                            && (100..=160).contains(&x)
                            && (229..=300).contains(&y)
                            && (x == 160 || y == 229 || y == 300);
                        !(fringe && a.iter().zip(b.iter()).all(|(a, b)| a.abs_diff(*b) <= 32))
                    })
                    .take(8)
                    .map(|(i, (a, b))| (i % side, i / side, a, b))
                    .collect::<Vec<_>>();
                assert!(mismatches.is_empty(), "{command} {oracle}: {mismatches:?}");
            }
        }
    }
}

fn fixture(
    matrix: &str,
    widths: &str,
    glyph: &str,
    content: &str,
    resources: &str,
    form: &str,
) -> Vec<u8> {
    let stream = |dict: &str, body: &str| {
        format!(
            "<< {dict} /Length {} >>\nstream\n{body}\nendstream",
            body.len()
        )
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 80] /Contents 4 0 R /Resources << /Font << /T 5 0 R >> >> >>".to_owned(),
        stream("", content),
        format!("<< /Type /Font /Subtype /Type3 /FontBBox [0 0 600 700] /FontMatrix [{matrix}] /Encoding << /Differences [65 /A] >> /CharProcs << /A 6 0 R >> /FirstChar 65 /LastChar 65 /Widths [{widths}] /Resources << {resources} >> >>"),
        stream("", glyph),
        stream("/Type /XObject /Subtype /Form /BBox [0 0 600 700]", form),
        stream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode", "ff0000>"),
    ];
    let mut out = "%PDF-1.4\n".to_owned();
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

fn pixel(pixels: &[u8], x: usize, y: usize) -> &[u8] {
    &pixels[(y * 80 + x) * 3..(y * 80 + x) * 3 + 3]
}

#[test]
fn font_matrix_widths_resources_and_state_are_local_to_each_glyph() {
    // Matrix scales glyphs to 12x14, translates their origins by (1, 2),
    // and Widths (rather than d0's 600) advances the next glyph by 20 points.
    let input = fixture(
        ".002 0 0 .002 .1 .2",
        "1000",
        "600 0 d0 /Fm Do 0 0 100 100 re W n 1 0 0 rg",
        "0 0 1 rg BT /T 10 Tf 10 10 Td (AA) Tj ET 60 10 5 5 re f",
        "/XObject << /Fm 7 0 R /Im 8 0 R >>",
        "q 600 0 0 700 0 0 cm /Im Do Q",
    );
    let (mut shell, fs) = setup(&input);
    for command in ["pdftoppm", "pdftocairo"] {
        run(
            &mut shell,
            &format!(
                "{command} -png -r 72 -singlefile /input.pdf /out && convert /out.png /out.ppm"
            ),
        );
        let ppm = read(&fs, b"/out.ppm");
        let pixels = &ppm[ppm.len() - 80 * 80 * 3..];
        for x in [12, 32] {
            assert_eq!(pixel(pixels, x, 60), [255, 0, 0]);
        }
        assert_eq!(pixel(pixels, 26, 60), [255, 255, 255]);
        assert_eq!(pixel(pixels, 62, 68), [0, 0, 255]);
    }
}

#[test]
fn unsupported_or_recursive_glyphs_preserve_input_and_destination() {
    for (glyph, form) in [
        ("600 0 d0 /Pattern cs /Unknown scn 0 0 600 700 re f", ""),
        ("600 0 d0 1 2 unsupported", ""),
        ("0 0 600 700 re f", ""),
        ("600 0 d0 /Missing Do", ""),
        ("600 0 d0 BT /Missing 10 Tf (A) Tj ET", ""),
        ("600 0 d0 /Fm Do", "1 2 unsupported"),
        ("600 0 d0 BT /T 10 Tf (A) Tj ET", ""),
        ("600 0 d0 /Fm Do", "BT /T 10 Tf (A) Tj ET"),
    ] {
        let input = fixture(
            ".001 0 0 .001 0 0",
            "600",
            glyph,
            "BT /T 20 Tf 20 20 Td (A) Tj ET",
            "/Font << /T 5 0 R >> /XObject << /Fm 7 0 R >>",
            form,
        );
        let (mut shell, fs) = setup(&input);
        for command in ["pdftoppm", "pdftocairo"] {
            put(&fs, b"/out.png", b"KEEP");
            let result = shell
                .exec(&format!("{command} -png -r 72 -singlefile /input.pdf /out"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{command} {glyph} {form}");
            assert_eq!(read(&fs, b"/input.pdf"), input);
            assert_eq!(read(&fs, b"/out.png"), b"KEEP");
        }
    }
}

#[test]
fn caller_limits_and_cancellation_preserve_outputs_and_release_reservations() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    for command in ["pdftoppm", "pdftocairo"] {
        for failure in ["memory", "output", "work", "cancel", "none"] {
            let (_, fs) = setup(INPUT);
            put(&fs, b"/out.png", b"KEEP");
            let before: Vec<_> = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            let mut limits = ShellLimits::default();
            match failure {
                "memory" => limits.max_memory_bytes = 32,
                "output" => limits.max_output_bytes = 32,
                "work" => limits.max_input_bytes = 10_000,
                // Caller allowances larger than 512 MiB remain valid.
                "none" => limits.max_memory_bytes = 600 * 1024 * 1024,
                _ => (),
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            let args = [
                "-png",
                "-r",
                "72",
                "-singlefile",
                "-f",
                "3",
                "-l",
                "3",
                "/input.pdf",
                "/out",
            ]
            .map(str::to_owned);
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
            assert_eq!(
                result.exit_code == 0,
                failure == "none",
                "{command} {failure}: {result:?}"
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0, "{command} {failure}");
            assert_eq!(read(&fs, b"/input.pdf"), INPUT);
            assert_eq!(read(&fs, b"/out.png") == b"KEEP", failure != "none");
            let after: Vec<_> = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect();
            assert_eq!(after, before, "staging files leaked");
        }
    }
}

#[test]
fn glyph_paint_ignores_outline_modes_and_preserves_the_enclosing_text_clip() {
    for mode in 0..8 {
        let input = fixture(
            ".001 0 0 .001 0 0",
            "600",
            "600 0 0 0 600 700 d1 0 0 600 700 re f",
            &format!("0 0 1 rg BT /T 20 Tf {mode} Tr 20 20 Td (A) Tj ET 1 0 0 rg 60 10 5 5 re f"),
            "",
            "",
        );
        let (mut shell, fs) = setup(&input);
        run(
            &mut shell,
            "pdftoppm -png -r 72 -singlefile /input.pdf /out && convert /out.png /out.ppm",
        );
        let ppm = read(&fs, b"/out.ppm");
        let pixels = &ppm[ppm.len() - 80 * 80 * 3..];
        assert_eq!(
            pixel(pixels, 25, 50),
            if mode == 3 {
                [255, 255, 255]
            } else {
                [0, 0, 255]
            }
        );
        assert_eq!(pixel(pixels, 62, 68), [255, 0, 0]);
    }
}

#[test]
fn rotated_font_matrix_rotates_width_advances_and_glyph_placement() {
    let input = fixture(
        "0 .001 -.001 0 .1 .2",
        "1000",
        "600 0 d0 0 0 600 700 re f",
        "BT /T 20 Tf 30 20 Td (AA) Tj ET",
        "",
        "",
    );
    let (mut shell, fs) = setup(&input);
    run(
        &mut shell,
        "pdftoppm -png -r 72 -singlefile /input.pdf /out && convert /out.png /out.ppm",
    );
    let ppm = read(&fs, b"/out.ppm");
    let pixels = &ppm[ppm.len() - 80 * 80 * 3..];
    for y in [30, 50] {
        assert_eq!(pixel(pixels, 25, y), [0, 0, 0]);
    }
    for (x, y) in [(25, 40), (15, 50), (35, 50), (25, 60)] {
        assert_eq!(pixel(pixels, x, y), [255, 255, 255]);
    }
}
