use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_preserves_nul_in_utf8_payloads() {
    for (input, operation, expected) in [
        // Recorded original Codex 0.177.4 result.
        (
            "a\0old\n",
            "*** Update File: /input\n@@\n-a\0old\n+a\0new",
            "a\0new\n",
        ),
        // NUL in untouched source records must not reject an ordinary patch.
        (
            "before\0\r\nold\r\nafter\0\n",
            "*** Update File: /input\n@@\n-old\n+new",
            "before\0\r\nnew\r\nafter\0\n",
        ),
        (
            "old\n",
            "*** Update File: /input\n@@\n-old\n+new\0é",
            "new\0é\n",
        ),
        (
            "a\0old\n",
            "*** Update File: /input\n@@\n-a\0old\n+new",
            "new\n",
        ),
        (
            "anchor\0\nold\n",
            "*** Update File: /input\n@@ anchor\0\n-old\n+new",
            "anchor\0\nnew\n",
        ),
        (
            "context\0\nold\n",
            "*** Update File: /input\n@@\n context\0\n-old\n+new",
            "context\0\nnew\n",
        ),
        ("", "*** Add File: /input\n+\0é\0", "\0é\0\n"),
    ] {
        for literal in [false, true] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            if !operation.starts_with("*** Add") {
                let seed = shell
                    .exec_with_options(
                        "cat > /input",
                        ExecOptions {
                            stdin: Some(bytes_to_stream_string(input.as_bytes())),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
            }
            let patch = format!("*** Begin Patch\n{operation}\n*** End Patch\n");
            let result = if literal {
                shell.exec(&format!("apply_patch '{patch}'"))
            } else {
                shell.exec_with_options(
                    "apply_patch",
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(patch.as_bytes())),
                        ..Default::default()
                    },
                )
            }
            .unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.exit_code, 0,
                "literal={literal}, {operation:?}: {}",
                result.stderr
            );
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                if operation.starts_with("*** Add") {
                    "Success. Updated the following files:\nA /input\n"
                } else {
                    "Success. Updated the following files:\nM /input\n"
                }
            );
            let actual = shell.exec("cat /input").unwrap();
            assert_eq!(actual.exit_code, 0);
            assert_eq!(stream_string_to_bytes(&actual.stdout), expected.as_bytes());
        }
    }
}

#[test]
fn apply_patch_rejects_nul_paths_before_publishing() {
    for operation in [
        "*** Add File: /bad\0path\n+new",
        "*** Update File: /bad\0path\n@@\n-old\n+new",
        "*** Delete File: /bad\0path",
        "*** Update File: /input\n*** Move to: /bad\0path\n@@\n-old\n+new",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf 'old\\n' > /input").unwrap().exit_code, 0);
        let patch =
            format!("*** Begin Patch\n*** Add File: /created\n+new\n{operation}\n*** End Patch\n");
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(patch),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 2, "{operation:?}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(shell.exec("cat /input").unwrap().stdout, "old\n");
        assert_ne!(shell.exec("test -e /created").unwrap().exit_code, 0);
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, "/input\n");
    }
}

#[test]
fn apply_patch_rejects_invalid_utf8_before_publishing() {
    for invalid_patch in [false, true] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let input: &[u8] = if invalid_patch {
            b"old\n"
        } else {
            b"old\0\xff\n"
        };
        assert_eq!(
            shell
                .exec_with_options(
                    "cat > /input",
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(input)),
                        ..Default::default()
                    }
                )
                .unwrap()
                .exit_code,
            0
        );
        let patch: &[u8] = if invalid_patch {
            b"*** Begin Patch\n*** Add File: /created\n+new\0\xff\n*** End Patch\n"
        } else {
            b"*** Begin Patch\n*** Add File: /created\n+new\n*** Update File: /input\n@@\n-old\n+new\n*** End Patch\n"
        };
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(patch)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, if invalid_patch { 2 } else { 1 });
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "apply_patch: invalid UTF-8\n");
        assert_eq!(
            stream_string_to_bytes(&shell.exec("cat /input").unwrap().stdout),
            input
        );
        assert_ne!(shell.exec("test -e /created").unwrap().exit_code, 0);
    }
}
