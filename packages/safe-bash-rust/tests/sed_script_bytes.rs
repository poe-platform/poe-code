use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn file_programs_preserve_recorded_gnu_49_bytes() {
    // Recorded GNU sed 4.9, LC_ALL=C. No reference process or host files.
    for (script, expected) in [
        (b"s/\xff/X/\n".as_slice(), b"aX\0\n".as_slice()),
        (b"y/\xff/X/\n", b"aX\0\n"),
        (b"s/a/\xff/\n", b"\xff\xff\0\n"),
        (b"s/\0/X/\n", b"a\xffX\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell
            .exec_with_options(
                "mkdir /work; cd /work; cat >script; chmod 644 script",
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(script)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        for options in [
            "-f script",
            "--file script",
            "-fscript",
            "--file=script",
            "-bf script",
            "-bfscript",
        ] {
            let result = shell
                .exec_with_options(
                    &format!("sed {options}"),
                    ExecOptions {
                        stdin: Some(bytes_to_stream_string(b"a\xff\0\n")),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{options} {script:?}: {result:?}");
            assert_eq!(result.stderr, "", "{options} {script:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                stream_string_to_bytes(&result.stdout),
                expected,
                "{options} {script:?}"
            );
        }
        let contents = shell.exec("cat script").unwrap();
        assert_eq!(contents.exit_code, 0);
        assert_eq!(stream_string_to_bytes(&contents.stdout), script);
        let metadata = shell.exec("stat -c '%a' script; ls -1A").unwrap();
        assert_eq!(metadata.exit_code, 0);
        assert_eq!(metadata.stdout, "644\nscript\n");
    }
}
