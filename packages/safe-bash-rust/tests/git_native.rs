use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn repository() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.txt",
        b"alpha\nbeta\ngamma\n",
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn git_hash_object_without_repository_uses_fuse() {
    let (mut shell, _) = repository();
    let result = shell.exec("git hash-object a.txt").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "85c30401ce288f253613cb07ee32e62128089caa\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn git_repository_persists_across_native_commands() {
    let (mut shell, fs) = repository();
    for command in [
        "git init",
        "git config user.name Tester",
        "git config user.email tester@example.com",
        "git add a.txt",
        "git commit -m initial",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("git status --porcelain").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    let head = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/.git/HEAD",
        &Default::default(),
    ))
    .unwrap();
    assert!(head.starts_with(b"ref: refs/heads/"));
    let result = shell
        .exec("printf changed >> a.txt; git status --porcelain")
        .unwrap();
    assert_eq!(result.stdout, " M a.txt\n");
}

#[test]
fn git_stdin_and_binary_objects_keep_exact_bytes() {
    let (mut shell, fs) = repository();
    let result = shell.exec("git hash-object --stdin < a.txt").unwrap();
    assert_eq!(result.stdout, "85c30401ce288f253613cb07ee32e62128089caa\n");
    assert_eq!(shell.exec("git init").unwrap().exit_code, 0);
    let bytes = b"\x00\xff\xfehello\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/binary",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let hash = shell.exec("git hash-object binary").unwrap();
    assert_eq!(hash.exit_code, 0, "{}", hash.stderr);
    assert_eq!(hash.stdout, "e74f82bcf709be8979764b01faf12863109086d3\n");
    assert!(hash.stderr.is_empty());
    assert!(!hash.used_typescript_bridge);
    let result = shell
        .exec("oid=$(git hash-object -w binary); git cat-file blob $oid > recovered")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/recovered",
            &Default::default()
        ))
        .unwrap(),
        bytes
    );
}

#[test]
fn git_honors_read_only_filesystem_and_never_reads_host_paths() {
    use safe_bash_rust::vfs::{FuseMount, MountFuse};
    let (_, fs) = repository();
    let readonly = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: Arc::new(fs.fuse()),
        read_only: true,
    }])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(readonly),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("git hash-object a.txt").unwrap().exit_code, 0);
    let result = shell.exec("git init").unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(resolve_fuse_path(&fs.fuse(), b"/.git", &Default::default()).is_err());
    let result = shell.exec("git hash-object /etc/passwd").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stdout.is_empty());
}

#[test]
fn git_resource_limits_stop_work_and_leave_the_next_invocation_usable() {
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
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
                max_filesystem_operations: 2,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let (mut shell, _) = repository();
        shell.set_limits(limits);
        let result = shell.exec("git hash-object a.txt");
        let message = match result {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
            Err(message) => message,
        };
        assert!(message.contains(diagnostic), "{message}");
        shell.set_limits(ShellLimits::default());
        let result = shell.exec("git hash-object a.txt").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
    }
}

#[test]
fn git_network_and_cancelled_execution_do_not_succeed() {
    let (mut shell, _) = repository();
    let result = shell
        .exec("git clone https://example.invalid/repo.git /clone")
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(
        result
            .stderr
            .contains("network Git operations are unavailable"),
        "{}",
        result.stderr
    );
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("git init", ExecOptions::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}

#[test]
fn git_object_expansion_is_limited_before_decoding() {
    let (mut shell, fs) = repository();
    assert_eq!(shell.exec("git init").unwrap().exit_code, 0);
    let object = git_rust::models::GitObject::wrap("blob", &vec![0; 256 * 1024]);
    let oid = git_rust::utils::shasum(&object);
    let directory = format!("/.git/objects/{}", &oid[..2]);
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        directory.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        format!("{directory}/{}", &oid[2..]).as_bytes(),
        &terminal_png_rust::png::deflate(&object),
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(ShellLimits {
        max_memory_bytes: 64 * 1024,
        ..Default::default()
    });
    let result = shell.exec(&format!("git cat-file blob {oid}"));
    let message = match result {
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            assert!(result.stdout.is_empty());
            result.stderr
        }
        Err(message) => message,
    };
    assert!(message.contains("Memory budget exceeded"), "{message}");
}
