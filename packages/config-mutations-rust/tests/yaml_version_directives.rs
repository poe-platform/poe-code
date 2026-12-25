use config_mutations_rust::{value::Value, yaml};

#[test]
fn repeated_supported_versions_match_yaml_2_9_0_configuration_values() {
    // Recorded yaml 2.9.0 results: repeated directives retain the chosen schema.
    for (version, expected) in [
        ("1.1", Value::Bool(true)),
        ("1.2", Value::String("yes".encode_utf16().collect())),
    ] {
        for count in [1, 2, 3] {
            let source = format!(
                "{}---\nx: 1\nflag: yes\n",
                format!("%YAML {version}\n").repeat(count)
            );
            let source: Vec<_> = source.encode_utf16().collect();
            let parsed = yaml::parse(&source, None).unwrap();
            assert_eq!(parsed.value.get("x"), Some(&Value::Number(1.0)));
            assert_eq!(parsed.value.get("flag"), Some(&expected));
            assert!(yaml::document::scan(&source).is_ok());
        }
    }
}

#[test]
fn conflicting_and_unknown_version_repetitions_still_reject() {
    for directives in [
        "%YAML 1.1\n%YAML 1.2\n",
        "%YAML 1.2\n%YAML 1.1\n",
        "%YAML 1.2\n%YAML 1.3\n",
        "%YAML 1.3\n%YAML 1.2\n",
        "%YAML 1.3\n%YAML 1.3\n",
        "%YAML 2.0\n%YAML 2.0\n",
    ] {
        let source: Vec<_> = format!("{directives}---\nx: 1\n").encode_utf16().collect();
        let error = yaml::parse(&source, None).unwrap_err();
        assert_eq!(error.reason, "duplicate version directive");
        assert_eq!((error.line, error.column), (2, 1));
    }
}

#[test]
fn unknown_directives_and_document_admission_are_unchanged() {
    for directive in ["%UNKNOWN anything", "%YAML 1.3", "%YAML 2.0"] {
        let source: Vec<_> = format!("{directive}\n---\nx: 1\n").encode_utf16().collect();
        assert_eq!(
            yaml::parse(&source, None).unwrap().value.get("x"),
            Some(&Value::Number(1.0))
        );
    }
    for source in [
        "%YAML 1.2\n%YAML 1.2\n---\nx: 1\n---\nx: 2\n",
        "%YAML 1.2\n%YAML 1.2\n---\nx: 1\n...\n%YAML 1.2\n---\nx: 2\n",
    ] {
        let error = yaml::parse(&source.encode_utf16().collect::<Vec<_>>(), None).unwrap_err();
        assert_eq!(
            error.reason,
            "Source contains multiple documents; please use YAML.parseAllDocuments()"
        );
    }
}

#[test]
fn go_yaml_scanning_keeps_its_strict_duplicate_directive_admission() {
    let source: Vec<_> = "%YAML 1.2\n%YAML 1.2\n---\nx: 1\n".encode_utf16().collect();
    assert_eq!(
        yaml::document::scan_yq(&source).unwrap_err().reason,
        "duplicate version directive"
    );
}
