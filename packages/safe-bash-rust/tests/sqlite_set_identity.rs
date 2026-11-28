use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn sqlite_set_membership_is_independent_of_output_formatting() {
    for (options, except_output, intersect_output) in [
        ("", "A|B|C\n", ""),
        ("-separator ,", "A|B,C\n", ""),
        ("-csv -header", "region,code\nA|B,C\n", "region,code\n"),
        ("-json", "[{\"region\":\"A|B\",\"code\":\"C\"}]\n", "[]\n"),
    ] {
        for operation in ["EXCEPT", "INTERSECT"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("sqlite3 {options} :memory:"),
                    ExecOptions {
                        stdin: Some(format!(
                            "CREATE TABLE shipments(region,code); \
                             INSERT INTO shipments VALUES('A|B','C'); \
                             CREATE TABLE received(region,code); \
                             INSERT INTO received VALUES('A','B|C'); \
                             SELECT region,code FROM shipments {operation} SELECT region,code FROM received;"
                        )),
                        cwd: Some("/".into()),
                        env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options} {operation}: {result:?}");
            assert_eq!(
                result.stdout,
                if operation == "EXCEPT" {
                    except_output
                } else {
                    intersect_output
                },
                "{options} {operation}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn sqlite_set_membership_distinguishes_storage_classes_with_identical_display() {
    for (left, right, matches) in [
        ("NULL", "''", false),
        ("''", "NULL", false),
        ("1", "'1'", false),
        ("1.5", "'1.5'", false),
        ("X'41'", "'A'", false),
        ("NULL", "NULL", true),
        ("''", "''", true),
        ("1", "1", true),
        ("X'41'", "X'41'", true),
    ] {
        for options in ["", "-nullvalue NULL", "-separator ,", "-json"] {
            for operation in ["EXCEPT", "INTERSECT"] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("sqlite3 {options} :memory:"),
                        ExecOptions {
                            stdin: Some(format!(
                                "SELECT COUNT(*) AS n FROM (SELECT {left} AS value {operation} SELECT {right});"
                            )),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let count = usize::from(matches == (operation == "INTERSECT"));
                let expected = if options == "-json" {
                    format!("[{{\"n\":{count}}}]\n")
                } else {
                    format!("{count}\n")
                };
                assert_eq!(
                    result.exit_code, 0,
                    "{left} {operation} {right}: {result:?}"
                );
                assert_eq!(
                    result.stdout, expected,
                    "{options}: {left} {operation} {right}"
                );
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}
