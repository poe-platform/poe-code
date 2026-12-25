use safe_bash_rust::Shell;

#[test]
fn fpat_selects_record_fields() {
    // Recorded GNU Awk 5.2.1 result, LC_ALL=C; never run a reference in tests.
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(r#"printf 'a12b345c\n' | LC_ALL=C awk 'BEGIN{FPAT="[0-9]+"}{print NF,$1,$2}'"#)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "2 12 345\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn fpat_preserves_field_values_and_mode_selection() {
    // GNU Awk 5.2.1 captures, LC_ALL=C.
    for (program, expected) in [
        (
            r#"BEGIN{FPAT="[a-z]+";IGNORECASE=1;$0="1ABC2de3";print NF,$1,$2}"#,
            "2 ABC de\n",
        ),
        (
            r#"BEGIN{FPAT="[0-9]+";$0="x01y002";print NF,$1==1,$2==2;$1=7;print $0,NF}"#,
            "2 1 1\n7 002 2\n",
        ),
        (
            r#"BEGIN{FPAT="[0-9]+";$0="abc";print NF;$0="";print NF}"#,
            "0\n0\n",
        ),
        (
            r#"BEGIN{FPAT="a|ab";$0="ababa";print NF,$1,$2,$3}"#,
            "3 ab ab a\n",
        ),
        (
            r#"BEGIN{FPAT="a*";$0="aaab";print NF,"["$1"]["$2"]"}"#,
            "2 [aaa][]\n",
        ),
        (
            r#"BEGIN{FPAT="x*";$0="ab";print NF,"["$1"]["$2"]["$3"]"}"#,
            "3 [][][]\n",
        ),
        (
            r#"BEGIN{FS=",";FPAT="[0-9]+";$0="a12,b345";print NF,$1,$2;FS=FS;$0=$0;print NF,$1,$2;FPAT=FPAT;$0=$0;print NF,$1,$2;FIELDWIDTHS="1 2";$0=$0;print NF,$1,$2;FPAT=FPAT;$0=$0;print NF,$1,$2;FIELDWIDTHS="1 2";FS=FS;$0=$0;print NF,$1,$2}"#,
            "2 12 345\n2 a12 b345\n2 12 345\n2 a 12\n2 12 345\n2 a12 b345\n",
        ),
        (
            r#"BEGIN{$0="a b";print NF,$1,$2;FPAT="[0-9]+";print NF,$1,$2;$0="x7y8";print NF,$1,$2;print split("a b",a),a[1],a[2]}"#,
            "2 a b\n2 a b\n2 7 8\n2 a b\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("LC_ALL=C awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr, "", "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn fpat_obeys_work_memory_and_field_limits() {
    use safe_bash_rust::ShellLimits;
    for (limits, message) in [
        (
            ShellLimits {
                max_loop_iterations: 12,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_expansion_fields: 4,
                ..Default::default()
            },
            "maxExpansionFields",
        ),
        (
            ShellLimits {
                max_memory_bytes: 512,
                ..Default::default()
            },
            "Memory budget exceeded",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(limits);
        let error = shell
            .exec(r#"awk 'BEGIN{FPAT="[0-9]";$0="a1b2c3d4e5f6g7h8i9";print NF}'"#)
            .unwrap_err();
        assert!(error.contains(message), "{error}");
    }
}

#[test]
fn fpat_replaces_fields_between_records() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_expansion_fields: 4,
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec(r#"printf 'a1b2\nx3y4\nnone\n' | awk -v 'FPAT=[0-9]+' '{print NF,$1,$2}'"#)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "2 1 2\n2 3 4\n0  \n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn fpat_counts_retained_input_toward_memory_limit() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_memory_bytes: 512,
        ..Default::default()
    });
    let error = shell
        .exec_with_options(
            r#"awk 'BEGIN{FPAT="[a-z]+"}END{print NF}'"#,
            safe_bash_rust::ExecOptions {
                stdin: Some("a\n".repeat(500)),
                ..Default::default()
            },
        )
        .unwrap_err();
    assert!(error.contains("Memory budget exceeded"), "{error}");
}
