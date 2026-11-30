use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::{SafeBashFs, Shell};

#[test]
fn grep_family_version_options_preserve_patterns_and_skip_inputs() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/patterns", b"--version\nother\n").unwrap();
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
    fs.write_file("/plain", input).unwrap();
    let compressed = gzip_compress(input);
    fs.write_file("/a.gz", &compressed).unwrap();
    let mut members = gzip_compress(b"hi");
    members.extend(gzip_compress(b"t\nhit 2\n"));
    fs.write_file("/members.gz", &members).unwrap();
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
    assert_eq!(fs.read_file("/a.gz").unwrap(), compressed);
}

#[test]
fn zgrep_preserves_partial_output_and_quiet_consumer_behavior() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let mut crc = gzip_compress(b"hit\nmiss\n");
    let crc_index = crc.len() - 8;
    crc[crc_index] ^= 1;
    fs.write_file("/crc.gz", &crc).unwrap();
    let mut truncated = gzip_compress(b"hit\nmiss\n");
    truncated.truncate(truncated.len() - 4);
    fs.write_file("/truncated.gz", &truncated).unwrap();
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
    fs.write_file("/trailing.gz", &trailing).unwrap();
    let result = shell.exec("zgrep -n hit /trailing.gz").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "1:hit\n2:hit 2\n");
}

#[test]
fn zgrep_reports_statuses_and_uses_uncompressed_pattern_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    fs.write_file("/a.gz", &gzip_compress(b"hit\nmiss\n"))
        .unwrap();
    fs.write_file("/patterns", b"hit\n").unwrap();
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
    fs.write_file("/large.gz", &gzip_compress(&vec![b'x'; 262144]))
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
