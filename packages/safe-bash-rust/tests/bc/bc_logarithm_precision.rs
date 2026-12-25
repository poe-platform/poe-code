use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_logarithm_preserves_requested_decimal_precision() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "bc -l <<'INPUT'\nscale=25;l(2);l(.00001)\nINPUT",
            ExecOptions::default(),
        )
        .unwrap();
    // Recorded GNU bc 1.07.1 output, compared without floating-point parsing.
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        ".6931471805599453094172321\n-11.5129254649702284200899572\n"
    );
}

#[test]
fn bc_logarithm_truncates_at_the_requested_scale_and_keeps_exact_results() {
    // Recorded GNU bc 1.07.1 controls, including range reduction in both directions.
    for (program, expected) in [
        ("scale=0;l(2);l(.00001);l(1)", "0\n-11\n0\n"),
        ("scale=5;l(2);l(.00001);l(1)", ".69314\n-11.51292\n0\n"),
        (
            "scale=50;l(2);l(.00001);l(10^40);l(10^-40)",
            ".69314718055994530941723212145817656807550013436025\n\
             -11.51292546497022842008995727342182103800550744314386\n\
             92.10340371976182736071965818737456830404405954515091\n\
             -92.10340371976182736071965818737456830404405954515091\n",
        ),
        (
            "scale=25;x=l(2);x+1;x*2;scale(x);l(1.0000000000000000000000001);l(.9999999999999999999999999)",
            "1.6931471805599453094172321\n1.3862943611198906188344642\n25\n0\n-.0000000000000000000000001\n",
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
