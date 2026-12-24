use mcp_protocol_rust::json::{Value, parse};
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn htmlq_snapshots_selections_and_removes_only_within_live_selected_subtrees() {
    // Q18 records htmlq 0.5.0 (bfcb1d1d11a80fdd92c0dace1e7e559fbdb225cb):
    // remove only the first match. Reference tools never run in this suite.
    let Value::Array(cases) = parse(
        include_bytes!("../fixtures/htmlq-removal.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: memory,
                    read_only: false,
                }])
                .unwrap(),
            ),
            "overlay" => {
                Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap())
            }
            _ => memory,
        };
        let mut shell = Shell::new(
            fs,
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("mkdir /work; cd /work").unwrap().exit_code, 0);
        for case in &cases {
            let input = text(case.get("input").unwrap());
            let expected = text(case.get("expected").unwrap());
            let Value::Array(args) = case.get("args").unwrap() else {
                panic!("expected args")
            };
            let args = args
                .iter()
                .map(|arg| format!("'{}'", text(arg)))
                .collect::<Vec<_>>()
                .join(" ");
            for (umask, mode) in [("022", "644"), ("077", "600")] {
                let setup = shell
                    .exec(&format!(
                        "umask {umask}; printf %s '{input}' >page.html; ln page.html alias"
                    ))
                    .unwrap();
                assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                for command in [
                    format!("htmlq {args} -f page.html"),
                    format!("cat page.html | htmlq {args}"),
                ] {
                    let result = shell
                        .exec(&format!("exec 3<page.html; {command}; htmlq_status=$?; cat <&3; exec 3<&-; test $htmlq_status -eq 0"))
                        .unwrap();
                    assert_eq!(
                        (result.exit_code, result.stderr.as_str()),
                        (0, ""),
                        "{result:?}"
                    );
                    assert!(!result.used_typescript_bridge);
                    let actual = result
                        .stdout
                        .strip_suffix(&input)
                        .expect("retained reader must preserve input bytes");
                    if actual != expected {
                        failures.push(format!(
                            "{profile}/{umask}: {command}: {:?} != {expected:?}",
                            actual
                        ));
                    }
                }
                let retained = shell
                    .exec("cat page.html alias; stat -c '%a %h' page.html alias")
                    .unwrap();
                assert_eq!((retained.exit_code, retained.stderr.as_str()), (0, ""));
                assert_eq!(
                    retained.stdout,
                    format!("{input}{input}{mode} 2\n{mode} 2\n")
                );
                let cleanup = shell.exec("rm page.html alias; ls -1A").unwrap();
                assert_eq!(
                    (
                        cleanup.exit_code,
                        cleanup.stdout.as_str(),
                        cleanup.stderr.as_str()
                    ),
                    (0, "", "")
                );
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures.join("\n")
    );
}
