use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn inline_lzw_listing_counts_consumed_bytes_and_preserves_pixels() {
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
    for (pdf, rows) in [
        (
            include_bytes!("fixtures/inline-lzw-one-pixel.pdf").as_slice(),
            vec![
                "   1     0 image       1     1  gray    1   8  image  no   [inline]       3    72    3B 300%",
            ],
        ),
        (
            include_bytes!("../../safe-bash-e2e/fixtures/inline-lzw.pdf").as_slice(),
            vec![
                "   1     0 image      22     1  gray    1   8  image  no   [inline]     132    10   26B 118%",
                "   1     1 image      22     1  gray    1   8  image  no   [inline]     218     9   26B 118%",
            ],
        ),
    ] {
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        let listed = run(&["-list", "in.pdf"]);
        assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
        assert!(listed.stderr.is_empty());
        assert_eq!(listed.stdout.lines().skip(2).collect::<Vec<_>>(), rows);
        let extracted = run(&["in.pdf", "image"]);
        assert_eq!(
            (
                extracted.exit_code,
                extracted.stdout.as_str(),
                extracted.stderr.as_str()
            ),
            (0, "", "")
        );
        for i in 0..rows.len() {
            let pixels = run_fuse_future(read_fuse_file(
                &fuse,
                format!("/image-{i:03}.ppm").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            if rows.len() == 1 {
                assert_eq!(pixels, b"P6\n1 1\n255\n\0\0\0");
            } else {
                let mut expected = b"P6\n22 1\n255\n".to_vec();
                for sample in [
                    0, 0, 0, 0, 0, 0, 0, 0, 129, 42, 146, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                ] {
                    expected.extend([sample; 3]);
                }
                assert_eq!(pixels, expected);
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
            pdf
        );
    }
}
