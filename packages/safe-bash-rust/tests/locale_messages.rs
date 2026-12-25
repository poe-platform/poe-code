use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::run_fuse_future;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_messages_match_recorded_c_bytes() {
    // Recorded Ubuntu glibc 2.39-0ubuntu8.9 output for LC_ALL=C.
    // Keep the reference bytes here; do not execute the host's locale command.
    let expected = concat!(
        "yesexpr=\"^[yY]\"\n",
        "noexpr=\"^[nN]\"\n",
        "yesstr=\"\"\n",
        "nostr=\"\"\n",
        "messages-codeset=\"ANSI_X3.4-1968\"\n",
    );
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (args, stdout) in [
        ("-k LC_MESSAGES", expected.to_owned()),
        ("-ck LC_MESSAGES", format!("LC_MESSAGES\n{expected}")),
        ("LC_MESSAGES", "^[yY]\n^[nN]\n\n\nANSI_X3.4-1968\n".into()),
        ("-k yesstr nostr", "yesstr=\"\"\nnostr=\"\"\n".into()),
        ("yesstr nostr", "\n\n".into()),
        (
            "-ck messages-codeset",
            "LC_MESSAGES\nmessages-codeset=\"ANSI_X3.4-1968\"\n".into(),
        ),
    ] {
        let command = format!("LC_ALL=C locale {args}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, stdout, "{command}");
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn locale_messages_codeset_uses_its_category_and_preserves_ctype() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (environment, messages, ctype, mb_max) in [
        (
            "LC_ALL=C LC_MESSAGES=C.UTF-8 LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
            "ANSI_X3.4-1968",
            "ANSI_X3.4-1968",
            "1",
        ),
        (
            "LC_ALL='' LC_MESSAGES=POSIX LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
            "ANSI_X3.4-1968",
            "UTF-8",
            "6",
        ),
        (
            "LC_ALL='' LC_MESSAGES='' LC_CTYPE=C.UTF-8 LANG=C",
            "ANSI_X3.4-1968",
            "UTF-8",
            "6",
        ),
        (
            "LC_ALL='' LC_MESSAGES=C.UTF-8 LC_CTYPE=C LANG=C",
            "UTF-8",
            "ANSI_X3.4-1968",
            "1",
        ),
    ] {
        let command = format!("{environment} locale -k messages-codeset charmap mb_cur_max");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(
            result.stdout,
            format!("messages-codeset=\"{messages}\"\ncharmap=\"{ctype}\"\nmb_cur_max={mb_max}\n"),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
