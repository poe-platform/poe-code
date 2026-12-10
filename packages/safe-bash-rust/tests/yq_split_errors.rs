use safe_bash_rust::Shell;
use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_split_write_errors_are_reported_without_replacing_directories() {
    let (mut shell, fs) = Shell::with_memory_fs();
    assert_eq!(shell.exec("mkdir /part.yml").unwrap().exit_code, 0);
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = "/part.yml/keep";
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"preserve\n",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let result = shell.exec("yq -n -s '\"part\"' 42").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("part.yml"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/part.yml/keep",
            &Default::default()
        ))
        .unwrap(),
        b"preserve\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_split_write_errors_preserve_read_only_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/locked.yml",
        b"preserve\n",
        &Default::default(),
    ))
    .unwrap();
    assert_eq!(shell.exec("chmod 444 /locked.yml").unwrap().exit_code, 0);
    let result = shell.exec("yq -n -s '\"locked\"' 42").unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("locked.yml"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/locked.yml",
            &Default::default()
        ))
        .unwrap(),
        b"preserve\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn yq_split_errors_are_reported_without_replacing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/part.yml",
        b"preserve\n",
        &Default::default(),
    ))
    .unwrap();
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
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/part.yml",
                &Default::default()
            ))
            .unwrap(),
            b"preserve\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}
