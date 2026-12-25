use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn cmp_signed_zero_counts_and_offsets() {
    let fs = MemoryVfs::new();
    let files: [(&str, &[u8]); 3] = [
        ("/a", b"a\n\0\x80\xff\n"),
        ("/b", b"b\n\0\x80\xff\n"),
        ("/same", b"a\n\0\x80\xff\n"),
    ];
    for (name, bytes) in files {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name.as_bytes(),
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );

    // Recorded GNU diffutils 3.10/3.12 behavior; no host comparator is run.
    for (command, code, stdout) in [
        ("cmp -n 0 a b", 0, ""),
        ("cmp -n +0 a b", 0, ""),
        ("cmp -n -0 a b", 0, ""),
        ("cmp -n -00 a b", 0, ""),
        ("cmp --bytes=-0 a b", 0, ""),
        ("cmp -n 1 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i 0:0 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i -0:0 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i 0:-0 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i -00:-0 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i -0 a b", 1, "a b differ: char 1, line 1\n"),
        ("cmp --ignore-initial=-0:0 a same", 0, ""),
        ("cmp -i -0 a same", 0, ""),
        ("cmp -- a b -0 -00", 1, "a b differ: char 1, line 1\n"),
        ("cmp -i 1:1 a b", 0, ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, ""),
            "{command}"
        );
    }

    for (command, option, value) in [
        ("cmp -n -1 a b", "--bytes", "-1"),
        ("cmp -n -01 a b", "--bytes", "-01"),
        ("cmp -n -0x1 a b", "--bytes", "-0x1"),
        ("cmp -i -1 a b", "--ignore-initial", "-1"),
        ("cmp -i -1:0 a b", "--ignore-initial", "-1:0"),
        ("cmp -i 0:-1 a b", "--ignore-initial", "-1"),
        ("cmp -n - a b", "--bytes", "-"),
        ("cmp -n --0 a b", "--bytes", "--0"),
        ("cmp -n -0junk a b", "--bytes", "-0junk"),
    ] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge, "{command}");
        assert_eq!(result.exit_code, 2, "{command}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(
            result.stderr,
            format!(
                "cmp: invalid {option} value '{value}'\ncmp: Try 'cmp --help' for more information.\n"
            ),
            "{command}"
        );
    }

    for (name, bytes) in files {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                name.as_bytes(),
                &Default::default(),
            ))
            .unwrap(),
            bytes
        );
    }
}
