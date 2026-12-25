use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/workspace".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p /workspace; printf 'alpha\\n' > f; printf '9f9f90dbe3e5ee1218c86b8839db1995  missing\\n' > checks; printf '9f9f90dbe3e5ee1218c86b8839db1995  f\\n' > valid; cat checks valid > mixed; cat checks checks > twice; mkdir dir; printf '9f9f90dbe3e5ee1218c86b8839db1995  dir\\n' > directory")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn checksum_missing_reads_match_recorded_gnu_diagnostics() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Literal reference results from GNU coreutils 9.4; no host tools run here.
    for (command, code, stdout, stderr) in [
        (
            "md5sum -c absent",
            1,
            "",
            "md5sum: absent: No such file or directory\n",
        ),
        (
            "md5sum -c checks",
            1,
            "missing: FAILED open or read\n",
            "md5sum: missing: No such file or directory\nmd5sum: WARNING: 1 listed file could not be read\n",
        ),
        ("md5sum -c valid", 0, "f: OK\n", ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{command}"
        );
        assert_eq!(fs.export_entries().unwrap(), before, "{command}");
    }
}

#[test]
fn checksum_missing_diagnostics_preserve_operands_and_ignore_policy() {
    let (mut shell, _) = fixture();
    for (command, code, stdout, stderr) in [
        (
            "md5sum -c ./absent",
            1,
            "",
            "md5sum: ./absent: No such file or directory\n",
        ),
        (
            "md5sum -c --ignore-missing absent",
            1,
            "",
            "md5sum: absent: No such file or directory\n",
        ),
        ("md5sum -c --ignore-missing mixed", 0, "f: OK\n", ""),
        (
            "md5sum -c --ignore-missing checks",
            1,
            "",
            "md5sum: checks: no file was verified\n",
        ),
        (
            "md5sum -c --ignore-missing directory",
            1,
            "dir: FAILED open or read\n",
            "md5sum: dir: Is a directory\nmd5sum: WARNING: 1 listed file could not be read\nmd5sum: directory: no file was verified\n",
        ),
        (
            "md5sum -c twice",
            1,
            "missing: FAILED open or read\nmissing: FAILED open or read\n",
            "md5sum: missing: No such file or directory\nmd5sum: missing: No such file or directory\nmd5sum: WARNING: 2 listed files could not be read\n",
        ),
        (
            "md5sum -c absent valid",
            1,
            "f: OK\n",
            "md5sum: absent: No such file or directory\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{command}"
        );
    }
    for command in [
        "sha1sum",
        "sha224sum",
        "sha256sum",
        "sha384sum",
        "sha512sum",
        "b2sum",
        "cksum",
    ] {
        let result = shell.exec(&format!("{command} -c absent")).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
        assert_eq!(
            result.stderr,
            format!("{command}: absent: No such file or directory\n")
        );
    }
}

#[test]
fn checksum_ignore_missing_does_not_hide_resource_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_input_bytes: 41,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("md5sum -c --ignore-missing valid").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
