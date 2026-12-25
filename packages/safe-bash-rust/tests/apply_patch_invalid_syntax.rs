use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_invalid_envelopes_and_empty_operations_fail_without_mutations() {
    // Standalone Codex apply_patch reports patch failures as status 1.
    for patch in [
        "not a patch",
        "",
        " \n\t",
        "*** End Patch",
        "*** Begin Patch",
        "*** Begin Patch\n*** Add File: /new\n+created",
        "*** Begin Patch\n*** Delete File: /existing\n*** Wrong End",
        "*** Begin Patch\n*** End Patch",
        " \n*** Begin Patch\r\n*** End Patch\r\n",
    ] {
        for literal_argument in [false, true] {
            let storage = MemoryVfs::new();
            let mut shell = Shell::new(
                Arc::new(storage.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            assert_eq!(
                shell.exec("echo retained > /existing").unwrap().exit_code,
                0
            );
            let before = storage.export_entries().unwrap();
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
            assert_eq!(
                result.exit_code, 1,
                "{patch:?}, argument: {literal_argument}"
            );
            assert_eq!(result.stdout, "");
            assert!(!result.stderr.is_empty());
            assert_eq!(storage.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn apply_patch_argument_misuse_remains_status_two_without_mutations() {
    let storage = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(storage.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell.exec("echo retained > /existing").unwrap().exit_code,
        0
    );
    let before = storage.export_entries().unwrap();
    let result = shell
        .exec("apply_patch '*** Begin Patch\n*** Delete File: /existing\n*** End Patch' extra")
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "apply_patch: expected stdin or one literal patch argument\n"
    );
    assert_eq!(storage.export_entries().unwrap(), before);
}
