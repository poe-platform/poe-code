use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("mkdir tree; touch tree/a tree/bb tree/ccc tree/dddd tree/ee tree/f; printf content > tree/a; chmod 640 tree/a; ln tree/a /hard; ln -s tree/a /link").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn columns_match_recorded_layouts_and_option_order() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 output; reference commands never run in tests.
    for (command, expected) in [
        ("ls -C -w20 -T0 tree", "a   ccc   ee\nbb  dddd  f\n"),
        ("ls -C -w10 -T0 tree", "a    dddd\nbb   ee\nccc  f\n"),
        (
            "ls -C --width=0 --tabsize=0 tree",
            "a  bb  ccc  dddd  ee  f\n",
        ),
        ("ls -C -w1 tree", "a\nbb\nccc\ndddd\nee\nf\n"),
        ("COLUMNS=10 ls -C -T0 tree", "a    dddd\nbb   ee\nccc  f\n"),
        (
            "COLUMNS=invalid ls -C -T0 tree",
            "a  bb  ccc  dddd  ee  f\n",
        ),
        ("COLUMNS=10 ls -C -w0 -T0 tree", "a  bb  ccc  dddd  ee  f\n"),
        ("ls -C1 tree", "a\nbb\nccc\ndddd\nee\nf\n"),
        ("ls -lC -w0 -T0 tree", "a  bb  ccc  dddd  ee  f\n"),
        ("ls -C --zero tree", "a\0bb\0ccc\0dddd\0ee\0f\0"),
        ("ls --zero -C tree", "a\0bb\0ccc\0dddd\0ee\0f\0"),
        ("ls -C -w20 -T4 tree", "a\tccc   ee\nbb\tdddd  f\n"),
        ("ls -Cw20 -T 0 tree", "a   ccc   ee\nbb  dddd  f\n"),
        (
            "ls -C --width 20 --tabsize 0 tree",
            "a   ccc   ee\nbb  dddd  f\n",
        ),
        ("COLUMNS=0 ls -C -T0 tree", "a  bb  ccc  dddd  ee  f\n"),
        (
            "ls -Cw18446744073709551615 -T0 tree",
            "a  bb  ccc  dddd  ee  f\n",
        ),
        ("ls -C -w0 -T0 tree/a tree/bb", "tree/a  tree/bb\n"),
        (
            "ls -C -Q -w0 -T0 tree/a tree/bb",
            "\"tree/a\"  \"tree/bb\"\n",
        ),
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
fn columns_cover_captured_tab_fixture_and_quoted_unicode() {
    let (mut shell, fs) = fixture();
    let result = shell.exec("mkdir tabs unicode empty; touch 'tabs/a\tb' tabs/aaa unicode/aaa unicode/zz 'unicode/é' unicode/界").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        // Native default control escaping is a separate display policy.
        ("LC_ALL=C ls -C -w10 -T0 tabs", "a\\tb  aaa\n"),
        (
            "LC_ALL=C.UTF-8 ls -CQ -w13 -T0 unicode",
            "\"aaa\"  \"zz\"\n\"é\"    \"界\"\n",
        ),
        ("ls -C empty", ""),
        ("ls -CR -w20 -T0 tree", "tree:\na   ccc   ee\nbb  dddd  f\n"),
        (
            "ls -C -w0 -T0 -p empty tree",
            "empty:\n\ntree:\na  bb  ccc  dddd  ee  f\n",
        ),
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
    for flags in ["-Cl", "-Cl1", "-C --full-time", "-Cg", "-Co", "-Cn"] {
        let result = shell
            .exec(&format!("ls {flags} --time-style=+X tree/a"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(
            result.stdout.starts_with("-rw-r----- 2 "),
            "{flags}: {}",
            result.stdout
        );
        assert!(result.stdout.ends_with(" X tree/a\n"));
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn columns_validate_width_and_tab_arguments() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for flags in [
        "-w",
        "-T",
        "--width",
        "--tabsize",
        "-wbad",
        "-T-1",
        "--width=",
        "--tabsize=no",
        "-w18446744073709551616",
    ] {
        let result = shell.exec(&format!("ls {flags}")).unwrap();
        assert_eq!(result.exit_code, 2, "{flags}");
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn columns_preserve_output_and_traversal_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (limits, error) in [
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
        assert!(
            shell
                .exec("ls -CR -w0 -T0 tree")
                .unwrap_err()
                .contains(error)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
