use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn unzip_warns_when_never_overwrite_and_overwrite_are_combined() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("echo first >a; zip -q seed.zip a")
            .unwrap()
            .exit_code,
        0
    );
    let warning = "caution:  both -n and -o specified; ignoring -o\n";
    // Recorded Safe Bash 1.0.1109 behavior, except -t follows Info-ZIP 6.00.
    for (flags, stderr, contents) in [
        ("-n", "", "old\n"),
        ("-o", "", "first\n"),
        ("-no", warning, "old\n"),
        ("-on", warning, "old\n"),
        ("-n -o", warning, "old\n"),
        ("-no -l", warning, "old\n"),
        ("-no -t", "", "old\n"),
        ("-no -p", warning, "old\n"),
    ] {
        assert_eq!(shell.exec("echo old >a").unwrap().exit_code, 0);
        let script = format!("unzip -q {flags} seed.zip");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stderr, stderr, "{script}");
        if flags == "-no -t" {
            assert_eq!(
                result.stdout,
                format!("{warning}No errors detected in compressed data of seed.zip.\n"),
                "{script}"
            );
        }
        assert!(!result.used_typescript_bridge, "{script}");
        assert_eq!(shell.exec("cat a").unwrap().stdout, contents, "{script}");
    }
    for (script, code, error) in [
        (
            "unzip -qno missing.zip",
            9,
            "unzip:  cannot find or open missing.zip, missing.zip.zip or missing.zip.ZIP.\n",
        ),
        (
            "unzip -qno seed.zip absent",
            11,
            "caution: filename not matched:  absent\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, code, "{script}: {result:?}");
        assert_eq!(result.stderr, format!("{warning}{error}"), "{script}");
    }
    assert_eq!(shell.exec("rm a").unwrap().exit_code, 0);
    shell.set_limits(ShellLimits {
        max_output_bytes: warning.len() - 1,
        ..Default::default()
    });
    let error = shell.exec("unzip -qno seed.zip").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits::default());
    assert_eq!(shell.exec("test ! -e a").unwrap().exit_code, 0);
}

#[test]
fn unzip_test_and_pipe_overwrite_warnings_match_info_zip() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'apple\n' >a.txt; printf 'pear\n' >b.txt; zip -q seed.zip a.txt b.txt; printf 'local\n' >a.txt; rm b.txt; printf 'keep\n' >keep.txt")
            .unwrap()
            .exit_code,
        0
    );
    let archive = run_fuse_future(read_fuse_file(
        fs.as_ref(),
        b"/seed.zip",
        &Default::default(),
    ))
    .unwrap();
    let files = shell.exec("ls").unwrap().stdout;
    // Recorded Debian Info-ZIP UnZip 6.00, LC_ALL=C and TZ=UTC.
    // Reference executable SHA-256:
    // b582f2d782989a4d0105284b8032b076222eb29a6c141b5c53b792c864199396.
    // No native reference command is needed when running these regressions.
    let warning = "caution:  both -n and -o specified; ignoring -o\n";
    for (quiet, report) in [
        (
            "",
            concat!(
                "Archive:  seed.zip\n",
                "    testing: a.txt                    OK\n",
                "    testing: b.txt                    OK\n",
                "No errors detected in compressed data of seed.zip.\n",
            ),
        ),
        ("-q", "No errors detected in compressed data of seed.zip.\n"),
        ("-qq", ""),
    ] {
        for flags in ["", "-no", "-on", "-n -o"] {
            let warning = if flags.is_empty() { "" } else { warning };
            for (mode, stdout, stderr) in [
                ("-t", format!("{warning}{report}"), ""),
                ("-p", "apple\npear\n".to_owned(), warning),
            ] {
                let script = format!("unzip {quiet} {flags} {mode} seed.zip");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 0, "{script}: {result:?}");
                assert_eq!(result.stdout, stdout, "{script}");
                assert_eq!(result.stderr, stderr, "{script}");
                assert!(!result.used_typescript_bridge, "{script}");
                assert_eq!(shell.exec("ls").unwrap().stdout, files, "{script}");
                assert_eq!(
                    shell.exec("cat a.txt keep.txt").unwrap().stdout,
                    "local\nkeep\n",
                    "{script}"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        fs.as_ref(),
                        b"/seed.zip",
                        &Default::default(),
                    ))
                    .unwrap(),
                    archive,
                    "{script}"
                );
            }
        }
    }
}
