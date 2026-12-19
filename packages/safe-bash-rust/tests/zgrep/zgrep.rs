use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn grep_family_version_options_preserve_patterns_and_skip_inputs() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/patterns",
        b"--version\nother\n",
        &Default::default(),
    ))
    .unwrap();
    for name in ["grep", "egrep", "fgrep", "rgrep", "zgrep"] {
        for args in [
            "--version",
            "--v",
            "--ver",
            "-V",
            "-iV",
            "--version /missing.gz",
            "-f - --version",
        ] {
            let result = shell.exec(&format!("{name} {args}")).unwrap();
            let expected_code = if name == "zgrep" && args == "-f - --version" {
                2
            } else {
                0
            };
            assert_eq!(result.exit_code, expected_code, "{name} {args}: {result:?}");
            assert_eq!(result.stdout, format!("{name} (safe-bash)\n"));
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        for args in ["-e --version", "-- --version"] {
            let result = shell.exec(&format!("{name} {args} /patterns")).unwrap();
            assert_eq!(result.exit_code, 0, "{name} {args}: {result:?}");
            assert_eq!(result.stdout, "--version\n");
            assert_eq!(result.stderr, "");
        }
        let result = shell.exec(&format!("{name} --version=yes")).unwrap();
        assert_eq!(result.exit_code, 2, "{name}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("does not take an argument"));
    }
}

#[test]
fn zgrep_searches_plain_compressed_and_concatenated_inputs() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"hit\nmiss\nHIT again\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/plain",
        input,
        &Default::default(),
    ))
    .unwrap();
    let compressed = gzip_compress(input);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.gz",
        &compressed,
        &Default::default(),
    ))
    .unwrap();
    let mut members = gzip_compress(b"hi");
    members.extend(gzip_compress(b"t\nhit 2\n"));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/members.gz",
        &members,
        &Default::default(),
    ))
    .unwrap();
    for (script, expected) in [
        ("zgrep hit /a.gz", "hit\n"),
        ("zgrep -in hit /a.gz", "1:hit\n3:HIT again\n"),
        ("zgrep -c hit /a.gz /plain", "/a.gz:1\n/plain:1\n"),
        ("zgrep -h hit /a.gz /plain", "hit\nhit\n"),
        ("zgrep -l hit /a.gz /plain", "/a.gz\n/plain\n"),
        ("zgrep -H --label=custom hit /a.gz", "custom:hit\n"),
        ("zgrep -n hit /members.gz", "1:hit\n2:hit 2\n"),
        ("zgrep -n hit < /a.gz", "1:hit\n"),
        ("printf 'hit\\n' | gzip | zgrep hit", "hit\n"),
        ("printf 'hit\\n' | zgrep hit", "hit\n"),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {result:?}");
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.gz", &Default::default())).unwrap(),
        compressed
    );
}

#[test]
fn zgrep_preserves_partial_output_and_quiet_consumer_behavior() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let mut crc = gzip_compress(b"hit\nmiss\n");
    let crc_index = crc.len() - 8;
    crc[crc_index] ^= 1;
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/crc.gz",
        &crc,
        &Default::default(),
    ))
    .unwrap();
    let mut truncated = gzip_compress(b"hit\nmiss\n");
    truncated.truncate(truncated.len() - 4);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/truncated.gz",
        &truncated,
        &Default::default(),
    ))
    .unwrap();
    for file in ["/crc.gz", "/truncated.gz"] {
        let result = shell.exec(&format!("zgrep hit {file}")).unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert_eq!(result.stdout, "hit\n");
        assert!(result.stderr.starts_with("zgrep:"));
        let result = shell.exec(&format!("zgrep -q hit {file}")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
    }
    let mut trailing = gzip_compress(b"hit\n");
    trailing.extend_from_slice(b"hit 2\n");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/trailing.gz",
        &trailing,
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("zgrep -n hit /trailing.gz").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1:hit\n2:hit 2\n");
}

#[test]
fn zgrep_reports_statuses_and_uses_uncompressed_pattern_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/a.gz",
        &gzip_compress(b"hit\nmiss\n"),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/patterns",
        b"hit\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("zgrep -f /patterns /a.gz").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "hit\n");
    for (args, code) in [
        ("absent /a.gz", 1),
        ("hit /missing", 2),
        ("-q hit /a.gz /missing", 2),
        ("-r hit /a.gz", 2),
        ("--directories=skip hit /a.gz", 2),
        ("--help", 0),
    ] {
        let result = shell.exec(&format!("zgrep {args}")).unwrap();
        assert_eq!(result.exit_code, code, "{args}: {result:?}");
    }
    let result = shell.exec("command -v zgrep").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
}

#[test]
fn zgrep_keeps_decoding_inside_the_shell_memory_budget() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/large.gz",
        &gzip_compress(&vec![b'x'; 262144]),
        &Default::default(),
    ))
    .unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 65536,
        ..Default::default()
    });
    let error = shell.exec("zgrep x /large.gz").unwrap_err();
    assert!(error.contains("maxMemoryBytes"), "{error}");
}

#[test]
fn full_gzip_and_foreign_zstd_decoders_still_validate_the_trailer() {
    use safe_bash_rust::commands::codecs::{gzip_decompress, zstd_decompress};
    let mut data = gzip_compress(b"hit\n");
    assert_eq!(gzip_decompress(&data).unwrap(), b"hit\n");
    assert_eq!(zstd_decompress(&data, true).unwrap(), b"hit\n");
    let crc_index = data.len() - 8;
    data[crc_index] ^= 1;
    assert!(gzip_decompress(&data).unwrap_err().contains("CRC"));
    assert!(zstd_decompress(&data, true).unwrap_err().contains("CRC"));
}

#[test]
fn zgrep_reports_binary_regex_matches() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for input in [b"hit\0miss\nhit 2\n".as_slice(), b"hit\xffmiss\nhit 2\n"] {
        for bytes in [input.to_vec(), gzip_compress(input)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/binary",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            for (args, code, stdout, stderr) in [
                (
                    "hit",
                    0,
                    "",
                    "zgrep: (standard input): binary file matches\n",
                ),
                (
                    "--binary-files=binary hit",
                    0,
                    "",
                    "zgrep: (standard input): binary file matches\n",
                ),
                (
                    "-E 'h.t'",
                    0,
                    "",
                    "zgrep: (standard input): binary file matches\n",
                ),
                ("absent", 1, "", ""),
                ("-I hit", 1, "", ""),
                ("--binary-files=without-match hit", 1, "", ""),
                ("-q hit", 0, "", ""),
                ("-c hit", 0, "2\n", ""),
                ("-cm1 hit", 0, "1\n", ""),
                ("-Ic hit", 1, "0\n", ""),
                ("-l hit", 0, "-\n", ""),
                ("-L hit", 0, "", ""),
                ("-L absent", 1, "-\n", ""),
            ] {
                let script = format!("zgrep {args} < /binary");
                let result = shell.exec(&script).unwrap();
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
            let result = shell.exec("zgrep hit /binary").unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "zgrep: /binary: binary file matches\n")
            );
        }
    }
}
