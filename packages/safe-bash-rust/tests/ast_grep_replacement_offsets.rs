use mcp_protocol_rust::json::{Value, parse};
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(source: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.ts",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn scan_fix_offsets_use_original_source_bytes() {
    // The first case retains the offsets recorded from ast-grep 0.45.3.
    // UTF-8, CRLF, and an enclosing call exercise the same original-source span.
    for (source, constraint, start, end, matched, replacement) in [
        ("// before\nf(a);\n// after\n", "", 10, 14, "f(a)", "g(a)"),
        (
            "// é🦀\r\nf(\"é\");\r\n",
            "",
            11,
            18,
            "f(\"é\")",
            "g(\"é\")",
        ),
        (
            "// é\nwrap(f(a));\n",
            r#", "inside":{"pattern":"wrap($CALL)"}"#,
            11,
            15,
            "f(a)",
            "g(a)",
        ),
    ] {
        for mode in ["compact", "pretty", "stream"] {
            let mut sh = shell(source);
            let result = sh.exec(&format!(
                "ast-grep scan --inline-rules '{{\"id\":\"call\",\"language\":\"TypeScript\",\"severity\":\"warning\",\"rule\":{{\"pattern\":\"f($X)\"{constraint}}},\"fix\":\"g($X)\"}}' --json={mode} input.ts"
            )).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
            let parsed = parse(result.stdout.as_bytes(), Default::default()).unwrap();
            let record = if mode == "stream" {
                &parsed
            } else {
                let Value::Array(records) = &parsed else {
                    panic!("{parsed:?}")
                };
                assert_eq!(records.len(), 1, "{source:?} {mode}: {result:?}");
                &records[0]
            };
            let offsets = parse(
                format!(r#"{{"start":{start},"end":{end}}}"#).as_bytes(),
                Default::default(),
            )
            .unwrap();
            assert_eq!(
                record.get("replacementOffsets"),
                Some(&offsets),
                "{source:?} {mode}"
            );
            assert_eq!(
                record.get("replacement"),
                Some(&Value::String(replacement.encode_utf16().collect()))
            );
            assert_eq!(&source[start..end], matched);
            assert_eq!(sh.exec("cat input.ts").unwrap().stdout, source);
        }
    }
}

#[test]
fn run_update_offsets_do_not_shift_after_earlier_edits() {
    let mut sh = shell("f(a); f(b);\n");
    let result = sh
        .exec("sg run -p 'f($X)' -r 'longer($X)' -U --json=compact input.ts")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(!result.used_typescript_bridge);
    let Value::Array(records) = parse(result.stdout.as_bytes(), Default::default()).unwrap() else {
        panic!("{result:?}")
    };
    assert_eq!(records.len(), 2);
    for (record, expected) in records
        .iter()
        .zip([r#"{"start":0,"end":4}"#, r#"{"start":6,"end":10}"#])
    {
        assert_eq!(
            record.get("replacementOffsets"),
            Some(&parse(expected.as_bytes(), Default::default()).unwrap())
        );
    }
    assert_eq!(
        sh.exec("cat input.ts").unwrap().stdout,
        "longer(a); longer(b);\n"
    );
}

#[test]
fn matches_without_a_fix_omit_replacement_offsets() {
    let result = shell("f(a);\n")
        .exec("ast-grep -p 'f($X)' --json=compact input.ts")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let Value::Array(records) = parse(result.stdout.as_bytes(), Default::default()).unwrap() else {
        panic!("{result:?}")
    };
    assert_eq!(records.len(), 1);
    assert!(records[0].get("replacement").is_none());
    assert!(records[0].get("replacementOffsets").is_none());
}
