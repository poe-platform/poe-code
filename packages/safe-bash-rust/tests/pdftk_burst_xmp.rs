use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, Shell, ShellLimits, commands::archive::try_run_archive_command,
};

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
fn report(shell: &mut Shell, path: &str) -> Value {
    let result = shell.exec(&format!("qpdf {path} --json")).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    json::parse(result.stdout.as_bytes(), Default::default()).unwrap()
}
fn stream(shell: &mut Shell, path: &str, reference: &Value) -> String {
    let result = shell
        .exec(&format!(
            "qpdf {path} --show-object={} --filtered-stream-data",
            text(reference).split(' ').next().unwrap()
        ))
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    result.stdout
}
fn catalog(objects: &Value) -> &Value {
    resolve(
        objects,
        objects
            .get("trailer")
            .unwrap()
            .get("value")
            .unwrap()
            .get("/Root")
            .unwrap(),
    )
}

const PLAIN: &[u8] = include_bytes!("../../safe-bash-command-pdftk/src/fixtures/burst-plain.pdf");
const FORM: &[u8] = include_bytes!("../../safe-bash-command-pdftk/src/fixtures/burst-form.pdf");

fn check_burst(input: &[u8]) {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let original = report(&mut shell, "/in.pdf");
    let source_objects = &array(original.get("qpdf").unwrap())[1];
    let document_xmp = stream(
        &mut shell,
        "/in.pdf",
        catalog(source_objects).get("/Metadata").unwrap(),
    );
    assert_eq!(document_xmp.len(), 297);
    let budget = ExecutionBudget::new(Default::default(), None);
    let result = try_run_archive_command(
        "pdftk",
        &["/in.pdf", "burst", "output", "/pg_%04d.pdf"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for (index, source) in array(original.get("pages").unwrap()).iter().enumerate() {
        let path = format!("/pg_{:04}.pdf", index + 1);
        let output = report(&mut shell, &path);
        let objects = &array(output.get("qpdf").unwrap())[1];
        let root = catalog(objects);
        assert_eq!(
            stream(
                &mut shell,
                &path,
                root.get("/Metadata")
                    .expect("burst must preserve document XMP")
            ),
            document_xmp
        );
        let pages = array(output.get("pages").unwrap());
        assert_eq!(pages.len(), 1);
        let page_ref = pages[0].get("object").unwrap();
        let page = resolve(objects, page_ref);
        let source_page = resolve(source_objects, source.get("object").unwrap());
        for key in ["/MediaBox", "/Rotate"] {
            assert_eq!(page.get(key), source_page.get(key));
        }
        for key in ["/Metadata", "/Contents"] {
            assert_eq!(
                stream(&mut shell, &path, page.get(key).unwrap()),
                stream(&mut shell, "/in.pdf", source_page.get(key).unwrap())
            );
        }
        let annotations = page.get("/Annots").map(array).unwrap_or(&[]);
        assert_eq!(
            annotations.len(),
            source_page.get("/Annots").map(array).unwrap_or(&[]).len()
        );
        for annotation in annotations {
            let field = resolve(objects, annotation);
            assert_eq!(field.get("/P"), Some(page_ref));
            let original_field = resolve(
                source_objects,
                &array(source_page.get("/Annots").unwrap())[0],
            );
            for key in ["/T", "/V", "/FT"] {
                assert_eq!(field.get(key), original_field.get(key));
            }
        }
        if let Some(form) = root.get("/AcroForm") {
            let form = if matches!(form, Value::String(_)) {
                resolve(objects, form)
            } else {
                form
            };
            assert_eq!(array(form.get("/Fields").unwrap()), annotations);
        } else {
            assert!(annotations.is_empty());
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    assert!(
        !run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/doc_data.txt",
            &Default::default()
        ))
        .unwrap()
        .is_empty()
    );
}

// Recorded pdftk-java 3.3.3 behavior: each output retains exact decoded XMP.
#[test]
fn plain_burst_preserves_document_and_page_xmp() {
    check_burst(PLAIN);
}
#[test]
fn form_burst_preserves_document_xmp_and_selected_page_ownership() {
    check_burst(FORM);
}

#[test]
fn memory_rejection_preserves_input_pages_and_report() {
    for input in [PLAIN, FORM] {
        let (_, fs) = Shell::with_memory_fs();
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input),
            (b"/pg_0001.pdf", b"KEEP"),
            (b"/doc_data.txt", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 0,
                ..Default::default()
            },
            None,
        );
        let result = try_run_archive_command(
            "pdftk",
            &["/in.pdf", "burst", "output", "/pg_%04d.pdf"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains("memory"), "{}", result.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        for (path, expected) in [
            (b"/in.pdf".as_slice(), input),
            (b"/pg_0001.pdf", b"KEEP"),
            (b"/doc_data.txt", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                expected
            );
        }
    }
}

#[test]
fn rewrite_fill_and_cat_still_drop_document_xmp_only() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        FORM,
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/fields.fdf", b"%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (sample) /V (updated) >>] >> >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", &Default::default())).unwrap();
    let original = report(&mut shell, "/in.pdf");
    let original_objects = &array(original.get("qpdf").unwrap())[1];
    for operation in ["", "cat", "fill_form /fields.fdf"] {
        let result = shell
            .exec(&format!(
                "pdftk /in.pdf {operation} output /out.pdf drop_xmp"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        let output = report(&mut shell, "/out.pdf");
        let objects = &array(output.get("qpdf").unwrap())[1];
        assert!(catalog(objects).get("/Metadata").is_none());
        let pages = array(output.get("pages").unwrap());
        let originals = array(original.get("pages").unwrap());
        assert_eq!(pages.len(), originals.len());
        for (page, original) in pages.iter().zip(originals) {
            assert_eq!(
                stream(
                    &mut shell,
                    "/out.pdf",
                    resolve(objects, page.get("object").unwrap())
                        .get("/Metadata")
                        .unwrap()
                ),
                stream(
                    &mut shell,
                    "/in.pdf",
                    resolve(original_objects, original.get("object").unwrap())
                        .get("/Metadata")
                        .unwrap()
                )
            );
        }
    }
}
