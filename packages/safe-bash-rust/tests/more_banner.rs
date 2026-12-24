use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn more_preserves_captured_filename_banners_and_stdin() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec(
                "printf 'alpha\\nbeta\\n' >data.txt; printf 'gamma\\n' >second.txt; touch empty.txt"
            )
            .unwrap()
            .exit_code,
        0
    );
    // Captured util-linux more 2.39.3 output and the virtual formatting profile.
    for (command, expected) in [
        (
            "more data.txt",
            "::::::::::::::\ndata.txt\n::::::::::::::\nalpha\nbeta\n",
        ),
        (
            "more data.txt second.txt",
            "::::::::::::::\ndata.txt\n::::::::::::::\nalpha\nbeta\n::::::::::::::\nsecond.txt\n::::::::::::::\ngamma\n",
        ),
        ("more <data.txt", "alpha\nbeta\n"),
        ("more - <data.txt", "alpha\nbeta\n"),
        (
            "more empty.txt",
            "::::::::::::::\nempty.txt\n::::::::::::::\n",
        ),
        (
            "more +2 data.txt",
            "::::::::::::::\ndata.txt\n::::::::::::::\nbeta\n",
        ),
        (
            "more -N data.txt second.txt",
            "::::::::::::::\ndata.txt\n::::::::::::::\n     1  alpha\n     2  beta\n::::::::::::::\nsecond.txt\n::::::::::::::\n     1  gamma\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn more_banners_preserve_binary_files_and_input_limits() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let input = b"\xff\0\n\n\n\x80";
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/binary",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, body) in [("", input.as_slice()), ("-s", b"\xff\0\n\n\x80")] {
        let result = shell.exec(&format!("more {flags} binary >output")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let expected = [b"::::::::::::::\nbinary\n::::::::::::::\n".as_slice(), body].concat();
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/output", &Default::default())).unwrap(),
            expected
        );
    }
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: input.len(),
        ..Default::default()
    });
    assert_eq!(shell.exec("more binary").unwrap().exit_code, 0);
    let result = shell.exec("more binary binary");
    assert!(result.is_err() || result.unwrap().exit_code != 0);
}
