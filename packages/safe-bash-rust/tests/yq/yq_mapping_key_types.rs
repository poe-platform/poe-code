use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn mapping_keys_keep_yaml_scalar_types() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (key, json, tag) in [
        ("true", "true", "!!bool"),
        ("false", "false", "!!bool"),
        ("1.25", "1.25", "!!float"),
        ("9007199254740993", "9007199254740993", "!!int"),
        ("12", "12", "!!int"),
        ("null", "null", "!!null"),
        ("\"true\"", "\"true\"", "!!str"),
        ("'12'", "\"12\"", "!!str"),
        ("\"null\"", "\"null\"", "!!str"),
        ("!!str", "\"\"", "!!str"),
    ] {
        for (source, prefix) in [
            (format!("{key} : keep\n"), ""),
            (format!("{{{key} : keep}}\n"), ""),
            (format!("- {{{key} : keep}}\n"), ".[0] | "),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/doc.yaml",
                source.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for (query, expected) in [
                ("keys | .[0]", format!("{json}\n")),
                ("keys | .[0] | type", format!("\"{tag}\"\n")),
                (".[] | key", format!("{json}\n")),
                (".[] | key | type", format!("\"{tag}\"\n")),
            ] {
                let result = shell
                    .exec(&format!("yq -ojson '{prefix}{query}' /doc.yaml"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{source} {query}: {result:?}");
                assert_eq!(result.stdout, expected, "{source} {query}");
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn numeric_mapping_lookup_does_not_index_string_only_maps() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (source, query, expected) in [
        ("hello: world\n", ".[0]", "null\n"),
        ("12: keep\n", ".[12]", "\"keep\"\n"),
        ("true: keep\n", ".[true]", "\"keep\"\n"),
        ("null: keep\n", ".[null]", "\"keep\"\n"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/doc.yaml",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq -ojson '{query}' /doc.yaml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{source} {query}: {result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn saving_yaml_keeps_mapping_key_types_and_empty_explicit_strings() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (source, expected) in [
        ("true: keep\n", "true: keep\n"),
        ("12: keep\n", "12: keep\n"),
        ("null: keep\n", "null: keep\n"),
        ("'true': keep\n", "'true': keep\n"),
        ("\"12\": keep\n", "\"12\": keep\n"),
        ("? !!str\n: keep\n", "!!str '': keep\n"),
        ("{!!str : keep}\n", "{!!str '': keep}\n"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/doc.yaml",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("yq -i '.' /doc.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/doc.yaml",
                &Default::default()
            ))
            .unwrap(),
            expected.as_bytes(),
            "{source}"
        );
        let result = shell.exec("yq -ojson -I 0 '.' /doc.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{source}: {result:?}");
        let key = if source.starts_with("true") || source.starts_with("'true'") {
            "true"
        } else if source.starts_with("12") || source.starts_with('"') {
            "12"
        } else if source.starts_with("null") {
            "null"
        } else {
            ""
        };
        assert_eq!(result.stdout, format!("{{\"{key}\":\"keep\"}}\n"));
    }
}

#[test]
fn mapping_keys_distinguish_plain_and_quoted_pairs_in_order() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = "outer:\n  true: plain\n  'true': quoted\n  12: plain\n  '12': quoted\n  null: plain\n  'null': quoted\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.yaml",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for (query, expected) in [
        (".outer | keys", "[true,\"true\",12,\"12\",null,\"null\"]\n"),
        (".outer[12]", "\"quoted\"\n"),
        (".outer | .[] | key", "\"true\"\n\"12\"\n\"null\"\n"),
    ] {
        let result = shell
            .exec(&format!("yq -ojson -I0 '{query}' /doc.yaml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{query}: {result:?}");
        assert_eq!(result.stdout, expected, "{query}");
    }
    let result = shell.exec("yq -i '.revision = 2' /doc.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/doc.yaml",
            &Default::default()
        ))
        .unwrap(),
        format!("{source}revision: 2\n").as_bytes()
    );
}

#[test]
fn editing_values_preserves_typed_keys() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for key in ["true", "12", "null"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/doc.yaml",
            format!("{key}: keep\n").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("yq -i '.[{key}] = \"new\"' /doc.yaml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{key}: {result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/doc.yaml",
                &Default::default()
            ))
            .unwrap(),
            format!("{key}: new\n").as_bytes()
        );
    }
}
