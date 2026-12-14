use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const RGB: &[u8] = include_bytes!("fixtures/indexed/rgb-control.pdf");
const INDEXED: &[u8] = include_bytes!("fixtures/indexed/indexed-8bit.pdf");

#[test]
fn indexed_listing_preserves_source_color_components_and_bit_depth() {
    for (pdf, color, components, bits) in [
        (RGB, "rgb", "3", "8"),
        (INDEXED, "index", "1", "8"),
        (
            include_bytes!("fixtures/indexed/indirect-string.pdf").as_slice(),
            "index",
            "1",
            "8",
        ),
        (
            include_bytes!("fixtures/indexed/stream.pdf").as_slice(),
            "index",
            "1",
            "8",
        ),
        (
            include_bytes!("fixtures/indexed/resource.pdf").as_slice(),
            "index",
            "1",
            "8",
        ),
        (
            include_bytes!("fixtures/indexed/indexed-1bit.pdf").as_slice(),
            "index",
            "1",
            "1",
        ),
        (
            include_bytes!("fixtures/indexed/packed-2.pdf").as_slice(),
            "index",
            "1",
            "2",
        ),
        (
            include_bytes!("fixtures/indexed/packed-4.pdf").as_slice(),
            "index",
            "1",
            "4",
        ),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        let result = try_run_archive_command(
            "pdfimages",
            &["-list", "/in.pdf"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fuse,
            &Default::default(),
        )
        .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let rows: Vec<_> = result.stdout.lines().skip(2).collect();
        assert_eq!(rows.len(), 1, "{color}/{bits}: {}", result.stdout);
        let fields: Vec<_> = rows[0].split_whitespace().collect();
        assert_eq!(&fields[5..8], &[color, components, bits]);
    }
}

#[test]
fn indexed_extraction_matches_rgb_pixels_for_direct_and_indirect_palettes() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    let run = |args: &[&str]| {
        try_run_archive_command(
            "pdfimages",
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            "",
            "/",
            &Default::default(),
            &fuse,
            &Default::default(),
        )
        .unwrap()
    };
    for (flag, ext) in [("-png", "png"), ("-tiff", "tif"), ("-p", "ppm")] {
        let output = if flag == "-p" {
            format!("/out-001-000.{ext}")
        } else {
            format!("/out-000.{ext}")
        };
        let mut expected = None;
        for pdf in [
            RGB,
            INDEXED,
            include_bytes!("fixtures/indexed/indirect-string.pdf").as_slice(),
            include_bytes!("fixtures/indexed/stream.pdf").as_slice(),
            include_bytes!("fixtures/indexed/resource.pdf").as_slice(),
            include_bytes!("fixtures/indexed/indexed-1bit.pdf").as_slice(),
            include_bytes!("fixtures/indexed/decode-domain.pdf").as_slice(),
        ] {
            run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(
                &fuse,
                output.as_bytes(),
                b"existing",
                &Default::default(),
            ))
            .unwrap();
            let result = run(&[flag, "-print-filenames", "/in.pdf", "/out"]);
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, format!("{output}\n"));
            let bytes = run_fuse_future(read_fuse_file(
                &fuse,
                output.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            if let Some(expected) = &expected {
                assert_eq!(&bytes, expected, "{flag}");
            } else {
                if ext == "ppm" {
                    // Poppler's eight-bit Indexed baseline: red, blue, blue, red.
                    assert_eq!(bytes, b"P6\n2 2\n255\n\xff\0\0\0\0\xff\0\0\xff\xff\0\0");
                }
                expected = Some(bytes);
            }
        }
    }
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/in.pdf",
        include_bytes!("fixtures/indexed/decode-1.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let result = run(&["/in.pdf", "/reverse"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fuse,
            b"/reverse-000.ppm",
            &Default::default()
        ))
        .unwrap(),
        b"P6\n2 2\n255\n\0\0\xff\xff\0\0\xff\0\0\0\0\xff"
    );
}

#[test]
fn indexed_image_between_rgb_images_keeps_listing_and_output_numbers() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    let run = |command: &str, args: &[&str]| {
        try_run_archive_command(
            command,
            &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
            "",
            "/",
            &Default::default(),
            &fuse,
            &Default::default(),
        )
        .unwrap()
    };
    for (path, pdf) in [("/rgb.pdf", RGB), ("/indexed.pdf", INDEXED)] {
        run_fuse_future(write_fuse_file(
            &fuse,
            path.as_bytes(),
            pdf,
            &Default::default(),
        ))
        .unwrap();
    }
    let merged = run(
        "qpdf",
        &[
            "--empty",
            "--pages",
            "/rgb.pdf",
            "1",
            "/indexed.pdf",
            "1",
            "/rgb.pdf",
            "1",
            "--",
            "/in.pdf",
        ],
    );
    assert_eq!(merged.exit_code, 0, "{}", merged.stderr);
    let listed = run("pdfimages", &["-list", "/in.pdf"]);
    assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
    let rows: Vec<_> = listed
        .stdout
        .lines()
        .skip(2)
        .map(|s| s.split_whitespace().collect::<Vec<_>>())
        .collect();
    assert_eq!(rows.len(), 3);
    for (row, number) in rows.iter().zip(["0", "1", "2"]) {
        assert_eq!(row[1], number);
    }
    assert_eq!(rows[1][5], "index");
    for (flag, ext) in [("-png", "png"), ("-tiff", "tif")] {
        let result = run("pdfimages", &[flag, "-print-filenames", "/in.pdf", "/out"]);
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            format!("/out-000.{ext}\n/out-001.{ext}\n/out-002.{ext}\n")
        );
        let first = run_fuse_future(read_fuse_file(
            &fuse,
            format!("/out-000.{ext}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for number in [1, 2] {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fuse,
                    format!("/out-{number:03}.{ext}").as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                first
            );
        }
    }
}

#[test]
fn invalid_palettes_and_exhausted_budgets_preserve_existing_destinations() {
    for (pdf, limits, cancelled) in [
        (
            include_bytes!("fixtures/indexed/bad-short.pdf").as_slice(),
            ShellLimits::default(),
            false,
        ),
        (
            INDEXED,
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            false,
        ),
        (INDEXED, ShellLimits::default(), true),
    ] {
        for (flag, ext) in [("-png", "png"), ("-tiff", "tif")] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let path = format!("/out-000.{ext}");
            run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
            run_fuse_future(write_fuse_file(
                &fuse,
                path.as_bytes(),
                b"existing",
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::new(limits.clone(), None);
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                "pdfimages",
                &[flag, "-print-filenames", "/in.pdf", "/out"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0);
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                    .unwrap(),
                b"existing"
            );
        }
    }
}

#[test]
fn packed_indexed_extraction_preserves_row_padding_and_palette_order() {
    for pdf in [
        include_bytes!("fixtures/indexed/packed-2.pdf").as_slice(),
        include_bytes!("fixtures/indexed/packed-4.pdf").as_slice(),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        let result = try_run_archive_command(
            "pdfimages",
            &["/in.pdf", "/out"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fuse,
            &Default::default(),
        )
        .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let bytes =
            run_fuse_future(read_fuse_file(&fuse, b"/out-000.ppm", &Default::default())).unwrap();
        let mut expected = b"P6\n3 2\n255\n".to_vec();
        expected.extend(
            [
                [255, 0, 0],
                [0, 255, 0],
                [0, 0, 255],
                [255, 255, 255],
                [0, 0, 255],
                [0, 255, 0],
            ]
            .into_iter()
            .flatten(),
        );
        assert_eq!(bytes, expected);
    }
}
