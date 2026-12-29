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
    // Recorded Safe Bash 1.0.1109 behavior, including modes that do not extract.
    for (flags, stderr, contents) in [
        ("-n", "", "old\n"),
        ("-o", "", "first\n"),
        ("-no", warning, "old\n"),
        ("-on", warning, "old\n"),
        ("-n -o", warning, "old\n"),
        ("-no -l", warning, "old\n"),
        ("-no -t", warning, "old\n"),
        ("-no -p", warning, "old\n"),
    ] {
        assert_eq!(shell.exec("echo old >a").unwrap().exit_code, 0);
        let script = format!("unzip -q {flags} seed.zip");
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stderr, stderr, "{script}");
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
