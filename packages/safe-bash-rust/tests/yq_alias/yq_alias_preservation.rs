use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn unrelated_inplace_edit_preserves_shared_yaml_rates() {
    for rates in ["&standard {amount: 7}", "&standard\n  amount: 7"] {
        let input = format!("revision: 4\nrates: {rates}\ninvoice: *standard\n");
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec_with_options(
                "yq -i '.revision += 1' report.yaml",
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let saved = String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/report.yaml",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        assert!(saved.contains("&standard"), "{saved}");
        assert!(saved.contains("invoice: *standard"), "{saved}");
        // Change only the definition, then use the independent YAML codec to
        // verify that the invoice still refers to that definition.
        let corrected = saved.replace("amount: 7", "amount: 9");
        let parsed = yaml::parse(&corrected.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        assert_eq!(
            parsed.value,
            Value::Object(vec![
                ("revision".encode_utf16().collect(), Value::Number(5.0)),
                (
                    "rates".encode_utf16().collect(),
                    Value::Object(vec![(
                        "amount".encode_utf16().collect(),
                        Value::Number(9.0)
                    )])
                ),
                (
                    "invoice".encode_utf16().collect(),
                    Value::Object(vec![(
                        "amount".encode_utf16().collect(),
                        Value::Number(9.0)
                    )])
                ),
            ]),
            "{saved}"
        );
    }
}

#[test]
fn yaml_references_survive_repeated_saves_and_rate_changes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/report.yaml",
        b"revision: 4\nrates: &standard {amount: 7}\ninvoice: *standard\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i '.revision += 1' /report.yaml && yq -i '.rates.amount = 9' /report.yaml && yq -o=json -I=0 '[.revision, .rates.amount, .invoice.amount]' /report.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "[5,9,9]\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn yaml_alias_replacements_and_selections_keep_distinct_behavior() {
    for (filter, expected) in [
        (
            ".invoice = 11",
            "revision: 4\nrates: &standard {amount: 7}\ninvoice: 11\n",
        ),
        (".invoice", "*standard\n"),
        (
            "explode(.)",
            "revision: 4\nrates: {amount: 7}\ninvoice: {amount: 7}\n",
        ),
        (r#". = {"invoice": 11}"#, "invoice: 11\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("yq '{filter}'"),
                ExecOptions {
                    stdin: Some(
                        "revision: 4\nrates: &standard {amount: 7}\ninvoice: *standard\n".into(),
                    ),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{filter}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{filter}");
    }
}

#[test]
fn json_output_expands_yaml_aliases() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "yq -o=json -I=0 '.revision += 1'",
            ExecOptions {
                stdin: Some(
                    "revision: 4\nrates: &standard {amount: 7}\ninvoice: *standard\n".into(),
                ),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "{\"revision\":5,\"rates\":{\"amount\":7},\"invoice\":{\"amount\":7}}\n"
    );
    assert_eq!(result.stderr, "");
}

#[test]
fn nested_scalar_and_sequence_definitions_keep_their_aliases() {
    for definition in ["&standard 7", "&standard [7, 8]", "&standard {amount: 7}"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let input = format!("revision: 4\nledger:\n  rates: {definition}\n  invoice: *standard\n");
        let result = shell
            .exec_with_options(
                "yq '.revision += 1'",
                ExecOptions {
                    stdin: Some(input),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(
            result.stdout.contains("rates: &standard"),
            "{}",
            result.stdout
        );
        assert!(
            result.stdout.contains("invoice: *standard"),
            "{}",
            result.stdout
        );
        yaml::parse(&result.stdout.encode_utf16().collect::<Vec<_>>(), None).unwrap();
    }
}

#[test]
fn yaml_aliases_stay_with_their_own_document() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec_with_options("yq '.revision += 1'", ExecOptions {
        stdin: Some("revision: 4\nrates: &standard 7\ninvoice: *standard\n---\nrevision: 9\nrates: &standard 12\ninvoice: *standard\n".into()),
        ..Default::default()
    }).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        result.stdout,
        "revision: 5\nrates: &standard 7\ninvoice: *standard\n---\nrevision: 10\nrates: &standard 12\ninvoice: *standard\n"
    );
}
