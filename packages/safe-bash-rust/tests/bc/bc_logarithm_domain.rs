use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_logarithm_domain_returns_the_scaled_gnu_sentinel_and_continues() {
    // GNU bc libmath.b returns (1 - 10^scale)/1 for nonpositive inputs.
    for (program, expected) in [
        ("scale=3;l(0);l(-1)", "-999.000\n-999.000\n"),
        ("scale=0;l(0);l(-1);2+2", "0\n0\n4\n"),
        ("scale=1;l(-.01);l(-0.00)", "-9.0\n-9.0\n"),
        (
            "l(0);l(-1)",
            "-99999999999999999999.00000000000000000000\n\
             -99999999999999999999.00000000000000000000\n",
        ),
        (
            "scale=25;x=l(-.0000000000000000000000001);x;scale(x);x+10^25;scale;l(1);2+2",
            "-9999999999999999999999999.0000000000000000000000000\n\
             25\n1.0000000000000000000000000\n25\n0\n4\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("bc -l <<'INPUT'\n{program}\nINPUT"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}
