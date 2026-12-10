use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn yq_inplace_preserves_explicit_collection_children() {
    for collection in [
        "steps: !!seq\n  - invoice\n  - approve\n  - ship\n",
        "steps: !!seq # required steps\n- invoice\n- approve\n- ship\n",
        "steps: !!map\n  first: invoice\n  second: approve\n  third: ship\n",
        "steps: !<tag:yaml.org,2002:seq>\n  - invoice\n  - approve\n  - ship\n",
        "steps: !<tag:yaml.org,2002:map>\n  first: invoice\n  second: approve\n  third: ship\n",
    ] {
        let input = format!("revision: 4\n{collection}status: pending\n");
        let original = yaml::parse(&input.encode_utf16().collect::<Vec<_>>(), None).unwrap();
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
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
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
        let parsed = yaml::parse(&saved.encode_utf16().collect::<Vec<_>>(), None)
            .unwrap_or_else(|error| panic!("{error:?}: {saved}"));
        let Value::Object(mut expected) = original.value else {
            panic!("expected a YAML mapping");
        };
        expected[0].1 = Value::Number(5.0);
        assert_eq!(
            parsed.value,
            Value::Object(expected),
            "{input}saved as:\n{saved}"
        );
    }
}

#[test]
fn yq_collection_tags_preserve_nested_values_and_sibling_boundaries() {
    for (input, expected) in [
        (
            "steps: !!seq\n  - !!map\n    name: invoice\n  - !!seq\n    - approve\n    - ship\nstatus: pending\n",
            r#"{"steps":[{"name":"invoice"},["approve","ship"]],"status":"pending"}"#,
        ),
        (
            "steps: !!seq\nstatus: pending\noptions: !!map\nend: true\n",
            r#"{"steps":null,"status":"pending","options":null,"end":true}"#,
        ),
        (
            "steps: '!!seq'\noptions: \"!!map\"\n",
            r#"{"steps":"!!seq","options":"!!map"}"#,
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                "yq -I 0 -p=yaml -o=json .",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input}: {result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, format!("{expected}\n"), "{input}");
    }
}
