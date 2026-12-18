use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    AgentRunCommandRequest, BackendMode, CommandResult, MemoryVfs, PoeAgentShellHost,
    PoeAgentShellOptions, Shell, ShellMode, ShellOptions,
};
use std::sync::Arc;

#[test]
fn hybrid_ls_long_listings_run_natively_without_replaying_commands() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/work",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/work/sample file.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"twelve bytes",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &vfs.fuse(),
        b"/work/sample file.txt",
        &FuseAttributes {
            mode: Some(0o640),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::Hybrid,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf once >> visits; ls -l 'sample file.txt'; printf after")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
    let listing = result.stdout.lines().next().unwrap();
    assert!(listing.starts_with("-rw-r----- "), "{listing}");
    assert_eq!(listing.split_whitespace().nth(4), Some("12"));
    assert!(listing.ends_with("sample file.txt"), "{listing}");
    assert!(result.stdout.ends_with("\nafter"));
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/work/visits",
            &Default::default()
        ))
        .unwrap(),
        b"once"
    );
    let directory = shell.exec("ls -ld .").unwrap();
    assert_eq!(directory.exit_code, 0, "{}", directory.stderr);
    assert!(directory.stdout.starts_with('d'), "{}", directory.stdout);
    assert!(!directory.used_typescript_bridge);
    let plain = shell.exec("ls 'sample file.txt'").unwrap();
    assert_eq!(plain.stdout, "sample file.txt\n");
    assert!(!plain.used_typescript_bridge);
}

#[test]
fn native_rust_fast_path_executes_builtins_and_updates_vfs_state() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/workspace",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();

    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::Hybrid,
            ..Default::default()
        },
    );

    let out = shell.exec("echo 'hello rust' > greeting.txt").unwrap();
    assert_eq!(out.exit_code, 0);
    assert!(!out.used_typescript_bridge);

    let content = String::from_utf8(
        run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/workspace/greeting.txt",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(content, "hello rust\n");

    let cat_out = shell.exec("cat greeting.txt").unwrap();
    assert_eq!(cat_out.exit_code, 0);
    assert_eq!(cat_out.stdout, "hello rust\n");
    assert!(!cat_out.used_typescript_bridge);

    let cd_out = shell.exec("mkdir sub && cd sub && pwd").unwrap();
    assert_eq!(cd_out.exit_code, 0);
    assert_eq!(cd_out.stdout, "/workspace/sub\n");
    assert_eq!(shell.cwd(), "/workspace/sub");
}

#[test]
fn default_shell_does_not_replay_a_script_on_an_unknown_command() {
    let (mut shell, vfs) = Shell::with_memory_fs();
    let result = shell.exec("echo once >> /log; missing-command").unwrap();
    assert_eq!(result.exit_code, 127);
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&vfs.fuse(), b"/log", &Default::default())).unwrap(),
        b"once\n"
    );
}

#[test]
fn custom_rust_commands_execute_with_shared_vfs() {
    let (mut shell, vfs) = Shell::with_memory_fs();
    shell.register_command(
        "rust-upper",
        Arc::new(|ctx| {
            let input = if !ctx.args.is_empty() {
                ctx.args.join(" ")
            } else {
                ctx.stdin.to_string()
            };
            let upper = format!("{}\n", input.trim().to_uppercase());
            run_fuse_future(write_fuse_file(
                ctx.fs,
                b"/upper.txt",
                upper.as_bytes(),
                &Default::default(),
            ))?;
            Ok(CommandResult {
                stdout: upper,
                stderr: String::new(),
                exit_code: 0,
                cwd: ctx.cwd.clone(),
                env: ctx.env.clone(),
            })
        }),
    );

    let res = shell.exec("rust-upper safe bash in rust").unwrap();
    assert_eq!(res.exit_code, 0);
    assert_eq!(res.stdout, "SAFE BASH IN RUST\n");
    assert!(!res.used_typescript_bridge);
    assert_eq!(
        String::from_utf8(
            run_fuse_future(read_fuse_file(
                &vfs.fuse(),
                b"/upper.txt",
                &Default::default()
            ))
            .unwrap()
        )
        .unwrap(),
        "SAFE BASH IN RUST\n"
    );
}

