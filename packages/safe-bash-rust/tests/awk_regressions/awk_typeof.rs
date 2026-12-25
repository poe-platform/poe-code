use safe_bash_rust::{CancellationToken, ExecOptions, Shell, ShellLimits};

#[test]
fn typeof_inspects_values_without_coercing_them() {
    // Compact recorded GNU Awk 5.2.1 results; no reference process is needed.
    for (program, input, expected) in [
        (
            r#"{print typeof($1),typeof($1+0),typeof($1 "")}"#,
            "001\nabc\n",
            "strnum number string\nstring number string\n",
        ),
        (
            r#"BEGIN{print typeof(x);z=(x==0);print typeof(x);print typeof(y);z=(y=="");print typeof(y)}"#,
            "",
            "untyped\nunassigned\nuntyped\nunassigned\n",
        ),
        (
            r#"BEGIN{print typeof(x),typeof((x));print typeof(0),typeof("001");a[1]=0;print typeof(a),typeof(a[1]),typeof(a[2]);print (2 in a)}"#,
            "",
            "untyped unassigned\nnumber string\narray number untyped\n1\n",
        ),
        (
            r#"{a=$1;n=a+0;s=a "";print typeof(a),a,typeof(n),n,typeof(s),s;print (a==1),(a=="001"),typeof(a)}"#,
            "001\n",
            "strnum 001 number 1 string 001\n1 1 strnum\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("awk '{program}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn typeof_requires_one_argument_before_running_the_program() {
    for call in ["typeof()", "typeof(1,2)"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "awk 'BEGIN{{print \"side effect\";print {call}}}'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "awk: invalid argument count for 'typeof'\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn typeof_preserves_shell_cancellation_and_output_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    let token = CancellationToken::new();
    token.cancel();
    let program = "awk 'BEGIN{print typeof(x)}'";
    assert_eq!(
        shell
            .exec_cancellable(program, ExecOptions::default(), token)
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    assert_eq!(
        shell.exec(program).unwrap_err(),
        "Execution aborted: Shell limit exceeded: maxOutputBytes (4)"
    );
}
