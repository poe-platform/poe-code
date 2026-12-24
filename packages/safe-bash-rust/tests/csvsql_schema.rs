use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvsql_schema_uses_dialect_numeric_types_and_exact_ddl() {
    // The SQLite DDL is recorded from csvkit 2.2.0; no reference process is needed.
    for (options, input, expected) in [
        (
            "--dialect sqlite --snifflimit 0",
            "name,n\na,2\nb,4\n",
            "CREATE TABLE stdin (\n\tname VARCHAR NOT NULL, \n\tn FLOAT NOT NULL\n);\n",
        ),
        (
            "-i sqlite -y 0",
            "n\n2.5\n-4.75\n",
            "CREATE TABLE stdin (\n\tn FLOAT NOT NULL\n);\n",
        ),
        (
            "--dialect sqlite --no-inference",
            "n\n2\n4\n",
            "CREATE TABLE stdin (\n\tn VARCHAR NOT NULL\n);\n",
        ),
        (
            "--dialect sqlite --no-constraints",
            "n\n2\n4\n",
            "CREATE TABLE stdin (\n\tn FLOAT\n);\n",
        ),
        (
            "--dialect sqlite",
            "name,n\na,2\nb,\n",
            "CREATE TABLE stdin (\n\tname VARCHAR NOT NULL, \n\tn FLOAT\n);\n",
        ),
        (
            "--snifflimit 0",
            "name,n\na,2\nb,4\n",
            "CREATE TABLE stdin (\n\tname VARCHAR NOT NULL, \n\tn DECIMAL NOT NULL\n);\n",
        ),
        (
            "--dialect postgresql",
            "n\n2\n4\n",
            "CREATE TABLE stdin (\n\tn DECIMAL NOT NULL\n);\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvsql {options}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge);
    }
}
