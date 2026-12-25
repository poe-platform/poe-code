use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_square_roots_preserve_exact_coefficients_and_scale() {
    for (program, expected) in [
        ("sqrt(9999999999999999)", "99999999\n"),
        ("sqrt(10000000000000000)", "100000000\n"),
        ("sqrt(10000000000000001)", "100000000\n"),
        (
            "a=sqrt(9999999999999999); a; a*a",
            "99999999\n9999999800000001\n",
        ),
        ("scale=2; sqrt(9999999999999999)", "99999999.99\n"),
        ("sqrt(.9999)", ".9999\n"),
        ("sqrt(.0004)", ".0200\n"),
        ("scale=5; sqrt(2.25)", "1.50000\n"),
        (
            "scale=20; a=sqrt(2); a; a+1",
            "1.41421356237309504880\n2.41421356237309504880\n",
        ),
        ("scale=4; sqrt(0)", "0\n"),
        ("sqrt(sqrt(16));sqrt(4)+sqrt(9)", "2\n5\n"),
        (
            "define mysqrt(a,b) {return (a+b)}\nsqrt(mysqrt(5,4));mysqrt(1,3)",
            "3\n4\n",
        ),
        (r#""sqrt(4,9)";sqrt /* , */ (4)"#, "sqrt(4,9)2\n"),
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

#[test]
fn bc_square_root_rejects_extra_arguments_before_executing_the_input_line() {
    // Recorded GNU bc 1.07.1 output; only the in-memory native shell runs here.
    for (program, stdout, line) in [
        ("sqrt(4,9);9\n4\n", "4\n", 1),
        ("sqrt(sqrt(16),9);9\n4\n", "4\n", 1),
        ("a=7;sqrt(a=4,9);9\na+4\n", "4\n", 1),
        ("if(0) sqrt(4,9);9\n4\n", "4\n", 1),
        ("2\nsqrt(4,9);9\n4\n", "2\n4\n", 2),
        ("sqrt(4,9)", "", 1),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf %s '{program}' | bc")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}");
        assert_eq!(result.stdout, stdout, "{program}");
        assert_eq!(
            result.stderr,
            format!("(standard_in) {line}: syntax error\n"),
            "{program}"
        );
    }
}
