use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn images_break_flowing_lines_only() {
    // Poppler 24.02 emits <img .../><br/> followed by Picture label<br/>.
    let pdf = include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/html-natural-image-size.pdf");
    for flag in ["", "-dataurls", "-i", "-xml", "-s"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "pdftohtml -noframes -zoom 1 {flag} /input.pdf /out"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let output = if flag == "-xml" {
            b"/out.xml".as_slice()
        } else {
            b"/out.html".as_slice()
        };
        let html = String::from_utf8(
            run_fuse_future(read_fuse_file(&fs.fuse(), output, &Default::default())).unwrap(),
        )
        .unwrap();
        assert!(html.contains("Picture label"), "{html}");
        if flag == "-i" {
            assert!(!html.contains("<img"), "{html}");
            assert_eq!(html.matches("<br/>").count(), 1, "{html}");
        } else {
            let start = html
                .find(if flag == "-xml" { "<image " } else { "<img " })
                .unwrap();
            let image = &html[start..];
            let after_image = &image[image.find("/>").unwrap() + 2..];
            assert_eq!(
                after_image.starts_with("<br/>"),
                flag.is_empty() || flag == "-dataurls",
                "{html}"
            );
            assert!(after_image.contains("Picture label"), "{html}");
            if flag.is_empty() || flag == "-dataurls" {
                assert!(
                    after_image.starts_with("<br/>\nPicture label<br/>"),
                    "{html}"
                );
            }
            if flag != "-dataurls" {
                let name = if flag == "-s" {
                    "out001.png"
                } else {
                    "out-1_1.png"
                };
                assert!(html.contains(&format!("src=\"{name}\"")), "{html}");
                assert!(
                    !run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        format!("/{name}").as_bytes(),
                        &Default::default()
                    ))
                    .unwrap()
                    .is_empty()
                );
            }
        }
    }
}
