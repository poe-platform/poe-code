use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn gnu_creation_matches_recorded_headers_long_names_links_and_binary_data() {
    // GNU tar 1.35: tar -cf - -b1 --format=gnu --mtime=@1 --numeric-owner
    // --owner=0 --group=0 f <80 d's>/<40 n's> symlink hardlink <100 z's> café.
    // The numeric control overrides owner/group to 3000000/4000000 and mtime
    // to @-0.25. Fixtures retain complete headers, checksums and record padding.
    for (format, metadata, expected) in [
        (
            "--format=gnu",
            "--mtime=@1 --owner=0 --group=0",
            include_bytes!("../fixtures/tar-gnu-create.tar").as_slice(),
        ),
        (
            "--format gnu",
            "--mtime=@-0.25 --owner=3000000 --group=4000000",
            include_bytes!("../fixtures/tar-gnu-numeric.tar").as_slice(),
        ),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let directory = "d".repeat(80);
        let long = format!("{directory}/{}", "n".repeat(40));
        let boundary = "z".repeat(100);
        let setup = shell.exec(&format!(
            "mkdir {directory}; printf 'data\\0\\377\\n' > f; printf 'long\\n' > {long}; ln -s {long} symlink; ln {long} hardlink; printf boundary > {boundary}; printf utf8 > café; chmod 644 f {long} {boundary} café"
        )).unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let result = shell.exec(&format!(
            "tar -cf a.tar -b1 {format} --numeric-owner {metadata} f {long} symlink hardlink {boundary} café"
        )).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let archive =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
        assert_eq!(archive.len(), expected.len());
        for (i, (actual, recorded)) in archive.chunks(512).zip(expected.chunks(512)).enumerate() {
            assert_eq!(actual, recorded, "{format}: block {i}");
        }
        let result = shell
            .exec("mkdir restored; tar -xf a.tar -C restored")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        for (name, content) in [
            ("f", b"data\0\xff\n".as_slice()),
            (long.as_str(), b"long\n"),
            ("symlink", b"long\n"),
            ("hardlink", b"long\n"),
            (&boundary, b"boundary"),
            ("café", b"utf8"),
        ] {
            let restored = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                format!("/restored/{name}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            assert_eq!(restored, content, "{name}");
        }
    }
}

#[test]
fn creation_formats_keep_output_limits_and_existing_archives() {
    for format in ["gnu", "ustar", "pax", "posix"] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let directory = "d".repeat(80);
        let path = format!("{directory}/{}", "n".repeat(40));
        assert_eq!(
            shell
                .exec(&format!("mkdir {directory}; printf data > {path}"))
                .unwrap()
                .exit_code,
            0
        );
        let command = format!(
            "tar -cf a.tar -b1 --format={format} --mtime=@1 --numeric-owner --owner=0 --group=0 {path}"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{format}: {}", result.stderr);
        let archive =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
        assert_eq!(
            &archive[257..265],
            if format == "gnu" {
                b"ustar  \0"
            } else {
                b"ustar\x0000"
            }
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: archive.len(),
            ..Default::default()
        });
        assert_eq!(shell.exec(&command).unwrap().exit_code, 0);
        let archive =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap();
        shell.set_limits(ShellLimits {
            max_output_bytes: archive.len() - 1,
            ..Default::default()
        });
        let error = shell.exec(&command).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap(),
            archive
        );
        shell.set_limits(ShellLimits {
            max_memory_bytes: archive.len() - 1,
            ..Default::default()
        });
        let error = shell.exec(&command).unwrap_err();
        assert!(error.contains("maxMemoryBytes"), "{error}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/a.tar", &Default::default())).unwrap(),
            archive
        );
    }
}
