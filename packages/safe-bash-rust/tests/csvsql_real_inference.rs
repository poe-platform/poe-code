use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvsql_preserves_inferred_real_values_without_changing_sql_integers() {
    // Recorded csvkit 2.2.0 behavior; references are never run by this test.
    for (options, input, query, expected) in [
        (
            "",
            "name,n\na,2\nb,4\n",
            "SELECT name,n*2 AS doubled FROM stdin ORDER BY n",
            "name,doubled\na,4.0\nb,8.0\n",
        ),
        (
            "--no-inference",
            "name,n\na,2\nb,4\n",
            "SELECT name,n*2 AS doubled FROM stdin ORDER BY n",
            "name,doubled\na,4\nb,8\n",
        ),
        (
            "-I",
            "n\n002\n4.0\n",
            "SELECT n,typeof(n) AS kind FROM stdin",
            "n,kind\n002,text\n4.0,text\n",
        ),
        (
            "",
            "n\n2\n4.5\n",
            "SELECT n,typeof(n) AS kind,CAST(n AS INTEGER) AS whole,2*2 AS literal FROM stdin ORDER BY n",
            "n,kind,whole,literal\n2.0,real,2,4\n4.5,real,4,4\n",
        ),
        (
            "",
            "n\n2\n4\n",
            "SELECT SUM(n) AS total,COUNT(*) AS count FROM stdin",
            "total,count\n6.0,2\n",
        ),
        (
            "",
            "n\n002\nword\n",
            "SELECT n,typeof(n) AS kind FROM stdin",
            "n,kind\n002,text\nword,text\n",
        ),
        (
            "",
            "n,flag\n2,true\n, false\n4,true\n",
            "SELECT n,typeof(n) AS kind,flag FROM stdin",
            "n,kind,flag\n2.0,real,1\n,null,0\n4.0,real,1\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                &format!("csvsql {options} --snifflimit 0 --query '{query}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options} {query}: {result:?}");
        assert_eq!(result.stderr, "", "{options} {query}");
        assert_eq!(result.stdout, expected, "{options} {query}");
        assert!(!result.used_typescript_bridge);
    }
}
