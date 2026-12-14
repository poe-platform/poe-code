use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn pdftk_update_encoding_preserves_literal_entities_and_nested_bookmarks() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../fixtures/dashed.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let literal = "&#65; &#x1F600; &amp; &apos; &#38;#66; Łódź 中文 😀";
    for (operation, expected) in [
        ("update_info_utf8", literal),
        ("update_info", "A 😀 & ' &#66; Łódź 中文 😀"),
    ] {
        let literal = if operation.ends_with("_utf8") {
            literal
        } else {
            "&#65; &#x1F600; &#38; &#39; &#38;#66; Łódź 中文 😀"
        };
        let data = format!(
            "InfoBegin\nInfoKey: Title\nInfoValue: Invoice {literal}\n\
             InfoBegin\nInfoKey: Custom&#65;\nInfoValue: {literal}\n\
             BookmarkBegin\nBookmarkTitle: Guide {literal}\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n\
             BookmarkBegin\nBookmarkTitle: Child {literal}\nBookmarkLevel: 2\nBookmarkPageNumber: 1\n\
             PageLabelBegin\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelPrefix: {literal}\n"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/info",
            data.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("pdftk /in {operation} /info output /out"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
        assert_eq!(report.exit_code, 0);
        for line in [
            format!("InfoValue: Invoice {expected}\n"),
            format!("BookmarkTitle: Guide {expected}\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n"),
            format!("BookmarkTitle: Child {expected}\nBookmarkLevel: 2\nBookmarkPageNumber: 1\n"),
            format!("PageLabelPrefix: {expected}\n"),
            format!(
                "InfoKey: {}\nInfoValue: {expected}\n",
                if operation.ends_with("_utf8") {
                    "Custom&#65;"
                } else {
                    "CustomA"
                }
            ),
        ] {
            assert!(
                report.stdout.contains(&line),
                "{operation}: missing {line} in {}",
                report.stdout
            );
        }
        assert!(report.stdout.contains("NumberOfPages: 1\n"));
        // ASCII named entity/report escaping parity is covered separately.
        if operation.ends_with("_utf8") {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/report",
                report.stdout.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec("pdftk /out update_info_utf8 /report output /again")
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(
                shell.exec("pdftk /again dump_data_utf8").unwrap().stdout,
                report.stdout
            );
        }
    }
}
