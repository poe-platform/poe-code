use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn revision_update_preserves_tagged_references() {
    for scalar in [
        "!invoice \"AB-0011\"",
        "!invoice 'AB-0011'",
        "!invoice \"AB: 0011 # reference\"",
        "!invoice 0011",
        "!invoice true",
        "!invoice \"!literal\"",
        "!invoice \"AB\\n0011\"",
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = format!("revision: 4\nreference: {scalar}\n");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            source.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let expected = yaml::parse(&source.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        let result = shell.exec("yq -i '.revision += 1' /report.yaml").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let saved = String::from_utf8(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/report.yaml",
                &Default::default(),
            ))
            .unwrap(),
        )
        .unwrap();
        let parsed = yaml::parse(&saved.encode_utf16().collect::<Vec<_>>(), None).unwrap();
        assert_eq!(parsed.value.get("revision"), Some(&Value::Number(5.0)));
        assert_eq!(
            parsed.value.get("reference"),
            expected.value.get("reference"),
            "{saved}"
        );
        assert!(saved.contains("reference: !invoice "), "{saved}");
    }
}

#[test]
fn revision_update_preserves_nested_tags_and_taglike_strings() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/report.yaml", b"revision: 4\nnested:\n  reference: !invoice \"AB-0011\"\nreference: \"!invoice AB-0011\"\n", &Default::default())).unwrap();
    let result = shell.exec("yq -i '.revision += 1' /report.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let saved = String::from_utf8(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    assert!(
        saved.contains("  reference: !invoice \"AB-0011\"\n"),
        "{saved}"
    );
    let parsed = yaml::parse(&saved.encode_utf16().collect::<Vec<_>>(), None).unwrap();
    assert_eq!(
        parsed.value.get("reference"),
        Some(&Value::String("!invoice AB-0011".encode_utf16().collect()))
    );
    let result = shell
        .exec("yq -o=json -I 0 '.nested.reference' /report.yaml")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "\"AB-0011\"\n");
}
