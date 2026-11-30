use safe_bash_rust::{ExecOptions, Shell};

// Byte expectations captured from Mike yq 4.54.3.
#[test]
fn toml_numeric_spelling_and_types() {
    for (input, expression, expected) in [
        ("id = 1e3\n", ".", "{\"id\":1e3}\n"),
        ("id = 1E+03\n", ".", "{\"id\":1E+03}\n"),
        ("id = 1e-07\n", ".", "{\"id\":1e-07}\n"),
        ("id = 1.20\n", ".", "{\"id\":1.20}\n"),
        ("id = -0.0\n", ".", "{\"id\":-0.0}\n"),
        ("id = -1.20\n", ".", "{\"id\":-1.20}\n"),
        ("id = +1.20\n", ".", "{\"id\":1.2}\n"),
        ("id = +1E+03\n", ".", "{\"id\":1000.0}\n"),
        ("id = 1_000.20\n", ".", "{\"id\":1000.2}\n"),
        ("id = 1.2_0e+0_3\n", ".", "{\"id\":1200.0}\n"),
        ("id = -0\n", ".", "{\"id\":0}\n"),
        ("id = +42\n", ".", "{\"id\":42}\n"),
        (
            "id = 9007199254740993\n",
            ".",
            "{\"id\":9007199254740993}\n",
        ),
        (
            "id = -9007199254740993\n",
            ".",
            "{\"id\":-9007199254740993}\n",
        ),
        (
            "id = 9223372036854775807\n",
            ".",
            "{\"id\":9223372036854775807}\n",
        ),
        (
            "id = -9223372036854775808\n",
            ".",
            "{\"id\":-9223372036854775808}\n",
        ),
        (
            "id = 0x7fff_ffff_ffff_ffff\n",
            ".",
            "{\"id\":9223372036854775807}\n",
        ),
        ("id = 1e20\n", ".", "{\"id\":1e20}\n"),
        ("id = 1e-999\n", ".", "{\"id\":1e-999}\n"),
        (
            "id = [1.20,{x=-0.0,y=1E+03,z=[9007199254740993]}]\n",
            ".",
            "{\"id\":[1.20,{\"x\":-0.0,\"y\":1E+03,\"z\":[9007199254740993]}]}\n",
        ),
        ("id = 1e3\n", ".id | tag", "\"!!float\"\n"),
        ("id = +1E+03\n", ".id | tag", "\"!!float\"\n"),
        ("id = -0.0\n", ".id | tag", "\"!!float\"\n"),
        ("id = 1e3\n", ".id + 0", "1000.0\n"),
        ("id = +1E+03\n", ".id + 0", "1000.0\n"),
        ("id = -0.0\n", ".id + 0", "0.0\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s '{input}' | yq -p=toml -ojson -I0 '{expression}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(
            result.exit_code, 0,
            "{input} {expression}: {}",
            result.stderr
        );
        assert_eq!(result.stdout, expected, "{input} {expression}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn toml_numbers_reject_overflow() {
    for value in [
        "9223372036854775808",
        "-9223372036854775809",
        "0x8000000000000000",
        "1e999",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s 'id = {value}' | yq -p=toml -ojson -I0 ."),
                ExecOptions::default(),
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{value}");
        assert_eq!(result.stdout, "", "{value}");
    }
}

#[test]
fn toml_numeric_spelling_obeys_memory_limit() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec_with_options(
            "yq -p=toml -ojson -I0 .",
            ExecOptions {
                stdin: Some(format!("id = 1.{}", "0".repeat(8192))),
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(result.stdout, "");
    assert!(
        result.stderr.contains("maxMemoryBytes"),
        "{}",
        result.stderr
    );
    assert!(!result.used_typescript_bridge);
}
