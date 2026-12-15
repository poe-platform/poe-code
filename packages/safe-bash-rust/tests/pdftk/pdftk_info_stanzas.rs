use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn document() -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R /PageLabels 7 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>",
        "<< /Length 19 >>\nstream\n0 0 50 50 re 0 g f\n\nendstream",
        "<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>",
        "<< /Title (Original chapter) /Parent 5 0 R /Dest [3 0 R /Fit] >>",
        "<< /Nums [0 << /S /D /P (Original label) /St 1 >>] >>",
        "<< /Title (Original title) /Author (Preserved author) /Count 42 /Flag true /Kind /Custom /Values [1 (two)] >>",
    ];
    let mut out = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let start = out.len();
    out.push_str("xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer << /Size 9 /Root 1 0 R /Info 8 0 R >>\nstartxref\n{start}\n%%EOF\n"
    ));
    out.into_bytes()
}

#[test]
fn pdftk_info_stanzas_apply_optional_markers_and_preserve_existing_objects() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    for operation in ["update_info", "update_info_utf8"] {
        for data in [
            "InfoKey: Title\nInfoValue: Updated title\n",
            "InfoBegin\nInfoKey: Title\nInfoValue: Updated title\n",
            "InfoKey: Title\nInfoValue: First title\nInfoValue: Ignored\nInfoKey: Title\nInfoValue: Updated title\nInfoValue: Also ignored\nInfoKey: CustomTicket\nInfoValue: 123\n",
            "InfoBegin\nInfoKey: Title\nInfoValue: First title\nInfoValue: Ignored\nInfoBegin\nInfoKey: Title\nInfoValue: Updated title\nInfoValue: Also ignored\nInfoBegin\nInfoKey: CustomTicket\nInfoValue: 123\n",
        ] {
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
            for expected in [
                "InfoKey: Title\nInfoValue: Updated title\n",
                "InfoKey: Author\nInfoValue: Preserved author\n",
                "BookmarkTitle: Original chapter\n",
                "PageLabelPrefix: Original label\n",
            ] {
                assert!(
                    report.stdout.contains(expected),
                    "{operation}: {data}: missing {expected} in {}",
                    report.stdout
                );
            }
            if data.contains("CustomTicket") {
                assert!(
                    report
                        .stdout
                        .contains("InfoKey: CustomTicket\nInfoValue: 123\n")
                );
            }
            let info = shell.exec("qpdf /out --show-object=8").unwrap();
            assert_eq!(info.exit_code, 0);
            for entry in [
                "/Count 42",
                "/Flag true",
                "/Kind /Custom",
                "/Values [ 1 (two) ]",
            ] {
                assert!(
                    info.stdout.contains(entry),
                    "missing {entry} in {}",
                    info.stdout
                );
            }
            for object in ["1", "2", "3", "4 --filtered-stream-data", "5", "6", "7"] {
                let before = shell
                    .exec(&format!("qpdf /in --show-object={object}"))
                    .unwrap();
                let after = shell
                    .exec(&format!("qpdf /out --show-object={object}"))
                    .unwrap();
                assert_eq!((before.exit_code, after.exit_code), (0, 0));
                assert_eq!(before.stdout, after.stdout, "object {object}");
            }
        }
    }
}

#[test]
fn pdftk_info_keys_flush_bookmark_label_and_page_media_stanzas() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    let data = "BookmarkBegin\nBookmarkTitle: Chapter\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n\
                InfoKey: Title\nInfoValue: New title\n\
                PageLabelBegin\nPageLabelPrefix: Appendix\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\n\
                InfoKey: Subject\nInfoValue: New subject\n\
                PageMediaBegin\nPageMediaNumber: 1\nPageMediaRotation: 90\n\
                InfoKey: Creator\nInfoValue: New creator\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/info",
        data.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftk /in update_info_utf8 /info output /out")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
    assert_eq!(report.exit_code, 0);
    for expected in [
        "InfoKey: Title\nInfoValue: New title\n",
        "InfoKey: Subject\nInfoValue: New subject\n",
        "InfoKey: Creator\nInfoValue: New creator\n",
        "BookmarkTitle: Chapter\n",
        "PageLabelPrefix: Appendix\n",
        "PageMediaRotation: 90\n",
    ] {
        assert!(
            report.stdout.contains(expected),
            "missing {expected} in {}",
            report.stdout
        );
    }
}
