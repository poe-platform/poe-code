use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_accepts_padded_envelopes_and_file_directives() {
    // Recorded Codex apply_patch grammar: envelope/file headers trim both ends;
    // add and update payload whitespace remains literal.
    for patch in [
        "  *** Begin Patch  \n*** Add File: a  \n+hi\n  *** End Patch  \n",
        "*** Begin Patch\n \t*** Add File: a \t\n+hi\n*** End Patch",
        "\u{2003}*** Begin Patch\u{2003}\n\u{2003}*** Add File: a\u{2003}\n+hi\n\u{2003}*** End Patch\u{2003}",
    ] {
        for literal_argument in [false, true] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = if literal_argument {
                shell.exec(&format!("apply_patch '{patch}'"))
            } else {
                shell.exec_with_options(
                    "apply_patch",
                    ExecOptions {
                        stdin: Some(patch.into()),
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
            assert_eq!(shell.exec("cat /a").unwrap().stdout, "hi\n");
        }
    }
}

#[test]
fn apply_patch_trims_directive_endings_without_trimming_payloads() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'anchor\\n  context  \\nold\\n' > /source; echo gone > /gone")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec_with_options("apply_patch", ExecOptions {
        stdin: Some("*** Begin Patch \t\n \t*** Add File: added \t\n+  literal $(value) \t\n \t*** Delete File: gone \t\n \t*** Update File: source \t\n*** Move to: moved \t\n@@ anchor \t\n   context  \n-old\n+  new \t\n*** End of File \t\n*** Add File: last \t\n+done\n \t*** End Patch".into()),
        ..Default::default()
    }).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        shell.exec("cat /added").unwrap().stdout,
        "  literal $(value) \t\n"
    );
    assert_eq!(
        shell.exec("cat /moved").unwrap().stdout,
        "anchor\n  context  \n  new \t\n"
    );
    assert_eq!(shell.exec("cat /last").unwrap().stdout, "done\n");
    assert_eq!(
        shell
            .exec("test ! -e /source && test ! -e /gone")
            .unwrap()
            .exit_code,
        0
    );
}

#[test]
fn apply_patch_keeps_indented_directives_as_update_context() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let original = " *** Add File: literal  \n *** Move to: literal  \n *** End of File  \n @@ literal  \nold\n";
    assert_eq!(
        shell
            .exec(&format!("printf '{original}' > /source"))
            .unwrap()
            .exit_code,
        0
    );
    let result = shell.exec_with_options("apply_patch", ExecOptions {
        stdin: Some("*** Begin Patch\n*** Update File: source \t\n@@ \t\n  *** Add File: literal  \n  *** Move to: literal  \n  *** End of File  \n  @@ literal  \n-old\n+new\n*** End Patch".into()),
        ..Default::default()
    }).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        shell.exec("cat /source").unwrap().stdout,
        original.replace("old\n", "new\n")
    );
    assert_eq!(shell.exec("test ! -e /literal").unwrap().exit_code, 0);
}

#[test]
fn apply_patch_validates_padded_paths_before_mutations() {
    for (directive, error) in [
        (" \t*** Add File: ../escape \t", "parent traversal"),
        (" \t*** Delete File: dir/../source \t", "parent traversal"),
        (
            " \t*** Update File: ../source \t\n@@\n-old\n+new",
            "parent traversal",
        ),
        (
            "*** Update File: source \t\n*** Move to: ../escape \t",
            "parent traversal",
        ),
        (" \t*** Add File: / \t", "directory"),
        (" \t*** Add File: bad\tname \t", "control character"),
    ] {
        let storage = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(storage.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("echo old > /source").unwrap().exit_code, 0);
        let before = storage.export_entries().unwrap();
        let result = shell.exec_with_options("apply_patch", ExecOptions {
            stdin: Some(format!("*** Begin Patch\n*** Add File: added\n+unpublished\n{directive}\n*** End Patch")),
            ..Default::default()
        }).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_ne!(result.exit_code, 0);
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.contains(error),
            "{directive:?}: {}",
            result.stderr
        );
        assert_eq!(storage.export_entries().unwrap(), before);
    }
}
