use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    MemoryVfs,
    commands::{archive::try_run_archive_command, codecs::inflate_raw},
};

#[test]
fn transparency_forms_composite_once() {
    for (name, pdf) in [
        (
            "group-backdrop-false",
            include_bytes!("../fixtures/group-backdrop-false.pdf").as_slice(),
        ),
        (
            "group-backdrop-true",
            include_bytes!("../fixtures/group-backdrop-true.pdf").as_slice(),
        ),
        (
            "group-blend-false",
            include_bytes!("../fixtures/group-blend-false.pdf").as_slice(),
        ),
        (
            "group-blend-true",
            include_bytes!("../fixtures/group-blend-true.pdf").as_slice(),
        ),
        (
            "group-false",
            include_bytes!("../fixtures/group-false.pdf").as_slice(),
        ),
        (
            "group-nested-false",
            include_bytes!("../fixtures/group-nested-false.pdf").as_slice(),
        ),
        (
            "group-nested-true",
            include_bytes!("../fixtures/group-nested-true.pdf").as_slice(),
        ),
        (
            "group-none",
            include_bytes!("../fixtures/group-none.pdf").as_slice(),
        ),
        (
            "group-true",
            include_bytes!("../fixtures/group-true.pdf").as_slice(),
        ),
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                pdf,
                &Default::default(),
            ))
            .unwrap();
            let args =
                ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let png = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default(),
            ))
            .unwrap();
            let mut compressed = Vec::new();
            let mut at = 8;
            while at < png.len() {
                let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
                if &png[at + 4..at + 8] == b"IDAT" {
                    compressed.extend_from_slice(&png[at + 8..at + 8 + len]);
                }
                at += len + 12;
            }
            let (raw, _) = inflate_raw(&compressed[2..]).unwrap();
            let channels = if png[25] == 6 { 4 } else { 3 };
            for line in include_str!("../fixtures/pdf-groups.txt")
                .lines()
                .filter(|l| l.starts_with(&format!("{name} ")))
            {
                let values: Vec<usize> = line
                    .split_whitespace()
                    .skip(1)
                    .map(|n| n.parse().unwrap())
                    .collect();
                let [x, y, r, g, b] = values[..] else {
                    panic!("bad probe")
                };
                let at = y * (100 * channels + 1) + 1 + x * channels;
                for (i, expected) in [r, g, b].into_iter().enumerate() {
                    assert!(
                        raw[at + i].abs_diff(expected as u8) <= 2,
                        "{command} {line}: {:?}",
                        &raw[at..at + 3]
                    );
                }
            }
        }
    }
}

#[test]
fn unsupported_groups_and_intermediate_limits_preserve_output() {
    let input = include_bytes!("../fixtures/group-true.pdf");
    let mut invalid = Vec::new();
    for (from, to) in [
        ("/K false", "/K bogus"),
        ("/I true", "/I nope"),
        ("/I true /K false", "/CS /DeviceCMYK "),
        ("/S /Transparency", "/S /Unsupported "),
    ] {
        let mut bytes = input.to_vec();
        let at = bytes
            .windows(from.len())
            .position(|v| v == from.as_bytes())
            .unwrap();
        assert_eq!(from.len(), to.len());
        bytes[at..at + from.len()].copy_from_slice(to.as_bytes());
        invalid.push((bytes, "100"));
    }
    // The page alone fits; one group at 1100px, or two nested groups at
    // 900px, exceed the 16 MiB aggregate surface budget.
    invalid.push((input.to_vec(), "1100"));
    invalid.push((
        include_bytes!("../fixtures/group-nested-true.pdf").to_vec(),
        "900",
    ));
    for (pdf, scale) in invalid {
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &pdf,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/page.png",
                b"existing",
                &Default::default(),
            ))
            .unwrap();
            let args = [
                "-png",
                "-scale-to",
                scale,
                "-singlefile",
                "/input.pdf",
                "/page",
            ]
            .map(str::to_owned);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{command} scale {scale}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"existing"
            );
        }
    }
}


fn knockout_pdf(group: &str, paint: &str) -> Vec<u8> {
    let page = "0 1 0 rg 0 0 100 100 re f /Fm Do";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Fm 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{page}\nendstream", page.len()),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency {group} >> /Resources << /ExtGState << /Half << /ca 0.5 /CA 0.5 >> /Zero << /ca 0 >> /Shape << /AIS true >> >> >> /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
    ];
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = bytes.len();
    bytes.extend(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets { bytes.extend(format!("{offset:010} 00000 n \n").bytes()); }
    bytes.extend(format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").bytes());
    bytes
}

fn knockout_pixels(command: &str, pdf: &[u8], probes: &[(usize, usize, [u8; 3])]) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", pdf, &Default::default())).unwrap();
    let args = ["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"].map(str::to_owned);
    let result = try_run_archive_command(command, &args, "", "/", &Default::default(), &fs.fuse(), &safe_bash_rust::ExecutionBudget::new(Default::default(), None)).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    let png = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    assert_eq!(u32::from_be_bytes(png[16..20].try_into().unwrap()), 100);
    assert_eq!(u32::from_be_bytes(png[20..24].try_into().unwrap()), 100);
    let mut compressed = Vec::new();
    let mut at = 8;
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        if &png[at + 4..at + 8] == b"IDAT" { compressed.extend_from_slice(&png[at + 8..at + 8 + len]); }
        at += len + 12;
    }
    let (raw, _) = inflate_raw(&compressed[2..]).unwrap();
    let channels = if png[25] == 6 { 4 } else { 3 };
    for &(x, y, expected) in probes {
        let at = y * (100 * channels + 1) + 1 + x * channels;
        for i in 0..3 {
            assert!(raw[at + i].abs_diff(expected[i]) <= 2, "{command} ({x},{y}): {:?}, expected {expected:?}", &raw[at..at + 3]);
        }
    }
}

