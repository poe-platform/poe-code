use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const MD5: &str = "9f9f90dbe3e5ee1218c86b8839db1995";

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
    let setup = shell.exec("mkdir -p /workspace; printf 'alpha\\n' > f; printf 'beta\\n' > ' f'; cp f '*f'; cp f '*'; cp f ' '; cp f '*line
name'").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

fn manifest(shell: &mut Shell, name: &str, text: &str) {
    let result = shell
        .exec(&format!("printf '%s' '{text}' > {name}"))
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
}

#[test]
fn malformed_warning_summaries_match_recorded_gnu_results() {
    let (mut shell, fs) = fixture();
    // Recorded GNU coreutils 9.4 results, LC_ALL=C and TZ=UTC.
    // The original tools are not invoked by maintained tests.
    for (lines, summary) in [
        ("", ""),
        ("bad\n", "md5sum: WARNING: 1 line is improperly formatted\n"),
        (
            "bad\nbad\n",
            "md5sum: WARNING: 2 lines are improperly formatted\n",
        ),
    ] {
        manifest(&mut shell, "checks", &format!("{lines}{MD5}  f\n"));
        let before = fs.export_entries().unwrap();
        for (flags, code, stdout, stderr) in [
            ("", 0, "f: OK\n", summary),
            ("--quiet", 0, "", summary),
            ("--status", 0, "", ""),
            ("--strict", i32::from(!lines.is_empty()), "f: OK\n", summary),
            ("--strict --status", i32::from(!lines.is_empty()), "", ""),
        ] {
            let command = format!("md5sum -c {flags} checks");
            let result = shell.exec(&command).unwrap();
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (code, stdout, stderr),
                "{command}: {lines:?}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{command}");
        }
    }
}

#[test]
fn singular_mismatch_summaries_match_recorded_gnu_results() {
    let (mut shell, fs) = fixture();
    // Recorded GNU coreutils 9.4 mismatches for alpha\n and all-zero digests.
    for (command, width) in [
        ("md5sum", 32),
        ("sha1sum", 40),
        ("sha256sum", 64),
        ("sha512sum", 128),
    ] {
        manifest(&mut shell, "checks", &format!("{}  f\n", "0".repeat(width)));
        let before = fs.export_entries().unwrap();
        let warning = format!("{command}: WARNING: 1 computed checksum did NOT match\n");
        for (flag, stdout, stderr) in [
            ("", "f: FAILED\n", warning.as_str()),
            ("--quiet", "f: FAILED\n", warning.as_str()),
            ("--status", "", ""),
        ] {
            let result = shell.exec(&format!("{command} -c {flag} checks")).unwrap();
            assert!(!result.used_typescript_bridge, "{command} {flag}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, stdout, stderr),
                "{command} {flag}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{command} {flag}");
        }
    }
}

#[test]
fn md5_warning_label_matches_recorded_gnu_diagnostics() {
    let (mut shell, fs) = fixture();
    // Recorded GNU coreutils 9.4 output, LC_ALL=C and TZ=UTC.
    // Maintained tests never execute the original tools.
    for (contents, code, stdout, stderr) in [
        (format!("{MD5}  f\n"), 0, "f: OK\n", ""),
        (
            format!("bad\n{MD5}  f\n"),
            0,
            "f: OK\n",
            "md5sum: checks: 1: improperly formatted MD5 checksum line\n\
             md5sum: WARNING: 1 line is improperly formatted\n",
        ),
        (
            format!("\\{MD5}  a\\qb\n"),
            1,
            "",
            "md5sum: checks: 1: improperly formatted MD5 checksum line\n\
             md5sum: checks: no properly formatted checksum lines found\n",
        ),
    ] {
        manifest(&mut shell, "checks", &contents);
        let before = fs.export_entries().unwrap();
        for command in ["md5sum -cw checks", "md5sum -c --warn checks"] {
            let result = shell.exec(command).unwrap();
            assert!(!result.used_typescript_bridge, "{command}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (code, stdout, stderr),
                "{command}: {contents:?}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{command}");
        }
    }
}

