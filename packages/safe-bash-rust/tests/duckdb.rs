use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const QUERY: &str = "duckdb -csv -header -c \"select category, sum(amount) as total from read_csv('data.csv') group by category order by category\"";
// Recorded DuckDB 1.5.4 output for amount=0..999, category=g(amount % 5).
const EXPECTED: &str = "category,total\ng0,99500\ng1,99700\ng2,99900\ng3,100100\ng4,100300\n";

fn fixture() -> String {
    let mut csv = String::from("amount,category\n");
    for amount in 0..1000 {
        csv.push_str(&format!("{amount},g{}\n", amount % 5));
    }
    csv
}

fn shell(csv: &str) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/data.csv",
        csv.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn grouped_csv_matches_recorded_duckdb_without_bridge() {
    let mut shell = shell(&fixture());
    let result = shell.exec(QUERY).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, EXPECTED, "")
    );
    assert!(!result.used_typescript_bridge);
    for command in ["command -v duckdb", "which duckdb", "type duckdb"] {
        assert_eq!(shell.exec(command).unwrap().exit_code, 0, "{command}");
    }
}

#[test]
fn unselected_padding_uses_record_memory_not_group_memory() {
    for size in [131_072, 261_120, 262_144, 524_288] {
        let mut csv = String::from("category,amount,padding\ngroup,7,");
        csv.extend(std::iter::repeat_n('x', size - csv.len() - 1));
        csv.push('\n');
        let mut shell = shell(&csv);
        shell.set_limits(ShellLimits {
            max_memory_bytes: 64 * 1024 * 1024,
            max_loop_iterations: 2_000_000,
            ..Default::default()
        });
        let result = shell.exec(QUERY).unwrap();
        // Recorded original DuckDB output for all four input sizes.
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "category,total\ngroup,7\n", ""),
            "input size {size}"
        );
    }
}

#[test]
fn memory_tracks_group_cardinality_and_releases_each_record() {
    for distinct in [false, true] {
        let mut csv = String::from("category,amount,padding\n");
        for i in 0..1000 {
            csv.push_str(&format!(
                "g{:04},1,{}\n",
                if distinct { i } else { 0 },
                "x".repeat(64)
            ));
        }
        let mut shell = shell(&csv);
        shell.set_limits(ShellLimits {
            max_memory_bytes: 256 * 1024,
            ..Default::default()
        });
        if distinct {
            assert!(shell.exec(QUERY).unwrap_err().contains("maxMemoryBytes"));
        } else {
            assert_eq!(
                shell.exec(QUERY).unwrap().stdout,
                "category,total\ng0000,1000\n"
            );
        }
    }
}

#[test]
fn escaped_unicode_output_preserves_bytes_and_output_limit() {
    let csv = "category,amount\n\"é,\"\"\u{e080}\",7\n";
    let expected = "category,total\n\"é,\"\"\u{e080}\",7\n";
    let mut shell = shell(csv);
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len(),
        ..Default::default()
    });
    let result = shell.exec(QUERY).unwrap();
    let stdout = safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout);
    assert_eq!(
        (result.exit_code, stdout.as_slice(), result.stderr.as_str()),
        (0, expected.as_bytes(), "")
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len() - 1,
        ..Default::default()
    });
    assert!(shell.exec(QUERY).unwrap_err().contains("maxOutputBytes"));
}

#[test]
fn csv_quoting_nulls_and_exact_integer_sums() {
    let result = shell(
        "amount,category\r\n9007199254740993,\"a,b\"\r\n2,\"a,b\"\r\n,empty\r\n-4,z\r\n7,z\r\n",
    )
    .exec(QUERY)
    .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "category,total\n\"a,b\",9007199254740995\nempty,\nz,3\n",
            ""
        )
    );
}

#[test]
fn quoted_identifiers_case_and_null_group_order() {
    let result = shell("Amount,Category\n1,z\n2,\n3,\"a\"\"b\"\n4,\n")
        .exec("duckdb -csv -c 'SELECT \"CATEGORY\", SUM(\"amount\") AS \"Total\" FROM read_csv('\"'\"'data.csv'\"'\"') GROUP BY \"category\" ORDER BY \"category\";'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "\"a\"\"b\",3\nz,1\n,6\n", "")
    );
}

#[test]
fn unsupported_options_do_not_read_stdin() {
    let result = shell("")
        .exec_with_stream(
            "duckdb -csv -header -init startup.sql -c 'select 1'",
            std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                panic!("unexpected stdin read")
            }),
        )
        .unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (1, ""));
    assert!(result.stderr.contains("unsupported option"));
}

#[test]
fn errors_are_explicit_and_never_emit_partial_csv() {
    for (csv, command, message) in [
        (
            "amount,category\n1,g\n",
            QUERY.replace("data.csv", "missing.csv"),
            "ENOENT",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("sum(amount)", "avg(amount)"),
            "unsupported SQL",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("-header", "-json"),
            "unsupported option",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("order by category", "order by amount"),
            "unsupported SQL",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("data.csv", "https://example.com/data.csv"),
            "explicit file path",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("data.csv", "*.csv"),
            "explicit file path",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("data.csv", "-"),
            "explicit file path",
        ),
        (
            "amount,category\n1,g\n",
            QUERY.replace("sum(amount)", "sum(missing)"),
            "unknown column",
        ),
        ("amount,category\n1,g\n2\n", QUERY.into(), "CSV"),
        ("amount,category\n1,\"unfinished\n", QUERY.into(), "CSV"),
        (
            "amount,category\ntext,g\n",
            QUERY.into(),
            "unsupported amount",
        ),
        (
            "amount,category\n1.5,g\n",
            QUERY.into(),
            "unsupported amount",
        ),
        (
            "amount,category\n1,10\n2,2\n",
            QUERY.into(),
            "unsupported grouping column",
        ),
    ] {
        let result = shell(csv).exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{result:?}"
        );
        assert!(result.stderr.contains(message), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn grouped_query_obeys_budgets_and_cancellation() {
    for (limits, message) in [
        (
            ShellLimits {
                max_input_bytes: 100,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 61,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 200,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = shell(&fixture());
        shell.set_limits(limits);
        let error = shell.exec(QUERY).unwrap_err();
        assert!(error.contains(message), "{error}");
    }
    let mut shell = shell(&fixture());
    shell.set_limits(ShellLimits {
        max_output_bytes: EXPECTED.len(),
        ..Default::default()
    });
    assert_eq!(shell.exec(QUERY).unwrap().stdout, EXPECTED);
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable(QUERY, Default::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
