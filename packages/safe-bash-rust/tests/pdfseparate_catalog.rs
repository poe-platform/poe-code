use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}
fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn resolve<'a>(objects: &'a Value, reference: &Value) -> &'a Value {
    objects
        .get(&format!("obj:{}", text(reference)))
        .unwrap()
        .get("value")
        .unwrap()
}
fn shell(input: &[u8]) -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}
fn report(shell: &mut Shell, command: &str) -> Value {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    assert!(!result.used_typescript_bridge);
    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
}

#[test]
fn supplied_catalog_and_exact_xmp_survive() {
    let input = include_bytes!("fixtures/pdfseparate-catalog.pdf");
    let (fs, mut shell) = shell(input);
    let result = shell.exec("pdfseparate in.pdf out.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let report = report(&mut shell, "qpdf out.pdf --json");
    let objects = &array(report.get("qpdf").unwrap())[1];
    let info = resolve(
        objects,
        objects
            .get("trailer")
            .unwrap()
            .get("value")
            .unwrap()
            .get("/Info")
            .unwrap(),
    );
    assert_eq!(text(info.get("/Producer").unwrap()), "u:Keep producer");
    let catalog = resolve(
        objects,
        objects
            .get("trailer")
            .unwrap()
            .get("value")
            .unwrap()
            .get("/Root")
            .unwrap(),
    );
    assert_eq!(
        catalog.get("/MarkInfo").unwrap().get("/Marked"),
        Some(&Value::Bool(true))
    );
    assert_eq!(
        catalog
            .get("/ViewerPreferences")
            .unwrap()
            .get("/DisplayDocTitle"),
        Some(&Value::Bool(true))
    );
    assert_eq!(text(catalog.get("/PageMode").unwrap()), "/UseOutlines");
    let metadata = text(catalog.get("/Metadata").unwrap());
    let xmp = shell
        .exec(&format!(
            "qpdf out.pdf --show-object={} --filtered-stream-data",
            metadata.split(' ').next().unwrap()
        ))
        .unwrap();
    assert_eq!(xmp.exit_code, 0);
    let original = shell
        .exec("qpdf in.pdf --show-object=8 --filtered-stream-data")
        .unwrap();
    assert_eq!(original.stdout.len(), 258);
    assert_eq!(xmp.stdout, original.stdout);
    let pages = array(report.get("pages").unwrap());
    assert_eq!(pages.len(), 1);
    let page_ref = pages[0].get("object").unwrap();
    let page = resolve(objects, page_ref);
    let annotation = &array(page.get("/Annots").unwrap())[0];
    assert_eq!(resolve(objects, annotation).get("/P"), Some(page_ref));
    let tree = resolve(objects, catalog.get("/StructTreeRoot").unwrap());
    let element = resolve(objects, &array(tree.get("/K").unwrap())[0]);
    assert_eq!(element.get("/Pg"), Some(page_ref));
    assert_eq!(element.get("/K").unwrap().get("/Obj"), Some(annotation));
    assert_eq!(element.get("/K").unwrap().get("/Pg"), Some(page_ref));
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
}

#[test]
fn selected_page_catalog_reuses_annotations_without_importing_other_pages() {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /D /St 7 >>] >> /StructTreeRoot 7 0 R /OpenAction [4 0 R /Fit] /AcroForm << /Fields [5 0 R] >> >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Annots [5 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (name) /V (value) /Rect [0 0 20 20] /P 3 0 R /AP << /N 6 0 R >> >>",
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 24 >>\nstream\n1 0 0 rg 0 0 20 20 re f\nendstream",
        "<< /Type /StructTreeRoot /K [8 0 R 9 0 R] >>",
        "<< /Type /StructElem /S /Form /P 7 0 R /Pg 3 0 R /K << /Type /OBJR /Obj 5 0 R /Pg 3 0 R >> >>",
        "<< /Type /StructElem /S /P /P 7 0 R /Pg 4 0 R >>",
    ];
    let mut input = "%PDF-1.7\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(input.len());
        writeln!(input, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = input.len();
    writeln!(input, "xref\n0 10\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(input, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        input,
        "trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    let (_, mut shell) = shell(input.as_bytes());
    let result = shell.exec("pdfseparate in.pdf page-%d.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    for selected in [1, 2] {
        let report = report(&mut shell, &format!("qpdf page-{selected}.pdf --json"));
        let objects = &array(report.get("qpdf").unwrap())[1];
        let catalog = resolve(
            objects,
            objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get("/Root")
                .unwrap(),
        );
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), 1);
        assert_eq!(
            pages[0].get("label").unwrap().get("/St"),
            Some(&Value::Number((selected + 6) as f64))
        );
        let Value::Object(entries) = objects else {
            panic!("objects")
        };
        assert_eq!(
            entries
                .iter()
                .filter(|(_, entry)| entry
                    .get("value")
                    .and_then(|v| v.get("/Type"))
                    .is_some_and(|v| text(v) == "/Page"))
                .count(),
            1
        );
        let page_ref = pages[0].get("object").unwrap();
        let tree = resolve(objects, catalog.get("/StructTreeRoot").unwrap());
        let elements = array(tree.get("/K").unwrap());
        assert_eq!(elements.len(), 1);
        assert_eq!(resolve(objects, &elements[0]).get("/Pg"), Some(page_ref));
        let destination = &array(catalog.get("/OpenAction").unwrap())[0];
        assert_eq!(
            destination,
            if selected == 2 {
                page_ref
            } else {
                &Value::Null
            }
        );
        if selected == 1 {
            let page = resolve(objects, page_ref);
            let annotation = &array(page.get("/Annots").unwrap())[0];
            let element = resolve(objects, &elements[0]);
            assert_eq!(element.get("/K").unwrap().get("/Obj"), Some(annotation));
            let widget = resolve(objects, annotation);
            assert_eq!(widget.get("/P"), Some(page_ref));
            assert_eq!(text(widget.get("/V").unwrap()), "u:value");
            let appearance = text(widget.get("/AP").unwrap().get("/N").unwrap());
            let result = shell
                .exec(&format!(
                    "qpdf page-1.pdf --show-object={} --filtered-stream-data",
                    appearance.split(' ').next().unwrap()
                ))
                .unwrap();
            assert_eq!(result.stdout, "1 0 0 rg 0 0 20 20 re f\n");
        }
    }
}

