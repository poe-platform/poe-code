use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn numeric_checksum_commands_match_coreutils_and_zlib() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for line in include_str!("../../safe-bash-checksum-engine/tests/fixtures/numeric.txt")
        .lines()
        .filter(|s| !s.starts_with('#'))
    {
        let fields: Vec<u32> = line
            .split_whitespace()
            .map(|s| s.parse().unwrap())
            .collect();
        let len = fields[0];
        let input: Vec<u8> = (0..len).map(|i| (i * 197 + 11) as u8).collect();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            &input,
            &Default::default(),
        ))
        .unwrap();
        for (algorithm, value) in ["crc", "crc32b", "bsd", "sysv"]
            .into_iter()
            .zip(&fields[1..])
        {
            let result = shell.exec(&format!("cksum -a {algorithm} /input")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let expected = match algorithm {
                "bsd" => format!("{value:05} {:>5}", len.div_ceil(1024)),
                "sysv" => format!("{value} {}", len.div_ceil(512)),
                _ => format!("{value} {len}"),
            };
            assert_eq!(
                result.stdout,
                format!("{expected} /input\n"),
                "{algorithm}/{len}"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/input", &Default::default())).unwrap(),
            input
        );
    }
}
