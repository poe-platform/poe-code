use crate::commands::archive::base64_decode;
use crate::vfs::fuse_runtime as fuse_io;
use crate::vfs::stream_string_to_bytes;
use mcp_protocol_rust::json::{self, Value as J};

fn text(value: &J) -> String {
    let J::String(units) = value else {
        panic!("expected string")
    };
    String::from_utf16_lossy(units)
}

fn semantic(mut value: J) -> J {
    match &mut value {
        J::Object(entries) => {
            for (_, value) in entries.iter_mut() {
                *value = semantic(std::mem::replace(value, J::Null));
            }
            entries.sort_by(|a, b| a.0.cmp(&b.0));
        }
        J::Array(values) => {
            for value in values {
                *value = semantic(std::mem::replace(value, J::Null));
            }
        }
        _ => (),
    }
    value
}

fn check_fixture(bytes: &[u8], prefix: &str) {
    let fixture = json::parse(bytes, json::Limits::default()).unwrap();
    let J::Object(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    for (name, case) in cases {
        let name = String::from_utf16_lossy(name);
        let input = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
        let (mut shell, _) = crate::Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        fuse_io::run_fuse_future(fuse_io::write_fuse_file(
            shell.fs().as_ref(),
            b"/in.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let J::Object(reports) = case.get("reports").unwrap() else {
            panic!()
        };
        for (flags, want) in reports {
            let flags = String::from_utf16_lossy(flags);
            let command = format!("{prefix}{flags}");
            let got = shell.exec(&command).unwrap();
            let J::Number(status) = want.get("status").unwrap() else {
                panic!()
            };
            assert_eq!(
                (got.exit_code, got.stderr.as_str()),
                (*status as i32, text(want.get("stderr").unwrap()).as_str()),
                "{name}: {command}"
            );
            let actual = stream_string_to_bytes(&got.stdout);
            if let Some(expected) = want.get("json") {
                let parsed = json::parse(
                    String::from_utf8_lossy(&actual).as_bytes(),
                    json::Limits::default(),
                )
                .unwrap();
                assert_eq!(
                    semantic(parsed),
                    semantic(expected.clone()),
                    "{name}: {command}"
                );
                let line = base64_decode(&text(want.get("passwordLine").unwrap())).unwrap();
                assert!(
                    actual.windows(line.len()).any(|w| w == line),
                    "{name}: password bytes"
                );
                let saved = shell.exec(&format!("{command} out.json")).unwrap();
                assert_eq!(
                    (saved.exit_code, saved.stderr, saved.stdout),
                    (got.exit_code, got.stderr, String::new())
                );
                assert_eq!(
                    fuse_io::run_fuse_future(fuse_io::read_fuse_file(
                        shell.fs().as_ref(),
                        b"/out.json",
                        &Default::default()
                    ))
                    .unwrap(),
                    actual
                );
                continue;
            }
            let expected = base64_decode(&text(want.get("stdout").unwrap())).unwrap();
            if command.contains("--json") && !expected.is_empty() {
                let parse = |bytes: &[u8]| {
                    json::parse(
                        String::from_utf8_lossy(bytes).as_bytes(),
                        json::Limits::default(),
                    )
                    .unwrap()
                };
                assert_eq!(
                    semantic(parse(&actual)),
                    semantic(parse(&expected)),
                    "{name}: {command}"
                );
            } else {
                assert_eq!(actual, expected, "{name}: {command}");
            }
            assert_eq!(
                fuse_io::run_fuse_future(fuse_io::read_fuse_file(
                    shell.fs().as_ref(),
                    b"/in.pdf",
                    &Default::default()
                ))
                .unwrap(),
                input
            );
        }
    }
}

#[test]
fn qpdf_encryption_password_encodings_match_native() {
    check_fixture(
        include_bytes!("../../tests/fixtures/password-encodings.json"),
        "",
    );
}

#[test]
fn qpdf_encryption_crypt_filters_match_native() {
    check_fixture(
        include_bytes!("../../tests/fixtures/crypt-filters.json"),
        "qpdf in.pdf --password=reader ",
    );
}

#[test]
fn qpdf_encryption_summaries_preserve_native_authentication_and_password_bytes() {
    check_fixture(
        include_bytes!("../../tests/fixtures/encryption-summaries.json"),
        "qpdf in.pdf ",
    );
}

#[test]
fn qpdf_encryption_typed_crypt_parameters_default_to_identity() {
    use super::Value;
    let fixture = json::parse(
        include_bytes!("../../tests/fixtures/crypt-filters.json"),
        json::Limits::default(),
    )
    .unwrap();
    let case = fixture
        .get("cases")
        .unwrap()
        .get("r6-empty-params")
        .unwrap();
    let input = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
    let (mut objects, _) = super::super::index(&input, "reader", true, &Default::default(), None).unwrap();
    let (mut dict, cursor) = objects.object((6, 0)).unwrap();
    let Value::Dict(entries) = &mut dict else {
        panic!()
    };
    let params = &mut entries
        .iter_mut()
        .find(|(key, _)| key.as_ref() == b"DecodeParms")
        .unwrap()
        .1;
    *params = Value::Dict(vec![(
        b"Type".as_slice().into(),
        Value::Word(b"/CryptFilterDecodeParms".as_slice().into()),
    )]);
    assert_eq!(
        objects
            .raw_stream((6, 0), &mut dict, cursor)
            .unwrap()
            .as_ref(),
        b"filtered payload"
    );
}

#[test]
fn qpdf_encryption_preserves_input_security_on_rewrites_and_page_selection() {
    let fixture = json::parse(include_bytes!("../../tests/fixtures/encryption-summaries.json"), json::Limits::default()).unwrap();
    for name in ["r2", "r3", "r4", "r6"] {
        let input = base64_decode(&text(fixture.get("cases").unwrap().get(name).unwrap().get("pdf").unwrap())).unwrap();
        let (mut shell, _) = crate::Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        fuse_io::run_fuse_future(fuse_io::write_fuse_file(shell.fs().as_ref(), b"/in.pdf", &input, &Default::default())).unwrap();
        let report = shell.exec("qpdf in.pdf --password=reader --show-encryption").unwrap();
        assert_eq!(report.exit_code, 0, "{name}: {}", report.stderr);
        for flags in ["", "--object-streams=generate", "--pages . 1,1 --", "--pages . 1 . --password=bad 1 --", "--split-pages=1"] {
            let command = format!("qpdf in.pdf --password=owner {flags} out.pdf");
            let result = shell.exec(&command).unwrap();
            assert_eq!((result.exit_code, result.stderr), (0, String::new()), "{name}: {command}");
            let output = if flags == "--split-pages=1" { "out-1.pdf" } else { "out.pdf" };
            let result = shell.exec(&format!("qpdf {output} --password=reader --show-encryption")).unwrap();
            assert_eq!((result.exit_code, result.stderr, result.stdout), (0, String::new(), report.stdout.clone()), "{name}: {command}");
            assert_eq!(shell.exec(&format!("qpdf {output} --requires-password")).unwrap().exit_code, 0, "{name}: {command}");
            let pages = shell.exec(&format!("qpdf {output} --password=reader --show-npages")).unwrap();
            assert_eq!((pages.exit_code, pages.stderr, pages.stdout.as_str()), (0, String::new(), if flags.starts_with("--pages") { "2\n" } else { "1\n" }), "{name}: {command}");
        }
        let result = shell.exec("qpdf in.pdf --password=reader --decrypt out.pdf").unwrap();
        assert_eq!((result.exit_code, result.stderr), (0, String::new()), "{name}");
        assert_eq!(shell.exec("qpdf out.pdf --is-encrypted").unwrap().exit_code, 2, "{name}");
    }
}
