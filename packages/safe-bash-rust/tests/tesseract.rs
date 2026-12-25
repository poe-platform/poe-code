#![cfg(all(
    feature = "native-ocr",
    target_os = "linux",
    target_arch = "x86_64",
    target_env = "gnu"
))]

use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn native_only_tesseract_recognizes_png_from_virtual_cwd() {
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
            .exec("mkdir /workspace; cd /workspace")
            .unwrap()
            .exit_code,
        0
    );
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/workspace/scan.png",
        include_bytes!("fixtures/tesseract-line.png"),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("tesseract scan.png stdout --psm 7").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "SAFE BASH AUDIT 123\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_only_tesseract_reports_missing_and_invalid_images() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/invalid.png",
        b"not an image",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/truncated.png",
        &include_bytes!("fixtures/tesseract-line.png")[..12],
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (file, diagnostic) in [
        ("missing.png", "ENOENT"),
        ("invalid.png", "Invalid OCR image:"),
        ("truncated.png", "Invalid OCR image:"),
    ] {
        let result = shell
            .exec(&format!("tesseract {file} stdout --psm 7"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.starts_with("tesseract: "),
            "{}",
            result.stderr
        );
        assert!(result.stderr.contains(diagnostic), "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_ocr_honors_model_injection_and_engine_limits() {
    use safe_bash_rust::commands::tesseract::{
        TesseractLimits, TesseractOptions, create_tesseract_command,
    };
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/scan.png",
        include_bytes!("fixtures/tesseract-line.png"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (limits, message) in [
        (
            TesseractLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "input byte limit",
        ),
        (
            TesseractLimits {
                max_model_bytes: 1,
                ..Default::default()
            },
            "model byte limit",
        ),
        (
            TesseractLimits {
                max_pixels: 1,
                ..Default::default()
            },
            "pixel limit",
        ),
        (
            TesseractLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "output byte limit",
        ),
        (
            TesseractLimits {
                timeout_ms: 1,
                ..Default::default()
            },
            "deadline",
        ),
    ] {
        shell.register_command(
            "tesseract",
            create_tesseract_command(TesseractOptions {
                limits,
                ..Default::default()
            }),
        );
        let result = shell.exec("tesseract scan.png stdout --psm 7").unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains(message), "{result:?}");
    }
    shell.register_command(
        "tesseract",
        create_tesseract_command(TesseractOptions {
            model: Some(b"invalid model".to_vec()),
            ..Default::default()
        }),
    );
    let result = shell.exec("tesseract scan.png stdout --psm 7").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("model component table"),
        "{result:?}"
    );
    shell.register_command(
        "tesseract",
        create_tesseract_command(TesseractOptions {
            model: Some(poe_tesseract::ENGLISH.to_vec()),
            ..Default::default()
        }),
    );
    let result = shell.exec("tesseract scan.png - --psm 7 -l eng").unwrap();
    assert_eq!(
        (
            result.stdout.as_str(),
            result.stderr.as_str(),
            result.exit_code
        ),
        ("SAFE BASH AUDIT 123\n", "", 0)
    );
}

#[test]
fn native_ocr_uses_virtual_model_paths_and_keeps_diagnostics() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir /models /broken").unwrap().exit_code, 0);
    for (path, bytes) in [
        (
            b"/scan.png".as_slice(),
            include_bytes!("../../tesseract-rust/tests/fixtures/english.png").as_slice(),
        ),
        (b"/models/eng.traineddata", poe_tesseract::ENGLISH),
        (b"/broken/eng.traineddata", b"invalid model"),
    ] {
        run_fuse_future(write_fuse_file(&*fs, path, bytes, &Default::default())).unwrap();
    }
    let result = shell
        .exec("TESSDATA_PREFIX=/broken tesseract scan.png stdout --psm 7")
        .unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("model component table"),
        "{result:?}"
    );
    let result = shell.exec("TESSDATA_PREFIX=/broken tesseract scan.png stdout --psm 7 --tessdata-dir /models --dpi 1").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "HELLO WORLD 12345\n");
    assert!(result.stderr.contains("resolution"), "{result:?}");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn native_ocr_enforces_shell_limits_and_rejects_unsupported_profiles() {
    use safe_bash_rust::{ExecOptions, ShellLimits};
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        &*fs,
        b"/scan.png",
        include_bytes!("fixtures/tesseract-line.png"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for script in [
        "tesseract scan.png output --psm 7",
        "tesseract scan.png stdout --psm 7 -l fra",
        "tesseract scan.png stdout --psm 3",
        "tesseract scan.png stdout --psm 7 pdf",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("native OCR supports"), "{result:?}");
    }
    for limits in [
        ShellLimits {
            max_input_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        match shell.exec("tesseract scan.png stdout --psm 7") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0);
                assert_eq!(result.stdout, "");
            }
            Err(message) => assert!(
                message.contains("limit") || message.contains("budget"),
                "{message}"
            ),
        }
    }
    shell.set_limits(ShellLimits::default());
    let message = match shell.exec_with_options(
        "tesseract scan.png stdout --psm 7",
        ExecOptions {
            timeout_ms: Some(1),
            ..Default::default()
        },
    ) {
        Ok(result) => {
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "");
            result.stderr
        }
        Err(message) => message,
    };
    assert!(
        message.contains("timed out") || message.contains("deadline"),
        "{message}"
    );
    let result = shell.exec("tesseract scan.png stdout --psm 7").unwrap();
    assert_eq!(
        (
            result.stdout.as_str(),
            result.stderr.as_str(),
            result.exit_code
        ),
        ("SAFE BASH AUDIT 123\n", "", 0)
    );
}
