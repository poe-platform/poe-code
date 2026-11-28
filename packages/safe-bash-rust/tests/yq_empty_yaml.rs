use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_preserves_empty_yaml_values_when_printing_and_updating_files() {
    for source in [
        "[]\n",
        "{}\n",
        "items: []\nmeta: {}\n",
        "- []\n- {}\n",
        "items: &items []\ncopy: *items\n",
    ] {
        for mode in ["eval", "eval-all"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            fs.write_file("/data.yml", source.as_bytes()).unwrap();
            let result = shell.exec(&format!("yq {mode} . /data.yml")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, source, ""),
                "{mode}: {source}"
            );
            assert!(!result.used_typescript_bridge);
            let result = shell.exec(&format!("yq {mode} -i . /data.yml")).unwrap();
            assert_eq!(result.exit_code, 0, "{mode}: {result:?}");
            assert_eq!(fs.read_file("/data.yml").unwrap(), source.as_bytes());
        }
    }
}
