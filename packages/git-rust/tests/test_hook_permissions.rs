use git_rust::{MemoryFs, cli::execute_git_cli, hooks::resolve_hook_path};

#[test]
fn commit_ignores_non_executable_hooks_and_runs_executable_hooks() {
    // Git's githooks contract: hooks without the executable bit are ignored.
    for hooks_dir in [".git/hooks", ".githooks"] {
        for mode in [0o644, 0o755] {
            let fs = MemoryFs::new();
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["init", "-b", "main"]).exit_code,
                0
            );
            if hooks_dir == ".githooks" {
                execute_git_cli(&fs, "/repo", &["config", "core.hooksPath", hooks_dir]);
            }
            fs.write_with_mode(
                &format!("/repo/{hooks_dir}/pre-commit"),
                b"#!/bin/sh\necho hook-output\necho hook-error >&2\necho ran > marker\nexit 1\n",
                mode,
            );
            let result = execute_git_cli(&fs, "/repo", &["commit", "--allow-empty", "-m", "test"]);
            if mode == 0o644 {
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert!(!result.stdout.contains("hook-output"));
                assert!(!result.stderr.contains("hook-error"));
                assert!(!fs.exists("/repo/marker"));
                assert!(fs.exists("/repo/.git/refs/heads/main"));
            } else {
                assert_eq!(result.exit_code, 1);
                assert!(result.stderr.contains("hook-output"));
                assert!(result.stderr.contains("hook-error"));
                assert_eq!(fs.read_str("/repo/marker").as_deref(), Some("ran\n"));
                assert!(!fs.exists("/repo/.git/refs/heads/main"));
            }
        }
    }
}

#[test]
fn hook_discovery_follows_target_mode_and_skips_directories_and_missing_files() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    let hook = "/repo/.git/hooks/pre-commit";
    assert_eq!(
        resolve_hook_path(&fs, "/repo", "/repo/.git", "pre-commit"),
        None
    );
    fs.mkdir(hook).unwrap();
    assert_eq!(
        resolve_hook_path(&fs, "/repo", "/repo/.git", "pre-commit"),
        None
    );
    fs.rm(hook).unwrap();
    fs.write_with_mode("/repo/script", b"exit 1\n", 0o644);
    fs.symlink("/repo/script", hook).unwrap();
    assert_eq!(
        resolve_hook_path(&fs, "/repo", "/repo/.git", "pre-commit"),
        None
    );
    fs.write_with_mode("/repo/script", b"exit 1\n", 0o755);
    assert_eq!(
        resolve_hook_path(&fs, "/repo", "/repo/.git", "pre-commit"),
        Some(hook.into())
    );
}
