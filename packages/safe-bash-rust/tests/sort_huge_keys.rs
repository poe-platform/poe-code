use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn oversized_sort_keys_select_beyond_the_record() {
    for index in [
        "9007199254740992".into(),
        "18446744073709551616".into(),
        "9".repeat(400),
    ] {
        for (args, input, expected) in [
            (format!("-k {index}"), "2\\n1\\n", "1\n2\n"),
            (format!("-s -k {index}"), "2\\n1\\n", "2\n1\n"),
            (format!("-u -k {index}"), "2\\n1\\n", "2\n"),
            (format!("-s -k 1.{index}"), "2\\n1\\n", "2\n1\n"),
            (format!("-s -k 2.{index}"), "a 2\\nb 1\\n", "a 2\nb 1\n"),
            (format!("-s -k 2,{index}"), "a 2\\nb 1\\n", "b 1\na 2\n"),
            (format!("-s -k 2,2.{index}"), "a 2\\nb 1\\n", "b 1\na 2\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("printf '{input}' | sort {args}"),
                    ExecOptions {
                        env: BTreeMap::from([
                            ("LC_ALL".into(), "C".into()),
                            ("TZ".into(), "UTC0".into()),
                        ]),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{args}");
            assert_eq!(result.stdout, expected, "{args}");
        }
    }
}
