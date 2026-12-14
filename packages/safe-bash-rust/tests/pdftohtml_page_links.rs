use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn annotation_links_follow_output_files_and_page_selection() {
    for mode in ["complex", "single", "noframes", "simple"] {
        for (first, last) in [(1, 2), (1, 1), (2, 2)] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/html-page-links.pdf"), &Default::default())).unwrap();
            let flags = match mode {
                "complex" => "-c",
                "single" => "-s -noframes",
                "noframes" => "-c -noframes",
                _ => "",
            };
            let result = shell.exec(&format!("mkdir /exports; pdftohtml {flags} -i -q -zoom 1 -f {first} -l {last} /in.pdf '/exports/custom & report.html'")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(!result.used_typescript_bridge);
            for page in first..=last {
                let suffix = if mode == "complex" { format!("-{page}") } else if mode == "simple" { "s".into() } else { String::new() };
                let path = format!("/exports/custom & report{suffix}.html");
                let output = String::from_utf8(run_fuse_future(read_fuse_file(&fs.fuse(), path.as_bytes(), &Default::default())).unwrap()).unwrap();
                let target = 3 - page;
                assert!(output.contains(&format!("PAGE{page}LINK")), "{output}");
                if target < first || target > last {
                    assert!(!output.contains("<a href="), "{mode}: {output}");
                } else {
                    let href = if mode == "complex" { format!("custom &amp; report-{target}.html") } else { format!("#page{target}") };
                    assert!(output.contains(&format!("<a href=\"{href}\">PAGE{page}LINK</a>")), "{mode}: {output}");
                }
            }
            if mode == "complex" || mode == "simple" {
                let index = String::from_utf8(run_fuse_future(read_fuse_file(&fs.fuse(), b"/exports/custom & report_ind.html", &Default::default())).unwrap()).unwrap();
                let frames = String::from_utf8(run_fuse_future(read_fuse_file(&fs.fuse(), b"/exports/custom & report.html", &Default::default())).unwrap()).unwrap();
                assert!(frames.contains("src=\"custom &amp; report_ind.html\""), "{frames}");
                for page in 1..=2 {
                    let target = if mode == "complex" { format!("custom &amp; report-{page}.html") } else { format!("custom &amp; reports.html#{page}") };
                    assert_eq!(index.contains(&format!("href=\"{target}\"")), page >= first && page <= last, "{index}");
                    if mode == "complex" {
                        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), format!("/exports/custom & report-{page}.html").as_bytes(), &Default::default())).is_ok(), page >= first && page <= last);
                    }
                }
            }
        }
    }
}
