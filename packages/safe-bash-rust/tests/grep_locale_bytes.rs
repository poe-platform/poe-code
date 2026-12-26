use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn grep_c_locale_preserves_non_nul_subject_bytes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"hit\n\xffhit\n",
        &Default::default(),
    ))
    .unwrap();
    for locale in [
        "export LC_ALL=C",
        "export LC_ALL=POSIX",
        "export LC_ALL=; export LC_CTYPE=C; export LANG=C.UTF-8",
        "unset LC_ALL LC_CTYPE; export LANG=POSIX",
    ] {
        shell.exec(locale).unwrap();
        for (flags, expected) in [
            ("", b"hit\n\xffhit\n".as_slice()),
            ("-I", b"hit\n\xffhit\n".as_slice()),
            ("-z", b"hit\n\xffhit\n\0".as_slice()),
            ("-znbo", b"1:0:hit\x001:5:hit\0".as_slice()),
            ("-a", b"hit\n\xffhit\n".as_slice()),
            ("-E", b"hit\n\xffhit\n".as_slice()),
            ("-F", b"hit\n\xffhit\n".as_slice()),
        ] {
            for source in ["/a", "< /a"] {
                let script = format!("grep {flags} hit {source}");
                let result = shell.exec(&script).unwrap();
                assert_eq!(result.exit_code, 0, "{locale}: {script}: {result:?}");
                assert_eq!(
                    stream_string_to_bytes(&result.stdout),
                    expected,
                    "{locale}: {script}"
                );
                assert_eq!(result.stderr, "", "{locale}: {script}");
            }
        }
    }
}

#[test]
fn grep_c_locale_keeps_nul_binary_policy() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"hit\0hit\n",
        &Default::default(),
    ))
    .unwrap();
    shell.exec("export LC_ALL=C").unwrap();
    for flags in ["", "-E", "-F"] {
        let result = shell.exec(&format!("grep {flags} hit /a")).unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("binary file matches"), "{result:?}");
    }
    let result = shell.exec("grep -I hit /a").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    let result = shell.exec("grep -a hit /a").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(stream_string_to_bytes(&result.stdout), b"hit\0hit\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn whole_word_regexes_follow_the_selected_locale() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(fs.as_ref(), b"/f", "é\naé.\n🦊\n".as_bytes(), &Default::default())).unwrap();
    let mut shell = Shell::new(fs, ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    // Recorded published-command results. The first two cases also agree with
    // GNU grep; text-mode and escaped-boundary controls retain the VM contract.
    for (command, status, output) in [
        ("LC_ALL=C.UTF-8 grep -wob . f", 0, "0:é\n8:🦊\n".as_bytes()),
        ("LC_ALL=C.UTF-8 grep -wob '[^a]' f", 0, "0:é\n8:🦊\n".as_bytes()),
        ("LC_ALL=C.UTF-8 grep -xwob .. f", 1, &b""[..]),
        ("LC_ALL=C.UTF-8 grep -xwob . f", 0, "0:é\n8:🦊\n".as_bytes()),
        ("LC_ALL=C grep -xwob .. f", 0, "0:é\n".as_bytes()),
        ("LC_ALL=C grep -xwob . f", 1, &b""[..]),
        ("LC_ALL=C grep -xawob . f", 0, "0:é\n8:🦊\n".as_bytes()),
        ("LC_ALL=C.UTF-8 grep -wob '\\b.' f", 0, &b"3:a\n"[..]),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (status, ""), "{command}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), output, "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
