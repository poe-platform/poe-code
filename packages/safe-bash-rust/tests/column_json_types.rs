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
fn typed_json_preserves_recorded_scalar_and_array_values() {
    // Recorded util-linux 2.39.3 behavior; no reference binaries run here.
    // Numbers retain their spelling; both array types contain a single string.
    for (kind, input, value) in [
        ("string", "1000000000000000002", "\"1000000000000000002\""),
        ("string", "1.20", "\"1.20\""),
        ("string", "-0", "\"-0\""),
        ("string", "nil", "\"nil\""),
        ("number", "1000000000000000002", "1000000000000000002"),
        ("number", "1.20", "1.20"),
        ("number", "-0", "-0"),
        ("number", "-1.25e2", "-1.25e2"),
        ("boolean", "1", "true"),
        ("boolean", "yes", "true"),
        ("boolean", "false", "true"),
        ("boolean", "0.5", "false"),
        ("boolean", "N", "false"),
        ("boolean", "nil", "false"),
        ("array-string", "a b", "[\n             \"a b\"\n         ]"),
        ("array-number", "42", "[\n             \"42\"\n         ]"),
        (
            "array-string",
            "a\"b",
            "[\n             \"a\\\"b\"\n         ]",
        ),
    ] {
        let command = format!("column -J -s: -C name=A,json={kind}");
        let result = shell()
            .exec_with_stream(
                &command,
                [Ok(format!("{input}\n").into_bytes())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(
            result.stdout,
            format!("{{\n   \"table\": [\n      {{\n         \"a\": {value}\n      }}\n   ]\n}}\n"),
            "{command}: {input}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn typed_json_follows_column_order_and_handles_empty_and_missing_cells() {
    let result = shell()
        .exec_with_stream(
            "column --json -s: --table-column name=A,json=number -C name=B,json=boolean -C name=C,json=array-string -C name=D,json=array-number -C name=E -C name=F,json=number,hidden -O E,D,C,B,A",
            [Ok(b"1000000000000000002:yes:words here:42:text:9\n::::\n0\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        concat!(
            "{\n   \"table\": [\n      {\n",
            "         \"e\": \"text\",\n",
            "         \"d\": [\n             \"42\"\n         ],\n",
            "         \"c\": [\n             \"words here\"\n         ],\n",
            "         \"b\": true,\n         \"a\": 1000000000000000002\n      },{\n",
            "         \"e\": null,\n",
            "         \"d\": [\n             null\n         ],\n",
            "         \"c\": [\n             null\n         ],\n",
            "         \"b\": false,\n         \"a\": null\n      },{\n",
            "         \"e\": null,\n",
            "         \"d\": [\n             null\n         ],\n",
            "         \"c\": [\n             null\n         ],\n",
            "         \"b\": false,\n         \"a\": 0\n      }\n   ]\n}\n",
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn json_definitions_preserve_text_defaults_and_option_validation() {
    for (command, expected) in [
        ("column -t -C name=A,json=number", "A\n42\n"),
        (
            "column -J -N A",
            "{\n   \"table\": [\n      {\n         \"a\": \"42\"\n      }\n   ]\n}\n",
        ),
    ] {
        let result = shell()
            .exec_with_stream(command, [Ok(b"42\n".to_vec())].into_iter())
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
    for definition in ["json=object", "json=", "json=Number", "unknown"] {
        let result = shell()
            .exec(&format!("column -J -C name=A,{definition}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{definition}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("unsupported"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn typed_json_preserves_stream_input_and_output_limits() {
    let command = "column -J -C name=A,json=array-number";
    let expected = "{\n   \"table\": [\n      {\n         \"a\": [\n             \"42\"\n         ]\n      }\n   ]\n}\n";
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_input_bytes: 3,
        max_output_bytes: expected.len(),
        ..Default::default()
    });
    let result = shell
        .exec_with_stream(
            command,
            [Ok(b"4".to_vec()), Ok(b"2\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, expected);
    assert!(!result.used_typescript_bridge);
    let error = shell
        .exec_with_stream(
            command,
            [Ok(b"4".to_vec()), Ok(b"20\n".to_vec())].into_iter(),
        )
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_output_bytes: expected.len() - 1,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(command, [Ok(b"42\n".to_vec())].into_iter())
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
