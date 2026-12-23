use safe_bash_rust::vfs::{fuse_runtime::*, stream_string_to_bytes};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};
use std::fmt::Write;

const CONTENT: &[u8] = b"q 0 1 0 rg 0 0 240 200 re f Q\nq 160 0 0 160 20 20 cm /Im0 Do Q\nq 1 0 0 rg 200 160 20 20 re f Q\n";

fn stream(dict: &str, data: &[u8]) -> Vec<u8> {
    [
        format!("<< {dict} /Length {} >>\nstream\n", data.len()).as_bytes(),
        data,
        b"\nendstream",
    ]
    .concat()
}

fn fixture(
    width: usize,
    height: usize,
    bits: usize,
    color: &str,
    filter: &str,
    samples: &[u8],
) -> Vec<u8> {
    pdf(&fixture_objects(
        width, height, bits, color, filter, samples,
    ))
}

fn fixture_objects(
    width: usize,
    height: usize,
    bits: usize,
    color: &str,
    filter: &str,
    samples: &[u8],
) -> Vec<Vec<u8>> {
    let mask: Vec<u8> = (0..width * height)
        .map(|i| {
            if i / width < height / 4 {
                0
            } else if i / width < height * 3 / 4 {
                128
            } else {
                255
            }
        })
        .collect();
    // A stored Flate block keeps the mask payload large enough to catch an
    // optimizer that incorrectly visits masks instead of resource XObjects.
    let len = mask.len() as u16;
    let mask = [
        vec![0x78, 0x01, 1],
        len.to_le_bytes().to_vec(),
        (!len).to_le_bytes().to_vec(),
        mask.clone(),
        safe_bash_checksum_engine::adler32(&mask, 1)
            .to_be_bytes()
            .to_vec(),
    ]
    .concat();
    let decode = match color {
        "/DeviceRGB" => "[0 1 0 1 0 1]",
        "/DeviceCMYK" => "[0 1 0 1 0 1 0 1]",
        _ => "[1 0]",
    };
    vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources << /XObject << /Im0 5 0 R /Alias 5 0 R >> >> >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 200] /Contents 4 0 R >>".to_vec(),
        stream("", CONTENT),
        stream(&format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace {color} /BitsPerComponent {bits} /Decode {decode} /SMask 6 0 R {filter}"), samples),
        stream(&format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode"), &mask),
        b"<< /Title (Image optimization) /Subject (Inverse decode and soft mask) >>".to_vec(),
    ]
}

