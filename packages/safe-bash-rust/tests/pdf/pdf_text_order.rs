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
