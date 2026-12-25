use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dd_accepts_input_sync_flags_and_preserves_output_sync_controls() {
    // GNU dd 9.7 and the public TypeScript command record status 0 and no
    // diagnostics for input sync/dsync and these named-output controls.
    let mut failures = Vec::new();
    for flags in [
        "iflag=sync",
        "iflag=dsync",
        "iflag=sync,dsync,fullblock",
        "oflag=sync",
        "oflag=dsync",
        "conv=fsync",
        "conv=fdatasync",
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("printf '\\000\\377a\\nZ' >input; printf sentinel >output; ln output alias")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let original = fs
            .lookup(fs.root(), b"output", &Default::default())
            .unwrap();
        let result = shell
            .exec(&format!("exec 5<output; dd if=input of=output bs=2 {flags} status=none; rc=$?; cat <&5 >retained; exec 5<&-; exit $rc"))
            .unwrap();
        assert!(!result.used_typescript_bridge, "{flags}");
        if (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str(),
        ) != (0, "", "")
        {
            failures.push(format!("{flags}: {result:?}"));
            continue;
        }
        for path in [b"/input".as_slice(), b"/output", b"/alias"] {
            let bytes =
                run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap();
            assert_eq!(bytes, b"\0\xffa\nZ", "{flags}: {path:?}");
        }
        let output = fs
            .lookup(fs.root(), b"output", &Default::default())
            .unwrap();
        assert_eq!(output.ino, original.ino, "{flags}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/retained",
                &Default::default()
            ))
            .unwrap(),
            b"\0\xffa\nZ",
            "{flags}"
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn dd_still_rejects_unsupported_flags_before_mutating_output() {
    for (operands, rejected) in [
        ("if=input of=output iflag=direct", "direct"),
        ("if=input of=output iflag=sync,nocache", "nocache"),
        ("if=input of=output iflag=dsync,nonblock", "nonblock"),
        ("if=input of=output oflag=direct", "direct"),
        ("if=input oflag=sync", "sync"),
        ("if=input oflag=dsync", "dsync"),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf abc >input; printf sentinel >output")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("dd {operands} status=none")).unwrap();
        assert_eq!(result.exit_code, 1, "{operands}");
        assert_eq!(result.stdout, "", "{operands}");
        assert!(!result.used_typescript_bridge, "{operands}");
        assert_eq!(
            result.stderr,
            format!("dd: {rejected}: Operation not supported by the filesystem stream adapter\n"),
            "{operands}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), b"/output", &Default::default())).unwrap(),
            b"sentinel",
            "{operands}"
        );
    }
}
