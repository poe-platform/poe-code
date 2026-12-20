use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const SEPARATION: &str = "[/Separation /Black /DeviceCMYK 11 0 R]";

fn image_pdf(color: &str, width: usize, height: usize, bits: usize) -> Vec<u8> {
    let jpeg = include_bytes!("../../pdf-ast/src/fixtures/jpeg-L-0-0-17.jpg");
    let stream = |dict: &str, bytes: &[u8]| {
        let mut object = format!("<< {dict} /Length {} >>\nstream\n", bytes.len()).into_bytes();
        object.extend_from_slice(bytes);
        object.extend_from_slice(b"\nendstream");
        object
    };
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << /ColorSpace << /Spot 10 0 R >> /XObject << /Spot 6 0 R /Gray 7 0 R >> >> /Contents 8 0 R >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << /XObject << /Gray 7 0 R >> >> /Contents 9 0 R >>".to_vec(),
        stream(&format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /BitsPerComponent {bits} /ColorSpace /Spot /Filter /DCTDecode"), jpeg),
        stream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray", &[0, 255]),
        stream("", b"q 17 0 0 13 0 0 cm /Spot Do Q q 2 0 0 1 0 0 cm /Gray Do Q q 34 0 0 26 0 0 cm /Spot Do Q"),
        stream("", b"2 0 0 1 0 0 cm /Gray Do"),
        color.as_bytes().to_vec(),
        b"<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 0 0 1] /N 1 >>".to_vec(),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn list(
    pdf: &[u8],
    selection: &[&str],
    limits: ShellLimits,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    for (path, bytes) in [(b"/input.pdf".as_slice(), pdf), (b"/keep", b"KEEP")] {
        run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
    }
    let budget = ExecutionBudget::new(limits, None);
    let args = ["-list", "/input.pdf"]
        .into_iter()
        .chain(selection.iter().copied())
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let result = try_run_archive_command(
        "pdfimages",
        &args,
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (path, bytes) in [(b"/input.pdf".as_slice(), pdf), (b"/keep", b"KEEP")] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap(),
            bytes
        );
    }
    result
}

#[test]
fn separation_listing_preserves_occurrences_references_ppi_and_page_selection() {
    let pdf = image_pdf(SEPARATION, 17, 13, 8);
    for (selection, expected) in [
        (
            vec![],
            vec![
                (2, 6, "sep", 72),
                (2, 7, "gray", 72),
                (2, 6, "sep", 36),
                (3, 7, "gray", 72),
            ],
        ),
        (vec!["-f", "1", "-l", "1"], vec![]),
        (
            vec!["-f", "2", "-l", "2"],
            vec![(2, 6, "sep", 72), (2, 7, "gray", 72), (2, 6, "sep", 36)],
        ),
        (vec!["-f", "3"], vec![(3, 7, "gray", 72)]),
    ] {
        let result = list(&pdf, &selection, ShellLimits::default());
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let rows = result.stdout.lines().skip(2).collect::<Vec<_>>();
        assert_eq!(rows.len(), expected.len(), "{}", result.stdout);
        for (idx, (row, (page, object, color, ppi))) in rows.iter().zip(expected).enumerate() {
            let columns = row.split_whitespace().collect::<Vec<_>>();
            let (width, height, encoding) = if color == "sep" {
                ("17", "13", "jpeg")
            } else {
                ("2", "1", "image")
            };
            assert_eq!(
                &columns[..14],
                &[
                    &page.to_string(),
                    &idx.to_string(),
                    "image",
                    width,
                    height,
                    color,
                    "1",
                    "8",
                    encoding,
                    "no",
                    &object.to_string(),
                    "0",
                    &ppi.to_string(),
                    &ppi.to_string()
                ]
            );
        }
    }
}

#[test]
fn separation_listing_does_not_allocate_or_decode_declared_pixels() {
    // The JPEG is 17x13, deliberately unlike the declaration. Metadata listing
    // must inspect the PDF dictionary without decoding or validating JPEG pixels.
    let result = list(
        &image_pdf(SEPARATION, 5120, 3413, 8),
        &["-f", "2", "-l", "2"],
        ShellLimits {
            max_memory_bytes: 4 << 20,
            ..Default::default()
        },
    );
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let rows = result.stdout.lines().skip(2).collect::<Vec<_>>();
    assert_eq!(rows.len(), 3);
    assert_eq!(
        &rows[0].split_whitespace().collect::<Vec<_>>()[3..9],
        &["5120", "3413", "sep", "1", "8", "jpeg"]
    );
}

#[test]
fn uninspectable_separation_declarations_are_errors_not_empty_inventories() {
    for (color, bits) in [
        ("[/Separation /Black /DeviceCMYK]", 8),
        ("[/Separation 42 /DeviceCMYK 11 0 R]", 8),
        ("[/Separation /Black /Missing 11 0 R]", 8),
        ("[/Separation /Black /DeviceCMYK 99 0 R]", 8),
        ("[/Separation /Black /DeviceCMYK null]", 8),
        (SEPARATION, 3),
    ] {
        let result = list(&image_pdf(color, 17, 13, bits), &[], ShellLimits::default());
        assert_ne!(result.exit_code, 0, "{color} {bits}: {}", result.stdout);
        assert!(result.stdout.is_empty());
        assert!(
            result
                .stderr
                .contains("Invalid, unsupported or oversized PDF image"),
            "{}",
            result.stderr
        );
    }
}

#[test]
fn separation_listing_honors_memory_input_and_output_limits() {
    let pdf = image_pdf(SEPARATION, 17, 13, 8);
    for limits in [
        ShellLimits {
            max_memory_bytes: 0,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: pdf.len() - 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 200,
            ..Default::default()
        },
    ] {
        let result = list(&pdf, &[], limits);
        assert_ne!(result.exit_code, 0);
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
    }
}
