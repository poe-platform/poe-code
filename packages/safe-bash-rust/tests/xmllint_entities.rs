use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn internal_entities_expand_without_a_typescript_bridge() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"<!DOCTYPE r [<!ENTITY x 'hello'>]><r>&x;</r>";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    for (command, expected) in [
        (
            "xmllint --noent /input",
            "<?xml version=\"1.0\"?>\n<!DOCTYPE r [\n<!ENTITY x \"hello\">\n]>\n<r>hello</r>\n",
        ),
        (
            "xmllint --noent - < /input",
            "<?xml version=\"1.0\"?>\n<!DOCTYPE r [\n<!ENTITY x \"hello\">\n]>\n<r>hello</r>\n",
        ),
        ("xmllint --noent --noout /input", ""),
        ("xmllint --noent --xpath 'string(/r)' /input", "hello\n"),
        ("xmllint --noent --c14n /input", "<r>hello</r>"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn internal_entities_preserve_xml_context_and_reject_unsafe_declarations() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (input, expected) in [
        (
            "<!DOCTYPE r [<!ENTITY x 'hello'><!ENTITY y '&x; &amp; goodbye'><!ENTITY child '<b>&y;</b>'>]><r a=\"&y;\">&child;<!--&x;--><![CDATA[&x;]]><?pi &x;?></r>",
            Some("hello & goodbye\n"),
        ),
        ("<!DOCTYPE r SYSTEM 'file:///etc/passwd'><r/>", None),
        (
            "<!DOCTYPE r [<!ENTITY x SYSTEM 'https://example.com/secret'>]><r>&x;</r>",
            None,
        ),
        ("<!DOCTYPE r [<!ENTITY % x 'external'>%x;]><r/>", None),
        ("<!DOCTYPE r [<!ENTITY x '&x;'>]><r>&x;</r>", None),
        (
            "<!DOCTYPE r [<!ENTITY x '&y;'><!ENTITY y '&x;'>]><r>&x;</r>",
            None,
        ),
        ("<!DOCTYPE r [<!ENTITY x 'hello'>]><r>&missing;</r>", None),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("xmllint --noent --xpath 'string(/r/@a)' /input")
            .unwrap();
        if let Some(expected) = expected {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected);
        } else {
            assert_ne!(result.exit_code, 0, "{input}: {result:?}");
            assert_eq!(result.stdout, "");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn entity_character_references_and_replacement_boundaries() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (input, expected) in [
        (
            "<!DOCTYPE r [<!ENTITY x '&#60;b/>'>]><r>&x;</r>",
            Some("<r><b></b></r>"),
        ),
        ("<!DOCTYPE r [<!ENTITY 1bad 'hello'>]><r/>", None),
        ("<!DOCTYPE r [<!ENTITY x '&#0;'>]><r>&x;</r>", None),
        (
            "<!DOCTYPE r [<!ENTITY x '<a>'><!ENTITY y '</a>'>]><r>&x;&y;</r>",
            None,
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("xmllint --noent --c14n /input").unwrap();
        if let Some(expected) = expected {
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, expected);
        } else {
            assert_eq!(result.exit_code, 4, "{result:?}");
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn entity_expansion_obeys_work_memory_and_amplification_limits() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"<!DOCTYPE r [<!ENTITY x 'hello'>]><r>&x;</r>";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        ShellLimits {
            max_loop_iterations: 10,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 100,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 10,
            ..Default::default()
        },
        ShellLimits {
            max_input_bytes: 10,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        match shell.exec("xmllint --noent /input") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, "");
            }
            Err(error) => assert!(
                error.contains("limit") || error.contains("budget"),
                "{error}"
            ),
        }
    }
    shell.set_limits(ShellLimits::default());
    let mut bomb = String::from("<!DOCTYPE r [<!ENTITY e0 'hello'>");
    for i in 1..12 {
        bomb.push_str(&format!(
            "<!ENTITY e{i} '{}'>",
            format!("&e{};", i - 1).repeat(10)
        ));
    }
    bomb.push_str("]><r>&e11;</r>");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        bomb.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("xmllint --noent /input").unwrap();
    assert_eq!(result.exit_code, 5, "{result:?}");
    assert_eq!(result.stdout, "");
}
