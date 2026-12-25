use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture(setup: &str) -> (MemoryVfs, Shell) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    let result = shell.exec(setup).unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    (fs, shell)
}

#[test]
fn rows_match_recorded_reference_and_preserve_files() {
    let (fs, mut shell) = fixture(
        "mkdir tree; printf a > tree/z; printf aaa > tree/aa; printf bb > tree/b; chmod 644 tree/*",
    );
    let before = fs.export_entries().unwrap();
    // GNU coreutils 9.10 captured regression, plus adjacent single-column controls.
    for (command, expected) in [
        ("ls -x -w20 -T0 tree", "aa  b  z\n"),
        ("ls -x --width=40 tree", "aa  b  z\n"),
        ("ls --format=across -w20 -T0 tree", "aa  b  z\n"),
        ("ls --format horizontal -w20 -T0 tree", "aa  b  z\n"),
        ("ls -x --width 20 --tabsize 0 tree", "aa  b  z\n"),
        ("ls -x --wid=20 --tabs=0 tree", "aa  b  z\n"),
        ("ls tree", "aa\nb\nz\n"),
        ("ls -x1 tree", "aa\nb\nz\n"),
        ("ls -1x tree", "aa  b  z\n"),
        ("ls -lx tree", "aa  b  z\n"),
        ("ls -x --zero tree", "aa\0b\0z\0"),
        ("ls --zero -x tree", "aa  b  z\0"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn rows_fit_column_maxima_and_keep_sorting_and_tabs() {
    let (fs, mut shell) = fixture(
        "mkdir tree; for name in aa b ccc dddd e ffffff g; do printf %s $name > tree/$name; done",
    );
    let before = fs.export_entries().unwrap();
    // Compact GNU coreutils 9.4 recordings. Reference binaries never run in tests.
    for (flags, expected) in [
        ("-w20 -T0", "aa    b  ccc\ndddd  e  ffffff\ng\n"),
        ("-w+20 -T+0", "aa    b  ccc\ndddd  e  ffffff\ng\n"),
        ("-w12 -T0", "aa   b\nccc  dddd\ne    ffffff\ng\n"),
        ("-w11 -T0", "aa\nb\nccc\ndddd\ne\nffffff\ng\n"),
        ("-w1 -T0", "aa\nb\nccc\ndddd\ne\nffffff\ng\n"),
        ("-w0 -T0", "aa  b  ccc  dddd  e  ffffff  g\n"),
        ("-w2147483647 -T0", "aa  b  ccc  dddd  e  ffffff  g\n"),
        ("-w20 -T4", "aa\t  b  ccc\ndddd  e  ffffff\ng\n"),
        ("-w20 -T1", "aa\t\t\t b\t ccc\ndddd\t e\t ffffff\ng\n"),
        ("-w20 -r -T0", "g     ffffff  e\ndddd  ccc     b\naa\n"),
        ("-w20 -S -T0", "ffffff  dddd  ccc\naa      b     e\ng\n"),
        (
            "-w20 -Q -T0",
            "\"aa\"   \"b\"\n\"ccc\"  \"dddd\"\n\"e\"    \"ffffff\"\n\"g\"\n",
        ),
    ] {
        let result = shell.exec(&format!("ls -x {flags} tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    let ordinary = shell.exec("ls -l --time-style=+X tree/aa").unwrap();
    let overridden = shell.exec("ls -xl1 --time-style=+X tree/aa").unwrap();
    assert_eq!(ordinary.stdout, overridden.stdout);
    assert_eq!(overridden.exit_code, 0);
    let result = shell.exec("COLUMNS=12 ls -x -T0 tree").unwrap();
    assert_eq!(result.stdout, "aa   b\nccc  dddd\ne    ffffff\ng\n");
}

#[test]
fn rows_keep_link_topology_recursive_groups_and_limits() {
    let (fs, mut shell) = fixture(
        "mkdir -p tree/sub tree/private; printf a > tree/a; ln tree/a tree/sub/hard; ln -s ../a tree/sub/link; printf secret > tree/private/hidden; chmod 000 tree/private",
    );
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        ("ls -xFT0 tree", "a  private/  sub/\n"),
        ("ls -xT0 tree/sub", "hard  link\n"),
        ("ls -xT0 tree/a tree/sub/hard", "tree/a  tree/sub/hard\n"),
        ("ls -xRT0 tree/sub", "tree/sub:\nhard  link\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    let denied = shell.exec("ls -x tree/private").unwrap();
    assert_eq!(denied.exit_code, 1);
    assert!(denied.stdout.is_empty());
    assert!(denied.stderr.contains("EACCES"));
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 4,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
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
        let error = shell.exec("ls -xRT0 -w2147483647 tree").unwrap_err();
        assert!(error.contains(expected), "{error}");
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn invalid_layout_sizes_fail_before_filesystem_access() {
    let (_, mut shell) = fixture("");
    shell.set_limits(ShellLimits {
        max_filesystem_operations: 0,
        ..Default::default()
    });
    for flags in [
        "-w",
        "-T",
        "--width",
        "--tabsize",
        "--width=",
        "--tabsize=",
        "-w-1",
        "-Tbad",
        "-w9999999999999999999999999999",
    ] {
        let result = shell.exec(&format!("ls -x {flags}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (2, ""),
            "{flags}"
        );
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn tab_padding_obeys_the_actual_output_byte_limit() {
    let (fs, mut shell) = fixture("mkdir tree; touch tree/aaaaaa tree/b tree/c tree/d");
    let before = fs.export_entries().unwrap();
    // GNU 9.4, two rows with default eight-cell tab stops.
    let expected = "aaaaaa\tb\nc\td\n";
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len(),
        ..Default::default()
    });
    let result = shell.exec("ls -x -w12 tree").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, expected);
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}
