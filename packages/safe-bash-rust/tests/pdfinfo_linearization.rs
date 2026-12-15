use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

const VALID: &[u8] = include_bytes!(
    "../../safe-bash-command-pdfinfo/src/fixtures/linearization/linearization-valid.pdf"
);

fn dictionary(entries: &str) -> Vec<u8> {
    let mut input = VALID.to_vec();
    let start = input.windows(2).position(|w| w == b"<<").unwrap();
    let end = input.windows(4).position(|w| w == b"xref").unwrap();
    let replacement = format!("<< {entries} >>\nendobj\n");
    input[start..end].fill(b' ');
    input[start..start + replacement.len()].copy_from_slice(replacement.as_bytes());
    input
}

fn inspect(input: &[u8], optimized: bool) {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdfinfo /in.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    let line = result
        .stdout
        .lines()
        .find(|line| line.starts_with("Optimized:"))
        .unwrap();
    assert_eq!(
        line.split_whitespace().last(),
        Some(if optimized { "yes" } else { "no" }),
        "{result:?}"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    if input
        == include_bytes!(
            "../../safe-bash-command-pdfinfo/src/fixtures/linearization/linearization-updated.pdf"
        )
    {
        assert!(result.stdout.contains("Updated metadata"));
    }
}

#[test]
fn rejects_incremental_updates_and_preserves_header_relative_length() {
    for (input, optimized) in [
        (VALID, true),
        (include_bytes!("../../safe-bash-command-pdfinfo/src/fixtures/linearization/linearization-updated.pdf").as_slice(), false),
        (include_bytes!("../../pdf-ast/src/fixtures/opf-web-capture.pdf").as_slice(), false),
        (include_bytes!("../../pdf-ast/src/fixtures/qpdf-prefixed-linearized.pdf").as_slice(), true),
    ] {
        inspect(input, optimized);
    }
    inspect(&[b"leading bytes\n".as_slice(), VALID].concat(), true);
}

#[test]
fn validates_linearization_marker_and_length() {
    for marker in ["0", "-1", "(1)", "/One", "true", "null", "[]", "1 0 R"] {
        inspect(
            &dictionary(&format!("/Linearized {marker} /L {}", VALID.len())),
            false,
        );
    }
    for length in ["0", "-1", "14752", "14754", "14753.5", "(14753)", "null"] {
        inspect(&dictionary(&format!("/Linearized 1 /L {length}")), false);
    }
    inspect(&dictionary("/Linearized 1"), false);
    inspect(&dictionary(&format!("/L {}", VALID.len())), false);
    for marker in ["0.5", "2"] {
        inspect(
            &dictionary(&format!("/Linearized {marker} /L {}", VALID.len())),
            true,
        );
    }
}

#[test]
fn ignores_a_later_dictionary_even_when_marker_and_length_are_valid() {
    use std::fmt::Write;
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /Linearized 1 /L 0000000000 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] >>",
    ]
    .iter()
    .enumerate()
    {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 4\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Root 1 0 R /Size 4 >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    let pdf = pdf.replacen("/L 0000000000", &format!("/L {:010}", pdf.len()), 1);
    inspect(pdf.as_bytes(), false);
}
