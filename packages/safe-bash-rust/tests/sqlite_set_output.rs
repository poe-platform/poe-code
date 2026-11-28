use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_set_membership_is_independent_of_display_formatting() {
    for (left, right, options, rendered) in [
        ("'A|B','C'", "'A','B|C'", "", "A|B|C\n"),
        ("'A|B','C'", "'A','B|C'", "-separator ,", "A|B,C\n"),
        ("'A,B','C'", "'A','B,C'", "-separator ,", "A,B,C\n"),
        ("'A|B','C'", "'A','B|C'", "-csv", "A|B,C\n"),
        ("NULL", "''", "", "\n"),
        ("NULL", "''", "-nullvalue missing", "missing\n"),
        ("''", "NULL", "", "\n"),
        ("''", "NULL", "-nullvalue missing", "\n"),
        ("NULL", "'missing'", "-nullvalue missing", "missing\n"),
        ("1", "'1'", "", "1\n"),
        ("'1'", "1", "", "1\n"),
    ] {
        for operation in ["EXCEPT", "INTERSECT"] {
            for matching in [false, true] {
                let right = if matching { left } else { right };
                let columns = if left.contains(',') {
                    "region,code"
                } else {
                    "code"
                };
                let sql = format!(
                    "CREATE TABLE shipments({columns}); INSERT INTO shipments VALUES({left}); \
                     CREATE TABLE received({columns}); INSERT INTO received VALUES({right}); \
                     SELECT * FROM shipments {operation} SELECT * FROM received;"
                );
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec_with_options(
                        &format!("sqlite3 {options} :memory: <<'SQL'\n{sql}\nSQL"),
                        ExecOptions {
                            cwd: Some("/".into()),
                            env: BTreeMap::from([
                                ("LC_ALL".into(), "C".into()),
                                ("TZ".into(), "UTC".into()),
                            ]),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                let expected = if matching == (operation == "INTERSECT") {
                    rendered
                } else {
                    ""
                };
                assert_eq!(result.exit_code, 0, "{options}: {sql}: {}", result.stderr);
                assert_eq!(result.stderr, "", "{options}: {sql}");
                assert_eq!(result.stdout, expected, "{options}: {sql}");
            }
        }
    }
}
