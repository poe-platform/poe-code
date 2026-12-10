use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_inplace_preserves_multiline_strings() {
    for (source, expected) in [
        (
            "|\n  Street: North\n  Apartment 9\n",
            "Street: North\nApartment 9\n",
        ),
        (
            "|\n  North Street\n  Apartment 9\n",
            "North Street\nApartment 9\n",
        ),
        (
            "|-\n  North Street\n  Apartment 9\n",
            "North Street\nApartment 9",
        ),
        ("|+\n  North Street\n\n", "North Street\n\n"),
        (
            r#""Street:\r\n\t\"North\"\\Apartment\u0001""#,
            "Street:\r\n\t\"North\"\\Apartment\u{1}",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            format!("revision: 4\naddress: {source}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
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
            parsed.value.get("address"),
            Some(&Value::String(expected.encode_utf16().collect())),
            "{saved}"
        );
    }
}

#[test]
fn yq_inplace_preserves_escaped_mapping_keys() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/report.yaml",
        br#"{"revision":4,"North\nApartment":"keep"}"#,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("yq -p=json -o=yaml -i '.revision += 1' /report.yaml")
        .unwrap();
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
    assert_eq!(
        parsed.value.get("North\nApartment"),
        Some(&Value::String("keep".encode_utf16().collect())),
        "{saved}"
    );
}
