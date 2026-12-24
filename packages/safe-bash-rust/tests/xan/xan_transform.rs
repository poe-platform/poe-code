use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn native_shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn xan_transform_recorded_native_result_and_selected_cells() {
    // xan 0.62.0-rc.2, release commit 402b12355c991033e2bc275ac08564e4f57b8963.
    // The first case is the retained upstream result; the rest exercise the bounded profile.
    for (command, input, expected) in [
        (
            "xan transform name 'upper(name)'",
            "name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n",
            "name,n,g\nBOB,2,a\nALICE,4,b\nCAROL,3,a\n",
        ),
        (
            "xan transform name,city 'upper(_)'",
            "name,city\nbob,rome\n",
            "name,city\nBOB,ROME\n",
        ),
        (
            "xan transform name,city 'upper(name)'",
            "name,city\nbob,rome\n",
            "name,city\nBOB,BOB\n",
        ),
        (
            "xan transform name 'upper(trim(_))'",
            "name,n\n\" zoë, 東京 \",2\n",
            "name,n\n\"ZOË, 東京\",2\n",
        ),
        (
            "xan transform -n 0 'upper(_)'",
            "bob,2\nalice,4\n",
            "BOB,2\nALICE,4\n",
        ),
        (
            "xan transform --delimiter=';' n '_ * 2' -",
            "name;n\nbob;2\n",
            "name,n\nbob,4\n",
        ),
        (
            "xan transform -d';' name 'lower(_)'",
            "name;n\nBOB;2\n",
            "name,n\nbob,2\n",
        ),
        ("xan transform name 'upper(name)'", "name,n\n", "name,n\n"),
        ("xan transform name 'upper(name)'", "", ""),
        (
            "xan transform a:b '(_ + 1) * -2 % 5'",
            "a,b,c\n2,3,4\n",
            "a,b,c\n-1,-3,4\n",
        ),
        (
            "xan transform '!n' 'len(trim(_))'",
            "name,n,city\nbob,2, rome \n",
            "name,n,city\n3,2,4\n",
        ),
        (
            "xan transform name '\"a,b\"'",
            "name,n\nbob,2\n",
            "name,n\n\"a,b\",2\n",
        ),
    ] {
        let result = native_shell()
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_transform_rejects_invalid_arguments_and_data() {
    for (command, input) in [
        ("xan transform", "name,n\nbob,2\n"),
        ("xan transform name", "name,n\nbob,2\n"),
        ("xan transform missing 'upper(_)'", "name,n\nbob,2\n"),
        ("xan transform name,missing 'upper(_)'", "name,n\nbob,2\n"),
        ("xan transform name:missing 'upper(_)'", "name,n\nbob,2\n"),
        ("xan transform name 'unknown(name)'", "name,n\nbob,2\n"),
        ("xan transform name 'upper(missing)'", "name,n\n"),
        ("xan transform n '_ / 0'", "name,n\nbob,2\n"),
        ("xan transform name 'upper(name)'", "name,n\nbob\n"),
        ("xan transform name 'upper(name)' --wat", "name,n\nbob,2\n"),
        ("xan transform name 'upper(name)' -o", "name,n\nbob,2\n"),
        (
            "xan transform name 'upper(name)' --delimiter=ab",
            "name,n\nbob,2\n",
        ),
        ("xan transform name 'upper(name)' a b", "name,n\nbob,2\n"),
    ] {
        let result = native_shell()
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stderr.starts_with("xan transform:"), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_transform_honors_output_and_work_limits_before_writing() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 8,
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
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
    ] {
        for output in ["", " -o result.csv"] {
            let mut shell = native_shell();
            shell.set_limits(limits.clone());
            let result = shell.exec_with_options(
                &format!("xan transform name 'upper(name)'{output}"),
                ExecOptions {
                    stdin: Some("name,n\nbob,2\n".into()),
                    ..Default::default()
                },
            );
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{result:?}");
                    assert!(!result.used_typescript_bridge);
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{error}");
            shell.set_limits(Default::default());
            assert_eq!(shell.exec("test ! -e result.csv").unwrap().exit_code, 0);
        }
    }
}

#[test]
fn xan_transform_bounds_expression_nesting() {
    let expression = format!("{}name{}", "upper(".repeat(40), ")".repeat(40));
    let result = native_shell()
        .exec_with_options(
            &format!("xan transform name '{expression}'"),
            ExecOptions {
                stdin: Some("name\nbob\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(
        result.stderr.contains("expression nesting limit"),
        "{result:?}"
    );
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn xan_transform_rejects_extreme_column_offsets() {
    for selection in [isize::MIN.to_string(), format!("name[{}]", isize::MIN)] {
        let result = native_shell()
            .exec_with_options(
                &format!("xan transform -- '{selection}' 'upper(_)'"),
                ExecOptions {
                    stdin: Some("name\nbob\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(
            result.stderr.contains("unknown selected column"),
            "{result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn xan_transform_file_options_and_invalid_expressions_preserve_vfs() {
    let mut shell = native_shell();
    assert_eq!(shell.exec("mkdir work && cd work && printf 'name,n\\nbob,2\\n' > ./-input.csv && printf KEEP > result.tsv").unwrap().exit_code, 0);
    for expression in ["unknown(name)", "upper(missing)", "n / 0", "upper(name"] {
        let result = shell
            .exec(&format!(
                "xan transform name '{expression}' ./-input.csv --output=result.tsv"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(shell.exec("cat result.tsv").unwrap().stdout, "KEEP");
    }
    for option in ["--output=result.tsv", "-oresult.tsv"] {
        let result = shell
            .exec(&format!(
                "xan transform {option} -- name 'upper(_)' -input.csv"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            shell.exec("cat result.tsv").unwrap().stdout,
            "name\tn\nBOB\t2\n"
        );
    }
    let result = shell
        .exec("xan transform name 'upper(_)' ./-input.csv -o -")
        .unwrap();
    assert_eq!(result.stdout, "name,n\nBOB,2\n");
    assert_eq!(
        shell.exec("cat ./-input.csv").unwrap().stdout,
        "name,n\nbob,2\n"
    );
    let missing = shell
        .exec("xan transform name 'upper(_)' missing.csv -o result.tsv")
        .unwrap();
    assert_ne!(missing.exit_code, 0, "{missing:?}");
    assert_eq!(
        shell.exec("cat result.tsv").unwrap().stdout,
        "name\tn\nBOB\t2\n"
    );
}
