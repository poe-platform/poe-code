use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn sqlite_grouped_windows_aggregate_subtotals() {
    for (query, expected) in [
        (
            "SELECT region,SUM(amount),SUM(SUM(amount)) OVER (ORDER BY region ROWS UNBOUNDED PRECEDING) FROM s GROUP BY region ORDER BY region",
            "A|24|24\nB|5|29\n",
        ),
        (
            "SELECT region,SUM(SUM(amount)) OVER (ORDER BY region DESC ROWS UNBOUNDED PRECEDING) FROM s GROUP BY region ORDER BY region",
            "A|29\nB|5\n",
        ),
        (
            "SELECT region,SUM(SUM(amount)) OVER () FROM s GROUP BY region ORDER BY region",
            "A|29\nB|29\n",
        ),
        (
            "SELECT region,SUM(SUM(amount)) OVER (PARTITION BY region ORDER BY region) FROM s GROUP BY region ORDER BY region",
            "A|24\nB|5\n",
        ),
        (
            "SELECT region,SUM(SUM(amount)) OVER (ORDER BY region) FROM s GROUP BY region HAVING SUM(amount)>10 ORDER BY region",
            "A|24\n",
        ),
        (
            "SELECT region,SUM(SUM(amount)) OVER (ORDER BY region) FROM s GROUP BY region ORDER BY region LIMIT 1 OFFSET 1",
            "B|29\n",
        ),
        (
            "SELECT region,SUM(COUNT(*)) OVER (ORDER BY region),AVG(SUM(amount)) OVER (),COUNT(SUM(amount)) OVER (),MIN(SUM(amount)) OVER (),MAX(SUM(amount)) OVER () FROM s GROUP BY region ORDER BY region",
            "A|2|14.5|2|5|24\nB|3|14.5|2|5|24\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options(
            &format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE s(region,amount); INSERT INTO s VALUES('A',11),('A',13),('B',5); {query};\nSQL"),
            ExecOptions {
                cwd: Some("/".into()),
                env: BTreeMap::from([("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())]),
                ..Default::default()
            },
        ).unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{query}");
        assert_eq!(result.stdout, expected, "{query}");
        assert!(!result.used_typescript_bridge, "{query}");
    }
}

#[test]
fn sqlite_grouped_windows_respect_frames_and_nulls() {
    for (expression, expected) in [
        (
            "SUM(SUM(amount)) OVER (ORDER BY SUM(amount))",
            "A|10|20\nB|10|20\nC|30|50\nD||\n",
        ),
        (
            "SUM(SUM(amount)) OVER (ORDER BY SUM(amount) ROWS UNBOUNDED PRECEDING)",
            "A|10|10\nB|10|20\nC|30|50\nD||\n",
        ),
        (
            "SUM(SUM(amount)) OVER (ORDER BY region ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)",
            "A|10|10\nB|10|20\nC|30|40\nD||30\n",
        ),
        (
            "SUM(SUM(amount)) OVER (ORDER BY region ROWS BETWEEN 1 FOLLOWING AND 2 FOLLOWING)",
            "A|10|40\nB|10|30\nC|30|\nD||\n",
        ),
        (
            "SUM(SUM(amount)) OVER (ORDER BY region ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)",
            "A|10|50\nB|10|50\nC|30|50\nD||50\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE s(region,amount); INSERT INTO s VALUES('A',4),('A',6),('B',10),('C',30),('D',NULL); SELECT region,SUM(amount),{expression} FROM s GROUP BY region ORDER BY region;\nSQL")).unwrap();
        assert_eq!(result.exit_code, 0, "{expression}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{expression}");
        assert_eq!(result.stdout, expected, "{expression}");
    }
}

#[test]
fn sqlite_grouped_window_sum_preserves_integer_precision_and_overflow() {
    for (values, expected, exit_code) in [
        (
            "('A',9007199254740993),('B',1)",
            "A|9007199254740993\nB|9007199254740994\n",
            0,
        ),
        ("('A',9223372036854775807),('B',1)", "", 1),
        ("('A',9223372036854775807),('A',1)", "", 1),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("sqlite3 :memory: <<'SQL'\nCREATE TABLE s(region,amount); INSERT INTO s VALUES{values}; SELECT region,SUM(SUM(amount)) OVER (ORDER BY region) FROM s GROUP BY region ORDER BY region;\nSQL")).unwrap();
        assert_eq!(result.exit_code, exit_code, "{values}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{values}");
        if exit_code == 1 {
            assert!(
                result.stderr.contains("integer overflow"),
                "{}",
                result.stderr
            );
        } else {
            assert_eq!(result.stderr, "");
        }
    }
}
