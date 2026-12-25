use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn factor_large_powers_match_recorded_coreutils_9_7() {
    // GNU coreutils 9.7 tests/factor/factor.pl: bug-gmp-2_sup_128 and
    // bug-gmp-2_sup_256. Repeated factors compactly encode the recorded stdout.
    for (number, exponent) in [
        ("340282366920938463463374607431768211456", 128),
        (
            "115792089237316195423570985008687907853269984665640564039457584007913129639936",
            256,
        ),
    ] {
        let result = shell().exec(&format!("factor {number}")).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            format!("{number}:{}\n", " 2".repeat(exponent))
        );
        let result = shell()
            .exec(&format!("factor --exponents <<'INPUT'\n+00{number}\nINPUT"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("{number}: 2^{exponent}\n"));
    }
}

#[test]
fn factor_neighbors_keep_exact_factors_and_invalid_input_diagnostics() {
    let result = shell()
        .exec("factor -h 0 1 360 170141183460469231731687303715884105728 443426488243037769948249630619149892803 1020847100762815390390123822295304634368 bad 97 1000036000099")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(
        result.stdout,
        concat!(
            "0:\n1:\n360: 2^3 3^2 5\n",
            "170141183460469231731687303715884105728: 2^127\n",
            "443426488243037769948249630619149892803: 3^81\n",
            "1020847100762815390390123822295304634368: 2^128 3\n",
            "97: 97\n1000036000099: 1000003 1000033\n",
        )
    );
    assert_eq!(
        result.stderr,
        "factor: 'bad' is not a valid positive integer\n"
    );
}

#[test]
fn factor_large_powers_obey_output_and_work_limits() {
    let mut shell = shell();
    let script = "factor 340282366920938463463374607431768211456";
    shell.set_limits(ShellLimits {
        max_output_bytes: 297,
        ..Default::default()
    });
    assert_eq!(shell.exec(script).unwrap().stdout.len(), 297);
    shell.set_limits(ShellLimits {
        max_output_bytes: 296,
        ..Default::default()
    });
    assert!(shell.exec(script).unwrap_err().contains("maxOutputBytes"));
    shell.set_limits(ShellLimits {
        max_loop_iterations: 10,
        ..Default::default()
    });
    assert!(
        shell
            .exec(script)
            .unwrap_err()
            .contains("maxLoopIterations")
    );
}

#[test]
fn factor_honors_cancellation_before_integer_work() {
    let budget = safe_bash_rust::ExecutionBudget::default();
    budget.cancel_token.cancel();
    let result = safe_bash_rust::commands::coreutils::try_run_coreutil(
        "factor",
        &["340282366920938463463374607431768211456".into()],
        "",
        "/",
        &Default::default(),
        &MemoryVfs::new().fuse(),
        &budget,
    )
    .unwrap();
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("cancelled"), "{}", result.stderr);
}

#[test]
fn factor_admits_large_integer_input_and_memory_before_work() {
    for (limits, error) in [
        (
            ShellLimits {
                max_input_bytes: 38,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 128,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        let budget = safe_bash_rust::ExecutionBudget::new(limits, None);
        let result = safe_bash_rust::commands::coreutils::try_run_coreutil(
            "factor",
            &["340282366920938463463374607431768211456".into()],
            "",
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0);
        assert!(result.stderr.contains(error), "{}", result.stderr);
    }
}
