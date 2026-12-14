use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn yq_preserves_completed_json_documents_before_parse_errors() {
    for file in [false, true] {
        for input in [
            "1\n[0x10]\n",
            "1\n{\"bad\":",
            "1\n1e309\n",
            "1\n2\n[0x10]\n",
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.json",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec_with_options(
                    if file {
                        "yq -p=json -ojson -I0 . /input.json"
                    } else {
                        "yq -p=json -ojson -I0 ."
                    },
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert_eq!(
                result.stdout,
                if input.starts_with("1\n2\n") {
                    "1\n2\n"
                } else {
                    "1\n"
                },
                "{input} file={file}"
            );
            let name = if file { "/input.json" } else { "-" };
            assert_eq!(
                result.stderr,
                format!("Error: bad file '{name}': invalid JSON input\n")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_json_parse_failure_keeps_eval_all_and_in_place_unpublished() {
    let input = "1\n[0x10]\n";
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.json",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for command in [
        "yq ea -p=json -ojson -I0 .",
        "yq ea -p=json -ojson -I0 . /input.json",
        "yq -i . /input.json",
        "yq ea -i . /input.json",
    ] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert!(result.stderr.contains("invalid JSON input"), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.json",
                &Default::default()
            ))
            .unwrap(),
            input.as_bytes()
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_partial_json_output_keeps_rendering_and_document_metadata() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/first.json",
        b"0\n",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.json",
        b"1\n2\n[0x10]\n",
        &Default::default(),
    ))
    .unwrap();
    for (options, expression, expected) in [
        (
            "-ojson -I0",
            "[fileIndex, documentIndex, .]",
            "[0,0,0]\n[1,0,1]\n[1,1,2]\n",
        ),
        ("-oyaml", ".", "0\n---\n1\n---\n2\n"),
        ("-ojson -I0 -r", ".", "0\n1\n2\n"),
        ("-ojson -I0 -0", ".", "0\0\x31\0\x32\0"),
        ("-ojson -I0 -e", "select(false)", ""),
    ] {
        let result = shell
            .exec(&format!(
                "yq {options} '{expression}' /first.json /input.json /missing.json"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, expected, "{options} {expression}");
        assert_eq!(
            result.stderr,
            "Error: bad file '/input.json': invalid JSON input\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn yq_unavailable_json_input_remains_an_error() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec("yq -p=json -ojson -I0 . /missing.json").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("no such file"), "{result:?}");
}

#[test]
fn yq_evaluation_failure_precedes_later_json_parse_failure() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq -p=json -ojson -I0 '. + []'",
            ExecOptions {
                stdin: Some("[1]\ntrue\n[0x10]\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "[1]\n");
    assert!(!result.stderr.contains("invalid JSON"), "{result:?}");
    assert!(!result.stderr.is_empty());
}

#[test]
fn yq_completed_documents_still_obey_evaluation_limits() {
    for file in [false, true] {
        for limits in [
            ShellLimits {
                max_loop_iterations: 10,
                ..Default::default()
            },
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let input = format!("{}[0x10]\n", "1\n".repeat(128));
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.json",
                input.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            shell.set_limits(limits);
            let result = shell
                .exec_with_options(
                    if file {
                        "yq -p=json -ojson -I0 . /input.json"
                    } else {
                        "yq -p=json -ojson -I0 ."
                    },
                    ExecOptions {
                        stdin: Some(input),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.contains("limit exceeded"), "{result:?}");
            assert!(!result.stderr.contains("invalid JSON"), "{result:?}");
            assert!(result.stdout.len() < 256, "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_split_keeps_completed_output_and_reports_later_json_error() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq -p=json -ojson -I0 -s '\"piece\"' .",
            ExecOptions {
                stdin: Some("1\n[0x10]\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("invalid JSON input"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/piece.json",
            &Default::default()
        ))
        .unwrap(),
        b"1\n"
    );
}
