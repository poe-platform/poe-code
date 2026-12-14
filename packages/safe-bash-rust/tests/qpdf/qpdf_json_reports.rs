use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    MemoryVfs,
    commands::archive::{base64_decode, sha256_bytes, try_run_archive_command},
};
fn text(value: &Value) -> String {
    let Value::String(s) = value else {
        panic!("string expected")
    };
    String::from_utf16_lossy(s)
}

#[test]
fn json_trailer_preserves_binary_and_decodes_unicode_document_identifiers() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        include_bytes!("../fixtures/qpdf-report-widgets.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let args = [
        "--json=2",
        "--json-key=qpdf",
        "--json-object=trailer",
        "in.pdf",
    ]
    .map(str::to_owned);
    let out = try_run_archive_command(
        "qpdf",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    let report = json::parse(out.stdout.as_bytes(), Default::default()).unwrap();
    let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
        panic!()
    };
    let id = qpdf[1]
        .get("trailer")
        .unwrap()
        .get("value")
        .unwrap()
        .get("/ID");
    // Native qpdf preserves the binary ID and decodes <fffe807f> as UTF-16LE U+7F80.
    let expected =
        json::parse(br#"["b:00112233deadbeef","u:\u7f80"]"#, Default::default()).unwrap();
    assert_eq!(id, Some(&expected), "{}", out.stdout);
}

#[test]
fn encrypted_json_matches_native_qpdf_for_legacy_aes_and_mixed_methods() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/encryption-reports.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!()
    };
    // Native qpdf 12.4.2 values, retaining the JS capability field order for JSON v2.
    for (name, password, version, expected) in [
        (
            "r2",
            "reader",
            1,
            "af2ab4038edefedc44a7906df5d92ef6cc4117675f56053fc5f3dc62fbebd508",
        ),
        (
            "r2",
            "reader",
            2,
            "e70ebccc55b975da813a36e4ad2ef937f52572fa65bf9891c28a02d29e95e6c5",
        ),
        (
            "r2",
            "owner",
            1,
            "af46ea62f827bce74c51e46cf65f4496d59d43281e09fa3a6a1a8fcebde0e694",
        ),
        (
            "r2",
            "owner",
            2,
            "3703c4f655dc7d7b77bb08a54130c41c7dc74bd6c2d1eed13811c45922c7a088",
        ),
        (
            "r3",
            "reader",
            1,
            "985f5e098a6b34b1cf0b52a99f2186c935a7b564483bb8d1cb32c42307185d4b",
        ),
        (
            "r3",
            "reader",
            2,
            "0de868a8608b4b93282eeb1ec7da63e2973ae804781a6f76b71fe437f21089da",
        ),
        (
            "r3",
            "owner",
            1,
            "101a40b115f6f2ea71b6e930074d6c3fc117e28b298e485600303ff8784e2f7f",
        ),
        (
            "r3",
            "owner",
            2,
            "0302ccc8a78287f0d1518a1a8dc76d937b35053982bd017a980b89014a25e1cf",
        ),
        (
            "r4",
            "reader",
            1,
            "d3222ef71119f1951b6fbd7af6f507c0f00e69ed15c678e66e10ffa48ce2e5d0",
        ),
        (
            "r4",
            "reader",
            2,
            "1bae68dc7be2fd1213759243e600390a78d1ed4cd29f230b6ed041d5dead5793",
        ),
        (
            "r4",
            "owner",
            1,
            "8dd11c8f0383c71288d72e8290f5d30a2b35056c703e30228997476be1010f79",
        ),
        (
            "r4",
            "owner",
            2,
            "ae2f8672bb92c3a902189263dea0f20602f6e3033f4d0b2ea27cf453323caff8",
        ),
        (
            "r5",
            "reader",
            1,
            "6be15a25be61a560e13897f4f4b7d5bafba39279ee591cdcc2c02e45127e7304",
        ),
        (
            "r5",
            "reader",
            2,
            "f512462f83b73f8c20141398f119d1d4a99e8cd1d9ac10772dfcbce85d68346c",
        ),
        (
            "r5",
            "owner",
            1,
            "1f1d12fc610a93bbca689f199f11f9d82abb79e2052e6cc49f4fc22e777a3ea7",
        ),
        (
            "r5",
            "owner",
            2,
            "d78ee13669e49c840b88cd0441777609f3840df0adb71d2d9e6c8c3f976b4f6b",
        ),
        (
            "r6",
            "reader",
            1,
            "99ab07a0af842a33118a5c7d8706d7229bc3b71465b61130e04e039a27dfa088",
        ),
        (
            "r6",
            "reader",
            2,
            "9a2fec5d5fd7f4842523381fe5d4e123e08bf3b40527ddba45728cd1141fa626",
        ),
        (
            "r6",
            "owner",
            1,
            "8404d56a1e82c25c98055e2fc13600ffd77a27882faae22049a06f13f133f056",
        ),
        (
            "r6",
            "owner",
            2,
            "f48f5673086776455e77aea985f2a68989fac4f9248e82eae57c2d0d28a31b28",
        ),
        (
            "same",
            "same",
            1,
            "6eb41e6b149d24a1d33b4461785feb54a533dc37145ed9138cce1165c6ab9f6b",
        ),
        (
            "same",
            "same",
            2,
            "4cb42749cc674e31206d4e2ed8a2dbf1b99886e51ee8c7217f2c6d978f559e62",
        ),
        (
            "empty",
            "",
            1,
            "2d4c45950a0f231787be9ac28d1a27eaf5862073d3a0f2654fc9ffb9b6d63dad",
        ),
        (
            "empty",
            "",
            2,
            "a388a0257832cf64338da9d131cecaa0395fa0acf56fce196ff2d622583ba207",
        ),
        (
            "empty",
            "owner",
            1,
            "2f47bd61b79fff31b8268b88c12b8d8e0f46261a6cd6ff1ac25db927ca8034e9",
        ),
        (
            "empty",
            "owner",
            2,
            "d640db571c7743a34e3389a03c0f157666eb291f9195947043aef0c1917344cb",
        ),
        (
            "r4-identity-streams-aes-attachments",
            "reader",
            1,
            "15ef360b32ecd16ad8d0909ae4572d21e2fbc0ee8be78a0c30acf6e02e6853e2",
        ),
        (
            "r4-identity-streams-aes-attachments",
            "reader",
            2,
            "dd0b45d091627f0d5594ee978053ff158a71c71d7d7f171496515a50f5763ece",
        ),
        (
            "r4-identity-streams-aes-attachments",
            "owner",
            1,
            "7883020064b1afa2dcb26567238514a8fa209e3ff05e8588da2a44a6d8387f05",
        ),
        (
            "r4-identity-streams-aes-attachments",
            "owner",
            2,
            "1f9f019c9a488e6bbd3a9c14cefea3b68839a04078c239a96bd04747e4628c95",
        ),
    ] {
        let case = cases
            .iter()
            .find(|c| text(c.get("name").unwrap()) == name)
            .unwrap();
        let bytes = base64_decode(&text(case.get("pdf").unwrap())).unwrap();
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let args = vec![
            format!("--password={password}"),
            format!("--json={version}"),
            "--json-key=encrypt".into(),
            "in.pdf".into(),
        ];
        let out = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(
            out.exit_code, 0,
            "{name} {password} {version}: {}",
            out.stderr
        );
        assert_eq!(
            sha256_bytes(out.stdout.as_bytes())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>(),
            expected,
            "{name} {password} {version}: {}",
            out.stdout
        );
    }
}

