use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_arctangent_preserves_requested_decimal_precision() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "bc -l <<'INPUT'\nscale=25;a(1);a(-2)\nINPUT",
            ExecOptions::default(),
        )
        .unwrap();
    // Recorded GNU bc 1.07.1 output; compare bytes without floating-point parsing.
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        ".7853981633974483096156608\n-1.1071487177940905030170654\n"
    );
}

#[test]
fn bc_arctangent_keeps_scale_sign_and_exact_arithmetic() {
    // Recorded GNU bc 1.07.1 controls, including its intermediate truncation.
    for (program, expected) in [
        ("scale=0;a(1);a(-2);a(0)", "0\n-1\n0\n"),
        (
            "scale=5;a(1);a(-1);a(2);a(-2);a(.25);a(.25001)",
            ".78539\n-.78539\n1.10714\n-1.10714\n.24497\n.24498\n",
        ),
        (
            "a(1);a(-2)",
            ".78539816339744830961\n-1.10714871779409050301\n",
        ),
        (
            "scale=25;a(0);a(.00001);a(-.00001);a(10000000000000000000000000);a(1.0000000000000000000000001)",
            "0\n.0000099999999996666666666\n-.0000099999999996666666666\n1.5707963267948966192313215\n.7853981633974483096156608\n",
        ),
        (
            "scale=25;a(.2);a(.2000000000000000000000001);a(.1999999999999999999999999)",
            ".1973955598498807583700497\n.1973955598498807583700498\n.1973955598498807583700496\n",
        ),
        (
            "scale=40;a(1);a(-2)",
            ".7853981633974483096156608458198757210492\n-1.1071487177940905030170654601785370400700\n",
        ),
        (
            "scale=65;a(1);a(.2);a(-2)",
            ".78539816339744830961566084581987572104929234984377645524373614807\n.19739555984988075837004976519479029344758510378785210151768894024\n-1.10714871779409050301706546017853704007004764540143264667653920743\n",
        ),
        (
            "scale=10;a(.0000000001);a(-.0000000001)",
            ".0000000001\n-.0000000001\n",
        ),
        (
            "scale=25;x=a(1);scale(x);x*10",
            "25\n7.8539816339744830961566080\n",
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
