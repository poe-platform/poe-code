use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::base64_decode;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn encoded_streams_preserve_text_pixels_and_attachment_bytes() {
    let fixture = json::parse(
        include_bytes!("../../safe-bash-command-qpdf/src/fixtures/json-encoded-streams.json"),
        Default::default(),
    )
    .unwrap();
    let input = base64_decode(&text(fixture.get("input").unwrap())).unwrap();
    let Value::Array(encodings) = fixture.get("encodings").unwrap() else {
        panic!()
    };
    for encoding in encodings {
        for update in [false, true] {
            for external in [false, true] {
                let name = format!(
                    "{} update={update} external={external}",
                    text(encoding.get("name").unwrap())
                );
                let fs = Arc::new(MemoryVfs::new());
                let mut files = vec![("input.pdf".to_string(), input.clone())];
                let mut document = fixture.get("document").unwrap().clone();
                let Value::Object(root) = &mut document else {
                    panic!()
                };
                let Value::Array(qpdf) = &mut root
                    .iter_mut()
                    .find(|(key, _)| key == &"qpdf".encode_utf16().collect::<Vec<_>>())
                    .unwrap()
                    .1
                else {
                    panic!()
                };
                let Value::Object(objects) = &mut qpdf[1] else {
                    panic!()
                };
                for id in ["6", "11"] {
                    let key = format!("obj:{id} 0 R").encode_utf16().collect::<Vec<_>>();
                    let object = &mut objects.iter_mut().find(|(name, _)| *name == key).unwrap().1;
                    let data = encoding.get("data").unwrap().get(id).unwrap();
                    let mut dict = if id == "11" {
                        vec![(
                            "/Type".encode_utf16().collect(),
                            Value::String("/EmbeddedFile".encode_utf16().collect()),
                        )]
                    } else {
                        vec![]
                    };
                    for (key, field) in [("/Filter", "filter"), ("/DecodeParms", "decodeParms")] {
                        let value = encoding.get(field).unwrap();
                        if *value != Value::Null {
                            dict.push((key.encode_utf16().collect(), value.clone()));
                        }
                    }
                    let mut stream = vec![("dict".encode_utf16().collect(), Value::Object(dict))];
                    if external {
                        let path = format!("payload-{id}");
                        files.push((path.clone(), base64_decode(&text(data)).unwrap()));
                        stream.push((
                            "datafile".encode_utf16().collect(),
                            Value::String(path.encode_utf16().collect()),
                        ));
                    } else {
                        stream.push(("data".encode_utf16().collect(), data.clone()));
                    }
                    *object = Value::Object(vec![(
                        "stream".encode_utf16().collect(),
                        Value::Object(stream),
                    )]);
                }
                if update {
                    objects
                        .retain(|(key, _)| *key == "obj:6 0 R".encode_utf16().collect::<Vec<_>>());
                }
                files.push(("input.json".into(), json::stringify(&document).into_bytes()));
                for (path, bytes) in &files {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        format!("/{path}").as_bytes(),
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.pdf",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let command = if update {
                    "qpdf input.pdf --update-from-json=input.json out.pdf"
                } else {
                    "qpdf --json-input input.json out.pdf"
                };
                let result = shell.exec(command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stdout, result.stderr),
                    (0, String::new(), String::new()),
                    "{name}"
                );
                assert!(!result.used_typescript_bridge);
                let result = shell.exec("pdftotext out.pdf -").unwrap();
                assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
                assert!(
                    result.stdout.contains("PAGE ONE") && result.stdout.contains("PAGE TWO"),
                    "{name}: {}",
                    result.stdout
                );
                let attachment = shell
                    .exec("qpdf out.pdf --show-attachment=sample.bin | sha256sum")
                    .unwrap();
                assert_eq!(attachment.exit_code, 0, "{name}: {}", attachment.stderr);
                assert_eq!(
                    attachment.stdout.split_whitespace().next().unwrap(),
                    text(fixture.get("attachmentSha256").unwrap()),
                    "{name}"
                );
                for page in [1, 2] {
                    for pdf in ["input", "out"] {
                        let result = shell
                            .exec(&format!(
                                "pdftoppm -r 72 -f {page} -singlefile -png {pdf}.pdf {pdf}"
                            ))
                            .unwrap();
                        assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
                    }
                    let expected = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/input.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    let actual = run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/out.png",
                        &Default::default(),
                    ))
                    .unwrap();
                    assert_eq!(actual, expected, "{name} page {page}");
                }
                for (path, bytes) in files {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            format!("/{path}").as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        bytes,
                        "{name}: {path}"
                    );
                }
            }
        }
    }
}
