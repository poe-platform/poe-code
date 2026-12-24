use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded xan 0.62.0-rc.2 expectations from commit
// 402b12355c991033e2bc275ac08564e4f57b8963, tests/test_network.rs.
#[test]
fn network_matches_recorded_upstream_outputs() {
    for (args, input, expected) in [
        (
            "edgelist source target -f nodelist --degrees",
            "source,target\nA,B\nB,C\n",
            "node,degree,in_degree,out_degree\nA,1,0,1\nB,2,1,1\nC,1,1,0\n",
        ),
        (
            "edgelist source target -f nodes -UD",
            "source,target\nA,B\nB,C\n",
            "node,degree\nA,1\nB,2\nC,1\n",
        ),
        (
            "edgelist source target -S -f nodelist",
            "source,target\nA,B\nB,C\n",
            "node\nA\nB\nC\n",
        ),
        (
            "edgelist source target --minify",
            "source,target\nA,B\nB,C\n",
            "{\"options\":{\"allowSelfLoops\":false,\"multi\":false,\"type\":\"directed\"},\"nodes\":[{\"key\":\"A\"},{\"key\":\"B\"},{\"key\":\"C\"}],\"edges\":[{\"source\":\"A\",\"target\":\"B\"},{\"source\":\"B\",\"target\":\"C\"}]}\n",
        ),
        (
            "nodelist node --minify",
            "node,name\nA,john\nB,silver\nC,babka\n",
            "{\"options\":{\"allowSelfLoops\":false,\"multi\":false,\"type\":\"directed\"},\"nodes\":[{\"key\":\"A\",\"attributes\":{\"name\":\"john\"}},{\"key\":\"B\",\"attributes\":{\"name\":\"silver\"}},{\"key\":\"C\",\"attributes\":{\"name\":\"babka\"}}],\"edges\":[]}\n",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan network {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn network_handles_loops_duplicates_quotes_and_headerless_input() {
    for (args, input, expected) in [
        (
            "edgelist 0 1 -n -d';' -f nodelist -D",
            "B;B\nB;A\nB;A\nA;B\n",
            "node,degree,in_degree,out_degree\nB,5,2,3\nA,3,2,1\n",
        ),
        (
            "edgelist s t -f nodelist -UD",
            "s,t\nB,B\nB,A\nA,B\n",
            "node,degree\nB,4\nA,2\n",
        ),
        (
            "edgelist s t -f nodelist",
            "s,t\n\"A,B\",\"q\"\"r\"\n",
            "node\n\"A,B\"\n\"q\"\"r\"\n",
        ),
        (
            "nodelist id -f nodelist -D",
            "id,name\nB,before\nA,first\nB,after\n",
            "node,name,degree,in_degree,out_degree\nB,after,0,0,0\nA,first,0,0,0\n",
        ),
        (
            "edgelist s t -f nodelist -D",
            "s,t\n",
            "node,degree,in_degree,out_degree\n",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan network {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn network_rejects_invalid_inputs_without_mutating_output() {
    let mut shell = shell();
    shell.exec("printf KEEP >output").unwrap();
    for (args, input) in [
        ("", "s,t\nA,B\n"),
        ("edgelist s", "s,t\nA,B\n"),
        ("edgelist missing t", "s,t\nA,B\n"),
        ("edgelist s,t t", "s,t\nA,B\n"),
        ("edgelist s,missing t", "s,t\nA,B\n"),
        ("edgelist s t --degrees", "s,t\nA,B\n"),
        ("edgelist s t -f nodelist --minify", "s,t\nA,B\n"),
        ("edgelist s t --format invalid", "s,t\nA,B\n"),
        ("edgelist s t --nodes other", "s,t\nA,B\n"),
        ("edgelist s t --delimiter xx", "s,t\nA,B\n"),
        ("edgelist s t --simple=true", "s,t\nA,B\n"),
        ("edgelist s t -D -D", "s,t\nA,B\n"),
        ("edgelist s t a b", "s,t\nA,B\n"),
        ("edgelist s t", "s,t\nA,B\nC\n"),
        ("edgelist s t", "s,t\n\"unterminated,B\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("xan network {args} -o output"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("xan network:"), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output").unwrap().stdout, "KEEP");
    }
}

#[test]
fn network_reads_and_writes_only_the_supplied_vfs() {
    let mut shell = shell();
    assert_eq!(shell.exec("mkdir dir; printf 's,t\\nA,B\\nB,C\\n' >dir/input; printf KEEP >existing; chmod 640 existing").unwrap().exit_code, 0);
    for path in ["existing", "dir/result.tsv"] {
        let result = shell
            .exec(&format!(
                "xan network edgelist s t dir/input -f nodelist -D -o {path}"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", ""),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
        let expected = "node,degree,in_degree,out_degree\nA,1,0,1\nB,2,1,1\nC,1,1,0\n";
        assert_eq!(
            shell.exec(&format!("cat {path}")).unwrap().stdout,
            if path.ends_with(".tsv") {
                expected.replace(',', "\t")
            } else {
                expected.into()
            }
        );
    }
    assert_eq!(shell.exec("stat -c %a existing").unwrap().stdout, "640\n");
    for path in ["dir", "missing/file", "existing/child"] {
        let result = shell
            .exec(&format!("xan network edgelist s t dir/input -o {path}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("output file"), "{result:?}");
    }
    let result = shell.exec("xan network edgelist s t /etc/passwd").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
}

#[test]
fn network_bounds_input_graph_work_and_output_before_writing() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 16,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 2048,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 2,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = shell();
        shell.exec("printf KEEP >output").unwrap();
        shell.set_limits(limits);
        let error = shell
            .exec_with_options(
                "xan network edgelist s t -o output",
                ExecOptions {
                    stdin: Some(format!("s,t\n{}", "A,B\n".repeat(30))),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(error.contains(expected), "{expected}: {error}");
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat output").unwrap().stdout, "KEEP");
    }
}

#[test]
fn network_respects_read_only_mounts() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let fs = Arc::new(MemoryVfs::new().fuse());
    let options = ShellOptions {
        cwd: Some("/".into()),
        mode: BackendMode::NativeOnly,
        ..Default::default()
    };
    let mut writable = Shell::new(fs.clone(), options.clone());
    writable
        .exec("printf 's,t\\nA,B\\n' >input; printf KEEP >output")
        .unwrap();
    let mut mounted = Shell::new(
        Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: fs,
                read_only: true,
            }])
            .unwrap(),
        ),
        options,
    );
    let result = mounted
        .exec("xan network edgelist s t input -o output")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(writable.exec("cat output").unwrap().stdout, "KEEP");
}

#[test]
fn network_json_preserves_graph_options_attributes_and_pretty_output() {
    for (args, input, expected) in [
        (
            "edgelist s t -U --minify",
            "s,t,w\nB,A,1\nA,B,2\nB,B,3\n",
            "{\"options\":{\"allowSelfLoops\":true,\"multi\":true,\"type\":\"undirected\"},\"nodes\":[{\"key\":\"B\"},{\"key\":\"A\"}],\"edges\":[{\"source\":\"B\",\"target\":\"A\",\"undirected\":true,\"attributes\":{\"w\":1}},{\"source\":\"B\",\"target\":\"A\",\"undirected\":true,\"attributes\":{\"w\":2}},{\"source\":\"B\",\"target\":\"B\",\"undirected\":true,\"attributes\":{\"w\":3}}]}\n",
        ),
        (
            "nodelist id --minify",
            "id,n,large,mixed\nA,1,9007199254740993,1\nB,,9007199254740994,text\nA,3,9007199254740995,2\n",
            "{\"options\":{\"allowSelfLoops\":false,\"multi\":false,\"type\":\"directed\"},\"nodes\":[{\"key\":\"A\",\"attributes\":{\"n\":3,\"large\":\"9007199254740995\",\"mixed\":\"2\"}},{\"key\":\"B\",\"attributes\":{\"n\":\"\",\"large\":\"9007199254740994\",\"mixed\":\"text\"}}],\"edges\":[]}\n",
        ),
        (
            "nodelist id",
            "id\nA\n",
            "{\n  \"options\": {\n    \"allowSelfLoops\": false,\n    \"multi\": false,\n    \"type\": \"directed\"\n  },\n  \"nodes\": [\n    {\n      \"key\": \"A\"\n    }\n  ],\n  \"edges\": []\n}\n",
        ),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan network {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
