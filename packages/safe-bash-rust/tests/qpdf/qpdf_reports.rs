use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn inspection_reports_combine_in_qpdf_order() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/qpdf-report-widgets.pdf"),
        &Default::default(),
    ))
    .unwrap();
    // QPDF 11.9 emits these reports in this order, regardless of argument order.
    let flags = [
        "--check",
        "--show-npages",
        "--show-encryption",
        "--show-linearization",
        "--show-xref",
        "--show-object=1",
        "--show-pages",
        "--list-attachments",
    ];
    let mut expected = String::new();
    for flag in flags {
        let result = shell.exec(&format!("qpdf /in.pdf {flag}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flag}"
        );
        assert!(!result.stdout.is_empty(), "{flag}");
        expected.push_str(&result.stdout);
    }
    for arguments in [
        flags.join(" "),
        flags.into_iter().rev().collect::<Vec<_>>().join(" "),
        format!("{} --show-pages --show-xref", flags.join(" ")),
    ] {
        let result = shell.exec(&format!("qpdf /in.pdf {arguments}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stderr.as_str(),
                result.stdout.as_str()
            ),
            (0, "", expected.as_str()),
            "{arguments}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stream_reports_reserve_stdout_without_mixing_text_into_the_bytes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/qpdf-report-widgets.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let pages = shell.exec("qpdf /in.pdf --show-pages").unwrap().stdout;
    let count = shell.exec("qpdf /in.pdf --show-npages").unwrap().stdout;
    for flag in [
        "--raw-stream-data",
        "--filtered-stream-data",
        "--raw-stream-data --filtered-stream-data",
    ] {
        let stream = shell
            .exec(&format!("qpdf /in.pdf --show-object=4 {flag}"))
            .unwrap();
        assert_eq!((stream.exit_code, stream.stderr.as_str()), (0, ""));
        let combined = shell
            .exec(&format!("qpdf /in.pdf --show-object=4 {flag} --show-pages"))
            .unwrap();
        assert_eq!(
            (
                combined.exit_code,
                combined.stdout.as_str(),
                combined.stderr.as_str()
            ),
            (0, stream.stdout.as_str(), pages.as_str())
        );
        let conflict = shell
            .exec(&format!(
                "qpdf /in.pdf --show-npages --show-object=4 {flag} --show-pages"
            ))
            .unwrap();
        assert_eq!(
            (
                conflict.exit_code,
                conflict.stdout.as_str(),
                conflict.stderr.as_str()
            ),
            (
                2,
                count.as_str(),
                "qpdf: QPDFLogger: called setSave on standard output after standard output has already been used\n"
            )
        );
    }
    let object = shell.exec("qpdf /in.pdf --show-object=1").unwrap().stdout;
    let plain = shell
        .exec("qpdf /in.pdf --show-npages --show-object=1 --raw-stream-data --show-pages")
        .unwrap();
    assert_eq!(
        (plain.exit_code, plain.stdout, plain.stderr),
        (0, format!("{count}{object}{pages}"), String::new())
    );
    let missing = shell
        .exec("qpdf /in.pdf --show-npages --show-pages --show-attachment=missing")
        .unwrap();
    assert_eq!(
        (missing.exit_code, missing.stdout.as_str(), missing.stderr),
        (
            2,
            "",
            format!("{count}{pages}qpdf: attachment missing not found\n")
        )
    );
}
