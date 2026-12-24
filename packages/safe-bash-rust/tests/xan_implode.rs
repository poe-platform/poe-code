use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded behavior from xan 0.62.0-rc.2, commit
// 402b12355c991033e2bc275ac08564e4f57b8963 (src/cmd/implode.rs and tests/test_implode.rs).
#[test]
fn implode_matches_upstream_consecutive_groups_and_options() {
    for (args, input, expected) in [
        (
            "colors",
            "name,colors\na,red\na,blue\n",
            "name,colors\na,red|blue\n",
        ),
        (
            "colors",
            "name,colors\na,red\na,blue\nb,green\na,yellow\n",
            "name,colors\na,red|blue\nb,green\na,yellow\n",
        ),
        (
            "color,letter -r colors,letters --sep=%",
            "name,color,letter\nMary,yellow,a\nJohn,blue,b\nJohn,orange,c\nJack,,d\n",
            "name,colors,letters\nMary,yellow,a\nJohn,blue%orange,b%c\nJack,,d\n",
        ),
        (
            "colors --cmp name",
            "name,n,colors\nMary,0,yellow\nJohn,1,blue\nJohn,2,orange\n",
            "name,n,colors\nMary,0,yellow\nJohn,2,blue|orange\n",
        ),
        ("1 -n", "a,red\na,blue\nb,\n", "a,red|blue\nb,\n"),
        (
            "color -P -d';'",
            "name;color\na;red\na;blue\n",
            "name,colors\na,red|blue\n",
        ),
        (
            "colors --sep ''",
            "name,colors\na,red\na,blue\n",
            "name,colors\na,redblue\n",
        ),
        (
            "colors --sep ','",
            "name,colors\na,red\na,blue\n",
            "name,colors\na,\"red,blue\"\n",
        ),
        (
            "colors",
            "name,colors\na,\na,blue\na,\n",
            "name,colors\na,|blue|\n",
        ),
        (
            "colors",
            "name,colors\na,\"red\nblue\"\na,\"green\"\"ish\"\n",
            "name,colors\na,\"red\nblue|green\"\"ish\"\n",
        ),
        ("colors", "name,colors\n", "name,colors\n"),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan implode {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn implode_rejects_invalid_arguments_and_ragged_rows() {
    for args in [
        "",
        "missing",
        "colors,missing",
        "colors --cmp missing",
        "colors --sep",
        "colors --unknown",
        "colors --rename a,b",
        "colors -P -r other",
        "colors a.csv b.csv",
        "colors --delimiter xx",
    ] {
        let result = shell()
            .exec_with_options(
                &format!("xan implode {args}"),
                ExecOptions {
                    stdin: Some("name,colors\na,red\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
    let result = shell()
        .exec_with_options(
            "xan implode colors",
            ExecOptions {
                stdin: Some("name,colors\na,red\na\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert!(result.stderr.contains("fields"), "{result:?}");
}

#[test]
fn implode_uses_virtual_input_and_propagates_output_failures() {
    let mut shell = shell();
    let setup = shell.exec("printf 'name,colors\\na,red\\na,blue\\n' >x; mkdir folder; printf KEEP >existing; chmod 640 existing").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    for option in ["-o", "--output"] {
        for target in ["created", "existing"] {
            let result = shell
                .exec(&format!("xan implode colors x {option} {target}"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{result:?}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell.exec(&format!("cat {target}")).unwrap().stdout,
                "name,colors\na,red|blue\n"
            );
        }
        for target in ["missing/file", "folder", "existing/child"] {
            let result = shell
                .exec(&format!("xan implode colors x {option} {target}"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.contains("output file"), "{result:?}");
        }
    }
    assert_eq!(
        shell.exec("stat -c %a existing; cat x").unwrap().stdout,
        "640\nname,colors\na,red\na,blue\n"
    );
    let result = shell
        .exec("xan implode colors missing.csv -o existing")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        shell.exec("cat existing").unwrap().stdout,
        "name,colors\na,red|blue\n"
    );
}

#[test]
fn implode_bounds_separator_growth_without_mutating_output() {
    use safe_bash_rust::ShellLimits;
    for (limit, limits) in [
        (
            "maxOutputBytes",
            ShellLimits {
                max_output_bytes: 24,
                ..Default::default()
            },
        ),
        (
            "maxMemoryBytes",
            ShellLimits {
                max_memory_bytes: 2048,
                ..Default::default()
            },
        ),
        (
            "maxInputBytes",
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
        ),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("printf KEEP >existing").unwrap().exit_code, 0);
        shell.set_limits(limits);
        let error = shell
            .exec_with_options(
                &format!("xan implode colors --sep '{}' -o existing", "x".repeat(512)),
                ExecOptions {
                    stdin: Some("name,colors\na,red\na,blue\n".into()),
                    ..Default::default()
                },
            )
            .unwrap_err();
        assert!(error.contains(limit), "{limit}: {error}");
        shell.set_limits(ShellLimits::default());
        assert_eq!(shell.exec("cat existing").unwrap().stdout, "KEEP");
    }
}

#[test]
fn implode_respects_readonly_mounts() {
    use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut writable = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        writable
            .exec("printf 'name,colors\\na,red\\na,blue\\n' >input; printf KEEP >output")
            .unwrap()
            .exit_code,
        0
    );
    let mount = MountFuse::new(vec![FuseMount {
        path: "/".into(),
        core: fs,
        read_only: true,
    }])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(mount),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("xan implode colors input -o output").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("EROFS"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    assert_eq!(writable.exec("cat output").unwrap().stdout, "KEEP");
}

#[test]
fn implode_deduplicates_selected_columns() {
    let result = shell()
        .exec_with_options(
            "xan implode colors,colors",
            ExecOptions {
                stdin: Some("name,colors\na,red\na,blue\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "name,colors\na,red|blue\n");
}
