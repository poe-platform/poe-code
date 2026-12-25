use safe_bash_rust::{BackendMode, Shell, ShellOptions};

#[test]
fn file_symlink_descriptions_match_recorded_reference() {
    // Missing/existing-link descriptions recorded with file/libmagic 5.45.
    // Additional cases preserve path resolution and alternate output modes; no host tools in CI.
    let (base, _) = Shell::with_memory_fs();
    let mut shell = Shell::new(
        base.fs().clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir dir; printf 'hello\\n' >dir/a; ln -s missing link; ln -s a dir/relative; ln -s /dir/a absolute; ln -s dir/relative chain; ln -s missing dir/broken; ln -s dir/broken broken-chain; ln -s loop loop").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for (args, stdout, exit_code) in [
        ("-b link", "broken symbolic link to missing\n", 0),
        ("-bh link", "broken symbolic link to missing\n", 0),
        (
            "-b --no-dereference link",
            "broken symbolic link to missing\n",
            0,
        ),
        ("-bLh link", "broken symbolic link to missing\n", 0),
        ("-b dir/relative", "symbolic link to a\n", 0),
        ("-bh dir/relative", "symbolic link to a\n", 0),
        ("-b absolute", "symbolic link to /dir/a\n", 0),
        ("-b chain", "symbolic link to dir/relative\n", 0),
        ("-b dir/broken", "broken symbolic link to missing\n", 0),
        ("-b broken-chain", "broken symbolic link to dir/broken\n", 0),
        ("-bi link", "inode/symlink; charset=binary\n", 0),
        ("-bi loop", "inode/symlink; charset=binary\n", 0),
        ("-b --apple loop", "UNKNUNKN\n", 0),
        ("-b --extension loop", "???\n", 0),
        (
            "-bL link",
            "cannot open `link' (No such file or directory)\n",
            0,
        ),
        (
            "-bLE link",
            "ERROR: cannot stat `link' (No such file or directory)\n",
            1,
        ),
    ] {
        let result = shell.exec(&format!("file {args}")).unwrap();
        assert_eq!(result.exit_code, exit_code, "{args}: {result:?}");
        assert_eq!(result.stdout, stdout, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
    }
}
