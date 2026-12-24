use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn native_shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xan_window_recorded_native_result() {
    // Recorded xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    let result = native_shell()
        .exec_with_options(
            "xan window 'row_number() as row, lag(n) as prev, cumsum(n) as total'",
            ExecOptions {
                stdin: Some("n\n1\n2\n3\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "n,row,prev,total\n1,1,,1\n2,2,1,3\n3,3,2,6\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xan_window_bounded_functions_and_options() {
    // Additional bounded-profile checks; the separate test above is the recorded upstream case.
    for (command, input, expected) in [
        (
            "xan window 'row_number() as r, lag(n) as p, lead(n) as q, cumsum(n) as s, cummin(n) as lo, cummax(n) as hi, rolling_sum(2,n) as roll' -g g",
            "g,n\na,3\nb,8\na,1\nb,2\na,4\n",
            "g,n,r,p,q,s,lo,hi,roll\na,3,1,,1,3,3,3,\nb,8,1,,2,8,8,8,\na,1,2,3,4,4,1,3,4\nb,2,2,8,,10,2,8,10\na,4,3,1,,8,1,4,5\n",
        ),
        (
            "xan window 'row_number() as r, lead(n) as q, cumsum(n) as s' --groupby=g --sorted",
            "g,n\na,3\na,1\nb,2\na,4\n",
            "g,n,r,q,s\na,3,1,1,3\na,1,2,,4\nb,2,1,,2\na,4,1,,4\n",
        ),
        (
            "xan window 'cumsum(n) as n, lag(n) as old' -O",
            "n\n1\n2\n3\n",
            "n,old\n1,\n3,1\n6,2\n",
        ),
        (
            "xan window -n -d';' 'row_number() as r, lag(0,0) as same, cumsum(0) as s' -",
            "1;x\n2;y\n",
            "1,x,1,1,1\n2,y,2,2,3\n",
        ),
        (
            "xan window \"lag(n,2,'none, yet') as 'old value', lead(n,0) as self\"",
            "n\n\"Zoë,東京\"\n\"two\nlines\"\nlast\n",
            "n,old value,self\n\"Zoë,東京\",\"none, yet\",\"Zoë,東京\"\n\"two\nlines\",\"none, yet\",\"two\nlines\"\nlast,\"Zoë,東京\",last\n",
        ),
        (
            "xan window 'cumsum(n), rolling_sum(1,n)'",
            "n\n1.5\n-0.5\n",
            "n,cumsum(n),\"rolling_sum(1,n)\"\n1.5,1.5,1.5\n-0.5,1,-0.5\n",
        ),
        ("xan window 'row_number() as r'", "n\n", "n,r\n"),
        ("xan window 'row_number() as r'", "", ""),
        (
            "xan window \"row_number() AS 'row (ordinal)'\"",
            "n\n1\n",
            "n,row (ordinal)\n1,1\n",
        ),
        (
            "xan window 'row_number() as r' -g a,b",
            "a,b\n\"x,y\",z\nx,\"y,z\"\n\"x,y\",z\n",
            "a,b,r\n\"x,y\",z,1\nx,\"y,z\",1\n\"x,y\",z,2\n",
        ),
        (
            "xan window 'cumsum(n) as total' -g 'g,g:g,g*'",
            "g,n\na,1\nb,2\na,3\n",
            "g,n,total\na,1,1\nb,2,2\na,3,4\n",
        ),
        (
            "xan window 'cumsum(n) as total' -g '!n'",
            "g,n\na,1\nb,2\na,3\n",
            "g,n,total\na,1,1\nb,2,2\na,3,4\n",
        ),
    ] {
        let result = native_shell()
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_window_rejects_invalid_input_before_replacing_output() {
    for (arguments, input) in [
        ("", "n\n1\n"),
        ("'unknown(n)'", "n\n1\n"),
        ("'cumsum(missing)'", "n\n"),
        ("'row_number(n)'", "n\n1\n"),
        ("'lag()'", "n\n1\n"),
        ("'lag(n,1,2,3)'", "n\n1\n"),
        ("'lag(n,-1)'", "n\n1\n"),
        ("'lead(n,18446744073709551616)'", "n\n1\n"),
        ("'rolling_sum(0,n)'", "n\n1\n"),
        ("'cumsum(n) trailing'", "n\n1\n"),
        ("'cumsum(n) as'", "n\n1\n"),
        ("\"cumsum(n) as ''\"", "n\n1\n"),
        ("'cumsum(n'", "n\n1\n"),
        ("'cumsum(n)), row_number()'", "n\n1\n"),
        ("'cumsum(abs(n))'", "n\n1\n"),
        ("'row_number(),'", "n\n1\n"),
        ("\"lag(n,1,'missing)\"", "n\n1\n"),
        ("'cumsum(n)' -g missing", "n\n1\n"),
        ("'cumsum(n)' -g n,missing", "n\n1\n"),
        ("'cumsum(n)' -g n:missing", "n\n1\n"),
        ("'cumsum(n)' -g ''", "n\n1\n"),
        ("'cumsum(n)'", "n\n1\nnope\n"),
        ("'cumsum(n)'", "n\nNaN\n"),
        ("'cumsum(n)'", "n\n1e308\n1e308\n"),
        ("'rolling_sum(2,n)'", "n\n1e308\n1e308\n"),
        ("'lag(n)'", "n\n1,2\n"),
        ("'lag(n)' -d ab", "n\n1\n"),
        ("'lag(n)' -d", "n\n1\n"),
        ("'lag(n)' --unknown", "n\n1\n"),
        ("'lag(n)' --no-headers=true", "n\n1\n"),
        ("'lag(n)' -g n -g n", "n\n1\n"),
        ("'lag(n)' missing.csv", "n\n1\n"),
        ("'lag(n)' a b", "n\n1\n"),
    ] {
        let mut shell = native_shell();
        assert_eq!(shell.exec("printf KEEP > output.csv").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                &format!("xan window -o output.csv {arguments}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{arguments}: {result:?}");
        assert!(result.stderr.starts_with("xan window:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn xan_window_honors_limits_before_writing() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 12,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_loop_iterations: 1,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        for output in ["", " -o output.csv"] {
            let mut shell = native_shell();
            assert_eq!(shell.exec("printf KEEP > output.csv").unwrap().exit_code, 0);
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!(
                    "xan window 'row_number() as row, lead(n) as next, cumsum(n) as sum'{output}"
                ),
                ExecOptions {
                    stdin: Some("n\n1\n2\n3\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert_eq!(result.stdout, "");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{error}");
            shell.set_limits(Default::default());
            assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
        }
    }
}

#[test]
fn xan_window_uses_vfs_input_output_and_mount_authority() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let root = Arc::new(MemoryVfs::new().fuse());
    let options = ShellOptions {
        cwd: Some("/".into()),
        mode: BackendMode::NativeOnly,
        ..Default::default()
    };
    let mut shell = Shell::new(root.clone(), options.clone());
    assert_eq!(
        shell
            .exec(
                "mkdir data && printf 'n\\n1\\n2\\n' > data/input.csv && printf KEEP > output.csv"
            )
            .unwrap()
            .exit_code,
        0
    );
    for (path, expected) in [
        ("out.tsv", "n\tsum\n1\t1\n2\t3\n"),
        ("out.psv", "n|sum\n1|1\n2|3\n"),
        ("out.ssv", "n;sum\n1;1\n2;3\n"),
        ("-", "n,sum\n1,1\n2,3\n"),
    ] {
        let result = shell
            .exec(&format!(
                "cd /data; xan window 'cumsum(n) as sum' input.csv --output={path}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        if path == "-" {
            assert_eq!(result.stdout, expected);
        } else {
            assert_eq!(result.stdout, "");
            assert_eq!(
                shell.exec(&format!("cat /data/{path}")).unwrap().stdout,
                expected
            );
        }
    }
    let mounted = Arc::new(
        MountFuse::new(vec![FuseMount {
            path: "/".into(),
            core: root,
            read_only: true,
        }])
        .unwrap(),
    );
    let mut shell = Shell::new(mounted, options);
    let result = shell
        .exec("xan window 'cumsum(n)' /data/input.csv -o output.csv")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat output.csv").unwrap().stdout, "KEEP");
    let result = shell
        .exec("xan window 'row_number()' /etc/hostname")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
}
