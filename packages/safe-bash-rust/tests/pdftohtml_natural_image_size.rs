use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn flowing_html_preserves_natural_image_size() {
    // Recorded Poppler 24.02 behavior: no dimensions on the img tag, despite
    // placing the 16x16 JPEG in a 48x48 point rectangle in the source PDF.
    for ignore in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            include_bytes!(
                "../../safe-bash-command-pdftotext/src/fixtures/html-natural-image-size.pdf"
            ),
            &Default::default(),
        ))
        .unwrap();
        let flags = if ignore { "-i" } else { "" };
        let result = shell
            .exec(&format!(
                "pdftohtml -noframes -zoom 1 {flags} input.pdf out"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let html = String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/out.html",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        assert!(html.contains("Picture label"), "{html}");
        let mut names: Vec<_> = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
            .unwrap()
            .into_iter()
            .map(|entry| entry.name)
            .collect();
        names.sort();
        assert_eq!(
            names,
            if ignore {
                vec![b"dev".to_vec(), b"input.pdf".to_vec(), b"out.html".to_vec()]
            } else {
                vec![
                    b"dev".to_vec(),
                    b"input.pdf".to_vec(),
                    b"out-1_1.png".to_vec(),
                    b"out.html".to_vec(),
                ]
            }
        );
        if ignore {
            assert!(!html.contains("<img"), "{html}");
            continue;
        }
        assert!(html.contains("<img src=\"out-1_1.png\"/>"), "{html}");
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/out-1_1.png",
            &Default::default(),
        ))
        .unwrap();
        let image = terminal_png_rust::png::decode(&bytes, 4096).unwrap();
        assert_eq!((image.width, image.height), (16, 16));
        let colors = [
            [220, 20, 30, 255],
            [19, 180, 40, 255],
            [30, 50, 209, 255],
            [240, 199, 19, 255],
        ];
        for (index, pixel) in image.pixels.iter().enumerate() {
            assert_eq!(*pixel, colors[(index / 16 / 8) * 2 + index % 16 / 8]);
        }
    }
}
