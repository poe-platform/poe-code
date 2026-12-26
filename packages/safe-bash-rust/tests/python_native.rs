#![cfg(not(target_arch = "wasm32"))]
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_python_runs_bundled_cpython_without_a_bridge() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/work".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("python -c 'print(sum(range(10000)))'").unwrap();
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
fn native_python_lists_every_entry_across_directory_pages() {
    let (mut shell, fs) = native_shell();
    for index in 0..1000 {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/work/f{index:04}").as_bytes(),
            b"",
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("python -c 'import os; expected=[f\"f{i:04}\" for i in range(1000)]; a=sorted(os.listdir(\".\")); b=sorted(e.name for e in os.scandir(\".\")); assert a == b == expected; print(len(a), len(b), a[-1])'").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "1000 1000 f0999\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_no_user_site_matches_cpython_reference() {
    let (mut shell, fs) = native_shell();
    let source = "import sys;print(sys.flags.no_user_site);print(\"|\".join(sys.argv[1:]))";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/check.py",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    // Recorded CPython 3.12.0 outputs, with PYTHONNOUSERSITE unset.
    for (args, expected) in [
        ("-s check.py tail".to_owned(), "1\ntail\n"),
        (format!("-s -c '{source}' tail"), "1\ntail\n"),
        ("check.py tail".to_owned(), "0\ntail\n"),
        (format!("-c '{source}' tail"), "0\ntail\n"),
    ] {
        let result = shell.exec(&format!("python {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_python_no_user_site_applies_before_startup_and_preserves_arguments() {
    let (mut shell, fs) = native_shell();
    shell
        .exec("mkdir -p /work/user/lib/python3.12/site-packages; export PYTHONUSERBASE=/work/user")
        .unwrap();
    let source = "import site,sys;print(sys.flags.no_user_site, site.ENABLE_USER_SITE, site.getusersitepackages() in sys.path, \"usercustomize\" in sys.modules);print(sys.argv[1:]);print(sys.orig_argv[1:])";
    for (path, contents) in [
        ("/work/check.py", source),
        (
            "/work/user/lib/python3.12/site-packages/usercustomize.py",
            "import sys\nsys.user_site_activated = True\n",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            contents.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    for (options, flags, original_options) in [
        ("", "0 True True True", ""),
        ("-s ", "1 False False False", "'-s', "),
        ("-s -s ", "1 False False False", "'-s', '-s', "),
    ] {
        let code_args = format!("-c '{source}' tail -s");
        let original_code_args = format!("'-c', '{source}', 'tail', '-s'");
        for (args, original_args) in [
            ("check.py tail -s", "'check.py', 'tail', '-s'"),
            (code_args.as_str(), original_code_args.as_str()),
            ("-m check tail -s", "'-m', 'check', 'tail', '-s'"),
            ("- tail -s", "'-', 'tail', '-s'"),
        ] {
            let result = shell
                .exec_with_options(
                    &format!("python3 {options}{args}"),
                    ExecOptions {
                        stdin: Some(source.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options}{args}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                format!("{flags}\n['tail', '-s']\n[{original_options}{original_args}]\n"),
                "{options}{args}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn native_python_preserves_exit_status_stderr_and_standard_library() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("python3 -c 'import sys,json,hashlib; print(json.dumps([sys.platform, hashlib.sha256(b\"abc\").hexdigest()])); print(\"failure\", file=sys.stderr); sys.exit(7)'").unwrap();
    assert_eq!(result.exit_code, 7);
    assert_eq!(
        result.stdout,
        "[\"wasi\", \"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"]\n"
    );
    assert_eq!(result.stderr, "failure\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_runs_standard_library_modules() {
    let (mut shell, _) = native_shell();
    let result = shell
        .exec_with_options(
            "python -m json.tool --sort-keys",
            ExecOptions {
                stdin: Some("{\"b\":2,\"a\":1}".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "{\n    \"a\": 1,\n    \"b\": 2\n}\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_modules_use_virtual_cwd_and_module_arguments() {
    let (mut shell, fs) = native_shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/local_module.py",
        b"import os,sys\nprint(__name__, __spec__.name, __file__)\nprint(sys.argv)\nprint(sys.orig_argv)\nprint(sys.path[0], os.getcwd())\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("python3 -m local_module 'zażółć' --flag")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "__main__ local_module /work/local_module.py\n['/work/local_module.py', 'zażółć', '--flag']\n['python3', '-m', 'local_module', 'zażółć', '--flag']\n/work /work\n"
    );
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_runs_package_main_with_relative_imports() {
    let (mut shell, fs) = native_shell();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/work/example",
        &Default::default(),
    ))
    .unwrap();
    for (path, source) in [
        ("/work/example/__init__.py", "value = 42\n"),
        (
            "/work/example/__main__.py",
            "from . import value\nprint(__name__, __package__, value)\n",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("python -m example").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "__main__ example 42\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn native_python_reports_missing_modules_and_module_arguments() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("python -m missing_module").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "python: No module named missing_module\n");

    let result = shell.exec("python -m").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "python: argument expected for -m\n");
}

#[test]
fn native_python_file_stdin_arguments_and_virtual_files() {
    let (mut shell, fs) = native_shell();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/work/script.py", b"import os,sys\nprint(os.getcwd(), sys.argv[1])\nwith open('input.txt') as f: data=f.read()\nwith open('output.txt','w') as f: f.write(data.upper())\n", &Default::default())).unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/input.txt",
        b"hello",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("python script.py 'zażółć'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "/work zażółć\n", "")
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/work/output.txt",
            &Default::default()
        ))
        .unwrap(),
        b"HELLO"
    );
    let result = shell
        .exec_with_options(
            "python - arg",
            ExecOptions {
                stdin: Some("import sys; print(sys.argv); print(6*7)".into()),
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
        (0, "['-', 'arg']\n42\n", "")
    );
    let result = shell
        .exec_with_options(
            "python",
            ExecOptions {
                stdin: Some("print('stdin')".into()),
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
        (0, "stdin\n", "")
    );
}

#[test]
fn native_python_keeps_file_handles_after_rename_and_unlink() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("python -c 'import os; f=open(\"data\",\"w+\"); f.write(\"one\"); f.flush(); os.rename(\"data\",\"moved\"); f.seek(0); print(f.read()); os.unlink(\"moved\"); f.seek(0); print(f.read()); f.close()'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "one\none\n", "")
    );
}

#[test]
fn native_python_file_identity_survives_aliases_and_replacement() {
    let (mut shell, _) = native_shell();
    let result = shell.exec(r#"printf A > a; printf B > b; python -c 'import os; print(os.path.samefile("a", "b")); print(os.stat("a").st_ino != os.stat("b").st_ino); os.link("a", "hardlink"); print(os.path.samefile("a", "hardlink")); print(os.stat("a").st_ino == os.stat("hardlink").st_ino); print(os.path.samefile("a", "a"))'"#).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "False\nTrue\nTrue\nTrue\nTrue\n");
    assert!(!result.used_typescript_bridge);

    let result = shell
        .exec_with_options(
            "python -",
            ExecOptions {
                stdin: Some(
                    r#"import os
def identity(stat):
    return stat.st_dev, stat.st_ino
with open("a") as f:
    original = identity(os.stat("a"))
    assert identity(os.fstat(f.fileno())) == original
    assert identity(os.stat("b")) != original
    os.rename("a", "moved")
    assert identity(os.stat("moved")) == original
    assert identity(os.fstat(f.fileno())) == original
    os.unlink("moved")
    os.unlink("hardlink")
    with open("moved", "w") as replacement:
        replacement.write("new")
    assert identity(os.fstat(f.fileno())) == original
    assert identity(os.stat("moved")) != original
os.mkdir("entries")
for i in range(127):
    open("entries/" + str(i), "w").close()
with os.scandir("entries") as scan:
    entries = list(scan)
assert len({entry.inode() for entry in entries}) == 127
for entry in entries:
    assert entry.inode() == os.stat(entry.path).st_ino
entry = entries[0]
original = entry.inode()
os.unlink(entry.path)
assert entry.inode() == original
open(entry.path, "w").close()
assert entry.inode() == original
assert os.stat(entry.path).st_ino != original
print("identity preserved")
"#
                    .into(),
                ),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "identity preserved\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_has_no_ambient_host_files_processes_or_network() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("python -c 'import os; print(os.path.exists(\"/etc/passwd\")); print(hasattr(os, \"fork\")); print(hasattr(os, \"system\")); import socket; socket.socket()'").unwrap();
    assert_eq!(result.stdout, "False\nFalse\nFalse\n");
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("Error"), "{}", result.stderr);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_python_cancellation_stops_a_running_guest_and_preserves_writes() {
    let (mut shell, fs) = native_shell();
    let token = CancellationToken::new();
    let stop = token.clone();
    let watched = fs.fuse();
    let observer = std::thread::spawn(move || {
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(20) {
            if run_fuse_future(read_fuse_file(
                &watched,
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
        "python -c 'with open(\"ready\",\"w\") as f: f.write(\"ready\")\nwhile True: pass'",
        ExecOptions::default(),
        token,
    );
    assert!(
        observer.join().unwrap(),
        "guest did not reach the cancellation checkpoint"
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
    assert_eq!(shell.exec("python -c 'print(42)'").unwrap().stdout, "42\n");
}

#[test]
fn native_python_enforces_output_memory_file_and_execution_limits() {
    for (script, limits, expected) in [
        (
            "python -c 'print(\"x\"*1000)'",
            ShellLimits {
                max_output_bytes: 100,
                ..Default::default()
            },
            "output byte limit",
        ),
        (
            "python -c 'a=bytearray(128*1024*1024)'",
            ShellLimits::default(),
            "MemoryError",
        ),
        (
            "python -c 'open(\"large\",\"wb\").truncate(64*1024*1024)'",
            ShellLimits::default(),
            "file byte limit",
        ),
        (
            "python -c 'while True: pass'",
            ShellLimits {
                max_loop_iterations: 1000,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let (mut shell, _) = native_shell();
        shell.set_limits(limits);
        let result = shell.exec(script);
        assert!(
            format!("{result:?}").contains(expected),
            "{script}: {result:?}"
        );
    }
    let (mut shell, _) = native_shell();
    let result = shell.exec_with_options(
        "python -c 'while True: pass'",
        ExecOptions {
            timeout_ms: Some(100),
            ..Default::default()
        },
    );
    assert!(format!("{result:?}").contains("timed out"), "{result:?}");
}

#[test]
fn native_python_aliases_are_discoverable_without_configuration() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("command -v python python3").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout.lines().count(), 2);
    let result = shell.exec("/usr/bin/python3 -c 'print(42)'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "42\n", "")
    );
}

#[test]
fn native_python_tracebacks_and_missing_files_keep_cpython_status() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("python -c 'raise ValueError(\"bad\")'").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(
        result.stderr,
        "Traceback (most recent call last):\n  File \"<string>\", line 1, in <module>\nValueError: bad\n"
    );
    let result = shell.exec("python missing.py").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(
        result.stderr,
        "python: can't open file '/work/missing.py': [Errno 44] No such file or directory\n"
    );
}

#[test]
fn native_python_reads_shell_pipelines_and_virtual_directories() {
    let (mut shell, _) = native_shell();
    let result = shell.exec("printf 'print(42)' | python").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "42\n", "")
    );
    let result = shell.exec("export GREETING=hello; python -c 'import os,time; time.sleep(0.001); os.mkdir(\"dir\"); open(\"dir/a\",\"w\").close(); print(os.environ[\"GREETING\"], os.listdir(\"dir\")); os.unlink(\"dir/a\"); os.rmdir(\"dir\")'").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "hello ['a']\n", "")
    );
}

#[test]
fn native_python_bounds_virtual_file_input_and_filesystem_operations() {
    let (mut shell, fs) = native_shell();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/work/input",
        &[b'x'; 1024],
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(ShellLimits {
        max_input_bytes: 128,
        ..Default::default()
    });
    let result = shell.exec("python -c 'open(\"input\").read()'");
    assert!(
        format!("{result:?}").contains("input byte limit"),
        "{result:?}"
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 4,
        ..Default::default()
    });
    let result = shell.exec("python -c 'import os; [os.stat(\"input\") for _ in range(10)]'");
    assert!(
        format!("{result:?}").contains("maxFileSystemOperations"),
        "{result:?}"
    );
}
