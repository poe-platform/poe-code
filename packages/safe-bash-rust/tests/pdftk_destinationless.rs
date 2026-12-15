use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn array(value: &Value) -> &[Value] {
    let Value::Array(values) = value else {
        panic!("expected array: {value:?}")
    };
    values
}
fn resolve<'a>(objects: &'a Value, reference: &Value) -> &'a Value {
    let Value::String(name) = reference else {
        panic!("expected reference: {reference:?}")
    };
    objects
        .get(&format!("obj:{}", String::from_utf16(name).unwrap()))
        .unwrap()
        .get("value")
        .unwrap()
}

#[test]
fn destinationless_reports_and_imports_preserve_heading_and_child() {
    let bookmarks = "BookmarkBegin\nBookmarkTitle: BASE ROOT\nBookmarkLevel: 1\nBookmarkPageNumber: 0\nBookmarkBegin\nBookmarkTitle: BASE CHILD\nBookmarkLevel: 2\nBookmarkPageNumber: 2\n";
    let native = include_str!(
        "../../safe-bash-command-pdftk/src/fixtures/destinationless-native-report.txt"
    );
    for input in [
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/destinationless.pdf").as_slice(),
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/destinationless-named.pdf")
            .as_slice(),
    ] {
        for suffix in ["", "_utf8"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in",
                input,
                &Default::default(),
            ))
            .unwrap();
            let report = shell.exec(&format!("pdftk /in dump_data{suffix}")).unwrap();
            assert_eq!((report.exit_code, report.stderr.as_str()), (0, ""));
            assert!(report.stdout.contains(bookmarks), "{}", report.stdout);
            for data in [native, report.stdout.as_str(), bookmarks] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/info",
                    data.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let result = shell
                    .exec(&format!("pdftk /in update_info{suffix} /info output /out"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let result = shell
                    .exec("qpdf /out --json --json-key=pages --json-key=qpdf")
                    .unwrap();
                assert_eq!(result.exit_code, 0);
                let value = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
                let objects = &array(value.get("qpdf").unwrap())[1];
                let root = objects
                    .get("trailer")
                    .unwrap()
                    .get("value")
                    .unwrap()
                    .get("/Root")
                    .unwrap();
                let catalog = resolve(objects, root);
                let outlines_ref = catalog.get("/Outlines").unwrap();
                let outlines = resolve(objects, outlines_ref);
                let parent_ref = outlines.get("/First").unwrap();
                let parent = resolve(objects, parent_ref);
                let child_ref = parent.get("/First").unwrap();
                let child = resolve(objects, child_ref);
                assert!(parent.get("/Dest").is_none());
                assert!(parent.get("/A").is_none());
                assert_eq!(parent.get("/Parent"), Some(outlines_ref));
                assert_eq!(outlines.get("/Last"), Some(parent_ref));
                assert_eq!(parent.get("/Last"), Some(child_ref));
                assert_eq!(child.get("/Parent"), Some(parent_ref));
                let pages = array(value.get("pages").unwrap());
                assert_eq!(
                    &array(child.get("/Dest").unwrap())[0],
                    pages[1].get("object").unwrap()
                );
                let result = shell
                    .exec(&format!("pdftk /out dump_data{suffix}"))
                    .unwrap();
                assert_eq!(result.exit_code, 0);
                assert!(result.stdout.contains(bookmarks), "{}", result.stdout);
                for object in ["5", "7", "9"] {
                    let before = shell
                        .exec(&format!(
                            "qpdf /in --show-object={object} --filtered-stream-data"
                        ))
                        .unwrap();
                    let after = shell
                        .exec(&format!(
                            "qpdf /out --show-object={object} --filtered-stream-data"
                        ))
                        .unwrap();
                    assert_eq!((before.exit_code, after.exit_code), (0, 0));
                    assert_eq!(before.stdout, after.stdout);
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                input
            );
        }
    }
}