#[test]
fn failed_selection_preserves_existing_output() {
    let (fs, mut shell) = shell(include_bytes!("fixtures/pdfseparate-catalog.pdf"));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.pdf",
        b"existing",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("pdfseparate -f 2 in.pdf out.pdf").unwrap();
    assert_eq!(result.exit_code, 99);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
        b"existing"
    );
    let result = shell.exec("pdfseparate in.pdf /in.pdf/out.pdf").unwrap();
    assert_eq!(result.exit_code, 99);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        include_bytes!("fixtures/pdfseparate-catalog.pdf")
    );
}

fn information_pdf(info: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 6 0 R >>",
        "<< /Length 24 >>\nstream\n1 0 0 rg 0 0 20 20 re f\nendstream",
        "<< /Length 24 >>\nstream\n0 1 0 rg 0 0 30 30 re f\nendstream",
        "<< /Title (Keep title) /CreationDate (D:20261214101530+05'45') /ModDate (D:20260101003000-08'00') /CustomTicket 8 0 R /Trapped /False /Empty () /CustomGraph 9 0 R >>",
        "(ticket-123)",
        "<< /Owner 7 0 R /Alias 8 0 R /Values [true 42 /CustomName <00FF>] >>",
    ];
    let mut pdf = "%PDF-1.7\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 10\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 10 /Root 1 0 R {info} >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn separation_preserves_complete_typed_information_graph_and_selected_content() {
    let (_, mut shell) = shell(&information_pdf("/Info 7 0 R"));
    let result = shell.exec("pdfseparate -f 2 -l 2 in.pdf out.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    let report = report(&mut shell, "qpdf out.pdf --json");
    let objects = &array(report.get("qpdf").unwrap())[1];
    let info_ref = objects
        .get("trailer")
        .unwrap()
        .get("value")
        .unwrap()
        .get("/Info")
        .unwrap();
    let info = resolve(objects, info_ref);
    for (key, expected) in [
        ("/Title", "u:Keep title"),
        ("/CreationDate", "u:D:20261214101530+05'45'"),
        ("/ModDate", "u:D:20260101003000-08'00'"),
        ("/Trapped", "/False"),
        ("/Empty", "u:"),
    ] {
        assert_eq!(info.get(key).map(text).as_deref(), Some(expected), "{key}");
    }
    assert!(info.get("/Producer").is_none());
    let ticket = info.get("/CustomTicket").unwrap();
    assert_eq!(text(resolve(objects, ticket)), "u:ticket-123");
    let graph = resolve(objects, info.get("/CustomGraph").unwrap());
    assert_eq!(graph.get("/Owner"), Some(info_ref));
    assert_eq!(graph.get("/Alias"), Some(ticket));
    let values = array(graph.get("/Values").unwrap());
    assert_eq!(values[0], Value::Bool(true));
    assert_eq!(values[1], Value::Number(42.));
    assert_eq!(text(&values[2]), "/CustomName");
    assert_eq!(text(&values[3]), "b:00ff");
    let pages = array(report.get("pages").unwrap());
    assert_eq!(pages.len(), 1);
    let page = resolve(objects, pages[0].get("object").unwrap());
    let contents = text(page.get("/Contents").unwrap());
    let content = shell
        .exec(&format!(
            "qpdf out.pdf --show-object={} --filtered-stream-data",
            contents.split(' ').next().unwrap()
        ))
        .unwrap();
    assert_eq!(
        (content.exit_code, content.stdout.as_str()),
        (0, "0 1 0 rg 0 0 30 30 re f\n")
    );
    let checked = shell.exec("qpdf out.pdf --check").unwrap();
    assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
}