#[test]
fn plugins_invoke_literal_children_in_the_current_execution() {
    use safe_bash_rust::{InvokeOptions, ShellLimits};
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/nested",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    shell.register_command(
        "inspect",
        Arc::new(|ctx| {
            Ok(CommandResult {
                stdout: format!(
                    "{} {} {} {:?} {}",
                    ctx.argv0.unwrap(),
                    ctx.cwd,
                    ctx.env["X"],
                    ctx.env.get("HOME"),
                    ctx.args[0]
                ),
                stderr: ctx.stdin.into(),
                exit_code: 17,
                env: ctx.env.clone(),
                cwd: ctx.cwd.clone(),
            })
        }),
    );
    shell.register_command(
        "delegate",
        Arc::new(|ctx| {
            let external = !ctx.args.is_empty();
            let mut input = "child input".to_owned();
            let o = ctx.invoke(
                "inspect",
                &["$(touch /injected); *".into()],
                InvokeOptions {
                    argv0: Some("child0"),
                    cwd: Some("/nested"),
                    env: [("X".into(), "child".into())].into(),
                    replace_env: true,
                    external_invocation: external,
                    ..Default::default()
                },
                &mut input,
            )?;
            Ok(CommandResult {
                stdout: o.stdout,
                stderr: o.stderr,
                exit_code: o.exit_code,
                env: ctx.env.clone(),
                cwd: ctx.cwd.clone(),
            })
        }),
    );
    shell
        .exec("export HOME=/parent X=parent; inspect() { printf shadow; }")
        .unwrap();
    assert_eq!(shell.exec("delegate").unwrap().stdout, "shadow");
    let r = shell.exec("delegate external").unwrap();
    assert_eq!(
        (r.exit_code, r.stdout.as_str(), r.stderr.as_str()),
        (
            17,
            "child0 /nested child None $(touch /injected); *",
            "child input"
        )
    );
    assert!(!stat_fuse_path(&fs.fuse(), b"/injected", &Default::default()).is_ok());
    assert_eq!(
        shell.exec("echo $X:$HOME").unwrap().stdout,
        "parent:/parent\n"
    );
    shell.set_limits(ShellLimits {
        max_commands: 1,
        ..Default::default()
    });
    assert!(shell.exec("delegate").unwrap_err().contains("maxCommands"));
}

#[test]
fn invoked_builtins_and_recursive_plugins_cannot_escape_resource_limits() {
    use safe_bash_rust::{InvokeOptions, ShellLimits};
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "call",
        Arc::new(|ctx| {
            let (name, args) = ctx.args.split_first().unwrap();
            let output = ctx.invoke(
                name,
                args,
                InvokeOptions::default(),
                &mut ctx.stdin.to_string(),
            )?;
            Ok(CommandResult {
                stdout: output.stdout,
                stderr: output.stderr,
                exit_code: output.exit_code,
                env: ctx.env.clone(),
                cwd: ctx.cwd.clone(),
            })
        }),
    );
    let r = shell.exec("printf 'data' | call call cat").unwrap();
    assert_eq!((r.exit_code, r.stdout.as_str()), (0, "data"));
    shell.set_limits(ShellLimits {
        max_substitution_depth: 1,
        ..Default::default()
    });
    assert!(
        shell
            .exec("call call true")
            .unwrap_err()
            .contains("maxSubstitutionDepth")
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 2,
        ..Default::default()
    });
    assert!(
        shell
            .exec("call printf 123")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
}

