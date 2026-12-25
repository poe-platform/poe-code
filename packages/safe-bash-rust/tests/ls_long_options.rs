use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell
        .exec(
            "mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; \
         chmod 644 tree/z tree/aa tree/b; chmod 755 tree; \
         touch -m -d @1704164646 tree/z; touch -m -d @1704164647 tree/aa; \
         touch -m -d @1704164648 tree/b; touch -m -d @1704164600 tree; \
         ln tree/aa hardlink; ln -s tree/aa symlink; touch ./--sor=size",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn ls_accepts_unique_long_options_without_changing_files() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 result for --sor=size: aa\nb\nz\n.
    // Adjacent controls cover attached/separate values, ordering, and exact names.
    for (args, stdout) in [
        ("--sor=size tree", "aa\nb\nz\n"),
        ("--so size tree", "aa\nb\nz\n"),
        ("tree --sor=size", "aa\nb\nz\n"),
        ("--sort=size tree", "aa\nb\nz\n"),
        ("-S tree", "aa\nb\nz\n"),
        ("--sor=size --rev tree", "z\nb\naa\n"),
        ("--sor=size --sort=name tree", "aa\nb\nz\n"),
        ("--sor=time tree", "b\naa\nz\n"),
        ("--zer tree", "aa\0b\0z\0"),
        ("--time=mtime --sor=time tree", "b\naa\nz\n"),
        ("--direc tree", "tree\n"),
        ("--indicator-s=slash --direc tree", "tree/\n"),
        ("--quote-n tree/b", "\"tree/b\"\n"),
        ("--almost-a tree", "aa\nb\nz\n"),
        ("--class --direc tree", "tree/\n"),
        ("--col=never tree", "aa\nb\nz\n"),
        ("--colour=never tree", "aa\nb\nz\n"),
        ("--dereference symlink", "symlink\n"),
        ("-- --sor=size", "--sor=size\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, stdout, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

#[test]
fn ls_rejects_ambiguous_unknown_and_malformed_long_options() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
    for (args, status) in [
        ("--a tree", 2),
        ("--s=size tree", 2),
        ("--co=never tree", 2),
        ("--tim=mtime tree", 2),
        ("--der symlink", 2),
        ("--di tree", 2),
        ("--i tree", 2),
        ("--re tree", 2),
        ("--sorts=size tree", 2),
        ("--unknown tree", 2),
        ("--=size tree", 2),
        ("--rev=yes tree", 2),
        ("--sor", 2),
        ("--sor=", 1),
        ("--sor=invalid tree", 1),
        ("--sor --reverse tree", 1),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(result.exit_code, status, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert!(!result.stderr.is_empty(), "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

#[test]
fn ls_abbreviations_preserve_output_and_filesystem_limits() {
    let (fs, mut shell) = fixture();
    let before = fs.export_entries().unwrap();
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
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        for command in ["ls --sor=size tree", "ls --recurs tree"] {
            let error = shell.exec(command).unwrap_err();
            assert!(error.contains(diagnostic), "{command}: {error}");
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
