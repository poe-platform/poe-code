use super::{PageOutput, PageSource, Value, write_objects};

fn fixture() -> (Vec<u8>, Vec<Option<&'static str>>) {
    let views = [
        "/XYZ 10 20 null",
        "/XYZ null -12.5 1.25",
        "/Fit",
        "/FitH 42",
        "/FitV null",
        "/FitR 1 2 30 40",
        "/FitB",
        "/FitBH 17",
        "/FitBV 23",
    ];
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R /Names << /Dests 8 0 R >> /Dests 10 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 4 /Kids [3 0 R 4 0 R 5 0 R 6 0 R] >>".to_vec(),
    ];
    for _ in 0..4 {
        bodies.push(
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 40] /Resources << >> >>".to_vec(),
        );
    }
    bodies.extend([
        b"<< /First 11 0 R >>".to_vec(),
        b"<< /Kids [9 0 R] >>".to_vec(),
        vec![],
        vec![],
    ]);
    let mut names = String::from("<< /Names [");
    let mut legacy = String::from("<< ");
    let mut expected = Vec::new();
    let mut scalars = Vec::new();
    let scalar_start = 10 + views.len() * 4 + 2 + 1;
    for (i, view) in views.iter().enumerate() {
        names.push_str(&format!("(view{i}) << /D [6 0 R {view}] >> "));
        legacy.push_str(&format!("/view{i} [6 0 R {view}] "));
        let mut indirect = String::from("/Dest [6 0 R");
        for scalar in view.split_whitespace() {
            indirect.push_str(&format!(" {} 0 R", scalar_start + scalars.len()));
            scalars.push(scalar.as_bytes().to_vec());
        }
        indirect.push(']');
        for dest in [
            format!("/Dest [6 0 R {view}]"),
            format!("/Dest /view{i}"),
            format!("/A << /S /GoTo /D (view{i}) >>"),
            indirect,
        ] {
            let next = bodies.len() + 2;
            bodies.push(format!("<< /Title (view{i}) {dest} /Next {next} 0 R >>").into_bytes());
            expected.push(Some(*view));
        }
    }
    names.push_str("] >>");
    legacy.push_str(">>");
    bodies[8] = names.into_bytes();
    bodies[9] = legacy.into_bytes();
    let next = bodies.len() + 2;
    bodies.push(
        format!("<< /Title (URI) /A << /S /URI /URI (https://example.com) >> /Next {next} 0 R >>")
            .into_bytes(),
    );
    bodies.push(b"<< /Title (remote) /A << /S /GoToR /F (remote.pdf) /D [0 /Fit] >> >>".to_vec());
    expected.extend([None, None]);
    bodies.extend(scalars);
    (
        write_objects("1.7", &bodies, 1024 * 1024).unwrap(),
        expected,
    )
}

#[test]
fn merge_outline_views() {
    let (input, expected) = fixture();
    for inputs in [1, 2] {
        let guard = crate::AllocationGuard::new(16 * 1024 * 1024);
        {
            let mut output = PageOutput::new(1024 * 1024);
            for _ in 0..inputs {
                let mut source =
                    PageSource::open(&input, "", false, Some(guard.scope()), &Default::default(), None)
                        .unwrap();
                output.append(&mut source, None).unwrap();
            }
            let bytes = output.finish().unwrap();
            let mut result =
                PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
            let root = result
                .objects
                .resolve(result.catalog.get(b"Outlines").unwrap())
                .unwrap();
            let mut next = root.get(b"First").cloned();
            for copy in 0..inputs {
                for view in &expected {
                    let item = result.objects.resolve(next.as_ref().unwrap()).unwrap();
                    if let Some(view) = view {
                        let Value::Array(dest) =
                            result.objects.resolve(item.get(b"Dest").unwrap()).unwrap()
                        else {
                            panic!("missing destination");
                        };
                        assert_eq!(dest[0].reference(), Some(result.pages[copy * 4 + 3]));
                        let mut actual = Vec::new();
                        for value in &dest[1..] {
                            if !actual.is_empty() {
                                actual.push(b' ');
                            }
                            super::super::pdf_rewrite::encode(value, &mut actual).unwrap();
                        }
                        assert_eq!(String::from_utf8(actual).unwrap(), *view);
                    } else {
                        assert!(
                            item.get(b"Dest").is_none(),
                            "external action gained an internal page"
                        );
                    }
                    next = item.get(b"Next").cloned();
                }
            }
            assert!(next.is_none());
        }
        assert_eq!(guard.current_bytes(), 0);
    }
}

#[test]
fn merge_outline_views_rejects_low_budget() {
    let (input, _) = fixture();
    let guard = crate::AllocationGuard::new(1024);
    assert!(PageSource::open(&input, "", false, Some(guard.scope()), &Default::default(), None).is_err());
    assert_eq!(guard.current_bytes(), 0);
    let mut source = PageSource::open(&input, "", false, None, &Default::default(), None).unwrap();
    let mut output = PageOutput::new(32);
    assert!(output.append(&mut source, None).is_err());
}
