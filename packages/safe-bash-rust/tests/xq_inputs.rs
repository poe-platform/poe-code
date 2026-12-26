use safe_bash_rust::vfs::fuse::FuseAttributes;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn xq_skips_missing_operands_and_continues_reading_documents() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r>ok</r>",
        &Default::default(),
    ))
    .unwrap();
    for command in ["xq -c . missing xml", "xq -nc inputs missing xml"] {
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 2, "{command}: {result:?}");
        assert_eq!(result.stdout, "{\"r\":\"ok\"}\n", "{command}");
        assert_eq!(
            result.stderr, "jq: error: Could not open file missing: No such file or directory\n",
            "{command}"
        );
    }
}

#[test]
fn xq_owns_xml_input_diagnostics_but_keeps_jq_filter_diagnostics() {
    let fs = MemoryVfs::new();
    let mut sh = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
    for (bytes, diagnostic) in [
        (&b""[..], "Invalid XML: incomplete document"),
        (&[0xff][..], "XML input must be valid UTF-8"),
        (&[0xff, 0xfe, 0x3c][..], "XML input must be valid UTF-16LE"),
        (
            &[0xfe, 0xff, 0xd8, 0][..],
            "XML input must be valid UTF-16BE",
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        for (source, stdout) in [("xq -c . /input", ""), ("xq -nc 7 /input", "7\n")] {
            let result = sh.exec(source).unwrap();
            assert_eq!(result.exit_code, 1, "{source}: {result:?}");
            assert_eq!(result.stdout, stdout, "{source}");
            assert_eq!(result.stderr, format!("xq: {diagnostic}\n"), "{source}");
        }
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        b"<r>ok</r>",
        &Default::default(),
    ))
    .unwrap();
    for source in ["xq '. |' /input", "xq 'error(\"failure\")' /input"] {
        let result = sh.exec(source).unwrap();
        assert_ne!(result.exit_code, 0, "{source}");
        assert!(result.stderr.starts_with("jq: "), "{source}: {result:?}");
    }
}

#[test]
fn xq_input_reads_one_document_without_draining_later_operands() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r>ok</r>",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
    let result = sh.exec("xq -nc input /xml /missing").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "{\"r\":\"ok\"}\n", "")
    );
}

#[test]
fn xq_reports_missing_files_without_xml_conversion() {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/xml",
        b"<r>ok</r>",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
    let warning = "jq: error: Could not open file missing: No such file or directory\n";
    for (source, status, output, diagnostic) in [
        ("xq -c . xml missing", 2, "{\"r\":\"ok\"}\n", ""),
        (
            "xq -nc input missing",
            2,
            "",
            "jq: error (at missing:0): break\n",
        ),
        ("xq -nc 'try inputs catch .' missing", 2, "", ""),
        ("xq -nc 7 missing", 2, "7\n", ""),
        ("xq -nc 'try input catch halt' missing", 0, "", ""),
    ] {
        let result = sh.exec(source).unwrap();
        assert_eq!(result.exit_code, status, "{source}: {result:?}");
        assert_eq!(result.stdout, output, "{source}");
        assert_eq!(result.stderr, format!("{warning}{diagnostic}"), "{source}");
    }
    let result = sh.exec("xq -nc 'try input catch .' missing 2>&1").unwrap();
    assert_eq!(result.exit_code, 2);
    assert_eq!(result.stdout, format!("{warning}\"break\"\n"));
    assert_eq!(result.stderr, "");
}

#[test]
fn xq_reports_open_errors_without_parsing_failed_operands() {
    let fs = MemoryVfs::new();
    run_fuse_future(mkdir_fuse_path(
        &fs.fuse(),
        b"/directory",
        &FuseMkdirPathOptions {
            recursive: true,
            ..Default::default()
        },
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/locked",
        b"<r/>",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(setattr_fuse_path(
        &fs.fuse(),
        b"/locked",
        &FuseAttributes {
            mode: Some(0),
            ..Default::default()
        },
        &Default::default(),
    ))
    .map(|_| ())
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &fs.fuse(),
        b"loop",
        b"/loop",
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
    for (path, description) in [
        ("directory", "Illegal operation on a directory"),
        ("locked", "Permission denied"),
        ("loop", "Too many symbolic links encountered"),
    ] {
        let result = sh.exec(&format!("xq -c . {path}")).unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("jq: error: Could not open file {path}: {description}\n")
        );
    }
}

#[test]
fn repeated_stdin_operands_do_not_create_empty_xml_documents() {
    use safe_bash_rust::{BackendMode, ExecOptions};
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [(&b"/xml"[..], &b"<r>file</r>"[..]), (&b"/empty"[..], &b""[..])] {
        run_fuse_future(write_fuse_file(fs.as_ref(), path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(fs, ShellOptions { mode: BackendMode::NativeOnly, ..Default::default() });
    // Recorded published xq behavior: only an exhausted stdin is skipped;
    // an initially empty stdin or a named empty document still reports an error.
    for (command, input, status, output) in [
        ("xq -c . - -", "<r>stdin</r>", 0, "{\"r\":\"stdin\"}\n"),
        ("xq -sc . - -", "<r>stdin</r>", 0, "[{\"r\":\"stdin\"}]\n"),
        ("xq -nc inputs - -", "<r>stdin</r>", 0, "{\"r\":\"stdin\"}\n"),
        ("xq -c . - - /xml", "<r>stdin</r>", 0, "{\"r\":\"stdin\"}\n{\"r\":\"file\"}\n"),
        ("xq -c . - - /empty", "<r>stdin</r>", 1, "{\"r\":\"stdin\"}\n"),
        ("xq -c . - -", "", 1, ""),
    ] {
        let result = shell.exec_with_options(command, ExecOptions { stdin: Some(input.into()), ..Default::default() }).unwrap();
        let error = if status == 0 { "" } else { "xq: Invalid XML: incomplete document\n" };
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (status, output, error), "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
