use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn compressed_pagers_decode_files_and_stdin_without_a_bridge() {
    let fs = MemoryVfs::new();
    let bytes = b"alpha\nbeta\n\0\xff";
    let compressed = gzip_compress(bytes);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.gz",
        &compressed,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["zless", "zmore"] {
        for source in ["data.gz", "< data.gz", "- < data.gz"] {
            let result = shell.exec(&format!("{command} {source} > output")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{command} {source}"
            );
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default()))
                    .unwrap(),
                bytes
            );
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/data.gz", &Default::default())).unwrap(),
        compressed
    );
    assert_eq!(shell.exec("command -v zless zmore").unwrap().exit_code, 0);
}

#[test]
fn compressed_pagers_keep_decoded_prefixes_and_wrapper_arguments() {
    let fs = MemoryVfs::new();
    let mut bad = gzip_compress(b"alpha\nbeta\n");
    let crc = bad.len() - 8;
    bad[crc] ^= 1;
    for (name, bytes) in [
        (b"/bad.gz".as_slice(), bad),
        (b"/good.gz", gzip_compress(b"later\n")),
        (b"/-N", gzip_compress(b"literal\n")),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (script, code, stdout, stderr) in [
        (
            "zless -N bad.gz good.gz",
            0,
            "     1  alpha\n     2  beta\n     1  later\n",
            "gzip: bad.gz: incorrect data check (CRC)\n",
        ),
        (
            "zmore bad.gz",
            0,
            "alpha\nbeta\n\ngzip: bad.gz: invalid compressed data--crc error\n",
            "",
        ),
        (
            "zmore -N",
            1,
            "",
            "zmore: -N: unknown option; try 'zmore --help' for help\n",
        ),
        ("zmore -- -N", 0, "literal\n", ""),
        ("zmore good", 0, "later\n", ""),
        (
            "zmore missing",
            0,
            "gzip: missing: No such file or directory\n",
            "",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, stderr),
            "{script}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn compressed_pagers_enforce_one_input_budget_across_operands() {
    let fs = MemoryVfs::new();
    let compressed = gzip_compress(b"alpha\nbeta\n");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data.gz",
        &compressed,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: compressed.len(),
        ..Default::default()
    });
    for command in ["zless", "zmore"] {
        assert_eq!(
            shell.exec(&format!("{command} data.gz")).unwrap().exit_code,
            0
        );
        let error = shell
            .exec(&format!("{command} data.gz data.gz"))
            .unwrap_err();
        assert!(error.contains("maxInputBytes"), "{error}");
    }
}
