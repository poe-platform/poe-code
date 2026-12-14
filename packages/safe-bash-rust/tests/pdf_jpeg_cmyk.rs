use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn patches() -> Vec<u8> {
    let stream = "1 0 0 rg 0 30 40 30 re f 0 1 0 rg 40 30 40 30 re f 0 0 1 rg 0 0 40 30 re f 0.5 g 40 0 40 30 re f";
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 60] /Contents 4 0 R >>",
        &contents,
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    out.into_bytes()
}

fn render(
    fs: &MemoryVfs,
    mode: &str,
    dpi: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let args = format!("{mode} -singlefile {dpi} /input.pdf /out")
        .split_whitespace()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    try_run_archive_command(
        "pdftoppm",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
}

fn segment(bytes: &[u8], marker: u8) -> &[u8] {
    let mut at = 2;
    while at < bytes.len() {
        assert_eq!(bytes[at], 255);
        let len = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if bytes[at + 1] == marker {
            return &bytes[at + 4..at + 2 + len];
        }
        assert_ne!(bytes[at + 1], 0xda, "missing marker {marker:x}");
        at += 2 + len;
    }
    panic!("missing marker {marker:x}")
}

#[test]
fn jpeg_cmyk_components_colors_and_asymmetric_density() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &patches(),
        &Default::default(),
    ))
    .unwrap();
    for (dpi, width, height, density) in [
        ("-r 72", 80, 60, [0, 72, 0, 72]),
        ("-rx 100 -ry 200", 112, 167, [0, 100, 0, 200]),
    ] {
        for (mode, components) in [("-jpegcmyk", 4), ("-jpeg", 3)] {
            let result = render(
                &fs,
                mode,
                dpi,
                &ExecutionBudget::new(Default::default(), None),
            );
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default()))
                    .unwrap();
            let sof = segment(&bytes, 0xc0);
            assert_eq!(sof[5], components, "{mode} {dpi}");
            assert_eq!(&segment(&bytes, 0xe0)[8..12], &density);
            if components == 4 {
                assert_eq!(segment(&bytes, 0xee), b"Adobe\0d\0\0\0\0\0");
            }
            let image = terminal_png_rust::jpeg::decode(&bytes, 1_000_000).unwrap();
            assert_eq!((image.width, image.height), (width, height));
            for (x, y, expected) in [
                (width / 4, height / 4, [255, 0, 0]),
                (3 * width / 4, height / 4, [0, 255, 0]),
                (width / 4, 3 * height / 4, [0, 0, 255]),
                (3 * width / 4, 3 * height / 4, [128, 128, 128]),
            ] {
                let actual = image.pixels[y * width + x];
                for c in 0..3 {
                    assert!(
                        actual[c].abs_diff(expected[c]) <= 3,
                        "{mode} {dpi}: {actual:?} != {expected:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn jpeg_cmyk_limits_and_cancellation_preserve_destination() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &patches(),
        &Default::default(),
    ))
    .unwrap();
    for (input, output, memory, cancelled) in [
        (usize::MAX, 8, usize::MAX, false),
        (1024, usize::MAX, usize::MAX, false),
        (usize::MAX, usize::MAX, 8, false),
        (usize::MAX, usize::MAX, usize::MAX, true),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.jpg",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: input,
                max_output_bytes: output,
                max_memory_bytes: memory,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = render(&fs, "-jpegcmyk", "-r 72", &budget);
        assert_ne!(result.exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
