use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};
use std::fmt::Write;

fn input(style: &str, colors: &str, width: usize, frame: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Helv 10 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 230] /Resources << >> /Annots [4 0 R] /Contents 7 0 R >>".into(),
        format!("<< /Type /Annot /Subtype /Widget /FT /Tx /T (sample) /V (OLD) /DV (OLD) /F 4 /Rect [20 155 220 185] /BS << /W {width} /S /{style} /D [3 2] >> /MK << {colors} >> /AP << /N 6 0 R >> >>"),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        format!("<< /Type /XObject /Subtype /Form {frame} /Length 3 >>\nstream\nq Q\nendstream"),
        "<< /Length 22 >>\nstream\nq 0.5 g 0 0 5 5 re f Q\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

fn fill(input: &[u8], limit: usize) -> Result<Vec<u8>, String> {
    let fs = MemoryVfs::new();
    let data = b"sample=NEW";
    for (path, bytes) in [
        (b"/in".as_slice(), input),
        (b"/data", data),
        (b"/out", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_memory_bytes: 128 * 1024 * 1024,
            max_output_bytes: limit,
            ..Default::default()
        },
        None,
    );
    let result = try_run_archive_command(
        "pdftk",
        &[
            "/in".into(),
            "fill_form".into(),
            "/data".into(),
            "output".into(),
            "/out".into(),
            "uncompress".into(),
        ],
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    for (path, bytes) in [(b"/in".as_slice(), input), (b"/data", data)] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    let output = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
    if result.exit_code != 0 {
        assert_eq!(output, b"KEEP");
        return Err(result.stderr);
    }
    assert!(output.len() <= limit);
    Ok(output)
}

#[test]
fn fill_preserves_solid_dashed_and_underline_decoration() {
    for (style, stroke) in [
        ("S", "1 1 198 28 re S"),
        ("D", "[3 2] 0 d\n1 1 198 28 re S"),
        ("U", "0 1 m 200 1 l S"),
    ] {
        let source = input(
            style,
            "/BC [1 0 0] /BG [1 0.9 0.65]",
            2,
            "/BBox [0 0 200 30]",
        );
        let bytes = fill(&source, 65536).unwrap();
        let output = String::from_utf8_lossy(&bytes)
            .replace("[ ", "[")
            .replace(" ]", "]");
        let paint = output.split("/Tx BMC").next().unwrap();
        assert!(paint.contains("1 0.9 0.65 rg\n0 0 200 30 re f"), "{output}");
        assert!(paint.contains("1 0 0 RG\n2 w"), "{output}");
        assert!(paint.contains(stroke), "{output}");
        assert!(output.contains("(NEW) Tj"));
        for metadata in [
            "/V (NEW)",
            "/DV (OLD)",
            "/Rect [20 155 220 185]",
            "/D [3 2]",
            "/BC [1 0 0]",
            "/BG [1 0.9 0.65]",
            "/BBox [0 0 200 30]",
            "q 0.5 g 0 0 5 5 re f Q",
        ] {
            assert!(output.contains(metadata), "{metadata}: {output}");
        }
        assert!(
            fill(&source, bytes.len() - 1)
                .unwrap_err()
                .contains("limit")
        );
        assert!(fill(&source, 128).unwrap_err().contains("limit"));
        assert!(fill(&source, bytes.len()).is_ok());
    }
}

#[test]
fn fill_keeps_missing_and_transparent_decorations_unpainted() {
    for (colors, width, background, border) in [
        ("", 2, false, false),
        ("/BC [] /BG []", 2, false, false),
        ("/BC [1 0 0]", 2, false, true),
        ("/BG [1 0.9 0.65]", 2, true, false),
        ("/BC [1 0 0] /BG [1 0.9 0.65]", 0, true, false),
    ] {
        let bytes = fill(&input("S", colors, width, "/BBox [0 0 200 30]"), 65536).unwrap();
        let output = String::from_utf8_lossy(&bytes)
            .replace("[ ", "[")
            .replace(" ]", "]");
        assert_eq!(output.contains("0 0 200 30 re f"), background, "{output}");
        assert_eq!(output.contains("1 1 198 28 re S"), border, "{output}");
        assert!(output.contains("(NEW) Tj"));
    }
}

#[test]
fn decoration_uses_the_existing_local_frame_and_pdf_color_spaces() {
    for (colors, expected) in [
        ("/BC [0.25] /BG [0.75]", ["0.25 G", "0.75 g"]),
        (
            "/BC [0 1 1 0] /BG [0 0.1 0.35 0]",
            ["0 1 1 0 K", "0 0.1 0.35 0 k"],
        ),
    ] {
        let bytes = fill(
            &input(
                "S",
                colors,
                4,
                "/BBox [5 7 35 207] /Matrix [0 1 -1 0 200 0]",
            ),
            65536,
        )
        .unwrap();
        let output = String::from_utf8_lossy(&bytes)
            .replace("[ ", "[")
            .replace(" ]", "]");
        for expected in expected.into_iter().chain([
            "1 0 0 1 5 7 cm",
            "0 0 30 200 re f",
            "2 2 26 196 re S",
            "/BBox [5 7 35 207]",
            "/Matrix [0 1 -1 0 200 0]",
        ]) {
            assert!(output.contains(expected), "{expected}: {output}");
        }
    }
}
