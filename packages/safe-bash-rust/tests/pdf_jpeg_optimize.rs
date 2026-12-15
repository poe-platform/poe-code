use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn patches() -> Vec<u8> {
    let mut stream = String::new();
    for y in 0..6 {
        for x in 0..8 {
            let r = f64::from((x * 37 + y * 17) % 256) / 255.;
            let g = f64::from((x * 11 + y * 53) % 256) / 255.;
            let b = f64::from((x * 73 + y * 29) % 256) / 255.;
            stream.push_str(&format!("{r} {g} {b} rg {} {} 4 4 re f\n", x * 4, y * 4));
        }
    }
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 24] /Contents 4 0 R >>",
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
fn requested_huffman_optimization_preserves_samples() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &patches(),
        &Default::default(),
    ))
    .unwrap();
    for command in ["pdftoppm", "pdftocairo"] {
        for mode in [
            "",
            "-gray",
            if command == "pdftoppm" {
                "-jpegcmyk"
            } else {
                "-jpeg"
            },
        ] {
            for progressive in ["n", "y"] {
                let render = |optimize: &str| {
                    let args = format!("-jpeg {mode} -r 72 -singlefile -jpegopt quality=90,progressive={progressive}{optimize} /input.pdf /out")
                    .split_whitespace().map(str::to_owned).collect::<Vec<_>>();
                    let result = try_run_archive_command(
                        command,
                        &args,
                        "",
                        "/",
                        &Default::default(),
                        &fs.fuse(),
                        &ExecutionBudget::new(Default::default(), None),
                    )
                    .unwrap();
                    assert_eq!(result.exit_code, 0, "{}", result.stderr);
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default()))
                        .unwrap()
                };
                let baseline = render(",optimize=n");
                let optimized = render(",optimize=y");
                assert_ne!(segment(&optimized, 0xc4), segment(&baseline, 0xc4));
                assert!(optimized.len() < baseline.len());
                let expected = terminal_png_rust::jpeg::decode(&baseline, 1_000_000).unwrap();
                let actual = terminal_png_rust::jpeg::decode(&optimized, 1_000_000).unwrap();
                assert_eq!((actual.width, actual.height), (32, 24));
                assert_eq!(actual.pixels, expected.pixels);
                assert_eq!(render(""), baseline);
                assert_eq!(render(",optimize=y,optimize=n"), baseline);
            }
        }
    }
}

#[test]
fn optimized_output_limits_and_cancellation_preserve_destination() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &patches(),
        &Default::default(),
    ))
    .unwrap();
    for command in ["pdftoppm", "pdftocairo"] {
        for progressive in ["n", "y"] {
            for (output, memory, cancelled) in [
                (8, usize::MAX, false),
                (usize::MAX, 8, false),
                (usize::MAX, usize::MAX, true),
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
                        max_output_bytes: output,
                        max_memory_bytes: memory,
                        ..Default::default()
                    },
                    None,
                );
                if cancelled {
                    budget.cancel_token.cancel();
                }
                let args = format!("-jpeg -r 72 -singlefile -jpegopt optimize=y,progressive={progressive} /input.pdf /out")
                    .split_whitespace().map(str::to_owned).collect::<Vec<_>>();
                let result = try_run_archive_command(
                    command,
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &budget,
                )
                .unwrap();
                assert_ne!(result.exit_code, 0);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.jpg", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
        }
    }
}
