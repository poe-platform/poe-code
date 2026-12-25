use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_sine_preserves_requested_decimal_precision() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "bc -l <<'INPUT'\nscale=25;s(1);s(.00001)\nINPUT",
            ExecOptions::default(),
        )
        .unwrap();
    // Recorded GNU bc 1.07.1 output; compare decimal bytes without f64 parsing.
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        ".8414709848078965066525023\n.0000099999999998333333333\n"
    );
}

#[test]
fn bc_sine_keeps_scale_sign_and_exact_results_in_expressions() {
    // Recorded GNU bc 1.07.1 controls at several scales and input magnitudes.
    for (program, expected) in [
        ("scale=0;s(1);s(0);s(-1)", "0\n0\n0\n"),
        ("scale=5;s(.00001);s(-.00001)", ".00001\n-.00001\n"),
        (
            "scale=5;s(1);s(-1);s(4);s(10)",
            ".84147\n-.84147\n-.75680\n-.54402\n",
        ),
        (
            "s(1);s(-1)",
            ".84147098480789650665\n-.84147098480789650665\n",
        ),
        (
            "scale=25;s(-.00001);s(4);s(100);s(10000000000000000000000000);s(1.000000000000000000000001);s(.0000000000000000000000001)",
            "-.0000099999999998333333333\n-.7568024953079282513726390\n-.5063656411097587936565576\n-.7448737501029597832442681\n.8414709848078965066525028\n.0000000000000000000000001\n",
        ),
        (
            "scale=40;s(1);s(.00001)",
            ".8414709848078965066525023216302989996225\n.0000099999999998333333333341666666666646\n",
        ),
        (
            "scale=25;x=s(1);scale(x);x*10;s(0)",
            "25\n8.4147098480789650665250230\n0\n",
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
