use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

fn pdf(stream: &str) -> Vec<u8> {
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        &contents,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str("xref\n0 6\n0000000000 65535 f \n");
    for offset in &offsets[1..] {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    out.into_bytes()
}

fn extract(bytes: &[u8], mode: &str) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let args: Vec<_> = mode
        .split_whitespace()
        .chain(["/input.pdf", "-"])
        .map(str::to_owned)
        .collect();
    let result = try_run_archive_command(
        "pdftotext",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
    result.stdout
}

#[test]
fn mixed_baselines_do_not_panic() {
    // Reduced Helvetica input. Default/layout coalesce two exact overprints;
    // raw mode retains the original paint sequence.
    let positions = [
        (55, 108),
        (70, 100),
        (100, 104),
        (145, 100),
        (100, 108),
        (55, 104),
        (10, 104),
        (115, 100),
        (100, 100),
        (55, 100),
        (10, 100),
        (40, 104),
        (130, 108),
        (145, 108),
        (70, 100),
        (100, 108),
        (40, 100),
        (70, 104),
        (85, 104),
        (25, 100),
        (130, 100),
    ];
    let stream: String = positions
        .iter()
        .map(|(x, y)| format!("BT /F1 12 Tf 1 0 0 1 {x} {y} Tm (A) Tj ET\n"))
        .collect();
    for mode in ["", "-layout", "-raw"] {
        let text = extract(&pdf(&stream), mode);
        assert_eq!(
            text.chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>(),
            "A".repeat(if mode == "-raw" { 21 } else { 19 }),
            "{mode}: {text:?}"
        );
    }
}

#[test]
fn math_control_preserves_content() {
    let bytes = include_bytes!("../../../pdf-ast/src/fixtures/word-summation.pdf");
    for mode in ["", "-layout", "-raw"] {
        let text = extract(bytes, mode);
        assert!(
            text.contains("Here’s a simple formula to compute the square of"),
            "{mode}: {text}"
        );
        // Poppler control: prose plus the same mathematical symbols/digits.
        let mut actual: Vec<_> = text.chars().filter(|c| !c.is_whitespace()).collect();
        let mut expected: Vec<_> =
            "Here’s a simple formula to compute the square of 𝜋:∞6∑𝑛=11=𝜋2𝑛2"
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected, "{mode}: {text}");
    }
}

#[test]
fn coincident_glyphs_coalesce_except_in_raw_mode() {
    let bytes = pdf("BT /F1 12 Tf 1 0 0 1 20 100 Tm (A) Tj 1 0 0 1 20 100 Tm (A) Tj ET");
    for mode in ["", "-layout", "-raw"] {
        assert_eq!(extract(&bytes, mode).trim(), if mode == "-raw" { "AA" } else { "A" });
    }
}

#[test]
fn baseline_bands_have_stable_reading_order() {
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let stream: String = order
            .into_iter()
            .map(|i| {
                let (x, y, c) = [(10, 100, 'A'), (20, 105, 'B'), (30, 110, 'C')][i];
                format!("BT /F1 12 Tf 1 0 0 1 {x} {y} Tm ({c}) Tj ET\n")
            })
            .collect();
        for mode in ["", "-layout"] {
            let text = extract(&pdf(&stream), mode);
            let rows: Vec<String> = text
                .lines()
                .map(|s| s.chars().filter(|c| !c.is_whitespace()).collect())
                .filter(|s: &String| !s.is_empty())
                .collect();
            assert_eq!(rows, ["BC", "A"], "{mode} {order:?}: {text:?}");
        }
    }
}

#[test]
fn separate_diagonal_lines_keep_their_word_boundaries() {
    let bytes = pdf("BT /F1 12 Tf 0.8 0.6 -0.6 0.8 20 60 Tm (Diagonal) Tj 0.8 0.6 -0.6 0.8 20 100 Tm (Diagonal) Tj ET");
    let bbox = extract(&bytes, "-bbox");
    for word in ["Di", "ag", "on", "al"] {
        assert_eq!(bbox.matches(&format!(">{word}</word>")).count(), 2, "{bbox}");
    }
}

#[test]
fn mirrored_latin_plain_order_distinguishes_reflection_from_rotation() {
    // Recorded Poppler ordering: reflection reads left-to-right; a half turn
    // retains the source order. No native reference executable is needed.
    for matrix in ["1 0 0 1", "-1 0 0 -1", "-1 0 0 1"] {
        let bytes = pdf(&format!("BT /F1 12 Tf {matrix} 100 50 Tm (AB) Tj ET"));
        for mode in ["", "-layout"] {
            assert_eq!(extract(&bytes, mode).trim(),
                if matrix == "-1 0 0 1" { "BA" } else { "AB" },
                "matrix {matrix}, mode {mode}");
        }
    }
}

