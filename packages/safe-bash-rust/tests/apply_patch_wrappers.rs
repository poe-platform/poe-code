use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_accepts_literal_eof_wrappers() {
    // Codex 0.177.4 parser.rs: exact opening marker, closing line ending in EOF.
    for (opening, closing, ending) in [
        ("<<EOF", "EOF", "\n"),
        ("<<'EOF'", "EOF", "\n"),
        ("<<\"EOF\"", "EOF", "\n"),
        ("<<EOF", "  EOF", "\n"),
        ("<<EOF", "prefixEOF", "\n"),
        ("<<'EOF'", "EOF", "\r\n"),
    ] {
        let patch = [
            opening,
            "*** Begin Patch",
            "*** Add File: a",
            "+hi",
            "*** End Patch",
            closing,
        ]
        .join(ending);
        for argument in [false, true] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = if argument {
                shell.exec(&format!("apply_patch '{}'", patch.replace('\'', "'\\''")))
            } else {
                shell.exec_with_options(
                    "apply_patch",
                    ExecOptions {
                        stdin: Some(patch.clone()),
                        ..Default::default()
                    },
                )
            }
            .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 0, "{patch:?}: {}", result.stderr);
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                "Success. Updated the following files:\nA a\n"
            );
            assert_eq!(shell.exec("cat a").unwrap().stdout, "hi\n");
        }
    }
}

#[test]
fn apply_patch_wrapper_contents_remain_literal() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let payload = "  $(touch /expanded) `touch /expanded` $HOME ";
    let result = shell
        .exec_with_options(
            "apply-patch",
            ExecOptions {
                stdin: Some(format!(
                    "\n<<EOF\n*** Begin Patch\n*** Add File: a\n+{payload}\n*** End Patch\n$(touch /expanded)EOF\n\n"
                )),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(shell.exec("cat a").unwrap().stdout, format!("{payload}\n"));
    assert_eq!(shell.exec("test ! -e /expanded").unwrap().exit_code, 0);
}

#[test]
fn apply_patch_rejects_invalid_wrappers_before_mutations() {
    let plain = "*** Begin Patch\n*** Delete File: existing\n*** Add File: a\n+hi\n*** End Patch";
    for patch in [
        format!("<<\"EOF'\n{plain}\nEOF"),
        format!("<< EOF\n{plain}\nEOF"),
        format!("<<-EOF\n{plain}\nEOF"),
        format!("<<END\n{plain}\nEND"),
        format!("<<EOF \n{plain}\nEOF"),
        format!("<<EOF; touch /expanded\n{plain}\nEOF"),
        format!("<<EOF\n{plain}"),
        format!("<<EOF\n{plain}\nEOF; touch /expanded"),
        format!("<<EOF\n{plain}\nEOF\ntrailing"),
        format!("<<EOF\n<<EOF\n{plain}\nEOF\nEOF"),
        "<<EOF\n*** Begin Patch\n*** Delete File: existing\nEOF".into(),
        "<<EOF\n*** Delete File: existing\n*** End Patch\nEOF".into(),
        "<<EOF\nEOF".into(),
        "<<EOF\n*** Begin Patch\nEOF".into(),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf keep > existing").unwrap().exit_code, 0);
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(patch.clone()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0, "{patch:?}");
        assert_eq!(result.stdout, "", "{patch:?}");
        assert!(!result.stderr.is_empty(), "{patch:?}");
        assert_eq!(shell.exec("cat existing").unwrap().stdout, "keep");
        assert_eq!(shell.exec("test ! -e a").unwrap().exit_code, 0);
        assert_eq!(shell.exec("test ! -e /expanded").unwrap().exit_code, 0);
    }
}
