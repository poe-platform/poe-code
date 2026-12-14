use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn document(offset: usize, labels: bool) -> Vec<u8> {
    let labels = if labels {
        "/PageLabels << /Kids [3 0 R] >>".to_string()
    } else {
        String::new()
    };
    let mut bodies = vec![
        format!("<< /Type /Catalog /Pages 2 0 R {labels} >>"),
        "<< /Type /Pages /Kids [4 0 R 5 0 R 6 0 R 7 0 R 8 0 R] /Count 5 >>".into(),
        format!(
            "<< /Nums [0 << /S /D /P (A-) /St {} >> 1 << /S /r /P (B-) /St {} >> 3 << /P (Appendix) >> 4 << /S /A /St {} >>] >>",
            3 + offset,
            9 + offset,
            27 + offset
        ),
    ];
    for page in 0..5 {
        bodies.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} 200] >>",
            100 + offset + page
        ));
    }
    bodies.push("<< /Author (Preserved author) >>".into());
    let mut pdf = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (index, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{body}\nendobj\n", index + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 10\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer << /Size 10 /Root 1 0 R /Info 9 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[test]
fn pdftk_assembly_preserves_effective_source_labels() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, offset, labels) in [
        (b"/a".as_slice(), 0, true),
        (b"/b", 10, true),
        (b"/c", 20, false),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &document(offset, labels),
            &Default::default(),
        ))
        .unwrap();
    }
    let cases: &[(&str, &[usize])] = &[
        ("A=/a B=/b cat", &[0, 1, 2, 3, 4, 10, 11, 12, 13, 14]),
        ("A=/a cat A2-3", &[1, 2]),
        ("A=/a cat Aend-1", &[4, 3, 2, 1, 0]),
        ("/a cat 2 1 1", &[1, 0, 0]),
        ("A=/a B=/b cat A2-3 B2-3 A3", &[1, 2, 11, 12, 2]),
        ("A=/a B=/b shuffle A2-1 B1-2", &[1, 10, 0, 11]),
        ("A=/a B=/b C=/c cat A2 C2-3 B3", &[1, 21, 22, 12]),
    ];
    for (args, pages) in cases {
        let result = shell.exec(&format!("pdftk {args} output /out")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        let text = String::from_utf8_lossy(&output);
        // Inspect serialized pairs directly so duplicate or out-of-range indices cannot hide in a report.
        let nums = text
            .split_once("/Nums [")
            .expect("page labels")
            .1
            .split_once(']')
            .unwrap()
            .0;
        let mut pairs = Vec::new();
        let mut remaining = nums;
        while let Some((index, value)) = remaining.split_once("<<") {
            let (label, rest) = value.split_once(">>").unwrap();
            pairs.push((index.trim().parse::<usize>().unwrap(), label));
            remaining = rest;
        }
        assert_eq!(
            pairs.iter().map(|(index, _)| *index).collect::<Vec<_>>(),
            (0..pages.len()).collect::<Vec<_>>(),
            "{args}"
        );
        for ((_, label), source) in pairs.iter().zip(*pages) {
            let page = source % 10;
            let offset = source - page;
            let (style, prefix, start) = if offset == 20 {
                ("D", "", page + 1)
            } else if page == 0 {
                ("D", "A-", 3 + offset)
            } else if page < 3 {
                ("r", "B-", 8 + offset + page)
            } else if page == 3 {
                ("", "Appendix", 0)
            } else {
                ("A", "", 27 + offset)
            };
            if style.is_empty() {
                assert!(!label.contains("/S "), "{args}: {label}");
            } else {
                assert!(label.contains(&format!("/S /{style}")), "{args}: {label}");
                assert!(label.contains(&format!("/St {start}")), "{args}: {label}");
            }
            if !prefix.is_empty() {
                assert!(label.contains(&format!("/P ({prefix})")), "{args}: {label}");
            }
        }
        let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
        assert_eq!(report.exit_code, 0);
        assert!(report.stdout.contains("InfoValue: Preserved author\n"));
        let widths: Vec<_> = report
            .stdout
            .lines()
            .filter_map(|line| line.strip_prefix("PageMediaDimensions: "))
            .collect();
        assert_eq!(
            widths,
            pages
                .iter()
                .map(|page| format!("{} 200", 100 + page))
                .collect::<Vec<_>>()
        );
    }
}
