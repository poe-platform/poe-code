use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xq_item_depth_matches_recorded_xmltodict_outputs() {
    // kislyuk/yq 3.4.3 + xmltodict 1.1.1 + jq 1.8.2; no reference tools at runtime.
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r><a>one</a><a>two</a></r>",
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
    for (args, expected) in [
        (
            "--xml-item-depth 1 .",
            "{\n  \"a\": [\n    \"one\",\n    \"two\"\n  ]\n}\n",
        ),
        ("--xml-item-depth 2 .", "\"one\"\n\"two\"\n"),
        (
            "--xml-item-depth=0 -c .",
            "{\"r\":{\"a\":[\"one\",\"two\"]}}\n",
        ),
        ("--xml-item-depth=3 -c .", ""),
        ("--xml-item-depth +2 -c .", "\"one\"\n\"two\"\n"),
        ("--xml-item-depth 2 -cs .", "[\"one\",\"two\"]\n"),
        ("--xml-item-depth 2 -r 'select(. == \"two\")'", "two\n"),
        (
            "--arg flag --xml-item-depth -r '$flag'",
            "--xml-item-depth\n",
        ),
    ] {
        let result = shell.exec(&format!("xq {args} /xml")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xq_item_depth_preserves_subtree_shapes_and_document_boundaries() {
    let fs = MemoryVfs::new();
    for (path, xml) in [
        (
            b"/one".as_slice(),
            r#"<r xmlns:p="urn:test"><p:a id="1"><b>x</b><b>y</b>tail</p:a><empty/></r>"#,
        ),
        (b"/two".as_slice(), "<r><a><![CDATA[é]]>&amp;</a></r>"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            xml.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("xq --xml-item-depth 2 -cs . /one /two").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "[{\"@id\":\"1\",\"b\":[\"x\",\"y\"],\"#text\":\"tail\"},null,\"é&\"]\n"
    );
    assert_eq!(result.stderr, "");
}

#[test]
fn xq_item_depth_emits_before_malformed_tail_and_stops_on_halt() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (filter, status, output) in [(".", 1, "\"one\"\n"), ("halt", 0, "")] {
        let result = shell
            .exec(&format!(
                "printf '%s' '<r><a>one</a></wrong>' | xq --xml-item-depth 2 -c {filter}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, status, "{result:?}");
        assert_eq!(result.stdout, output);
        assert_eq!(result.stderr.is_empty(), status == 0, "{result:?}");
    }
    for xml in [
        "<r><a>one</a>",
        "<r/><r/>",
        "<r><a>&missing;</a></r>",
        "<!DOCTYPE r><r/>",
    ] {
        let result = shell
            .exec(&format!("printf '%s' '{xml}' | xq --xml-item-depth 2 -c ."))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{xml}: {result:?}");
        assert!(result.stderr.contains("Invalid XML:"), "{result:?}");
    }
}

#[test]
fn xq_item_depth_rejects_invalid_options_without_opening_input() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in [
        "--xml-item-depth",
        "--xml-item-depth=",
        "--xml-item-depth -1",
        "--xml-item-depth 1.5",
        "--xml-item-depth Infinity",
        "--xml-item-depth 18446744073709551616",
    ] {
        let result = shell.exec(&format!("xq {option}")).unwrap();
        assert_eq!(result.exit_code, 2, "{option}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.starts_with("xq: --xml-item-depth"),
            "{result:?}"
        );
    }
}

#[test]
fn xq_item_depth_preserves_input_and_output_limits() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r><a>one</a><a>two</a></r>",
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
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 10,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 5,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("xq --xml-item-depth 2 -c . /xml").unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn xq_item_depth_streams_chunks_and_keeps_utf8_and_utf16_decoding() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let xml = "<r><a>é😀</a><a/></r>";
    let utf16le: Vec<u8> = [0xff, 0xfe]
        .into_iter()
        .chain(xml.encode_utf16().flat_map(u16::to_le_bytes))
        .collect();
    let utf16be: Vec<u8> = [0xfe, 0xff]
        .into_iter()
        .chain(xml.encode_utf16().flat_map(u16::to_be_bytes))
        .collect();
    for bytes in [xml.as_bytes().to_vec(), utf16le, utf16be] {
        for chunk_size in [1, 7, 4096] {
            let chunks: Vec<_> = bytes
                .chunks(chunk_size)
                .map(|chunk| Ok(chunk.to_vec()))
                .collect();
            let result = shell
                .exec_with_stream("xq --xml-item-depth 2 -c .", chunks.into_iter())
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "\"é😀\"\nnull\n");
            assert_eq!(result.stderr, "");
        }
    }
    for filter in ["halt", "-n input"] {
        let mut reads = 0;
        let chunks = std::iter::from_fn(move || {
            reads += 1;
            assert_eq!(reads, 1, "jq must stop before reading the next chunk");
            Some(Ok(b"<r><a>one</a>".to_vec()))
        });
        let result = shell
            .exec_with_stream(&format!("xq --xml-item-depth 2 -c {filter}"), chunks)
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            result.stdout,
            if filter == "halt" { "" } else { "\"one\"\n" }
        );
        assert_eq!(result.stderr, "");
    }
    let result = shell.exec_with_stream(
        "xq --xml-item-depth 2 -c .",
        vec![Ok(b"<r><a>one</a>".to_vec()), Err("input failed".into())].into_iter(),
    );
    let result = result.unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "\"one\"\n");
    assert_eq!(result.stderr, "xq: input failed\n");
}

#[test]
fn xq_item_depth_combines_with_force_list() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf '%s' '<r><a><b>one</b></a></r>' | xq --xml-item-depth 2 --xml-force-list b -c .").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "{\"b\":[\"one\"]}\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn xq_item_depth_stops_reading_when_output_or_work_budget_is_exhausted() {
    for (filter, limits, expected) in [
        (
            ".",
            ShellLimits {
                max_output_bytes: 5,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            "'while(true;.)'",
            ShellLimits {
                max_loop_iterations: 3,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(limits);
        let mut reads = 0;
        let chunks = std::iter::from_fn(move || {
            reads += 1;
            assert_eq!(
                reads, 1,
                "a spent budget must stop before reading another chunk"
            );
            Some(Ok(b"<r><a>one</a>".to_vec()))
        });
        let result = shell.exec_with_stream(&format!("xq --xml-item-depth 2 -c {filter}"), chunks);
        let error = match result {
            Err(error) => error,
            Ok(output) => {
                assert_eq!(output.exit_code, 5);
                output.stderr
            }
        };
        assert!(error.contains(expected), "{error}");
    }
}
