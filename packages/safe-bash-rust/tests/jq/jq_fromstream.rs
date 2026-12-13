use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(fs: Arc<dyn FuseFileSystem>) -> Shell {
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    )
}

fn string(value: &Value) -> String {
    let Value::String(units) = value else {
        panic!("expected string")
    };
    String::from_utf16(units).unwrap()
}

fn quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[test]
fn stream_builtins_match_shared_reference_fixtures() {
    for fixture in [
        include_bytes!("../../../safe-bash-command-jq/src/fixtures/fromstream.json").as_slice(),
        include_bytes!("../../../safe-bash-command-jq/src/fixtures/truncate-stream.json")
            .as_slice(),
    ] {
        let fixture = json::parse(fixture, Default::default()).unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!("expected cases")
        };
        for case in cases {
            let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
            let Value::Array(args) = case.get("args").unwrap() else {
                panic!("expected args")
            };
            let args = args
                .iter()
                .map(|arg| quote(&string(arg)))
                .collect::<Vec<_>>()
                .join(" ");
            let input = quote(&string(case.get("input").unwrap()));
            let result = shell
                .exec(&format!("printf %s {input} | jq {args}"))
                .unwrap();
            assert_eq!(
                Value::Number(result.exit_code as f64),
                *case.get("status").unwrap(),
                "{args}: {}",
                result.stderr
            );
            assert_eq!(result.stdout, string(case.get("stdout").unwrap()), "{args}");
            assert_eq!(result.stderr, string(case.get("stderr").unwrap()), "{args}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn fromstream_preserves_generator_scope_and_stopping() {
    // Recorded jq 1.7 results; no native reference process runs in this test.
    for (filter, expected, status) in [
        (r#"fromstream(([["a"],1],[["a"]]))"#, "{\"a\":1}\n", 0),
        (
            r#"{events: [[["雪",0],"é"],[["雪",1],{}],[["雪",1]],[["雪"]]]} | fromstream(.events[])"#,
            "{\"雪\":[\"é\",{}]}\n",
            0,
        ),
        (
            r#"def rebuild(events): fromstream(events); 7 as $n | rebuild(([[],$n],[[],false]))"#,
            "7\nfalse\n",
            0,
        ),
        (
            r#"first(fromstream(([[0],1],[[0]],error("unreachable"))))"#,
            "[1]\n",
            0,
        ),
        (
            r#"limit(2; fromstream(([[],1],[[],2],error("unreachable"))))"#,
            "1\n2\n",
            0,
        ),
        (r#"[fromstream(([[],1],[[],2]))]"#, "[1,2]\n", 0),
        (r#"fromstream(([[],1],error("later")))"#, "1\n", 5),
    ] {
        let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
        let result = shell.exec(&format!("jq -cn {}", quote(filter))).unwrap();
        assert_eq!(result.exit_code, status, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        if status == 0 {
            assert_eq!(result.stderr, "", "{filter}");
        } else {
            assert!(result.stderr.contains("later"), "{}", result.stderr);
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn stream_builtins_preserve_retained_files_and_cleanup() {
    let input = "{\"雪\":[1,{\"é\":[true,null,{},[]]}]}\n[[],{\"x\":3},4]\nnull\nfalse\n42\n\"text\"\n{}\n[]\n";
    let truncated = "[[0],1]\n[[1,\"é\",0],true]\n[[1,\"é\",1],null]\n[[1,\"é\",2],{}]\n[[1,\"é\",3],[]]\n[[1,\"é\",3]]\n[[1,\"é\"]]\n[[1]]\n[[\"x\"],3]\n[[\"x\"]]\n";
    for (filter, expected) in [
        ("fromstream(inputs)", input),
        ("1|truncate_stream(inputs)", truncated),
    ] {
        for profile in ["memory", "mount", "overlay"] {
            for mask in ["022", "077"] {
                let base: Arc<dyn FuseFileSystem> = Arc::new(MemoryVfs::new().fuse());
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: base,
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => {
                        Arc::new(OverlayFuse::new(base, Arc::new(MemoryVfs::new().fuse())).unwrap())
                    }
                    _ => base,
                };
                let mut shell = shell(fs.clone());
                let setup = shell.exec(&format!("umask {mask}; printf %s {} > input; ln input alias; printf old > report; chmod 640 report", quote(input))).unwrap();
                assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
                let mut source = run_fuse_future(read_fuse_file_stream(
                    fs.as_ref(),
                    b"/input",
                    &Default::default(),
                ))
                .unwrap();
                let mut old_output = run_fuse_future(read_fuse_file_stream(
                    fs.as_ref(),
                    b"/report",
                    &Default::default(),
                ))
                .unwrap();
                let before = stat_fuse_path(fs.as_ref(), b"/input", &Default::default()).unwrap();
                let old_report =
                    stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
                let result = shell.exec(&format!("jq -cn --stream '{filter}' input > report && jq -cn --stream '{filter}' < alias > fresh")).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stderr.as_str(),
                        result.stdout.as_str()
                    ),
                    (0, "", ""),
                    "{profile}/{mask}"
                );
                assert!(!result.used_typescript_bridge);
                for (path, bytes) in [
                    (b"/input".as_slice(), input),
                    (b"/alias", input),
                    (b"/report", expected),
                    (b"/fresh", expected),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        bytes.as_bytes(),
                        "{filter}/{profile}/{mask}"
                    );
                }
                let after = stat_fuse_path(fs.as_ref(), b"/input", &Default::default()).unwrap();
                assert!(before.metadata.identity.is_some());
                assert_eq!(before.metadata.identity, after.metadata.identity);
                let alias = stat_fuse_path(fs.as_ref(), b"/alias", &Default::default()).unwrap();
                assert_eq!(alias.metadata.identity, after.metadata.identity);
                assert_eq!(alias.metadata.nlink, Some(2));
                assert_eq!(after.metadata.nlink, Some(2));
                assert_eq!(before.metadata.mode, after.metadata.mode);
                let report = stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
                assert!(old_report.metadata.identity.is_some());
                assert_eq!(old_report.metadata.identity, report.metadata.identity);
                assert_eq!(report.metadata.mode & 0o777, 0o640);
                assert_eq!(report.metadata.nlink, Some(1));
                let fresh = stat_fuse_path(fs.as_ref(), b"/fresh", &Default::default()).unwrap();
                assert_eq!(
                    fresh.metadata.mode & 0o777,
                    if mask == "022" { 0o644 } else { 0o600 }
                );
                assert_eq!(
                    source
                        .by_ref()
                        .collect::<Result<Vec<_>, _>>()
                        .unwrap()
                        .concat(),
                    input.as_bytes()
                );
                assert_eq!(
                    old_output
                        .by_ref()
                        .collect::<Result<Vec<_>, _>>()
                        .unwrap()
                        .concat(),
                    b"old"
                );
                source.close().unwrap();
                old_output.close().unwrap();
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn truncate_stream_preserves_scope_slicing_and_stopping() {
    // Recorded jq 1.7 results; no native reference process runs in this test.
    for (filter, expected, status, stderr) in [
        (
            r#"1|truncate_stream(([["root","a"],1],[["root","b"],2],[["root","b"]],[["root"]]))"#,
            "[[\"a\"],1]\n[[\"b\"],2]\n[[\"b\"]]\n",
            0,
            "",
        ),
        (
            r#"def trim(events): truncate_stream(events); 7 as $n | 1 | trim(([["雪",0],$n],[["雪",1],.],[["雪",1]],[["雪"]]))"#,
            "[[0],7]\n[[1],null]\n[[1]]\n",
            0,
            "",
        ),
        (
            r#"limit(2; 1|truncate_stream(([["root"]],[["root",0],1],[["root",1],2],error("unreachable"))))"#,
            "[[0],1]\n[[1],2]\n",
            0,
            "",
        ),
        (
            r#"1|truncate_stream(([["root",0],1],error("later")))"#,
            "[[0],1]\n",
            5,
            "jq: error (at <unknown>): later\n",
        ),
        (
            r#"[(-1,0,1.5,3,null,"depth") | truncate_stream(([[0,1,2],"x"],[[],"root"]))]"#,
            "[[[2],\"x\"],[[],\"root\"],[[0,1,2],\"x\"],[[1,2],\"x\"],[[0,1,2],\"x\"],[[],\"root\"]]\n",
            0,
            "",
        ),
        (
            "0|truncate_stream((null,[],[true,1]))",
            "",
            5,
            "jq: error (at <unknown>): boolean (true) has no length\n",
        ),
    ] {
        let mut shell = shell(Arc::new(MemoryVfs::new().fuse()));
        let result = shell.exec(&format!("jq -cn {}", quote(filter))).unwrap();
        assert_eq!(result.exit_code, status, "{filter}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{filter}");
        assert_eq!(result.stderr, stderr, "{filter}");
        assert!(!result.used_typescript_bridge);
    }
}