#[test]
fn page_labels_and_widget_fields_match_both_json_schemas() {
    let bytes = include_bytes!("../fixtures/qpdf-report-widgets.pdf");
    for (mode, version, expected) in [
        (
            "widgets",
            1,
            "5a094e1991745ac6642836c30934ccf5406aba1598d4074bc69103e5d6102975",
        ),
        (
            "widgets",
            2,
            "327cc67cf86f79777d0d02305c79d16d93817160318e466e2691bfe62f71f3fb",
        ),
        (
            "widgetless",
            1,
            "7ffcff4d049698e8ceaedf85995be2b00293ed80e5372de370d6a5274aa821bf",
        ),
        (
            "widgetless",
            2,
            "183f06a6ed79c931b01d550c1521d4b420c3658e64d31a4154847664ab9b95a1",
        ),
        (
            "noform",
            1,
            "6c33272e71bda82f8e1688ab75f59a6f3d38ec4de28f20dfe8d376a10e4e8eb2",
        ),
        (
            "noform",
            2,
            "a89fdb4152b25755f4ab48a5ec2cfa37aaf8f77eec28a986ffea3e44d370b7a3",
        ),
    ] {
        let mut bytes = bytes.to_vec();
        if mode != "widgets" {
            let (from, to): (&[u8], &[u8]) = if mode == "widgetless" {
                (b"/Annots", b"/Hidden")
            } else {
                (b"/AcroForm", b"/NotAForm")
            };
            let at = bytes.windows(from.len()).position(|w| w == from).unwrap();
            bytes[at..at + from.len()].copy_from_slice(to);
        }
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let args = vec![
            format!("--json={version}"),
            "--json-key=pagelabels".into(),
            "--json-key=acroform".into(),
            "in.pdf".into(),
        ];
        let out = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(out.exit_code, 0, "{mode} {version}: {}", out.stderr);
        assert_eq!(
            sha256_bytes(out.stdout.as_bytes())
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect::<String>(),
            expected,
            "{mode} {version}: {}",
            out.stdout
        );
    }
}

