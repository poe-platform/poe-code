use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

// Retained 1x1 GIF; creator/type output recorded with file/libmagic 5.45.
const GIF_BASE64: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

fn shell() -> Shell {
    let (base, _) = Shell::with_memory_fs();
    let mut shell = Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let output = shell
        .exec(&format!(
            "printf '{GIF_BASE64}' | base64 -d >a; cp a image.txt; printf 'hello\\n' >fake.gif; touch empty; printf 'a\\n' >names"
        ))
        .unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    shell
}

#[test]
fn apple_identifies_gif_content_for_paths_and_stdin() {
    for script in [
        "file -b --apple a",
        "file -b --apple image.txt",
        "file --brief --app a",
        "file -b --apple - <a",
        "cat a | file -b --apple -",
    ] {
        let output = shell().exec(script).unwrap();
        assert_eq!(output.exit_code, 0, "{script}: {output:?}");
        assert_eq!(output.stdout, "8BIMGIFf\n", "{script}");
        assert_eq!(output.stderr, "", "{script}");
        assert!(!output.used_typescript_bridge);
    }
}

#[test]
fn apple_does_not_infer_gif_from_the_filename() {
    for name in ["fake.gif", "empty"] {
        let output = shell().exec(&format!("file -b --apple {name}")).unwrap();
        assert_eq!(output.exit_code, 0, "{output:?}");
        assert_eq!(output.stdout, "UNKNUNKN\n");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn apple_preserves_record_formatting_and_option_snapshots() {
    for (script, expected) in [
        ("file --apple a", "a: 8BIMGIFf\n"),
        ("file --apple -00 a", "a\08BIMGIFf\0"),
        ("file --apple -F '=>' a", "a=> 8BIMGIFf\n"),
        ("file -b --apple -f names", "8BIMGIFf\n"),
        ("file -b -f names --apple a", "GIF image data\n8BIMGIFf\n"),
        ("file -bi a", "image/gif; charset=binary\n"),
        ("file -b --apple --mime-type a", "8BIMGIFf\n"),
        ("file -b --apple --mime a", "8BIMGIFf; charset=binary\n"),
    ] {
        let output = shell().exec(script).unwrap();
        assert_eq!(output.exit_code, 0, "{script}: {output:?}");
        assert_eq!(output.stdout, expected, "{script}");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn apple_uses_only_the_bounded_sample() {
    for operand in ["a", "- <a"] {
        let output = shell()
            .exec(&format!("file -b --apple -Pbytes=4 {operand}"))
            .unwrap();
        assert_eq!(output.exit_code, 0, "{output:?}");
        assert_eq!(output.stdout, "UNKNUNKN\n");
        assert_eq!(output.stderr, "");
    }
    let input = [Ok(b"GIF89a".to_vec())]
        .into_iter()
        .chain(std::iter::from_fn(|| {
            panic!("read beyond the bounded sample")
        }));
    let output = shell()
        .exec_with_stream("file -b --apple -Pbytes=4 -", input)
        .unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "UNKNUNKN\n");
}

#[test]
fn apple_preserves_input_and_output_limits() {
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
                max_output_bytes: 8,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        for script in ["file -b --apple a", "file -b --apple - <a"] {
            let mut shell = shell();
            shell.set_limits(limits.clone());
            match shell.exec(script) {
                Err(error) => assert!(error.contains(limit), "{script}: {error}"),
                Ok(output) => {
                    assert_eq!(limit, "maxInputBytes");
                    assert_ne!(output.exit_code, 0, "{script}: {output:?}");
                    assert_eq!(output.stdout, "");
                    assert!(output.stderr.contains("file too large"), "{output:?}");
                }
            }
        }
    }
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 9,
        ..Default::default()
    });
    let output = shell.exec("file -b --apple a").unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "8BIMGIFf\n");
}
