use config_mutations_rust::yaml;
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_emits_empty_collections_at_the_root_and_inside_saved_documents() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for source in ["[]", "{}"] {
        let result = shell
            .exec(&format!("printf '%s' '{source}' | yq ."))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("{source}\n"));
    }
    let source = "revision: 4\nitems: []\nmeta: {}\nrecords:\n  - []\n  - {}\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/doc.yaml",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("yq -i '.revision += 1' /doc.yaml").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let saved = String::from_utf8(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/doc.yaml",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    let expected = yaml::parse(
        &source
            .replace("revision: 4", "revision: 5")
            .encode_utf16()
            .collect::<Vec<_>>(),
        None,
    )
    .unwrap();
    let parsed = yaml::parse(&saved.encode_utf16().collect::<Vec<_>>(), None).unwrap();
    assert_eq!(parsed.value, expected.value, "{saved}");
    for (field, expected) in [("items", "!!seq"), ("meta", "!!map")] {
        let result = shell
            .exec(&format!("yq -ojson '.{field} | type' /doc.yaml"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, format!("\"{expected}\"\n"));
    }
}
