use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn hide_matches_recorded_gnu_listings_and_preserves_filesystem() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec(
            "mkdir -p tree/sub tree/emptydir; printf z > tree/z; printf abc > tree/a; \
             touch tree/empty; printf x > tree/.hidden; printf b > tree/backup~; \
             printf 2 > tree/file2; printf 10 > tree/file10; printf 02 > tree/file02; \
             printf text > tree/a.txt; printf log > tree/b.log; printf deep > tree/sub/inner; \
             printf '#!\\n' > tree/exec; chmod 644 tree/*; chmod 755 tree/sub tree/emptydir tree/exec; \
             ln -s a tree/link; ln -s sub tree/dirlink; ln -s absent tree/broken; ln tree/a tree/hard",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 output, LC_ALL=C; no reference process runs here.
    let plain = "a\na.txt\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n";
    let hidden = "a\nb.log\nbackup~\nbroken\ndirlink\nempty\nemptydir\nexec\nfile02\nfile10\nfile2\nhard\nlink\nsub\nz\n";
    let almost_all = format!(".hidden\n{plain}");
    let all = format!(".\n..\n{almost_all}");
    for (args, expected) in [
        ("tree", plain),
        ("--hide='*.txt' tree", hidden),
        ("--hide '*.txt' tree", hidden),
        ("--hide='*.txt' -A tree", almost_all.as_str()),
        ("-A --hide='*.txt' tree", almost_all.as_str()),
        ("--hide='*.txt' -a tree", all.as_str()),
        ("-a --hide='*.txt' tree", all.as_str()),
        ("--all --hide='*' tree", all.as_str()),
        ("--hide='*' --almost-all tree", almost_all.as_str()),
        ("--hide= tree", plain),
        ("--hide='tree/*.txt' tree", plain),
        ("--hide='@(a.txt)' tree", plain),
        (
            "--hide='*' tree/a.txt tree/.hidden",
            "tree/.hidden\ntree/a.txt\n",
        ),
        ("--hide='*' -d tree", "tree\n"),
        ("--hide='*' tree", ""),
        ("--hide='*' -R tree", "tree:\n"),
        (
            "-R --hide='*.txt' --hide='sub' --hide='emptydir' tree",
            "tree:\na\nb.log\nbackup~\nbroken\ndirlink\nempty\nexec\nfile02\nfile10\nfile2\nhard\nlink\nz\n",
        ),
        ("--hide='*' tree/sub", ""),
        ("--hide='sub' tree/sub", "inner\n"),
        ("--hide='*' tree/broken", "tree/broken\n"),
        ("-R --hide='*.txt' --hide='inner' tree/sub", "tree/sub:\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
    for pattern in [
        "a.txt",
        "?.txt",
        "[ab].txt",
        "[!b].txt",
        "[[:alpha:]].txt",
        r"a\.txt",
    ] {
        let result = shell.exec(&format!("ls --hide='{pattern}' tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{pattern}"
        );
        assert_eq!(result.stdout, hidden, "{pattern}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    for (limits, diagnostic) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        let error = shell.exec("ls -R --hide='*.txt' tree").unwrap_err();
        assert!(error.contains(diagnostic), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn hide_requires_argument_before_filesystem_access() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    let result = shell.exec("ls --hide").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, "");
    assert!(
        result
            .stderr
            .contains("option '--hide' requires an argument"),
        "{}",
        result.stderr
    );
    assert!(!result.used_typescript_bridge);
}