#[test]
fn isolated_rgb_knockout_and_nonknockout_control() {
    // Recorded original MuPDF.js 1.28.6 overlap: [0,129,126]. The
    // mathematical result is [0,127.5,127.5]; allow two bytes of rounding.
    // Poppler accepts this case but is not the knockout semantic oracle.
    for (pdf, overlap) in [
        (include_bytes!("../fixtures/knockout-true.pdf").as_slice(), [0, 129, 126]),
        (include_bytes!("../fixtures/knockout-false.pdf").as_slice(), [63, 65, 126]),
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            knockout_pixels(command, pdf, &[
                (20, 80, [126, 129, 0]), (50, 50, overlap),
                (80, 20, [0, 129, 126]), (5, 5, [0, 255, 0]),
            ]);
        }
    }
}

#[test]
fn knockout_zero_opacity_removes_prior_shape() {
    let pdf = knockout_pdf("/CS /DeviceRGB /I true /K true", "/Half gs 1 0 0 rg 10 10 50 50 re f /Zero gs 0 0 1 rg 40 40 50 50 re f");
    for command in ["pdftoppm", "pdftocairo"] {
        knockout_pixels(command, &pdf, &[(20, 80, [128, 128, 0]), (50, 50, [0, 255, 0])]);
    }
}


#[test]
fn knockout_limits_cancellation_and_unsupported_content_preserve_output() {
    use safe_bash_rust::{ExecutionBudget, ShellLimits};
    for failure in ["memory", "output", "parser", "cancel", "surface", "nonisolated", "gray", "compound"] {
        let group = match failure {
            "nonisolated" => "/CS /DeviceRGB /I false /K true",
            "gray" => "/CS /DeviceGray /I true /K true",
            _ => "/CS /DeviceRGB /I true /K true",
        };
        let paint = if failure == "compound" { "1 0 0 rg 10 10 50 50 re B" } else { "/Half gs 1 0 0 rg 10 10 50 50 re f" };
        let pdf = knockout_pdf(group, paint);
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            for (path, data) in [(b"/in.pdf".as_slice(), pdf.as_slice()), (b"/out.png", b"existing")] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
            }
            let mut limits = ShellLimits::default();
            match failure {
                "memory" => limits.max_memory_bytes = 32,
                "output" => limits.max_output_bytes = 32,
                "parser" => limits.max_pdf_parser_tokens = 1,
                _ => (),
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" { budget.cancel_token.cancel(); }
            let scale = if failure == "surface" { "1100" } else { "100" };
            let args = ["-png", "-scale-to", scale, "-singlefile", "/in.pdf", "/out"].map(str::to_owned);
            let result = try_run_archive_command(command, &args, "", "/", &Default::default(), &fs.fuse(), &budget).unwrap();
            assert_ne!(result.exit_code, 0, "{command}: {failure}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap(), b"existing");
        }
    }
}

#[test]
fn knockout_partial_coverage_and_clipping_preserve_uncovered_paint() {
    // Half a pixel of blue shape removes half of the red contribution,
    // independently of its half opacity: RGB = (1/4, 1/2, 1/4).
    let pdf = knockout_pdf("/CS /DeviceRGB /I true /K true", "/Half gs 1 0 0 rg 0 0 100 100 re f 0 0 1 rg 40.5 0 50 100 re f");
    for command in ["pdftoppm", "pdftocairo"] {
        knockout_pixels(command, &pdf, &[(40, 50, [64, 128, 64]), (41, 50, [0, 128, 128])]);
        let pdf = knockout_pdf("/CS /DeviceRGB /I true /K true", "/Half gs 1 0 0 rg 0 0 100 100 re f q 60 0 40 100 re W n 0 0 1 rg 40 0 50 100 re f Q");
        knockout_pixels(command, &pdf, &[(50, 50, [128, 128, 0]), (70, 50, [0, 128, 128])]);
    }
}


#[test]
fn knockout_alpha_source_is_shape_respects_saved_graphics_state() {
    // AIS makes the alpha constant part of shape: half-opacity blue only
    // knocks out half the earlier red. Q restores the ordinary opacity mode.
    let pdf = knockout_pdf("/CS /DeviceRGB /I true /K true", "/Half gs 1 0 0 rg 0 0 100 100 re f q /Shape gs 0 0 1 rg 40 0 20 100 re f Q 0 0 1 rg 70 0 20 100 re f");
    for command in ["pdftoppm", "pdftocairo"] {
        knockout_pixels(command, &pdf, &[(50, 50, [64, 64, 128]), (80, 50, [0, 128, 128])]);
    }
}


#[test]
fn knockout_stroke_replaces_fill_without_retaining_its_color() {
    let pdf = knockout_pdf("/CS /DeviceRGB /I true /K true", "/Half gs 1 0 0 rg 0 0 100 100 re f 0 0 1 RG 20 w 50 0 m 50 100 l S");
    for command in ["pdftoppm", "pdftocairo"] {
        knockout_pixels(command, &pdf, &[(20, 50, [128, 128, 0]), (50, 50, [0, 128, 128])]);
    }
}
