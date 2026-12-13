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
fn fromstream_matches_shared_reference_fixtures() {
    let fixture = json::parse(
        include_bytes!("../../../safe-bash-command-jq/src/fixtures/fromstream.json"),
        Default::default(),
    )
    .unwrap();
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
fn fromstream_file_routes_preserve_retained_files_and_cleanup() {
    let input = "{\"雪\":[1,{\"é\":[true,null,{},[]]}]}\n[[],{\"x\":3},4]\nnull\nfalse\n42\n\"text\"\n{}\n[]\n";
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
            let old_report = stat_fuse_path(fs.as_ref(), b"/report", &Default::default()).unwrap();
            let result = shell.exec("jq -cn --stream 'fromstream(inputs)' input > report; jq -cn --stream 'fromstream(inputs)' < alias > fresh").unwrap();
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
            for path in [b"/input".as_slice(), b"/alias", b"/report", b"/fresh"] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    input.as_bytes(),
                    "{profile}/{mask}"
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