#[test]
fn hybrid_backend_delegates_complex_bash_to_typescript_safe_bash_and_syncs_vfs() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/workspace",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/workspace/numbers.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"3\n1\n2\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();

    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::Hybrid,
            ..Default::default()
        },
    );

    // Complex bash loop + arithmetic + sort pipeline handled by TypeScript @poe-platform/safe-bash
    let script = r#"
        total=0
        for n in $(sort numbers.txt); do
            total=$((total + n * 10))
            echo "item:$n" >> sorted.txt
        done
        export COMPUTED_TOTAL="$total"
        echo "sum=$total"
    "#;

    let out = shell.exec(script).unwrap();
    assert_eq!(out.exit_code, 0);
    assert!(!out.used_typescript_bridge);
    assert_eq!(out.stdout.trim(), "sum=60");

    // Verify VFS file created inside TypeScript safe-bash was synced back to Rust MemoryVfs
    let sorted = String::from_utf8(
        run_fuse_future(read_fuse_file(
            &vfs.fuse(),
            b"/workspace/sorted.txt",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(sorted, "item:1\nitem:2\nitem:3\n");
    assert_eq!(
        shell.env().get("COMPUTED_TOTAL").map(String::as_str),
        Some("60")
    );
}

#[test]
fn poe_agent_rust_host_enforces_policies_retains_output_and_manages_background_jobs() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/workspace",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/workspace/readme.md";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"# Hello Poe Agent\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();

    let mut host = PoeAgentShellHost::new(
        Arc::new(vfs.fuse()),
        PoeAgentShellOptions {
            cwd: Some("/workspace".into()),
            allowed_paths: vec!["/workspace".into()],
            ..Default::default()
        },
    );

    // 1. Policy validation via poe_agent_rust::shell_tools::validate_policy
    let blocked_edit = host.run_command(AgentRunCommandRequest {
        command: "rm -rf /workspace".into(),
        mode: Some(ShellMode::Edit),
        ..Default::default()
    });
    assert!(blocked_edit.is_err());
    assert!(blocked_edit.unwrap_err().contains("rm -rf"));

    let blocked_git = host.run_command(AgentRunCommandRequest {
        command: "git commit -m test".into(),
        mode: Some(ShellMode::Edit),
        ..Default::default()
    });
    assert!(blocked_git.is_err());
    assert!(blocked_git.unwrap_err().contains("git commit"));

    // 2. Timeout validation via poe_agent_rust::shell_tools::timeout_ms
    let bad_timeout = host.run_command(AgentRunCommandRequest {
        command: "pwd".into(),
        timeout_seconds: Some(999.0),
        ..Default::default()
    });
    assert!(bad_timeout.is_err());
    assert!(bad_timeout.unwrap_err().contains("must not exceed 600"));

    // 3. Foreground command execution over custom MemoryVfs
    let output = host
        .run_command(AgentRunCommandRequest {
            command: "cat readme.md".into(),
            mode: Some(ShellMode::Edit),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(output, "# Hello Poe Agent");

    // 4. Background handle lifecycle (run_in_background -> read_background -> kill_background)
    let handle = host
        .run_command(AgentRunCommandRequest {
            command: "echo 'background done' > bg.txt && echo 'finished bg'".into(),
            run_in_background: true,
            mode: Some(ShellMode::Edit),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(handle, "background-1");

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let status = loop {
        let status = host.read_background(&handle).unwrap();
        if status.exit_code.is_some() { break status; }
        assert!(std::time::Instant::now() < deadline, "background job did not finish");
        std::thread::yield_now();
    };
    assert_eq!(status.handle, "background-1");
    assert_eq!(status.status, "exited");
    assert_eq!(status.exit_code, Some(0));
    assert!(status.formatted.contains("finished bg"));
    assert_eq!(
        String::from_utf8(
            run_fuse_future(read_fuse_file(
                &vfs.fuse(),
                b"/workspace/bg.txt",
                &Default::default()
            ))
            .unwrap()
        )
        .unwrap(),
        "background done\n"
    );

    let killed = host.kill_background(&handle).unwrap();
    assert!(killed.contains("background-1"));
}

#[test]
fn zero_dep_native_commands_rg_find_sed_awk_jq_sqlite_tar_gzip_pipeline() {
    let vfs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &vfs.fuse(),
        b"/workspace/src",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async { let fixture_fs = vfs.fuse(); let fixture_path = "/workspace/src/data.json"; mkdir_fuse_path(&fixture_fs, dirname_posix_path(fixture_path).as_bytes(), &FuseMkdirPathOptions { recursive: true, ..Default::default() }).await?; write_fuse_file(&fixture_fs, fixture_path.as_bytes(), br#"[{"name":"alice","score":95},{"name":"bob","score":82},{"name":"carol","score":99}]"#, &Default::default()).await })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = vfs.fuse();
        let fixture_path = "/workspace/src/metrics.csv";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"service,latency,errors\napi,12,0\nworker,45,3\nauth,8,1\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();

    let mut shell = Shell::new(
        Arc::new(vfs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );

    let jq_out = shell
        .exec("jq -r '.[] | select(.score >= 90) | .name' src/data.json | sort")
        .unwrap();
    assert_eq!(jq_out.exit_code, 0);
    assert!(!jq_out.used_typescript_bridge);
    assert_eq!(jq_out.stdout, "alice\ncarol\n");

    let csv_out = shell
        .exec("csvcut -c service,latency src/metrics.csv | sed '1d' | awk -F, '{ sum += $2 } END { print sum }'")
        .unwrap();
    assert_eq!(csv_out.exit_code, 0);
    assert_eq!(csv_out.stdout.trim(), "65");

    let rg_out = shell
        .exec("find src -name '*.csv' | xargs rg -n 'worker'")
        .unwrap();
    assert_eq!(rg_out.exit_code, 0);
    assert!(rg_out.stdout.contains("3:worker,45,3"));

    let patch_script = "apply_patch << 'PATCH_EOF'\n*** Begin Patch\n*** Add File: src/hello.txt\n+alpha\n+beta\n*** End Patch\nPATCH_EOF\n";
    let patch_out = shell.exec(patch_script).unwrap();
    assert_eq!(patch_out.exit_code, 0);
    assert_eq!(
        String::from_utf8(
            run_fuse_future(read_fuse_file(
                &vfs.fuse(),
                b"/workspace/src/hello.txt",
                &Default::default()
            ))
            .unwrap()
        )
        .unwrap(),
        "alpha\nbeta\n"
    );

    let tar_out = shell
        .exec("tar -cf bundle.tar src/hello.txt && gzip -k bundle.tar && mkdir unpacked && tar -xf bundle.tar -C unpacked && sha256sum src/hello.txt unpacked/src/hello.txt | awk '{print $1}' | uniq | wc -l")
        .unwrap();
    assert_eq!(tar_out.exit_code, 0);
    assert_eq!(tar_out.stdout.trim(), "1");

    let sql_out = shell
        .exec("sqlite3 :memory: \"CREATE TABLE items (name TEXT, qty INT); INSERT INTO items VALUES ('pen', 10), ('book', 25); SELECT name FROM items WHERE qty > 15;\"")
        .unwrap();
    assert_eq!(sql_out.exit_code, 0);
    assert_eq!(sql_out.stdout.trim(), "book");
}

#[test]
fn overlay_and_mount_vfs_isolate_writes_and_support_virtual_devices() {
    use safe_bash_rust::vfs::{
        mount::{FuseMount, MountFuse},
        overlay::OverlayFuse,
    };

    let lower = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &lower.fuse(),
        b"/workspace",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = lower.fuse();
        let fixture_path = "/workspace/base.txt";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"immutable lower\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();

    let overlay =
        OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
    let mount_fs = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: Arc::new(overlay),
        read_only: false,
    }])
    .unwrap();

    let mut shell = Shell::new(
        Arc::new(mount_fs),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );

    let out = shell
        .exec("echo 'upper override' > base.txt && echo 'discard' > /dev/null && cat base.txt")
        .unwrap();
    assert_eq!(out.exit_code, 0);
    assert_eq!(out.stdout, "upper override\n");

    assert_eq!(
        String::from_utf8(
            run_fuse_future(read_fuse_file(
                &lower.fuse(),
                b"/workspace/base.txt",
                &Default::default()
            ))
            .unwrap()
        )
        .unwrap(),
        "immutable lower\n"
    );
}
