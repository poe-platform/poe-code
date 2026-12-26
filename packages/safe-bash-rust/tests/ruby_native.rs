#![cfg(not(target_arch = "wasm32"))]
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_ruby_runs_bundled_interpreter_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("ruby -e 'puts (0...10000).sum'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "49995000\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
use std::time::{Duration, Instant};

fn native_shell() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn native_ruby_lists_every_entry_across_directory_pages() {
    let (mut shell, fs) = native_shell();
    for index in 0..129 {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/work/f{index:04}").as_bytes(),
            b"",
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("ruby -e 'a=Dir.children(\".\").sort; raise \"incomplete listing\" unless a == (0...129).map { |i| format(\"f%04d\", i) }; puts a.length, a.last'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "129\nf0128\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_ruby_entrypoints_use_fuse_files_stdin_arguments_and_environment() {
    let (mut shell, fs) = native_shell();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/work/script.rb", b"puts [Dir.pwd, ARGV[0], ENV.fetch('GREETING')].join(' '); File.write('output', File.read('input').upcase)", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/input",
        b"hello",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("export GREETING=hello; ruby script.rb 'zażółć'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "/work zażółć hello\n", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output",
            &Default::default()
        ))
        .unwrap(),
        b"HELLO"
    );
    for command in ["ruby - arg", "ruby"] {
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("puts 6 * 7".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "42\n", "")
        );
    }
    let result = shell
        .exec("printf 'data' | ruby -e 'puts STDIN.read.upcase'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "DATA\n", "")
    );
    let result = shell
        .exec("command -v ruby; /usr/bin/ruby -e 'puts 42'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.ends_with("42\n"), "{result:?}");
}

#[test]
fn native_ruby_libraries_status_and_runtime_isolation() {
    let (mut shell, _) = native_shell();
    let result = shell
        .exec("ruby -e 'require \"json\"; puts JSON.generate([1,2]); warn \"failure\"; exit 7'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (7, "[1,2]\n", "failure\n")
    );
    let result = shell.exec("ruby -e 'puts File.exist?(\"/etc/passwd\"); begin; File.write(\"/usr/local/lib/safe_bash_startup.rb\", \"bad\"); rescue SystemCallError; puts \"readonly\"; end; begin; system(\"echo unsafe\"); rescue NotImplementedError; puts \"no processes\"; end; begin; require \"socket\"; Socket.new(2,1); rescue LoadError, NotImplementedError, SystemCallError; puts \"no sockets\"; end'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "false\nreadonly\nno processes\nno sockets\n", "")
    );
    let result = shell.exec("ruby -e 'raise \"bad\"'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("bad"), "{result:?}");
    let result = shell.exec("ruby missing.rb").unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("missing.rb"), "{result:?}");
}

#[test]
fn native_ruby_cancellation_interrupts_cpu_loops_and_keeps_completed_writes() {
    let (mut shell, fs) = native_shell();
    let token = CancellationToken::new();
    let stop = token.clone();
    let watcher = fs.fuse();
    let observer = std::thread::spawn(move || {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(20) {
            if run_fuse_future(read_fuse_file(
                &watcher,
                b"/work/ready",
                &Default::default(),
            ))
            .is_ok_and(|bytes| bytes == b"ready")
            {
                stop.cancel();
                return true;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        stop.cancel();
        false
    });
    let result = shell.exec_cancellable(
        "ruby -e 'File.write(\"ready\", \"ready\"); loop {}'",
        ExecOptions::default(),
        token,
    );
    assert!(
        observer.join().unwrap(),
        "Ruby never reached the checkpoint: {result:?}"
    );
    assert!(format!("{result:?}").contains("cancelled"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/ready",
            &Default::default()
        ))
        .unwrap(),
        b"ready"
    );
    assert_eq!(shell.exec("ruby -e 'puts 42'").unwrap().stdout, "42\n");
}

#[test]
fn native_ruby_respects_shell_resource_budgets() {
    for (script, limits, expected) in [
        (
            "ruby -e 'puts \"x\"*1000'",
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
            "output byte limit",
        ),
        (
            "ruby -e 'loop {}'",
            ShellLimits {
                max_loop_iterations: 1000,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            "ruby -e 'a=\"x\"*(128*1024*1024)'",
            ShellLimits::default(),
            "memory",
        ),
        (
            "ruby -e 'File.open(\"large\", \"w\") { |f| f.truncate(64*1024*1024) }'",
            ShellLimits::default(),
            "file byte limit",
        ),
        (
            "ruby -e 'File.read(\"input\")'",
            ShellLimits {
                max_input_bytes: 128,
                ..Default::default()
            },
            "input byte limit",
        ),
        (
            "ruby -e 'File.stat(\"input\")'",
            ShellLimits {
                max_filesystem_operations: 4,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        let (mut shell, fs) = native_shell();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/work/input",
            &[b'x'; 1024],
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(limits);
        let result = shell.exec(script);
        assert!(
            format!("{result:?}").contains(expected),
            "{script}: {result:?}"
        );
    }
    let (mut shell, _) = native_shell();
    let result = shell.exec_with_options(
        "ruby -e 'loop {}'",
        ExecOptions {
            timeout_ms: Some(100),
            ..Default::default()
        },
    );
    assert!(format!("{result:?}").contains("timed out"), "{result:?}");
}

#[test]
fn native_ruby_reads_scripts_and_file_buffers_larger_than_one_transfer() {
    let (mut shell, fs) = native_shell();
    let source = format!("#{}\nputs 42\n", "x".repeat(70_000));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/large.rb",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("ruby large.rb").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "42\n", "")
    );
    let result = shell.exec("ruby -e 'File.write(\"data\", \"x\" * 70000 + \"end\"); puts File.read(\"data\")[-3..]' ").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "end\n", "")
    );
}
