use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

// Retained 1x1 PNG; expected results recorded with file/libmagic 5.45.
const PNG_BASE64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9WQAAAAASUVORK5CYII=";

fn shell() -> Shell {
    let (base, _) = Shell::with_memory_fs();
    let mut shell = Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!(
            "printf '{PNG_BASE64}' | base64 -d >a; cp a image.txt; printf 'hello\\n' >fake.png; touch empty; printf 'a\\n' >names"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    shell
}

#[test]
fn extension_uses_detected_png_content_for_paths_and_stdin() {
    for script in [
        "file -b --extension a",
        "file -b --extension image.txt",
        "file --brief --ext a",
        "file -b --extension - <a",
        "cat a | file -b --extension -",
    ] {
        let output = shell().exec(script).unwrap();
        assert_eq!(output.exit_code, 0, "{script}: {output:?}");
        assert_eq!(output.stdout, "png\n", "{script}");
        assert_eq!(output.stderr, "", "{script}");
        assert!(!output.used_typescript_bridge);
    }
}

#[test]
fn extension_does_not_trust_a_png_suffix() {
    for name in ["fake.png", "empty"] {
        let output = shell()
            .exec(&format!("file -b --extension {name}"))
            .unwrap();
        assert_eq!(output.exit_code, 0, "{output:?}");
        assert_eq!(output.stdout, "???\n");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn extension_preserves_record_formatting_and_mime_output() {
    for (script, expected) in [
        ("file --extension a", "a: png\n"),
        ("file --extension -00 a", "a\0png\0"),
        ("file --extension -F '=>' a", "a=> png\n"),
        ("file -b --extension -f names", "png\n"),
        ("file -bi a", "image/png; charset=binary\n"),
    ] {
        let output = shell().exec(script).unwrap();
        assert_eq!(output.exit_code, 0, "{script}: {output:?}");
        assert_eq!(output.stdout, expected, "{script}");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn extension_preserves_input_and_output_limits() {
    for (limits, limit) in [
        (
            ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        for script in ["file -b --extension a", "file -b --extension - <a"] {
            let mut shell = shell();
            shell.set_limits(limits.clone());
            match shell.exec(script) {
                Err(error) => assert!(error.contains(limit), "{script}: {error}"),
                Ok(output) => {
                    // Redirected files can report the bounded VFS read error.
                    assert_eq!(limit, "maxInputBytes", "{script}: {output:?}");
                    assert_eq!(output.exit_code, 1, "{script}: {output:?}");
                    assert_eq!(output.stdout, "");
                    assert!(output.stderr.contains("file too large"), "{output:?}");
                }
            }
        }
    }
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 4,
        ..Default::default()
    });
    let output = shell.exec("file -b --extension a").unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "png\n");
}
