use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_accepts_gnu_input_bases_above_sixteen() {
    for (program, expected) in [
        ("ibase=36;ZZ;Z;10", "1295\n35\n36\n"),
        ("ibase=17;GG;G;10", "288\n16\n17\n"),
        ("ibase=35;YY;Y;10", "1224\n34\n35\n"),
        ("ibase=36; Z.Z; .ZZ; ZZ+1; -ZZ", "35.9\n.99\n1296\n-1295\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("printf %s '{program}\n' | bc"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}

#[test]
fn bc_converts_literals_using_input_base() {
    for (program, expected) in [
        ("ibase=2;19;99", "3\n3\n"),
        (
            "ibase=2; 9; A; Z; 09; 9.; .9; 9.9; 19.99",
            "9\n10\n35\n9\n9\n.5\n9.5\n3.75\n",
        ),
        ("ibase=8; 89; AZ; 1.9", "63\n63\n1.8\n"),
        ("ibase=16; G; 1G; ZZ", "16\n31\n255\n"),
        ("9; A; Z; 1A; ZZ; A.A", "9\n10\n35\n19\n99\n9.9\n"),
        ("ibase=2; 10.101", "2.625\n"),
        ("ibase=2; .1; -10.101; 10.; 10", ".5\n-2.625\n2\n2\n"),
        ("ibase=8; 12.34", "10.43\n"),
        ("ibase=16; A.F; .FF", "10.9\n.99\n"),
        ("scale=8; ibase=16; .1", "0\n"),
        ("ibase=2; a=10.101; a+.001; scale(a)", "2.750\n3\n"),
        (
            "ibase=2; .0000000000000000000000000000000000000001",
            ".0000000000009094947017729282379150390625\n",
        ),
        ("10.101; .001; 10.", "10.101\n.001\n10\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s '{program}\n' | bc"),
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
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}
