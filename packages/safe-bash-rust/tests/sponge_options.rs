use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unknown_short_options_report_each_character_and_continue_writing() {
    for (args, expected, stderr) in [
        ("-z a", "NEW", "sponge: invalid option -- 'z'\n"),
        ("-za a", "OLDNEW", "sponge: invalid option -- 'z'\n"),
        ("-az a", "OLDNEW", "sponge: invalid option -- 'z'\n"),
        (
            "-zy a",
            "NEW",
            "sponge: invalid option -- 'z'\nsponge: invalid option -- 'y'\n",
        ),
        (
            "-z -a -y a",
            "OLDNEW",
            "sponge: invalid option -- 'z'\nsponge: invalid option -- 'y'\n",
        ),
        ("a -z", "NEW", "sponge: invalid option -- 'z'\n"),
        ("-- -z", "OLD", ""),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        run_fuse_future(write_fuse_file(&*fs, b"/a", b"OLD", &Default::default())).unwrap();
        let result = shell.exec(&format!("printf NEW | sponge {args}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", stderr),
            "sponge {args}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/a", &Default::default())).unwrap(),
            expected.as_bytes(),
            "sponge {args}"
        );
        if args == "-- -z" {
            assert_eq!(
                run_fuse_future(read_fuse_file(&*fs, b"/-z", &Default::default())).unwrap(),
                b"NEW"
            );
        }
    }
}

#[test]
fn unknown_short_options_continue_to_stdout() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf NEW | sponge -z").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "NEW", "sponge: invalid option -- 'z'\n")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn unknown_short_options_preserve_destination_errors() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf NEW | sponge -z /missing/file").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            1,
            "",
            "sponge: invalid option -- 'z'\nsponge: ENOENT: no such file or directory, writeFile '/missing/file'\n"
        )
    );
    assert!(!result.used_typescript_bridge);
}
