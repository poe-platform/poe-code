use config_mutations_rust::{value::Value, yaml};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_inplace_preserves_hashes_in_string_values_and_keys() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for value in ["Invoice #2701", "Invoice\t#2701", "#2701", "Invoice#2701"] {
        let quoted = value.replace('\t', "\\t");
        let document = format!("revision: 4\nid: \"{quoted}\"\n\"{value}\": keep\n");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/report.yaml",
            document.as_bytes(),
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
        assert_eq!(
            parsed.value.get("revision"),
            Some(&Value::Number(5.0)),
            "{saved}"
        );
        assert_eq!(
            parsed.value.get("id"),
            Some(&Value::String(value.encode_utf16().collect())),
            "{saved}"
        );
        assert_eq!(
            parsed.value.get(value),
            Some(&Value::String("keep".encode_utf16().collect())),
            "{saved}"
        );
    }
}
