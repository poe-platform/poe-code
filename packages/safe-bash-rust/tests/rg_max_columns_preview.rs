use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_rg_max_columns_preview_preserves_omission_controls() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/a",
        b"hit hit\n",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded ripgrep output; the regression never invokes a host command.
    for (args, expected) in [
        (
            "--max-columns=3 --max-columns-preview",
            "hit [... omitted end of long line]\n",
        ),
        ("--max-columns=3", "[Omitted long matching line]\n"),
        (
            "-M3 --max-columns-preview --no-max-columns-preview",
            "[Omitted long matching line]\n",
        ),
        (
            "-nM3 --no-max-columns-preview --max-columns-preview",
            "1:hit [... omitted end of long line]\n",
        ),
        ("--max-columns-preview", "hit hit\n"),
        ("-M0 --max-columns-preview", "hit hit\n"),
        ("-M8 --max-columns-preview", "hit hit\n"),
        ("-oM3 --max-columns-preview", "hit\nhit\n"),
        ("-cM3 --max-columns-preview", "1\n"),
    ] {
        let result = shell.exec(&format!("rg {args} hit a")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "rg {args} hit a"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_rg_preview_preserves_context_and_utf8_boundaries() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded ripgrep cases also used by the TypeScript byte-input regressions.
    for (args, input, expected) in [
        ("é", "éé\n", "éé [... omitted end of long line]\n"),
        (
            "-C1 a",
            "zzzz\naaaa\nyyyy\n",
            "zzz [... omitted end of long line]\naaa [... omitted end of long line]\nyyy [... omitted end of long line]\n",
        ),
        ("a", "aaa", "aaa\n"),
        ("a", "aaa\n", "aaa [... omitted end of long line]\n"),
        (
            "--crlf a",
            "aa\r\n",
            "aa [... omitted end of long line]\r\n",
        ),
    ] {
        let command = format!("rg -M3 --max-columns-preview {args} -");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{command}, input {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
