use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};

#[test]
fn validates_internal_dtd_without_a_typescript_bridge() {
    let (mut shell, fs) = Shell::with_memory_fs();
    // Recorded libxml2 2.13.8 statuses; never run a reference tool in tests.
    for (input, code) in [
        ("<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>ok</r>", 0),
        ("<!DOCTYPE r [<!ELEMENT r EMPTY>]><r>text</r>", 3),
        ("<!DOCTYPE r [<!ELEMENT r EMPTY>]><r/>", 0),
        ("<!DOCTYPE r [<!ELEMENT r EMPTY>]><r> </r>", 3),
        (
            "<!DOCTYPE r [<!ELEMENT r EMPTY>]><r><!--ok--><?pi ok?></r>",
            3,
        ),
        (
            "<!DOCTYPE r [<!ELEMENT r (#PCDATA)><!ELEMENT a EMPTY>]><r><a/></r>",
            3,
        ),
        (
            "<!DOCTYPE r [<!ELEMENT r ANY><!ELEMENT a EMPTY>]><r><a/></r>",
            0,
        ),
        ("<!DOCTYPE r [<!ELEMENT r ANY>]><r><a/></r>", 3),
        ("<!DOCTYPE r [<!ELEMENT r EMPTY><!ELEMENT a EMPTY>]><a/>", 3),
        ("<r/>", 3),
        ("<r>", 4),
        (
            "<!DOCTYPE r [<!ELEMENT r (a,b*)><!ELEMENT a EMPTY><!ELEMENT b EMPTY>]><r><a/><b/><b/></r>",
            0,
        ),
        (
            "<!DOCTYPE r [<!ELEMENT r (a,b*)><!ELEMENT a EMPTY><!ELEMENT b EMPTY>]><r><b/><a/></r>",
            3,
        ),
        (
            "<!DOCTYPE r [<!ELEMENT r (#PCDATA|a)*><!ELEMENT a EMPTY>]><r>text<a/>more</r>",
            0,
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "xmllint --valid --noout /input",
            "xmllint --valid --noout - < /input",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, code, "{input}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr.is_empty(), code == 0, "{result:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn dtd_validation_uses_virtual_files_and_keeps_limits() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, fs) = Shell::with_memory_fs();
    for (rules, code) in [("<!ELEMENT r (#PCDATA)>", 0), ("<!ELEMENT r EMPTY>", 3)] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/rules.dtd",
            rules.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            b"<!DOCTYPE r SYSTEM 'rules.dtd'><r>ok</r>",
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("xmllint --valid --noout /input").unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
    for uri in [
        "https://example.com/rules.dtd",
        "file:///etc/passwd",
        "/etc/passwd",
    ] {
        let input = format!("<!DOCTYPE r SYSTEM '{uri}'><r/>");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("xmllint --valid --noout /input").unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
    }
    let input = b"<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>ok</r>";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("xmllint --valid --xpath 'string(/r)' /input")
        .unwrap();
    assert_eq!(
        (result.exit_code, result.stdout.as_str()),
        (0, "ok\n"),
        "{result:?}"
    );
    let input = format!(
        "<!DOCTYPE r [<!ELEMENT r (#PCDATA)>]><r>{}</r>",
        "a".repeat(100000)
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for limits in [
        ShellLimits {
            max_input_bytes: 10,
            ..Default::default()
        },
        ShellLimits {
            max_loop_iterations: 0,
            ..Default::default()
        },
    ] {
        shell.set_limits(limits);
        let error = shell.exec("xmllint --valid --noout /input").unwrap_err();
        assert!(error.contains("limit"), "{error}");
    }
}
