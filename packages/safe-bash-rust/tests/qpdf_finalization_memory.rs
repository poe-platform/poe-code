use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};
use std::io::Write;

fn image_pdf() -> (Vec<u8>, Vec<u8>) {
    let samples: Vec<u8> = (0..3 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    let mut image = format!("<< /Type /XObject /Subtype /Image /Width 1024 /Height 1024 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length {} >>\nstream\n", samples.len()).into_bytes();
    image.extend_from_slice(&samples);
    image.extend_from_slice(b"\nendstream");
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 256 128] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>".to_vec(),
        image,
        b"<< /Length 25 >>\nstream\n256 0 0 128 0 0 cm /Im Do\n\nendstream".to_vec(),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj", index + 1).unwrap();
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    (pdf, samples)
}

#[test]
fn classic_preserve_fits_qdf_budget_and_keeps_failure_atomic() {
    let (input, samples) = image_pdf();
    for mode in ["--qdf", "--decrypt", ""] {
        let mut expected = None;
        for maximum in [128 << 20, 64 << 20, 32 << 20] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            for (path, bytes) in [
                (b"/input.pdf".as_slice(), input.as_slice()),
                (b"/out.pdf", b"KEEP"),
            ] {
                run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
            }
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: 8 << 20,
                    max_output_bytes: 8 << 20,
                    max_memory_bytes: maximum,
                    ..Default::default()
                },
                None,
            );
            let mut args = vec![
                "/input.pdf",
                "--stream-data=preserve",
                "--object-streams=disable",
            ];
            if !mode.is_empty() {
                args.push(mode);
            }
            args.push("/out.pdf");
            let result = try_run_archive_command(
                "qpdf",
                &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
                input
            );
            let output =
                run_fuse_future(read_fuse_file(&fuse, b"/out.pdf", &Default::default())).unwrap();
            if maximum == 32 << 20 {
                assert_eq!(result.exit_code, 2, "{mode}: {}", result.stderr);
                assert!(
                    result.stderr.contains("working-memory byte limit"),
                    "{}",
                    result.stderr
                );
                assert!(result.stdout.is_empty());
                assert_eq!(output, b"KEEP");
                continue;
            }
            assert_eq!(result.exit_code, 0, "{mode} {maximum}: {}", result.stderr);
            assert_eq!(&output, expected.get_or_insert_with(|| output.clone()));
            let stream = output.windows(7).position(|w| w == b"stream\n").unwrap() + 7;
            assert_eq!(&output[stream..stream + samples.len()], samples);
            let header = String::from_utf8_lossy(&output[..stream]);
            let text = header.split_whitespace().collect::<Vec<_>>().join(" ");
            assert!(text.contains("/Width 1024 /Height 1024"));
            assert!(text.contains("/MediaBox [ 0 0 256 128 ]"));
            assert!(!text.contains("/Filter"));
            let tail = String::from_utf8_lossy(&output[output.len() - 256..]);
            let xref: usize = tail
                .rsplit_once("startxref\n")
                .unwrap()
                .1
                .lines()
                .next()
                .unwrap()
                .parse()
                .unwrap();
            assert!(output[xref..].starts_with(b"xref\n"));
            let check = try_run_archive_command(
                "qpdf",
                &["--check", "/out.pdf"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert_eq!(check.exit_code, 0, "{}", check.stderr);
        }
    }
}
