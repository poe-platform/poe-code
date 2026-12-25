use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn bc_cosine_preserves_requested_decimal_precision() {
    // Recorded GNU bc 1.07.1 output; compare decimal bytes without f64 parsing.
    for (program, expected) in [
        (
            "scale=25;c(1);c(0)",
            ".5403023058681397174009366\n1.0000000000000000000000000\n",
        ),
        (
            "scale=25;c(-1);c(2);c(100);c(.00001)",
            ".5403023058681397174009366\n-.4161468365471423869975682\n.8623188722876839341019385\n.9999999999500000000004166\n",
        ),
        (
            "scale=50;x=c(100000000000000000000);scale=25;x/1",
            ".7639704044417283004001468\n",
        ),
        (
            "scale=50;c(1)",
            ".54030230586813971740093660744297660373231042061792\n",
        ),
        (
            "scale=25;x=c(1);x+1;x*2;scale(x);c(1.0000000000000000000000001)",
            "1.5403023058681397174009366\n1.0806046117362794348018732\n25\n.5403023058681397174009365\n",
        ),
        ("scale=5;x=c(1);x;x+1;scale(x)", ".54030\n1.54030\n5\n"),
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
