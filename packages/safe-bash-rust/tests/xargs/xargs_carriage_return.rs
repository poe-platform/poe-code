use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn xargs_preserves_carriage_returns_and_argument_boundaries() {
    let mut cases = Vec::new();
    for (input, options, expected) in [
        ("\ra", "", "<1>[\ra]\n"),
        ("a\rb", "", "<1>[a\rb]\n"),
        ("a\r", "", "<1>[a\r]\n"),
        ("\r", "", "<1>[\r]\n"),
        ("'a\rb'", "", "<1>[a\rb]\n"),
        ("\"a\rb\"", "", "<1>[a\rb]\n"),
        ("a\\\rb", "", "<1>[a\rb]\n"),
        ("\x0ba\x0bb\x0b", "", "<1>[\x0ba\x0bb\x0b]\n"),
        ("\x0ca\x0cb\x0c", "", "<1>[\x0ca\x0cb\x0c]\n"),
        ("\ra\rb\r", "-0", "<1>[\ra\rb\r]\n"),
    ] {
        for ending in ["", if options == "-0" { "\0" } else { "\n" }] {
            cases.push((format!("{input}{ending}"), options, [expected; 3]));
        }
    }
    cases.extend([
        (
            " \ta\t b\nc\n".into(),
            "",
            [
                "<3>[a][b][c]\n",
                "<2>[a][b]\n<1>[c]\n",
                "<1>[a\t b]\n<1>[c]\n",
            ],
        ),
        (
            "a \r\nb\n".into(),
            "",
            [
                "<3>[a][\r][b]\n",
                "<2>[a][\r]\n<1>[b]\n",
                "<1>[a \r]\n<1>[b]\n",
            ],
        ),
    ]);

    let mut failures = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        let memory = Arc::new(MemoryVfs::new().fuse());
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "memory" => memory,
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
            _ => unreachable!(),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (input, options, reports) in &cases {
            for (mode, report) in ["", "-L1", "-I{}"].into_iter().zip(reports) {
                for route in ["stdin", "pipe", "file"] {
                    let setup = shell
                        .exec_with_options(
                            "cat >arguments; chmod 640 arguments; ln arguments input-alias; touch report; chmod 600 report; ln report report-alias",
                            ExecOptions {
                                stdin: Some(input.clone()),
                                ..Default::default()
                            },
                        )
                        .unwrap();
                    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                    let file = if route == "file" { "-a arguments" } else { "" };
                    let replacement = if mode == "-I{}" { " '{}'" } else { "" };
                    let invocation = format!(
                        "xargs {options} {mode} {file} sh -c 'printf \"<%s>\" \"$#\"; printf \"[%s]\" \"$@\"; printf \"\\n\"' sh{replacement} >report"
                    );
                    let invocation = if route == "pipe" {
                        format!("cat arguments | {invocation}")
                    } else {
                        invocation
                    };
                    let result = shell
                        .exec_with_options(
                            &format!("exec 3<input-alias; exec 4<report-alias; {invocation}; status=$?; stat -c '%a %h' arguments input-alias report report-alias; rm arguments report; cat <&3; cat <&4; exec 3<&-; exec 4<&-; cat input-alias report-alias; stat -c '%a %h' input-alias report-alias; rm input-alias report-alias; find . -type f; exit \"$status\""),
                            ExecOptions {
                                stdin: (route == "stdin").then(|| input.clone()),
                                ..Default::default()
                            },
                        )
                        .unwrap();
                    assert!(!result.used_typescript_bridge);
                    let expected = format!(
                        "640 2\n640 2\n600 2\n600 2\n{input}{report}{input}{report}640 1\n600 1\n"
                    );
                    if (
                        result.exit_code,
                        result.stdout.as_bytes(),
                        result.stderr.as_str(),
                    ) != (0, expected.as_bytes(), "")
                    {
                        failures.push(format!(
                            "{profile}/{route} {mode} {options} input {input:?}: expected {expected:?}, got {result:?}"
                        ));
                    }
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
