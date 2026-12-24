use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn xan_tokenize_recorded_native_result() {
    // Recorded xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "xan tokenize words text --sep '|'",
            ExecOptions {
                stdin: Some("id,text\n1,le chat mange\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "id,tokens\n1,le|chat|mange\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xan_tokenize_modes_and_options() {
    // Word/simple and paragraph/sentence expectations from test_tokenize.rs at
    // the same upstream release commit as the recorded regression above.
    for (command, input, expected) in [
        (
            "xan tokenize words text",
            "n,text\n1,le chat mange\n2,la souris\n3,\n",
            "n,tokens\n1,le chat mange\n2,la souris\n3,\n",
        ),
        (
            "xan tokenize words text -S",
            "n,text\n1,aujourd'hui\n",
            "n,tokens\n1,aujourd hui\n",
        ),
        (
            "xan tokenize words text",
            "n,text\n1,aujourd'hui\n",
            "n,tokens\n1,aujourd'hui\n",
        ),
        (
            "xan tokenize words text --keep-text -c words",
            "n,text\n1,le chat mange\n3,\n",
            "n,text,words\n1,le chat mange,le chat mange\n3,,\n",
        ),
        (
            "xan tokenize paragraphs text",
            "n,text\n1,\"Hello\n\nBonjour\"\n",
            "n,paragraph\n1,Hello\n1,Bonjour\n",
        ),
        (
            "xan tokenize sentences text",
            "n,text\n1,Bonjour. Je suis John!\n",
            "n,sentence\n1,Bonjour.\n1,Je suis John!\n",
        ),
        (
            "xan tokenize words text -L -u --sep='|'",
            "n,text\n1,Été chat ÉTÉ Chat\n",
            "n,tokens\n1,chat|été\n",
        ),
        (
            "xan tokenize words text --sep ''",
            "n,text\n1,a b\n",
            "n,tokens\n1,ab\n",
        ),
        (
            "xan tokenize words 1 -n -d ';'",
            "1;le chat\n2;\n",
            "1,le chat\n2,\n",
        ),
        (
            "xan tokenize words text --sep=,",
            "n,text\n1,a b\n",
            "n,tokens\n1,\"a,b\"\n",
        ),
        (
            "xan tokenize paragraphs text -A",
            "n,text\n1,\"one\ntwo\n\nthree\"\n",
            "n,paragraph\n1,\"one\ntwo\"\n1,three\n",
        ),
        (
            "xan tokenize sentences text --squeeze",
            "n,text\n1,Hello   world. Bye!\n",
            "n,sentence\n1,Hello world.\n1,Bye!\n",
        ),
        ("xan tokenize words text", "text\n\"\"\n", "tokens\n\"\"\n"),
        ("xan tokenize words text", "text\n", "tokens\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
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
fn xan_tokenize_rejects_invalid_input_before_replacing_output() {
    for (command, input) in [
        ("xan tokenize", "id,text\n1,a b\n"),
        ("xan tokenize unknown text", "id,text\n1,a b\n"),
        ("xan tokenize words", "id,text\n1,a b\n"),
        ("xan tokenize words missing", "id,text\n1,a b\n"),
        ("xan tokenize words id,text", "id,text\n1,a b\n"),
        ("xan tokenize words text,missing", "id,text\n1,a b\n"),
        (
            "xan tokenize words -9223372036854775808 --",
            "id,text\n1,a b\n",
        ),
        ("xan tokenize words text --wat", "id,text\n1,a b\n"),
        ("xan tokenize words text --column", "id,text\n1,a b\n"),
        ("xan tokenize words text --simple=true", "id,text\n1,a b\n"),
        ("xan tokenize words text -L -L", "id,text\n1,a b\n"),
        ("xan tokenize words text -d ab", "id,text\n1,a b\n"),
        ("xan tokenize words text /etc/hostname", "id,text\n1,a b\n"),
        ("xan tokenize words text one two", "id,text\n1,a b\n"),
        (
            "xan tokenize words text --flatmap token",
            "id,text\n1,a b\n",
        ),
        ("xan tokenize words text", "id,text\n1,a b\n2\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                &format!("{command} -o result.csv"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(
            result.stderr.starts_with("xan tokenize:"),
            "{command}: {result:?}"
        );
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
    }
}

#[test]
fn xan_tokenize_vfs_input_output_and_read_only_mounts() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let fs = Arc::new(MemoryVfs::new().fuse());
    let options = ShellOptions {
        cwd: Some("/".into()),
        mode: BackendMode::NativeOnly,
        ..Default::default()
    };
    let mut shell = Shell::new(fs.clone(), options.clone());
    assert_eq!(
        shell
            .exec("printf 'id\ttext\n1\tle chat\n' > input.tsv && printf KEEP > result.csv")
            .unwrap()
            .exit_code,
        0
    );
    for (path, expected) in [
        ("result.tsv", "id\ttokens\n1\tle|chat\n"),
        ("-", "id,tokens\n1,le|chat\n"),
    ] {
        let result = shell
            .exec(&format!(
                "xan tokenize words text input.tsv --sep '|' -o {path}"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        if path == "-" {
            assert_eq!(result.stdout, expected);
        } else {
            assert_eq!(result.stdout, "");
            assert_eq!(shell.exec(&format!("cat {path}")).unwrap().stdout, expected);
        }
    }
    let mut shell = Shell::new(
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
    let result = shell
        .exec("xan tokenize words text input.tsv -o result.csv")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("cat result.csv").unwrap().stdout, "KEEP");
}

#[test]
fn xan_tokenize_limits_prevent_output_writes() {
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
                max_loop_iterations: 5,
                ..Default::default()
            },
            "maxLoopIterations",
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
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
    ] {
        for output in ["", " -o result.csv"] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let options = ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            };
            let mut shell = Shell::new(fs.clone(), options.clone());
            assert_eq!(shell.exec("printf KEEP > result.csv").unwrap().exit_code, 0);
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan tokenize words text --sep 'very-long-separator'{output}"),
                ExecOptions {
                    stdin: Some("id,text\n1,a b c d e f\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{error}");
            assert_eq!(
                Shell::new(fs, options)
                    .exec("cat result.csv")
                    .unwrap()
                    .stdout,
                "KEEP"
            );
        }
    }
}
