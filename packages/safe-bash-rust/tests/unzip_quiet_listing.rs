use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unzip_extra_quiet_lists_only_members() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (state, a, b) in [
        ("original", "apple", "pear"),
        ("changed", "new", "changed"),
        ("empty", "", ""),
        ("restored", "apple", "pear"),
    ] {
        let setup = shell
            .exec(&format!(
                "rm -f seed.zip; printf '{a}' >a.txt; printf '{b}' >b.txt; zip -0q seed.zip a.txt b.txt"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{state}: {setup:?}");
        assert!(!setup.used_typescript_bridge);
        for mode in ['l', 'v'] {
            let mut member_rows = String::new();
            // Info-ZIP retains table framing with -q and removes it with -qq.
            for quiet in ["", "q", "qq", "qqq"] {
                for overwrite in ["", "-no", "-on", "-n -o"] {
                    let command = format!("unzip -{quiet}{mode} {overwrite} seed.zip");
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(result.exit_code, 0, "{state}: {command}: {result:?}");
                    assert!(!result.used_typescript_bridge, "{command}");
                    assert_eq!(
                        result.stderr,
                        if overwrite.is_empty() {
                            ""
                        } else {
                            "caution:  both -n and -o specified; ignoring -o\n"
                        },
                        "{command}"
                    );
                    let lines: Vec<_> = result.stdout.lines().collect();
                    let (count, first_member) = match quiet {
                        "" => (7, 3),
                        "q" => (6, 2),
                        _ => (2, 0),
                    };
                    assert_eq!(lines.len(), count, "{state}: {command}: {result:?}");
                    for (line, name, size) in [
                        (lines[first_member], "a.txt", a.len()),
                        (lines[first_member + 1], "b.txt", b.len()),
                    ] {
                        let fields: Vec<_> = line.split_whitespace().collect();
                        assert_eq!(fields[0], size.to_string(), "{command}");
                        assert_eq!(fields.last(), Some(&name), "{command}");
                    }
                    let rows = format!("{}\n{}\n", lines[first_member], lines[first_member + 1]);
                    if quiet.is_empty() {
                        assert_eq!(lines[0], "Archive:  seed.zip");
                        member_rows = rows;
                    } else {
                        assert_eq!(rows, member_rows, "{state}: {command}");
                    }
                    if quiet.len() < 2 {
                        assert!(lines[first_member - 2].contains("Length"));
                        assert!(lines[first_member - 1].starts_with("--------"));
                        assert!(lines[first_member + 2].starts_with("--------"));
                        assert!(lines[first_member + 3].ends_with("2 files"));
                    }
                }
                // Pipe mode takes precedence over listing, at every quiet level.
                let command = format!("unzip -{quiet}{mode}p seed.zip");
                let result = shell.exec(&command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_eq!(result.stdout, format!("{a}{b}"), "{command}");
                assert!(result.stderr.is_empty(), "{command}");
                assert!(!result.used_typescript_bridge, "{command}");
            }
        }
    }
}
