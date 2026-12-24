use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xq_force_list_matches_recorded_upstream_output() {
    // kislyuk/yq xq 3.4.3, xmltodict 1.1.1, jq 1.8.2.
    // Reference tools are not executed by this test.
    for (args, xml, expected) in [
        (
            "--xml-force-list a .",
            "<r><a>one</a></r>",
            "{\n  \"r\": {\n    \"a\": [\n      \"one\"\n    ]\n  }\n}\n",
        ),
        (
            "--xml-force-list a --xml-force-list b .",
            "<r><a>one</a><b>two</b></r>",
            "{\n  \"r\": {\n    \"a\": [\n      \"one\"\n    ],\n    \"b\": [\n      \"two\"\n    ]\n  }\n}\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("printf '%s' '{xml}' | xq {args}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn xq_force_list_preserves_element_shapes_and_jq_operands() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r a=\"attr\"><a/><a>two</a><b><a>three</a></b><c>text</c></r>",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (command, expected) in [
        (
            "xq -c --xml-force-list=a --xml-force-list a --xml-force-list r . /xml",
            "{\"r\":[{\"@a\":\"attr\",\"a\":[null,\"two\"],\"b\":{\"a\":[\"three\"]},\"c\":\"text\"}]}\n",
        ),
        (
            "xq -nc --xml-force-list a input /xml /missing",
            "{\"r\":{\"@a\":\"attr\",\"a\":[null,\"two\"],\"b\":{\"a\":[\"three\"]},\"c\":\"text\"}}\n",
        ),
        (
            "xq -c --xml-force-list missing . /xml",
            "{\"r\":{\"@a\":\"attr\",\"a\":[null,\"two\"],\"b\":{\"a\":\"three\"},\"c\":\"text\"}}\n",
        ),
        (
            "xq --arg flag --xml-force-list -r '$flag' /xml",
            "--xml-force-list\n",
        ),
        ("xq -c --xml-force-list b '.r.b[0].a' /xml", "\"three\"\n"),
        (
            "printf '<a/>' | xq -c --xml-force-list a .",
            "{\"a\":[null]}\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
    let result = shell.exec("xq --xml-force-list").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "xq: --xml-force-list requires an operand\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xq_force_list_keeps_input_and_output_limits() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r><a>one</a></r>",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..ShellLimits::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 8,
                ..ShellLimits::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("xq -c --xml-force-list a . /xml").unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}
