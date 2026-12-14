use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

#[test]
fn pdftk_requires_an_output_and_rejects_replacing_its_input() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = include_bytes!("../fixtures/dashed.pdf");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        input,
        &Default::default(),
    ))
    .unwrap();
    for args in ["", "cat", "output", "rotate 1east"] {
        let result = shell.exec(&format!("pdftk /in {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "Error: Missing output filename.\n");
    }
    let result = shell.exec("pdftk /in output /in").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("matches an input filename"));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
        input
    );
    let result = shell.exec("pdftk /in output -").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.starts_with("%PDF-"));
}

#[test]
fn pdftk_rejects_invalid_ranges_without_changing_the_output() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../fixtures/dashed.pdf"),
        &Default::default(),
    ))
    .unwrap();
    shell.exec("printf keep > /out").unwrap();
    for op in ["cat", "shuffle", "rotate"] {
        for range in ["2", "1-2", "r2", "0", "bad", "1-", "1evenodd"] {
            let result = shell
                .exec(&format!("pdftk /in {op} {range} output /out"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{op} {range}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("Error: "));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"keep"
            );
        }
        let result = shell
            .exec(&format!("pdftk /in {op} 4294967296 output /out"))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(
            result
                .stderr
                .starts_with("Error: Range start page number exceeds size of PDF\n"),
            "{op}: {result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"keep"
        );
    }
}

#[test]
fn pdftk_encryption_denies_permissions_unless_granted() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../fixtures/dashed.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftk /in output /out user_pw reader owner_pw owner")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell
        .exec("qpdf /out --password=reader --show-encryption")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains("P = -3904\n"), "{}", result.stdout);
}

#[test]
fn pdftk_preserves_symbol_fonts_builtin_encodings() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../fixtures/dashed.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("printf 'name=abc' > /data; pdftk /in fill_form /data output /form")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    for (font, value) in [
        ("Helvetica", "abc"),
        ("Symbol", "αβγ"),
        ("ZapfDingbats", " "),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/data",
            format!(
                "<xfdf><fields><field name=\"name\"><value>{value}</value></field></fields></xfdf>"
            )
            .as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "pdftk /form fill_form /data output /out replacement_font /{font} uncompress"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{font}: {result:?}");
        let bytes =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        let pdf = String::from_utf8_lossy(&bytes);
        let marker = format!("/BaseFont /{font}\n");
        let dictionary = pdf
            .rsplit_once(&marker)
            .unwrap()
            .1
            .split("\n>>")
            .next()
            .unwrap();
        assert_eq!(
            dictionary.contains("/Encoding /WinAnsiEncoding"),
            font == "Helvetica",
            "{font}: {dictionary}"
        );
    }
}