#[test]
fn externalized_images_are_in_page_summaries_and_respect_object_selection() {
    // JS report values with native qpdf dictionary ordering and sidecar separators.
    for (flags, expected) in [
        (
            "--json=1  --json-stream-data=inline --json-stream-prefix=p-",
            "4dda1055269e501c5da7cadf60f17938a718e8383e013ccd4aec4913bc6ac0b9",
        ),
        (
            "--json=2  --json-stream-data=file --json-stream-prefix=p-",
            "2c2502fad8490b85017dd4e852321734efc967e3fbbec9fec4f52c6461f439cd",
        ),
        (
            "--json=1 --json-key=pages --json-stream-data=inline --json-stream-prefix=p-",
            "a3ac6612fcdcb930245741ecfa48af08764807cbd7cc75762dff1802924f2007",
        ),
        (
            "--json=2 --json-key=pages --json-stream-data=file --json-stream-prefix=p-",
            "aa1ba3662e338de9b5510d7c5c7074b34fb1f424e2ec793fed575c5540a86308",
        ),
        (
            "--json=2 --json-object=999 --json-stream-data=file --json-stream-prefix=p-",
            "6640c52c0af840d94be9d94b79df2df38eeb212e963c9dddff5cc3ccf2c8d371",
        ),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            include_bytes!("../fixtures/qpdf-inline-images.pdf"),
            &Default::default(),
        ))
        .unwrap();
        let args = ["in", "--externalize-inline-images", "--ii-min-bytes=1"]
            .into_iter()
            .chain(flags.split_whitespace())
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let out = try_run_archive_command(
            "qpdf",
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
        )
        .unwrap();
        assert_eq!(out.exit_code, 0, "{flags}: {}", out.stderr);
        let digest = sha256_bytes(out.stdout.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>();
        assert_eq!(digest, expected, "{flags}: {}", out.stdout);
        if flags == "--json=2  --json-stream-data=file --json-stream-prefix=p-" {
            // JSON file mode keeps decoded image bytes and replacement page content.
            for (id, bytes) in [
                (4, b"q\n/ImExt4 Do\nQ\n/ImExt5 Do".as_slice()), (6, b""),
                (8, b"\0 EI \x01\x02\x03"), (9, b"\0"),
                (10, b"q\n/ImExt2 Do\nQ\n/ImExt3 Do"),
                (11, b"\0 EI \x01\x02\x03"), (12, b"\0"),
            ] {
                assert_eq!(run_fuse_future(read_fuse_file(
                    &fs.fuse(), format!("/p--{id}").as_bytes(), &Default::default(),
                )).unwrap(), bytes, "stream {id}");
            }
        }
    }
}

#[test]
fn externalized_json_retains_physical_stream_lengths() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(), b"/in.pdf", include_bytes!("../fixtures/qpdf-inline-images.pdf"),
        &Default::default(),
    )).unwrap();
    let args = ["in.pdf", "--externalize-inline-images", "--ii-min-bytes=1", "--json=1"]
        .map(str::to_owned);
    let out = try_run_archive_command(
        "qpdf", &args, "", "/", &Default::default(), &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    ).unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    let report = json::parse(out.stdout.as_bytes(), Default::default()).unwrap();
    // These are the encoded lengths of the JS-compatible replacement streams.
    // Native qpdf also reports physical lengths, with its own image separators.
    for (id, length) in [("4 0 R", 26.), ("8 0 R", 8.), ("9 0 R", 3.),
                         ("10 0 R", 26.), ("11 0 R", 8.), ("12 0 R", 3.)] {
        assert_eq!(report.get("objects").unwrap().get(id).unwrap().get("/Length"),
            Some(&Value::Number(length)), "{id}: {}", out.stdout);
        assert_eq!(report.get("objectinfo").unwrap().get(id).unwrap()
            .get("stream").unwrap().get("length"), Some(&Value::Number(length)), "{id}");
    }
}