#[test]
fn stdin_manifest_matches_recorded_gnu_diagnostics() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 output, LC_ALL=C and TZ=UTC.
    // A manifest on stdin cannot itself name stdin; a file entry still works.
    for command in ["md5sum -c", "md5sum -c -"] {
        for (name, code, stdout, stderr) in [
            (
                "-",
                1,
                "",
                "md5sum: 'standard input': no properly formatted checksum lines found\n",
            ),
            ("f", 0, "f: OK\n", ""),
        ] {
            let result = shell
                .exec_with_options(
                    command,
                    ExecOptions {
                        stdin: Some(format!("{MD5}  {name}\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert!(!result.used_typescript_bridge, "{command}: {name}");
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (code, stdout, stderr),
                "{command}: {name}"
            );
            assert_eq!(fs.export_entries().unwrap(), before, "{command}: {name}");
        }
    }
}

#[test]
fn reversed_distinct_files_match_recorded_gnu_results() {
    let (mut shell, fs) = fixture();
    manifest(&mut shell, "checks", &format!("{MD5} f\n{MD5}  f\n"));
    manifest(&mut shell, "first", &format!("{MD5} f\n"));
    manifest(&mut shell, "second", &format!("{MD5}  f\n"));
    manifest(
        &mut shell,
        "twice",
        &format!("{MD5} f\n{MD5}  f\n{MD5}  f\n"),
    );
    manifest(
        &mut shell,
        "standard",
        "f0cf2a92516045024a0c99147b28f05b   f\n",
    );
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 results, LC_ALL=C and TZ=UTC. The format
    // persists across operands, but each invocation starts undecided.
    // Maintained tests never execute the original tools.
    for (command, code, stdout, stderr) in [
        (
            "md5sum -c checks",
            1,
            "f: OK\n f: FAILED\n",
            "md5sum: WARNING: 1 computed checksum did NOT match\n",
        ),
        (
            "md5sum -c --strict checks",
            1,
            "f: OK\n f: FAILED\n",
            "md5sum: WARNING: 1 computed checksum did NOT match\n",
        ),
        (
            "md5sum -c first second",
            1,
            "f: OK\n f: FAILED\n",
            "md5sum: WARNING: 1 computed checksum did NOT match\n",
        ),
        (
            "md5sum -c --strict first second",
            1,
            "f: OK\n f: FAILED\n",
            "md5sum: WARNING: 1 computed checksum did NOT match\n",
        ),
        (
            "md5sum -c --strict second first",
            1,
            "f: OK\n",
            "md5sum: first: no properly formatted checksum lines found\n",
        ),
        ("md5sum -c standard", 0, " f: OK\n", ""),
        (
            "md5sum -c twice",
            1,
            "f: OK\n f: FAILED\n f: FAILED\n",
            "md5sum: WARNING: 2 computed checksums did NOT match\n",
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
        assert_eq!(fs.export_entries().unwrap(), before, "{command}");
    }
}

#[test]
fn untagged_format_selection_preserves_filename_bytes() {
    let (mut shell, _) = fixture();
    // Status and stdout recorded with GNU coreutils 9.4 --strict.
    for (name, lines, code, stdout, malformed) in [
        (
            "standard",
            format!("{MD5}  f\n{MD5} *f\n"),
            0,
            "f: OK\nf: OK\n",
            false,
        ),
        (
            "standard_then_reversed",
            format!("{MD5}  f\n{MD5} f\n"),
            1,
            "f: OK\n",
            true,
        ),
        (
            "single_star",
            format!("{MD5} *\n{MD5} *f\n"),
            0,
            "*: OK\n*f: OK\n",
            false,
        ),
        (
            "single_space",
            format!("{MD5}  \n{MD5}  f\n"),
            1,
            " : OK\n f: FAILED\n",
            false,
        ),
        (
            "tag_first",
            format!("MD5 (f) = {MD5}\n{MD5} f\n{MD5} *f\n"),
            0,
            "f: OK\nf: OK\n*f: OK\n",
            false,
        ),
        (
            "tag_between",
            format!("{MD5} f\nMD5 (f) = {MD5}\n{MD5}  f\n"),
            1,
            "f: OK\nf: OK\n f: FAILED\n",
            false,
        ),
        (
            "invalid_standard",
            format!("bad  f\n{MD5} f\n{MD5} *f\n"),
            1,
            "f: OK\n*f: OK\n",
            true,
        ),
        (
            "invalid_reversed",
            format!("bad f\n{MD5}  f\n{MD5} *f\n"),
            1,
            "f: OK\nf: OK\n",
            true,
        ),
        (
            "empty_name",
            format!("{MD5} \n{MD5}  f\n"),
            1,
            "f: OK\n",
            true,
        ),
        (
            "escaped",
            format!("{MD5} f\n\\{MD5} *line\\nname\n"),
            0,
            "f: OK\n\\*line\\nname: OK\n",
            false,
        ),
    ] {
        manifest(&mut shell, "checks", &lines);
        let result = shell.exec("md5sum -c --strict checks").unwrap();
        assert!(!result.used_typescript_bridge, "{name}");
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (code, stdout),
            "{name}"
        );
        assert_eq!(
            result.stderr.contains("improperly formatted"),
            malformed,
            "{name}"
        );
        if code == 0 {
            assert_eq!(result.stderr, "", "{name}");
        }
    }
}

#[test]
fn reversed_format_is_shared_by_digest_commands() {
    let (mut shell, _) = fixture();
    for command in [
        "sha1sum",
        "sha224sum",
        "sha256sum",
        "sha384sum",
        "sha512sum",
        "b2sum",
    ] {
        let digest = shell.exec(&format!("{command} f")).unwrap();
        assert_eq!(digest.exit_code, 0, "{command}");
        let hash = digest.stdout.split_whitespace().next().unwrap();
        manifest(&mut shell, "checks", &format!("{hash} f\n{hash}  f\n"));
        let result = shell.exec(&format!("{command} -c checks")).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, "f: OK\n f: FAILED\n"),
            "{command}"
        );
        assert_eq!(
            result.stderr,
            format!("{command}: WARNING: 1 computed checksum did NOT match\n")
        );
    }
}
