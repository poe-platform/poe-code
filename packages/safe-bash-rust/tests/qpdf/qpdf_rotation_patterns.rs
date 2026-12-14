use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn array(value: &Value) -> &[Value] {
    let Value::Array(items) = value else {
        panic!("expected array: {value:?}")
    };
    items
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if let Value::String(text) = value {
        let key = format!("obj:{}", String::from_utf16_lossy(text));
        objects
            .get(&key)
            .and_then(|v| {
                v.get("value")
                    .or_else(|| v.get("stream").and_then(|s| s.get("dict")))
            })
            .unwrap_or(value)
    } else {
        value
    }
}
fn matrix(objects: &Value, value: &Value) -> Vec<f64> {
    let value = resolve(objects, value);
    value.get("/Matrix").map_or_else(
        || vec![1., 0., 0., 1., 0., 0.],
        |value| {
            array(resolve(objects, value))
                .iter()
                .map(|value| {
                    let Value::Number(n) = resolve(objects, value) else {
                        panic!("expected number")
                    };
                    *n
                })
                .collect()
        },
    )
}

#[test]
fn rotation_preserves_shared_tiling_shading_and_form_patterns() {
    for selected in [false, true] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            include_bytes!("../../../pdf-ast/src/fixtures/rotation-patterns.pdf"),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let select = if selected {
            "--pages . 4,4,4,4,4 -- --rotate=90:1,5 --rotate=180:2 --rotate=270:3"
        } else {
            ""
        };
        let result = shell.exec(&format!("qpdf in.pdf --flatten-rotation {select} out.pdf && qpdf out.pdf --json --json-key=pages --json-key=qpdf")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
        let objects = &array(report.get("qpdf").unwrap())[1];
        let expected = [
            ("/P", [1., 0., 0., 1., 0., 0.]),
            ("/U", [2., 0., 0., 1., 3., 7.]),
            ("/S", [1., 0., 0., 2., 5., 9.]),
        ];
        for (i, page) in array(report.get("pages").unwrap()).iter().enumerate() {
            let page = resolve(objects, page.get("object").unwrap());
            assert_eq!(page.get("/Rotate"), Some(&Value::Number(0.)));
            let mut resources = resolve(objects, page.get("/Resources").unwrap());
            if i != 3 {
                let forms = resolve(objects, resources.get("/XObject").unwrap());
                let wrapper = resolve(
                    objects,
                    forms
                        .get("/QRot")
                        .expect("patterns need a transformed default user space"),
                );
                resources = resolve(objects, wrapper.get("/Resources").unwrap());
                assert_eq!(
                    array(wrapper.get("/BBox").unwrap()),
                    &[
                        Value::Number(30.),
                        Value::Number(20.),
                        Value::Number(190.),
                        Value::Number(140.)
                    ]
                );
            }
            let patterns = resolve(objects, resources.get("/Pattern").unwrap());
            for (name, matrices) in &expected {
                assert_eq!(
                    matrix(objects, patterns.get(name).unwrap()),
                    *matrices,
                    "{name} page {i}"
                );
            }
            assert_eq!(
                matrix(objects, patterns.get("/Alias").unwrap()),
                expected[0].1
            );
            let forms = resolve(objects, resources.get("/XObject").unwrap());
            for name in ["/Own", "/Inherited"] {
                let form = resolve(objects, forms.get(name).unwrap());
                let original = resolve(objects, form.get("/Resources").unwrap_or(resources));
                let patterns = resolve(objects, original.get("/Pattern").unwrap());
                for (name, matrices) in &expected {
                    assert_eq!(
                        matrix(objects, patterns.get(name).unwrap()),
                        *matrices,
                        "nested {name} page {i}"
                    );
                }
            }
        }
    }
}
