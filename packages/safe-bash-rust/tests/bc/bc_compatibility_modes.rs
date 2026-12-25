use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_compatibility_modes_diagnose_names_and_reject_whole_input_units() {
    // Recorded GNU bc 1.07.1 outputs; no reference executable runs in tests.
    for (index, (input, normal, standard, diagnostics)) in [
        (
            "longname=3\nlongname\n",
            "3\n",
            "",
            vec![(1, "longname"), (3, "longname")],
        ),
        ("a=1;foo=2\na\n", "1\n", "0\n", vec![(1, "foo")]),
        (
            "foo=1;bar=2\nfoo+bar\n",
            "3\n",
            "",
            vec![(1, "foo"), (1, "bar"), (2, "foo"), (3, "bar")],
        ),
        (
            "if(0) {\nlongname=3\n}\n4\n",
            "4\n",
            "4\n",
            vec![(2, "longname")],
        ),
        (
            "/* hi\nhi */\nlongname=3\nlongname\n",
            "3\n",
            "",
            vec![(3, "longname"), (5, "longname")],
        ),
        ("x_1=2\nx_1\n", "2\n", "", vec![(1, "x_1"), (3, "x_1")]),
        (
            "scale=2;ibase=10;obase=10;length(123);sqrt(4);1/4\n",
            "3\n2.00\n.25\n",
            "3\n2.00\n.25\n",
            vec![],
        ),
        (
            "\"longname\" /* longname */\n",
            "longname",
            "longname",
            vec![],
        ),
        ("1\nhalt\nlongname\n", "1\n", "1\n", vec![]),
    ]
    .into_iter()
    .enumerate()
    {
        // Exercise aliases on the reported case; run the behavior matrix once per mode.
        let flags = ["", "-w", "-s", "--warn", "--standard", "-ws", "-sw"];
        for flags in &flags[..if index == 0 { flags.len() } else { 3 }] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..ShellOptions::default()
                },
            );
            let result = shell
                .exec(&format!("printf '%s' '{input}' | bc {flags}"))
                .unwrap();
            let strict = flags.contains('s');
            let severity = if strict { "Error:" } else { "(Warning)" };
            let expected_stderr: String = diagnostics
                .iter()
                .filter(|_| !flags.is_empty())
                .map(|(line, name)| {
                    format!("(standard_in) {line}: {severity} multiple letter name - {name}\n")
                })
                .collect();
            assert_eq!(
                result.stdout,
                if strict { standard } else { normal },
                "{flags}: {input:?}"
            );
            assert_eq!(result.stderr, expected_stderr, "{flags}: {input:?}");
            assert_eq!(result.exit_code, 0, "{flags}: {input:?}");
            assert!(!result.used_typescript_bridge, "{flags}: {input:?}");
        }
    }
}
