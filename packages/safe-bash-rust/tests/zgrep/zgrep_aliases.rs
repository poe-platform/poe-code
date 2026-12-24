use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{CancellationToken, Shell, ShellLimits};

#[test]
fn compressed_grep_aliases_select_their_matchers_and_share_zgrep_behavior() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (
            "/packed.gz",
            gzip_compress(b"alpha\nbeta\nalpha|beta\nALPHA\n"),
        ),
        ("/binary.gz", gzip_compress(b"alpha\0\nbeta\n")),
        ("/patterns", b"alpha|beta\n".to_vec()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    for (name, flag, expected) in [
        ("zegrep", "-E", "alpha\nbeta\nalpha|beta\n"),
        ("zfgrep", "-F", "alpha|beta\n"),
    ] {
        let result = shell
            .exec(&format!("{name} 'alpha|beta' /packed.gz"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{name}: {result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell.exec(&format!("command -v {name}")).unwrap().stdout,
            format!("{name}\n")
        );

        for args in [
            "-in alpha /packed.gz",
            "-c alpha /packed.gz",
            "-q absent /packed.gz",
            "alpha /missing.gz",
            "-F alpha /packed.gz",
            "-E alpha /packed.gz",
            "-f /patterns /packed.gz",
            "-f - /packed.gz < /patterns",
            "'alpha|beta' < /packed.gz",
            "alpha /binary.gz",
            "-I alpha /binary.gz",
            "-a alpha /binary.gz",
            "-q alpha /binary.gz",
            "-r alpha /packed.gz",
            "-z alpha /packed.gz",
            "--version",
            "--help",
        ] {
            let expected = shell.exec(&format!("zgrep {flag} {args}")).unwrap();
            let actual = shell.exec(&format!("{name} {args}")).unwrap();
            assert_eq!(
                (actual.exit_code, &actual.stdout, &actual.stderr),
                (expected.exit_code, &expected.stdout, &expected.stderr),
                "{name} {args}",
            );
            assert!(!actual.used_typescript_bridge);
        }
    }
}

#[test]
fn compressed_grep_aliases_preserve_budgets_and_cancellation() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/large.gz",
        &gzip_compress(&vec![b'x'; 262144]),
        &Default::default(),
    ))
    .unwrap();
    for name in ["zegrep", "zfgrep"] {
        shell.set_limits(ShellLimits {
            max_memory_bytes: 65536,
            ..Default::default()
        });
        let error = shell.exec(&format!("{name} x /large.gz")).unwrap_err();
        assert!(error.contains("maxMemoryBytes"), "{name}: {error}");
        shell.set_limits(ShellLimits {
            max_input_bytes: 8,
            ..Default::default()
        });
        let error = shell.exec(&format!("{name} x /large.gz")).unwrap_err();
        assert!(error.contains("maxInputBytes"), "{name}: {error}");
        shell.set_limits(ShellLimits::default());
        let token = CancellationToken::new();
        token.cancel();
        let error = shell
            .exec_cancellable(&format!("{name} x /large.gz"), Default::default(), token)
            .unwrap_err();
        assert!(error.contains("cancel"), "{name}: {error}");
    }
}
