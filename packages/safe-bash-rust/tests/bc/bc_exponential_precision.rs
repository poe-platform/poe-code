use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_exponential_preserves_requested_decimal_precision() {
    // Recorded GNU bc 1.07.1 results, compared as decimal bytes.
    for (program, expected) in [
        (
            "scale=25;e(1);e(-1)",
            "2.7182818284590452353602874\n.3678794411714423215955237\n",
        ),
        (
            "scale=50;e(1);e(-1)",
            "2.71828182845904523536028747135266249775724709369995\n.36787944117144232159552377016146086744581113103176\n",
        ),
        (
            "scale=25;e(2);e(-2);e(.5);e(-.5);e(10);e(-10)",
            "7.3890560989306502272304274\n.1353352832366126918939994\n1.6487212707001281468486507\n.6065306597126334236037995\n22026.4657948067165169579006452\n.0000453999297624848515355\n",
        ),
        (
            "scale=25;e(1.0000000000000000000000001);e(.0000000000000000000000001);e(-.0000000000000000000000001)",
            "2.7182818284590452353602877\n1.0000000000000000000000001\n.9999999999999999999999999\n",
        ),
        (
            "scale=25;e(50);e(-50);e(-10000);e(0)",
            "5184705528587072464087.4533229334853848274691005\n.0000000000000000000001928\n0\n1.0000000000000000000000000\n",
        ),
        ("scale=0;e(1);e(-1);e(0)", "2\n0\n1\n"),
        ("scale=5;e(1);e(-1);e(0)", "2.71828\n.36787\n1.00000\n"),
        (
            "scale=25;x=e(1);x+1;x*2;scale(x)",
            "3.7182818284590452353602874\n5.4365636569180904707205748\n25\n",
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
        assert!(!result.used_typescript_bridge, "{program}");
    }
}
