#![cfg(all(
    feature = "native-ocr",
    target_os = "linux",
    target_arch = "x86_64",
    target_env = "gnu"
))]

use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const COMMAND: &str = "ocrmypdf --quiet --output-type pdf --optimize 0 --image-dpi 300 --tesseract-pagesegmode 7 scan.png result.pdf";

#[test]
fn native_png_to_searchable_pdf() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir /work; cd /work").unwrap().exit_code, 0);
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/work/scan.png",
        include_bytes!("fixtures/tesseract-line.png"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    let pdf = run_fuse_future(read_fuse_file(
        &*fs,
        b"/work/result.pdf",
        &Default::default(),
    ))
    .unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
    let extracted = shell.exec("pdftotext result.pdf -").unwrap();
    assert_eq!(extracted.exit_code, 0, "{}", extracted.stderr);
    assert_eq!(
        extracted
            .stdout
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" "),
        "SAFE BASH AUDIT 123"
    );
}

#[test]
fn failed_conversion_preserves_destination_and_rejects_unsupported_profiles() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (
            b"/scan.png".as_slice(),
            include_bytes!("fixtures/tesseract-line.png").as_slice(),
        ),
        (b"/result.pdf", b"original"),
        (b"/invalid.png", b"not PNG"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        COMMAND.replace("scan.png", "missing.png"),
        COMMAND.replace("scan.png", "invalid.png"),
        COMMAND.replace("--output-type pdf", "--output-type pdfa"),
        COMMAND.replace("--optimize 0", "--optimize 1"),
        COMMAND.replace("--image-dpi 300", "--image-dpi 0"),
        COMMAND.replace("--image-dpi 300", ""),
        format!("{COMMAND} -l fra"),
        format!("{COMMAND} --deskew"),
        format!("{COMMAND} --tessdata-dir /usr/share/tessdata"),
    ] {
        let result = shell.exec(&command).unwrap();
        assert_ne!(result.exit_code, 0, "{command}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.starts_with("ocrmypdf: "), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    assert_eq!(
        shell.exec("ln -s /result.pdf /link.pdf").unwrap().exit_code,
        0
    );
    let result = shell
        .exec(&COMMAND.replace("result.pdf", "link.pdf"))
        .unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
        b"original"
    );
}

#[test]
fn budgets_and_cancellation_do_not_publish_partial_pdf() {
    use safe_bash_rust::commands::ocrmypdf::{
        OcrmypdfLimits, OcrmypdfOptions, create_ocrmypdf_command,
    };
    use safe_bash_rust::{ExecOptions, ShellLimits};
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, bytes) in [
        (
            b"/scan.png".as_slice(),
            include_bytes!("fixtures/tesseract-line.png").as_slice(),
        ),
        (b"/result.pdf", b"original"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for limits in [
        OcrmypdfLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        OcrmypdfLimits {
            max_output_bytes: 1024,
            ..Default::default()
        },
        OcrmypdfLimits {
            max_pixels: 1,
            ..Default::default()
        },
        OcrmypdfLimits {
            timeout_ms: 0,
            ..Default::default()
        },
    ] {
        shell.register_command(
            "ocrmypdf",
            create_ocrmypdf_command(OcrmypdfOptions { limits }),
        );
        let result = shell.exec(COMMAND).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    shell.register_command("ocrmypdf", create_ocrmypdf_command(Default::default()));
    for limits in [
        ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        if let Ok(result) = shell.exec(COMMAND) {
            assert_ne!(result.exit_code, 0, "{result:?}");
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
            b"original"
        );
    }
    shell.set_limits(ShellLimits::default());
    if let Ok(result) = shell.exec_with_options(
        COMMAND,
        ExecOptions {
            timeout_ms: Some(1),
            ..Default::default()
        },
    ) {
        assert_ne!(result.exit_code, 0, "{result:?}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
        b"original"
    );
    let command = create_ocrmypdf_command(Default::default());
    shell.register_command(
        "ocrmypdf",
        Arc::new(move |ctx| {
            ctx.budget().cancel_token.cancel();
            command(ctx)
        }),
    );
    let error = match shell.exec(COMMAND) {
        Ok(result) => {
            assert_ne!(result.exit_code, 0);
            result.stderr
        }
        Err(error) => error,
    };
    assert!(error.contains("cancel"), "{error}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
        b"original"
    );
    shell.register_command("ocrmypdf", create_ocrmypdf_command(Default::default()));
    let result = shell.exec(COMMAND).unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let pdf = run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap();
    assert!(pdf.starts_with(b"%PDF-"));
}

#[test]
fn filesystem_quota_failure_preserves_existing_output() {
    let fs = Arc::new(
        MemoryVfs::with_limits(safe_bash_rust::MemoryVfsLimits {
            max_file_bytes: 64 << 10,
            ..Default::default()
        })
        .unwrap()
        .fuse(),
    );
    for (path, bytes) in [
        (
            b"/scan.png".as_slice(),
            include_bytes!("fixtures/tesseract-line.png").as_slice(),
        ),
        (b"/result.pdf", b"original"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(COMMAND).unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("EFBIG"), "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&*fs, b"/result.pdf", &Default::default())).unwrap(),
        b"original"
    );
}
