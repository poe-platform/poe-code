use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn zgrep_fixed_strings_report_binary_matches() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"hit\0miss\nhit 2\n";
    for bytes in [input.to_vec(), gzip_compress(input)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for flags in ["-F", "-F --binary-files=binary"] {
            let result = shell.exec(&format!("zgrep {flags} hit < /input")).unwrap();
            assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
            assert_eq!(result.stdout, "", "{flags}: {result:?}");
            assert_eq!(
                result.stderr,
                "zgrep: (standard input): binary file matches\n"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
