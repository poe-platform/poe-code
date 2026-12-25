use safe_bash_rust::Shell;

// Compact GNU awk 5.2.1 results; no native reference commands run here.
#[test]
fn undefined_functions_fail_only_when_evaluated() {
    for (program, exit_code, stdout, output) in [
        (
            r#"BEGIN{print "written">"out";if(0)missing()}"#,
            0,
            "",
            "written\n",
        ),
        (
            "BEGIN{print 0 && missing(), 1 || missing(), 1 ? 3 : missing()}",
            0,
            "0 1 3\n",
            "sentinel",
        ),
        (
            r#"function unused(){missing()} BEGIN{print "ok"}"#,
            0,
            "ok\n",
            "sentinel",
        ),
        (
            "BEGIN{print f(2)} function f(x){return x+1}",
            0,
            "3\n",
            "sentinel",
        ),
        (
            r#"BEGIN{print "oops">"out";missing(1);print "unreachable"}"#,
            2,
            "",
            "oops\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        assert_eq!(shell.exec("printf sentinel > out").unwrap().exit_code, 0);
        let result = shell
            .exec(&format!("LC_ALL=C TZ=UTC awk '{program}'"))
            .unwrap();
        assert_eq!(result.exit_code, exit_code, "{program}: {result:?}");
        assert_eq!(result.stdout, stdout, "{program}");
        assert_eq!(
            result.stderr,
            if exit_code == 0 {
                ""
            } else {
                "awk: unsupported function 'missing'\n"
            }
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat out").unwrap().stdout, output, "{program}");
    }
}

#[test]
fn undefined_function_changes_preserve_builtin_and_library_restrictions() {
    let (mut shell, _) = Shell::with_memory_fs();
    for name in ["ord", "chr", "system"] {
        let result = shell
            .exec(&format!("awk 'BEGIN{{print {name}(65)}}'"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .contains(&format!("unsupported function '{name}'"))
        );
        assert!(!result.used_typescript_bridge);
    }
    let enabled = shell
        .exec("awk -lordchr 'BEGIN{print chr(65),ord(\"B\")}'")
        .unwrap();
    assert_eq!(enabled.exit_code, 0, "{enabled:?}");
    assert_eq!(enabled.stdout, "A 66\n");
    for program in ["BEGIN{if(0)sqrt()}", "BEGIN{if(0)f(1,2)} function f(x){}"] {
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert!(result.stderr.contains("invalid argument count"));
    }
}
