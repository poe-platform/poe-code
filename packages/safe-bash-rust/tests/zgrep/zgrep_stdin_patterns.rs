use safe_bash_rust::Shell;
use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn zgrep_reads_original_stdin_patterns_once_and_reuses_them_across_files() {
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
        b"/b.gz",
        &gzip_compress(b"miss\nhit again\n"),
        &Default::default(),
    ))
    .unwrap();
    for (script, code, output) in [
        ("printf 'hit\\n' | zgrep -f - /a.gz", 0, "hit\n"),
        ("printf 'hit\\n' | zgrep -nf- /a.gz", 0, "1:hit\n"),
        (
            "printf 'hit\\n' | zgrep --file=- /a.gz /b.gz",
            0,
            "/a.gz:hit\n/b.gz:hit again\n",
        ),
        ("printf 'hit\\n' | zgrep -f- --file=- /a.gz", 0, "hit\n"),
        ("printf '' | zgrep -f- /a.gz", 1, ""),
        ("printf '' | zgrep -vf- /a.gz", 0, "hit\nmiss\n"),
        ("printf '\\n' | zgrep -f- /a.gz", 0, "hit\nmiss\n"),
        ("printf 'hit\\n' | zgrep -f- -", 1, ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, code, "{script}: {result:?}");
        assert_eq!(result.stdout, output, "{script}");
        assert_eq!(result.stderr, "", "{script}");
    }
}
