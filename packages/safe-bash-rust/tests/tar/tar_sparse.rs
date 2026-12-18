use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn recorded_gnu_sparse_formats_extract_compare_and_survive_mutation() {
    // GNU tar 1.35 recordings shared with safe-bash-command-tar's interop suite.
    for archive in [
        include_bytes!("../fixtures/tar-sparse-gnu.tar.gz").as_slice(),
        include_bytes!("../fixtures/tar-sparse-0.0.tar.gz").as_slice(),
        include_bytes!("../fixtures/tar-sparse-0.1.tar.gz").as_slice(),
        include_bytes!("../fixtures/tar-sparse-1.0.tar.gz").as_slice(),
    ] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.gz",
            archive,
            &Default::default(),
        ))
        .unwrap();
        let mut sh = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let unpack = sh.exec("gzip -dc input.gz > archive").unwrap();
        assert_eq!(unpack.exit_code, 0, "{}", unpack.stderr);
        let listed = sh.exec("tar tf archive").unwrap();
        assert_eq!(listed.exit_code, 0, "{}", listed.stderr);
        assert_eq!(listed.stdout, "sparse\nregular\n");
        let extracted = sh.exec("tar xf archive").unwrap();
        assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
        assert!(!extracted.used_typescript_bridge);
        let mut expected = vec![0; 57344];
        for index in 0..6 {
            expected[index * 8192] = 65 + index as u8;
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/sparse", &Default::default())).unwrap(),
            expected
        );
        assert_eq!(sh.exec("cat regular").unwrap().stdout, "neighbor\n");
        let compared = sh.exec("tar df archive").unwrap();
        assert_eq!(
            compared.exit_code, 0,
            "{}{}",
            compared.stdout, compared.stderr
        );
        let deleted = sh.exec("tar --delete -f archive regular").unwrap();
        assert_eq!(deleted.exit_code, 0, "{}", deleted.stderr);
        let restored = sh.exec("tar xOf archive sparse").unwrap();
        assert_eq!(restored.exit_code, 0, "{}", restored.stderr);
        assert_eq!(restored.stdout.as_bytes(), expected);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/sparse",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let mut limits = sh.limits().clone();
        limits.max_expansion_bytes = expected.len() - 1;
        sh.set_limits(limits);
        for command in ["tar xOf archive sparse", "tar xf archive sparse"] {
            let limited = sh.exec(command).unwrap();
            assert_eq!(limited.exit_code, 2, "{}", limited.stderr);
            assert!(
                limited.stderr.contains("GNU sparse expansion byte limit"),
                "{}",
                limited.stderr
            );
            assert!(limited.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/sparse", &Default::default()))
                    .unwrap(),
                b"keep"
            );
        }
    }
}

#[test]
fn sparse_effective_names_cannot_escape_the_extraction_root() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.gz",
        include_bytes!("../fixtures/tar-sparse-1.0.tar.gz"),
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(sh.exec("gzip -dc input.gz > archive").unwrap().exit_code, 0);
    let mut archive =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/archive", &Default::default())).unwrap();
    let key = b"GNU.sparse.name=";
    let start = archive.windows(key.len()).position(|s| s == key).unwrap() + key.len();
    archive[start..start + 6].copy_from_slice(b"../bad");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/archive",
        &archive,
        &Default::default(),
    ))
    .unwrap();
    let result = sh.exec("mkdir dest; tar xf archive -C dest").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(
        result.stderr.contains("unsafe parent component"),
        "{}",
        result.stderr
    );
    assert!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/bad", &Default::default())).is_err());
}