fn pdf(objects: &[Vec<u8>]) -> Vec<u8> {
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut xref = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for (i, object) in objects.iter().enumerate() {
        writeln!(xref, "{:010} 00000 n ", pdf.len()).unwrap();
        pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let offset = pdf.len();
    pdf.extend_from_slice(xref.as_bytes());
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R /Info 7 0 R >>\nstartxref\n{offset}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn write(fs: &MemoryVfs, path: &[u8], data: &[u8]) {
    run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
}
fn read(fs: &MemoryVfs, path: &[u8]) -> Vec<u8> {
    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
}
fn run(fs: &MemoryVfs, args: &[&str]) -> String {
    let budget = ExecutionBudget::default();
    let result = try_run_archive_command(
        "qpdf",
        &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (0, ""),
        "{args:?}"
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    result.stdout
}

#[test]
fn qpdf_optimize_images_matches_recorded_original_and_preserves_shared_images() {
    // QPDF 12.4.3: the 160x160 Gray8 block image becomes DCT; Decode,
    // mask samples, content, geometry, Info and the JPEG on repetition survive.
    // JPEG bytes differ by encoder, so compare decoded samples, not file size.
    let fs = MemoryVfs::new();
    let samples: Vec<_> = (0..160 * 160)
        .map(|i| if i % 160 < 80 { 64 } else { 192 })
        .collect();
    let input = fixture(160, 160, 8, "/DeviceGray", "", &samples);
    write(&fs, b"/in.pdf", &input);
    run(&fs, &["in.pdf", "ordinary.pdf"]);
    assert!(run(&fs, &["ordinary.pdf", "--show-object=5"]).contains("/FlateDecode"));
    run(&fs, &["in.pdf", "--optimize-images", "out.pdf"]);
    let dict = run(&fs, &["out.pdf", "--show-object=5"]);
    assert!(
        dict.contains("/DCTDecode")
            && dict.contains("/Decode [ 1 0 ]")
            && dict.contains("/SMask 6 0 R"),
        "{dict}"
    );
    assert!(!dict.contains("/DecodeParms"));
    assert_eq!(
        run(&fs, &["out.pdf", "--show-object=6", "--raw-stream-data"]),
        run(&fs, &["in.pdf", "--show-object=6", "--raw-stream-data"])
    );
    assert!(!run(&fs, &["out.pdf", "--show-object=6"]).contains("/DCTDecode"));
    assert_eq!(
        stream_string_to_bytes(&run(
            &fs,
            &["out.pdf", "--show-object=6", "--filtered-stream-data"]
        )),
        stream_string_to_bytes(&run(
            &fs,
            &["in.pdf", "--show-object=6", "--filtered-stream-data"]
        ))
    );
    assert_eq!(
        stream_string_to_bytes(&run(
            &fs,
            &["out.pdf", "--show-object=4", "--filtered-stream-data"]
        )),
        CONTENT
    );
    assert_eq!(
        run(&fs, &["out.pdf", "--show-object=7"]),
        run(&fs, &["in.pdf", "--show-object=7"])
    );
    let resources = run(&fs, &["out.pdf", "--show-object=2"]);
    assert!(
        resources.contains("/Im0 5 0 R") && resources.contains("/Alias 5 0 R"),
        "{resources}"
    );
    let jpeg = run(&fs, &["out.pdf", "--show-object=5", "--raw-stream-data"]);
    let jpeg_bytes = stream_string_to_bytes(&jpeg);
    assert!(jpeg_bytes.len() < samples.len());
    let (_, decoded) = terminal_png_rust::jpeg::samples(
        &jpeg_bytes,
        1 << 20,
        terminal_png_rust::jpeg::Output::Pdf(None),
    )
    .unwrap();
    assert_eq!(decoded.iter().map(|p| p[0]).collect::<Vec<_>>(), samples);
    assert!(run(&fs, &["out.pdf", "--show-object=3"]).contains("/MediaBox [ 0 0 240 200 ]"));
    for (input, output) in [("in.pdf", "before"), ("out.pdf", "after")] {
        let result = try_run_archive_command(
            "pdftoppm",
            &["-r", "72", "-png", "-singlefile", input, output].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    }
    assert_eq!(read(&fs, b"/before.png"), read(&fs, b"/after.png"));
    run(&fs, &["out.pdf", "--optimize-images", "again.pdf"]);
    assert_eq!(
        run(&fs, &["again.pdf", "--show-object=5", "--raw-stream-data"]),
        jpeg
    );
    assert_eq!(read(&fs, b"/in.pdf"), input);
}

#[test]
fn qpdf_optimize_images_skips_unsuitable_and_smaller_payloads() {
    let fs = MemoryVfs::new();
    for (width, height, bits, color, filter, samples) in [
        (128, 160, 8, "/DeviceGray", "", vec![64; 128 * 160]),
        (160, 128, 8, "/DeviceGray", "", vec![64; 160 * 128]),
        (160, 160, 1, "/DeviceGray", "", vec![64; 160 * 20]),
        (160, 160, 8, "/Unsupported", "", vec![64; 160 * 160]),
        (160, 160, 8, "/DeviceGray", "", vec![64; 10]),
        // A lossless RunLength stream is already smaller than the JPEG candidate.
        (
            160,
            160,
            8,
            "/DeviceGray",
            "/Filter /RunLengthDecode",
            [[129, 64].repeat(200), vec![128]].concat(),
        ),
    ] {
        write(
            &fs,
            b"/in.pdf",
            &fixture(width, height, bits, color, filter, &samples),
        );
        run(&fs, &["in.pdf", "--optimize-images", "out.pdf"]);
        assert!(!run(&fs, &["out.pdf", "--show-object=5"]).contains("/DCTDecode"));
    }
}

#[test]
fn qpdf_optimize_images_obeys_limits_preserves_failed_output_and_releases_admission() {
    let fs = MemoryVfs::new();
    let input = fixture(160, 160, 8, "/DeviceGray", "", &vec![64; 160 * 160]);
    write(&fs, b"/in.pdf", &input);
    write(&fs, b"/keep", b"KEEP");
    for (memory, input_limit, output) in [
        (1024, 1 << 20, 1 << 20),
        (64 << 20, 1024, 1 << 20),
        (64 << 20, 1 << 20, 1024),
        (64 << 20, 1 << 20, 1 << 20),
    ] {
        write(&fs, b"/out.pdf", b"KEEP");
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_input_bytes: input_limit,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        let result = try_run_archive_command(
            "qpdf",
            &["in.pdf", "--optimize-images", "out.pdf"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        if memory == 64 << 20 && input_limit == 1 << 20 && output == 1 << 20 {
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        } else {
            assert_eq!(result.exit_code, 2, "{}", result.stderr);
            assert_eq!(read(&fs, b"/out.pdf"), b"KEEP");
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(read(&fs, b"/in.pdf"), input);
        assert_eq!(read(&fs, b"/keep"), b"KEEP");
        let paths: Vec<_> = fs
            .export_entries()
            .unwrap()
            .into_iter()
            .map(|entry| entry.path)
            .collect();
        assert_eq!(paths, ["/in.pdf", "/keep", "/out.pdf"]);
    }
}

#[test]
fn qpdf_optimize_images_visits_shared_nested_forms_once() {
    let fs = MemoryVfs::new();
    let mut objects = fixture_objects(160, 160, 8, "/DeviceGray", "", &vec![64; 160 * 160]);
    objects[1] = b"<< /Type /Pages /Kids [3 0 R 9 0 R] /Count 2 /Resources << /XObject << /Im0 8 0 R /Alias 8 0 R >> >> >>".to_vec();
    objects.push(stream("/Type /XObject /Subtype /Form /BBox [0 0 160 160] /Resources << /XObject << /Im0 5 0 R /Cycle 8 0 R >> >>", b"/Im0 Do"));
    objects.push(objects[2].clone());
    write(&fs, b"/in.pdf", &pdf(&objects));
    run(&fs, &["in.pdf", "--optimize-images", "out.pdf"]);
    assert!(run(&fs, &["out.pdf", "--show-object=5"]).contains("/DCTDecode"));
    assert!(run(&fs, &["out.pdf", "--show-object=8"]).contains("/Im0 5 0 R"));
    assert_eq!(run(&fs, &["out.pdf", "--show-npages"]), "2\n");
}

#[test]
fn qpdf_optimize_images_preserves_rgb_and_cmyk_samples() {
    let fs = MemoryVfs::new();
    for (color, pixel) in [
        ("/DeviceRGB", vec![64, 64, 64]),
        ("/DeviceCMYK", vec![64, 128, 192, 32]),
    ] {
        write(
            &fs,
            b"/in.pdf",
            &fixture(160, 160, 8, color, "", &pixel.repeat(160 * 160)),
        );
        run(&fs, &["in.pdf", "--optimize-images", "out.pdf"]);
        let jpeg = stream_string_to_bytes(&run(
            &fs,
            &["out.pdf", "--show-object=5", "--raw-stream-data"],
        ));
        let (_, decoded) = terminal_png_rust::jpeg::samples(
            &jpeg,
            1 << 20,
            terminal_png_rust::jpeg::Output::Pdf(None),
        )
        .unwrap();
        assert!(decoded.iter().all(|p| p[..pixel.len()] == pixel), "{color}");
    }
}

#[test]
fn qpdf_optimize_images_decodes_filter_chains_and_removes_old_parameters() {
    let fs = MemoryVfs::new();
    let samples = b"40".repeat(160 * 160);
    let encoded = [samples, vec![b'>']].concat();
    write(
        &fs,
        b"/in.pdf",
        &fixture(
            160,
            160,
            8,
            "/DeviceGray",
            "/Filter [/ASCIIHexDecode] /DecodeParms [null]",
            &encoded,
        ),
    );
    run(&fs, &["in.pdf", "--optimize-images", "out.pdf"]);
    let dict = run(&fs, &["out.pdf", "--show-object=5"]);
    assert!(dict.contains("/DCTDecode"));
    assert!(!dict.contains("/DecodeParms") && !dict.contains("/ASCIIHexDecode"));
    let jpeg = stream_string_to_bytes(&run(
        &fs,
        &["out.pdf", "--show-object=5", "--raw-stream-data"],
    ));
    let (_, decoded) = terminal_png_rust::jpeg::samples(
        &jpeg,
        1 << 20,
        terminal_png_rust::jpeg::Output::Pdf(None),
    )
    .unwrap();
    assert!(decoded.iter().all(|p| p[0] == 64));
}
