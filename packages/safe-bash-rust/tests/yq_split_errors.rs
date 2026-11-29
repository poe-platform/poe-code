use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn yq_split_write_errors_are_reported_without_replacing_directories() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(shell.exec("mkdir /part.yml").unwrap().exit_code, 0);
    fs.write_file("/part.yml/keep", b"preserve\n").unwrap();
    let result = shell.exec("yq -n -s '\"part\"' 42").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("part.yml"), "{result:?}");
    assert_eq!(fs.read_file("/part.yml/keep").unwrap(), b"preserve\n");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_split_write_errors_preserve_read_only_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/locked.yml", b"preserve\n").unwrap();
    assert_eq!(shell.exec("chmod 444 /locked.yml").unwrap().exit_code, 0);
    let result = shell.exec("yq -n -s '\"locked\"' 42").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("locked.yml"), "{result:?}");
    assert_eq!(fs.read_file("/locked.yml").unwrap(), b"preserve\n");
    assert!(!result.used_typescript_bridge);
}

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
