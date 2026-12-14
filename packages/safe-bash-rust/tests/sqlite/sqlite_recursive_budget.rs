use safe_bash_rust::{ExecOptions, Shell, ShellLimits};

#[test]
fn recursive_ctes_complete_beyond_256_steps() {
    for (body, expected) in [
        (
            "VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<300",
            "300|300\n",
        ),
        (
            "VALUES(1) UNION ALL SELECT n+1 FROM t WHERE n<1000",
            "1000|1000\n",
        ),
        (
            "VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT 1000",
            "1000|1000\n",
        ),
        (
            "VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT 1 OFFSET 1000",
            "1|1001\n",
        ),
        (
            "VALUES(1) UNION SELECT n+1 FROM t WHERE n<1000",
            "1000|1000\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "sqlite3 :memory: 'WITH RECURSIVE t(n) AS ({body}) SELECT count(*),max(n) FROM t;'"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{body}"
        );
        assert_eq!(result.stdout, expected, "{body}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn recursive_ctes_use_the_configured_work_budget() {
    for body in [
        "VALUES(1) UNION ALL SELECT n+1 FROM t",
        "VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT -1",
        "VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT 1000",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_loop_iterations: 20,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            "sqlite3 :memory: 'WITH RECURSIVE t(n) AS ({body}) SELECT count(*) FROM t;'"
        ));
        let error = match result {
            Err(error) => error,
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                result.stderr
            }
        };
        assert!(error.contains("maxLoopIterations (20)"), "{body}: {error}");
    }
}

#[test]
fn recursive_ctes_honor_the_execution_deadline() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_loop_iterations: usize::MAX,
        ..Default::default()
    });
    let result = shell.exec_with_options(
        "sqlite3 :memory: 'WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t) SELECT count(*) FROM t;'",
        ExecOptions { timeout_ms: Some(50), ..Default::default() },
    );
    let error = match result {
        Err(error) => error,
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            result.stderr
        }
    };
    assert!(error.contains("timed out"), "{error}");
}

#[test]
fn recursive_work_budget_is_shared_across_statements_and_open() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_loop_iterations: 5,
        ..Default::default()
    });
    let query = "WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT 3) SELECT count(*) FROM t;";
    let error = shell
        .exec_with_options(
            "sqlite3 :memory:",
            ExecOptions {
                stdin: Some(format!("{query}\n.open :memory:\n{query}")),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("maxLoopIterations (5)"), "{error}");
}

#[test]
fn recursive_work_budget_allows_exactly_the_admitted_rows() {
    for (limit, expected) in [(0, "0\n"), (3, "3\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_loop_iterations: limit,
            ..Default::default()
        });
        let result = shell.exec(&format!("sqlite3 :memory: 'WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t LIMIT {limit}) SELECT count(*) FROM t;'")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn recursive_resource_failures_do_not_save_pending_database_changes() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_loop_iterations: 20,
                ..Default::default()
            },
            "maxLoopIterations (20)",
        ),
        (
            ShellLimits {
                max_memory_bytes: 512,
                ..Default::default()
            },
            "maxMemoryBytes (512)",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec("sqlite3 /db 'CREATE TABLE saved(n); INSERT INTO saved VALUES(7);'")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        shell.set_limits(limits);
        let error = shell.exec("sqlite3 /db 'INSERT INTO saved VALUES(8); WITH RECURSIVE t(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM t) SELECT count(*) FROM t;'").unwrap_err();
        assert!(error.contains(expected), "{error}");
        let result = shell.exec("sqlite3 /db 'SELECT n FROM saved;'").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "7\n");
    }
}
