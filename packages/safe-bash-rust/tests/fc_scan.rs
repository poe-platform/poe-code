use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const FONT: &[u8] =
    include_bytes!("../../terminal-png-rust/tests/fixtures/fonttools/TestTTF-Regular.ttf");

fn shell(font: &[u8]) -> Shell {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/font.ttf",
        font,
        &Default::default(),
    ))
    .unwrap();
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn scans_truetype_family_and_style_with_recorded_fontconfig_output() {
    // Fontconfig 2.15.0 reference; the 1.7 KiB fontTools fixture is MIT licensed.
    for (arguments, expected) in [
        (
            "--format '%{family}\\n%{style}\\n' font.ttf",
            "TestTTF\nRegular\n",
        ),
        (
            "--format='%{style}: %{family}\\n' font.ttf",
            "Regular: TestTTF\n",
        ),
        (
            "-f '%{family}|%{style}|%%|%{unknown}\\n' font.ttf",
            "TestTTF|Regular|%|\n",
        ),
        ("-f '%{family}\\n' missing.ttf font.ttf", "TestTTF\n"),
        ("-f '%{style}\\n' font.ttf missing.ttf", "Regular\n"),
        ("-f '%{family}\\n' font.ttf font.ttf", "TestTTF\nTestTTF\n"),
    ] {
        let result = shell(FONT).exec(&format!("fc-scan {arguments}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{arguments}"
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell(include_bytes!(
        "../../pdf-ast-rust/src/fonts/DejaVuSans.ttf"
    ))
    .exec("fc-scan --format '%{family}\\n%{style}\\n' font.ttf")
    .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "DejaVu Sans\nBook\n", "")
    );
}

#[test]
fn preserves_distinct_names_and_deduplicates_equal_names() {
    let recorded: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/fc-scan/recorded.json")).unwrap();
    let fonts: &[&[u8]] = &[
        include_bytes!("fixtures/fc-scan/DejaVuSans.ttf"),
        include_bytes!("fixtures/fc-scan/DejaVuSerif.ttf"),
        include_bytes!("fixtures/fc-scan/DejaVuSansMono.ttf"),
        include_bytes!("fixtures/fc-scan/DejaVuSansCondensed.ttf"),
        include_bytes!("fixtures/fc-scan/DejaVuSerif-BoldItalic.ttf"),
        include_bytes!("fixtures/fc-scan/Lato-Regular.ttf"),
        include_bytes!("fixtures/fc-scan/Lato-Medium.ttf"),
        include_bytes!("fixtures/fc-scan/Lato-Heavy.ttf"),
    ];
    let cases = recorded["cases"].as_array().unwrap();
    assert_eq!(fonts.len(), cases.len());
    for (font, case) in fonts.iter().zip(cases) {
        let result = shell(font)
            .exec(recorded["command"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            serde_json::json!({
                "stdout": result.stdout,
                "stderr": result.stderr,
                "exitCode": result.exit_code,
            }),
            serde_json::json!({
                "stdout": case["stdout"],
                "stderr": case["stderr"],
                "exitCode": case["exitCode"],
            }),
            "{}",
            case["font"]
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn unreadable_and_malformed_fonts_fail_silently_like_fontconfig() {
    for (bytes, path) in [
        (FONT, "missing.ttf"),
        (b"not a font".as_slice(), "font.ttf"),
        (&FONT[..50], "font.ttf"),
    ] {
        let result = shell(bytes)
            .exec(&format!("fc-scan -f '%{{family}}\\n' {path}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "")
        );
    }
}

#[test]
fn native_discovery_and_pipelines_include_fc_scan() {
    let mut shell = shell(FONT);
    for command in ["command -v fc-scan", "which fc-scan", "type fc-scan"] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.contains("fc-scan"));
    }
    let result = shell
        .exec("fc-scan -f '%{family}\\n%{style}\\n' font.ttf | head -n 1")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "TestTTF\n", "")
    );
}

#[test]
fn scanning_accepts_host_cancellation() {
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    let error = shell(FONT)
        .exec_cancellable("fc-scan -f '%{family}' font.ttf", Default::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}

#[test]
fn scanning_obeys_shell_resource_limits() {
    for (limits, message) in [
        (
            ShellLimits {
                max_input_bytes: 100,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 1024,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 4,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        let mut shell = shell(FONT);
        shell.set_limits(limits);
        let error = shell
            .exec("fc-scan -f '%{family}\\n%{style}\\n' font.ttf")
            .expect_err(message);
        assert!(error.contains(message), "{error}");
    }
}