#[test]
fn separation_does_not_invent_information() {
    let (_, mut shell) = shell(&information_pdf(""));
    let result = shell.exec("pdfseparate -f 1 -l 1 in.pdf out.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    let report = report(&mut shell, "qpdf out.pdf --json");
    let objects = &array(report.get("qpdf").unwrap())[1];
    assert!(
        objects
            .get("trailer")
            .unwrap()
            .get("value")
            .unwrap()
            .get("/Info")
            .is_none()
    );
}

#[test]
fn separate_rebases_effective_labels_and_rejoins_valid_number_trees() {
    let tiny = [("u:Part-", "/D", 7.), ("u:Part-", "/D", 8.)];
    let nested = [
        ("u:前言-", "/r", 1.),
        ("u:前言-", "/r", 2.),
        ("u:前言-", "/r", 3.),
        ("b:a720412d", "/D", 7.),
        ("b:a720412d", "/D", 8.),
        ("b:a720412d", "/D", 9.),
        ("b:a720412d", "/D", 10.),
        ("b:a720412d", "/D", 11.),
        ("u:Annex-A-", "/A", 25.),
        ("u:Annex-A-", "/A", 26.),
        ("u:Annex-A-", "/A", 27.),
        ("u:終-A", "", 1.),
    ];
    for (input, expected) in [
        (
            include_bytes!("fixtures/qpdf-split-labels-tiny.pdf").as_slice(),
            tiny.as_slice(),
        ),
        (
            include_bytes!("fixtures/qpdf-split-labels-nested.pdf").as_slice(),
            nested.as_slice(),
        ),
    ] {
        let (fs, mut shell) = shell(input);
        let result = shell
            .exec("pdfseparate -f 2 -l 2 in.pdf single.pdf")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let result = shell.exec("pdfseparate in.pdf page-%03d.pdf").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let names: Vec<_> = (1..=expected.len())
            .map(|page| format!("page-{page:03}.pdf"))
            .collect();
        let result = shell
            .exec(&format!("pdfunite {} joined.pdf", names.join(" ")))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        for (name, labels) in names
            .iter()
            .zip(expected.iter().map(std::slice::from_ref))
            .chain([
                (&"single.pdf".to_string(), &expected[1..2]),
                (&"joined.pdf".to_string(), expected),
            ])
        {
            let report = report(&mut shell, &format!("qpdf {name} --json"));
            let pages = array(report.get("pages").unwrap());
            assert_eq!(pages.len(), labels.len());
            for (page, (prefix, style, start)) in pages.iter().zip(labels) {
                let label = page.get("label").unwrap();
                assert_eq!(text(label.get("/P").unwrap()), *prefix);
                assert_eq!(label.get("/St"), Some(&Value::Number(*start)));
                if style.is_empty() {
                    assert!(label.get("/S").is_none());
                } else {
                    assert_eq!(text(label.get("/S").unwrap()), *style);
                }
            }
            let objects = &array(report.get("qpdf").unwrap())[1];
            let catalog = resolve(
                objects,
                objects
                    .get("trailer")
                    .unwrap()
                    .get("value")
                    .unwrap()
                    .get("/Root")
                    .unwrap(),
            );
            let tree = resolve(objects, catalog.get("/PageLabels").unwrap());
            assert!(tree.get("/Kids").is_none());
            let nums = array(tree.get("/Nums").unwrap());
            assert_eq!(nums.len(), labels.len() * 2);
            for (index, value) in nums.iter().step_by(2).enumerate() {
                assert_eq!(*value, Value::Number(index as f64), "{name}");
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn separation_prunes_tags_and_indexes_but_keeps_common_ancestors() {
    let fixture = json::parse(
        include_bytes!("../../../tests/fixtures/media/tagged-selection.json"),
        Default::default(),
    )
    .unwrap();
    let mut input = "%PDF-1.7\n".to_string();
    let mut offsets = Vec::new();
    for (index, object) in array(&fixture).iter().enumerate() {
        offsets.push(input.len());
        writeln!(input, "{} 0 obj\n{}\nendobj", index + 1, text(object)).unwrap();
    }
    let xref = input.len();
    writeln!(input, "xref\n0 {}\n0000000000 65535 f ", offsets.len() + 1).unwrap();
    for offset in &offsets {
        writeln!(input, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        input,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        offsets.len() + 1
    )
    .unwrap();
    let (fs, mut shell) = shell(input.as_bytes());
    for selected in [1, 2] {
        let result = shell
            .exec(&format!(
                "pdfseparate -f {selected} -l {selected} in.pdf out.pdf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let report = report(&mut shell, "qpdf out.pdf --json");
        let objects = &array(report.get("qpdf").unwrap())[1];
        let catalog = resolve(
            objects,
            objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get("/Root")
                .unwrap(),
        );
        let root_ref = catalog.get("/StructTreeRoot").unwrap();
        let root = resolve(objects, root_ref);
        assert_eq!(
            text(root.get("/RoleMap").unwrap().get("/Custom").unwrap()),
            "/P"
        );
        assert!(root.get("/ClassMap").is_some());
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), 1);
        let page_ref = pages[0].get("object").unwrap();
        let page = resolve(objects, page_ref);
        let annots = page.get("/Annots").map(array).unwrap_or(&[]);
        assert_eq!(annots.len(), if selected == 1 { 2 } else { 0 });
        let document_ref = &array(root.get("/K").unwrap())[0];
        let document = resolve(objects, document_ref);
        assert_eq!(document.get("/P"), Some(root_ref));
        let section_ref = &array(document.get("/K").unwrap())[0];
        let section = resolve(objects, section_ref);
        assert_eq!(section.get("/P"), Some(document_ref));
        if selected == 2 {
            assert!(section.get("/Pg").is_none());
        }
        let children = array(section.get("/K").unwrap());
        assert_eq!(children.len(), if selected == 1 { 2 } else { 1 });
        let paragraph = resolve(objects, &children[0]);
        assert_eq!(paragraph.get("/Pg"), Some(page_ref));
        assert_eq!(paragraph.get("/P"), Some(section_ref));
        let mut parents = Vec::new();
        fn collect(objects: &Value, reference: &Value, pairs: &mut Vec<(Value, Value)>) {
            let node = resolve(objects, reference);
            if let Some(nums) = node.get("/Nums") {
                for pair in array(nums).as_chunks::<2>().0 {
                    pairs.push((pair[0].clone(), pair[1].clone()));
                }
            }
            if let Some(kids) = node.get("/Kids") {
                for child in array(kids) {
                    collect(objects, child, pairs);
                }
            }
        }
        collect(objects, root.get("/ParentTree").unwrap(), &mut parents);
        assert_eq!(
            parents
                .iter()
                .map(|(key, _)| key.clone())
                .collect::<Vec<_>>(),
            if selected == 1 {
                vec![Value::Number(0.), Value::Number(2.)]
            } else {
                vec![Value::Number(1.)]
            }
        );
        assert_eq!(&array(&parents[0].1)[0], &children[0]);
        if selected == 1 {
            let link = resolve(objects, &children[1]);
            assert_eq!(link.get("/P"), Some(section_ref));
            assert_eq!(link.get("/K").unwrap().get("/Obj"), Some(&annots[0]));
            assert_eq!(parents[1].1, children[1]);
        }
        let ids = root.get("/IDTree").unwrap();
        let ids = if matches!(ids, Value::String(_)) {
            resolve(objects, ids)
        } else {
            ids
        };
        let names = array(ids.get("/Names").unwrap());
        assert_eq!(names.len(), 2);
        assert_eq!(names[1], children[0]);
        let content = shell.exec("qpdf out.pdf --show-pages").unwrap();
        assert_eq!(content.exit_code, 0);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input.as_bytes()
    );
}
