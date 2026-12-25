use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_bessel_preserves_requested_decimal_precision() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "bc -l <<'INPUT'\nscale=25;j(0,1);j(3,2);j(-3,2)\nINPUT",
            ExecOptions::default(),
        )
        .unwrap();
    // Recorded GNU bc 1.07.1 output, compared without floating-point parsing.
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        ".7651976865579665514497175\n.1289432494744020510987933\n-.1289432494744020510987933\n"
    );
}

#[test]
fn bc_bessel_keeps_decimal_scales_signs_and_series_convergence() {
    // Recorded GNU bc 1.07.1 controls, including intermediate truncation.
    for (program, expected) in [
        ("scale=0;j(0,0);j(0,1);j(1,1);j(3,2)", "1\n1\n0\n0\n"),
        (
            "scale=5;j(0,1);j(3,2);j(-3,2);j(3,-2);j(-3,-2);j(2,-2);j(-2,2)",
            ".76519\n.12894\n-.12894\n-.12894\n.12894\n.35283\n.35283\n",
        ),
        (
            "scale=5;j(0,0);j(1,0);j(-1,0);j(1.9,1);j(-1.9,1)",
            "1.00000\n0\n0\n.44005\n-.44005\n",
        ),
        (
            "j(0,1);j(3,2)",
            ".76519768655796655144\n.12894324947440205109\n",
        ),
        (
            "scale=40;j(0,1);j(3,2)",
            ".7651976865579665514497175261026632209092\n.1289432494744020510987933329692398352699\n",
        ),
        (
            "scale=25;j(0,20);j(3,20);j(30,2);j(1,.0000000000000000000000001)",
            ".1670246643405831547273205\n-.0989013945604496756128772\n0\n0\n",
        ),
        (
            "scale=25;x=j(3,2);scale(x);x*10",
            "25\n1.2894324947440205109879330\n",
        ),
        (
            "scale=25;j(0,1.000000000000000000000001);j(1.999999999999999999999999,1);j(-1.999999999999999999999999,1)",
            ".7651976865579665514497170\n.4400505857449335159596822\n-.4400505857449335159596822\n",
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
