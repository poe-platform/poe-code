use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn document() -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 200] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 101 201] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 102 202] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 103 203] >>",
        "<< /First 8 0 R /Last 8 0 R /Count 1 >>",
        "<< /Title (Untouched bookmark) /Parent 7 0 R /Dest [3 0 R /Fit] >>",
        "<< /Author (Untouched) /Count 42 /Flag true >>",
    ];
    let mut pdf = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let start = pdf.len();
    pdf.push_str("xref\n0 10\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer << /Size 10 /Root 1 0 R /Info 9 0 R >>\nstartxref\n{start}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[test]
fn pdftk_label_updates_sort_keys_and_keep_the_last_stanza() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    let first = (1, 1, "FIRST-");
    let third = (3, 7, "THIRD-");
    let last = (3, 9, "LAST-");
    for records in [
        vec![third, first, last],
        vec![third, first],
        vec![first, third, last],
        vec![first, third],
    ] {
        let expected_last = if records.contains(&last) { last } else { third };
        let data = records.iter().map(|(index, start, prefix)| format!(
            "PageLabelBegin\nPageLabelNewIndex: {index}\nPageLabelStart: {start}\nPageLabelPrefix: {prefix}\nPageLabelNumStyle: DecimalArabicNumerals\n"
        )).collect::<String>();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/info",
            data.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for operation in ["update_info", "update_info_utf8"] {
            let result = shell
                .exec(&format!("pdftk /in {operation} /info output /out"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let text = String::from_utf8_lossy(&output);
            // Check serialized keys directly; a report/viewer can hide duplicates.
            let nums = text
                .split_once("/Nums [")
                .unwrap()
                .1
                .split_once(']')
                .unwrap()
                .0;
            let mut keys = Vec::new();
            let mut remaining = nums;
            while let Some((index, value)) = remaining.split_once("<<") {
                keys.push(index.trim().parse::<usize>().unwrap());
                remaining = value.split_once(">>").unwrap().1;
            }
            assert_eq!(keys, [0, 2], "{operation}: {nums}");
            assert!(
                nums.contains(&format!("/P ({})", expected_last.2)),
                "{nums}"
            );
            assert!(nums.contains(&format!("/St {}", expected_last.1)), "{nums}");
            assert!(text.contains("/Count 42"));
            assert!(text.contains("/Flag true"));
            let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
            assert_eq!(report.exit_code, 0);
            assert!(report.stdout.contains("NumberOfPages: 4\n"));
            assert!(report.stdout.contains("InfoValue: Untouched\n"));
            assert!(report.stdout.contains(
                "BookmarkTitle: Untouched bookmark\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n"
            ));
            assert_eq!(report.stdout.matches("PageLabelBegin\n").count(), 2);
            for i in 0..4 {
                assert!(report.stdout.contains(&format!(
                    "PageMediaDimensions: {} {}\n",
                    100 + i,
                    200 + i
                )));
            }
        }
    }
}