#[test]
fn mirrored_latin_raw_preserves_source_order_and_word_boundaries() {
    for matrix in ["1 0 0 1", "-1 0 0 -1", "-1 0 0 1"] {
        let bytes = pdf(&format!("BT /F1 12 Tf {matrix} 100 50 Tm (AB) Tj ET"));
        assert_eq!(extract(&bytes, "-raw").trim(),
            if matrix == "-1 0 0 1" { "A B" } else { "AB" },
            "matrix {matrix}");
    }
}

#[test]
fn mirrored_latin_bbox_preserves_individual_glyph_bounds() {
    for matrix in ["1 0 0 1", "-1 0 0 -1", "-1 0 0 1"] {
        let bytes = pdf(&format!("BT /F1 12 Tf {matrix} 100 50 Tm (AB) Tj ET"));
        for mode in ["-bbox", "-bbox-layout"] {
            let output = extract(&bytes, mode);
            let words: Vec<_> = output.lines().map(str::trim)
                .filter(|line| line.starts_with("<word ")).collect();
            if matrix == "-1 0 0 1" {
                assert_eq!(words, [
                    "<word xMin=\"83.992000\" yMin=\"91.384000\" xMax=\"91.996000\" yMax=\"102.484000\">B</word>",
                    "<word xMin=\"91.996000\" yMin=\"91.384000\" xMax=\"100.000000\" yMax=\"102.484000\">A</word>",
                ], "{mode}: {output}");
            } else {
                assert_eq!(words.len(), 1, "{mode}: {output}");
                assert!(words[0].ends_with(">AB</word>"), "{mode}: {output}");
            }
        }
    }
}

#[test]
fn horizontal_text_scaling_preserves_bbox_advance() {
    // Helvetica A advances 667/1000 em. At 20pt, 80 Tz must give 10.672pt,
    // matching the X interval of an equivalent 0.8 text-matrix scale.
    for (transform, right) in [
        ("80 Tz 1 0 0 1", 30.672),
        ("50 Tz 1 0 0 1", 26.67),
        ("100 Tz 1 0 0 1", 33.34),
        ("120 Tz 1 0 0 1", 36.008),
        ("0.8 0 0 1", 30.672),
    ] {
        let bytes = pdf(&format!("BT /F1 20 Tf {transform} 20 110 Tm (A) Tj ET"));
        for mode in ["-bbox", "-bbox-layout"] {
            let output = extract(&bytes, mode);
            assert!(
                output.contains("<page width=\"200.000000\" height=\"150.000000\">"),
                "{output}"
            );
            let words: Vec<_> = output
                .lines()
                .map(str::trim)
                .filter(|line| line.starts_with("<word "))
                .collect();
            assert_eq!(words.len(), 1, "{transform} {mode}: {output}");
            let word = words[0];
            assert!(word.contains("xMin=\"20.000000\""), "{word}");
            assert!(
                word.contains(&format!("xMax=\"{right:.6}\"")),
                "{transform} {mode}: {word}"
            );
            assert!(word.ends_with(">A</word>"), "{word}");
            assert!(word.contains("yMin=\"25.640000\""), "{word}");
            assert!(word.contains("yMax=\"44.140000\""), "{word}");
        }
    }
}

#[test]
fn text_matrix_axes_scale_bbox_independently() {
    // Helvetica at 20pt: advance 13.34, ascent 14.36, descent -4.14.
    // The baseline is 40pt below the page top. Rotations/reflections must
    // orient these metrics after applying the separate axis lengths.
    for (matrix, bounds) in [
        ("1.2 0 0 1", [20., 25.64, 36.008, 44.14]),
        ("1 0 0 1.5", [20., 18.46, 33.34, 46.21]),
        ("1 0 0 0.5", [20., 32.82, 33.34, 42.07]),
        ("0.8 0 0 1.5", [20., 18.46, 30.672, 46.21]),
        ("0 0.8 -1 0", [5.64, 29.328, 24.14, 40.]),
        ("-0.8 0 0 -1", [9.328, 35.86, 20., 54.36]),
        ("-0.8 0 0 1", [9.328, 25.64, 20., 44.14]),
    ] {
        let bytes = pdf(&format!("BT /F1 20 Tf {matrix} 20 110 Tm (A) Tj ET"));
        let output = extract(&bytes, "-bbox");
        let words: Vec<_> = output.lines().map(str::trim)
            .filter(|line| line.starts_with("<word ")).collect();
        let [left, top, right, bottom] = bounds;
        assert_eq!(words, [format!(
            "<word xMin=\"{left:.6}\" yMin=\"{top:.6}\" xMax=\"{right:.6}\" yMax=\"{bottom:.6}\">A</word>"
        )], "{matrix}: {output}");
    }
}
