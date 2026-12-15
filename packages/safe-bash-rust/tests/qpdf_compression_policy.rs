use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{
    BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions,
    commands::archive::try_run_archive_command,
};
use std::{io::Write, sync::Arc};

const CONTENT: &[u8] = b"q\r\n8 0 0 8 0 0 cm /Im Do\r\nQ\r\n";
const IMAGE: &[u8] = &[127; 8 * 8 * 3];

// A stored zlib block makes unwanted recompression observable byte for byte.
fn stored(data: &[u8]) -> Vec<u8> {
    let size = u16::try_from(data.len()).unwrap();
    let mut out = vec![0x78, 0x01, 0x01];
    out.extend_from_slice(&size.to_le_bytes());
    out.extend_from_slice(&(!size).to_le_bytes());
    out.extend_from_slice(data);
    out.extend_from_slice(&safe_bash_checksum_engine::adler32(data, 1).to_be_bytes());
    out
}

fn document(all_flate: bool, image_filter: &str) -> Vec<u8> {
    let content = if all_flate {
        stored(CONTENT)
    } else {
        CONTENT.to_vec()
    };
    let image = stored(IMAGE);
    let mut objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 8 8] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
    ];
    for (data, fields) in [
        (
            &content,
            if all_flate {
                "/Filter /FlateDecode".to_owned()
            } else {
                String::new()
            },
        ),
        (
            &image,
            format!(
                "/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter {image_filter}"
            ),
        ),
    ] {
        let mut body = format!("<< /Length {} {fields} >>\nstream\n", data.len()).into_bytes();
        body.extend_from_slice(data);
        body.extend_from_slice(b"\nendstream");
        objects.push(body);
    }
    objects.push(b"[/FlateDecode]".to_vec());
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (index, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj", index + 1).unwrap();
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Root 1 0 R /Size 7 >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf
}

#[test]
fn ordinary_rewrites_preserve_flate_and_compress_unfiltered_content() {
    for all_flate in [false, true] {
        for filter in ["/FlateDecode", "[/Fl]", "6 0 R"] {
            for flags in [
                "",
                "--stream-data=compress",
                "--compress-streams=y",
                "--stream-data=preserve",
                "--stream-data=uncompress",
                "--normalize-content=y",
            ] {
                let input = document(all_flate, filter);
                let fs = Arc::new(MemoryVfs::new());
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec(&format!(
                        "qpdf in.pdf --object-streams=disable {flags} out.pdf"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{filter} {flags}: {}", result.stderr);
                assert!(!result.used_typescript_bridge);
                let check = shell.exec("qpdf out.pdf --check").unwrap();
                assert_eq!(check.exit_code, 0, "{}", check.stderr);
                for (id, decoded) in [(4, CONTENT), (5, IMAGE)] {
                    let raw = shell
                        .exec(&format!(
                            "qpdf out.pdf --show-object={id} --raw-stream-data"
                        ))
                        .unwrap();
                    assert_eq!(raw.exit_code, 0, "{}", raw.stderr);
                    let raw = stream_string_to_bytes(&raw.stdout);
                    let normalized = CONTENT
                        .iter()
                        .copied()
                        .filter(|byte| *byte != b'\r')
                        .collect::<Vec<_>>();
                    let expected = if id == 4 && flags == "--normalize-content=y" {
                        normalized.as_slice()
                    } else {
                        decoded
                    };
                    if flags == "--stream-data=uncompress"
                        || id == 4
                            && (flags == "--normalize-content=y"
                                || !all_flate && flags == "--stream-data=preserve")
                    {
                        assert_eq!(raw, expected);
                    } else if id == 5 || all_flate {
                        assert_eq!(
                            raw,
                            stored(decoded),
                            "existing Flate changed: {filter} {flags}"
                        );
                    } else {
                        assert_ne!(raw, CONTENT, "unfiltered content was not compressed");
                        let dict = shell.exec("qpdf out.pdf --show-object=4").unwrap();
                        assert_eq!(dict.exit_code, 0, "{}", dict.stderr);
                        assert!(
                            dict.stdout.contains("/Filter /FlateDecode"),
                            "{}",
                            dict.stdout
                        );
                    }
                    let result = shell
                        .exec(&format!(
                            "qpdf out.pdf --show-object={id} --filtered-stream-data"
                        ))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{}", result.stderr);
                    assert_eq!(stream_string_to_bytes(&result.stdout), expected);
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
            }
        }
    }
}

#[test]
fn all_flate_rewrites_fit_below_compressor_workspace_but_real_compression_stays_atomic() {
    for all_flate in [true, false] {
        for mode in [
            "--stream-data=compress",
            "--stream-data=preserve",
            "--object-streams=disable",
        ] {
            let input = document(all_flate, "/FlateDecode");
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input.as_slice()),
                (b"/out.pdf", b"KEEP"),
            ] {
                run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
            }
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_input_bytes: 8 << 20,
                    max_output_bytes: 8 << 20,
                    max_memory_bytes: 1 << 20,
                    ..Default::default()
                },
                None,
            );
            let result = try_run_archive_command(
                "qpdf",
                &["/in.pdf", mode, "--object-streams=disable", "/out.pdf"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                input
            );
            let output =
                run_fuse_future(read_fuse_file(&fuse, b"/out.pdf", &Default::default())).unwrap();
            if !all_flate && mode != "--stream-data=preserve" {
                assert_eq!(result.exit_code, 2);
                assert!(
                    result.stderr.contains("working-memory byte limit"),
                    "{}",
                    result.stderr
                );
                assert_eq!(output, b"KEEP");
            } else {
                assert_eq!(
                    result.exit_code, 0,
                    "all_flate={all_flate} {mode}: {}",
                    result.stderr
                );
                for bytes in [
                    stored(IMAGE),
                    if all_flate {
                        stored(CONTENT)
                    } else {
                        CONTENT.to_vec()
                    },
                ] {
                    assert!(output.windows(bytes.len()).any(|window| window == bytes));
                }
            }
        }
    }
}
