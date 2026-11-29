use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_split_errors_are_reported_without_replacing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/part.yml", b"preserve\n").unwrap();
    for (expression, message) in [("error(\"stop\")", "stop"), ("error(42)", "42")] {
        let result = shell.exec(&format!("yq -n -s '{expression}' 42")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", format!("Error: {message}\n").as_str())
        );
        assert_eq!(fs.read_file("/part.yml").unwrap(), b"preserve\n");
        assert!(!result.used_typescript_bridge);
    }
}
