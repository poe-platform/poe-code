use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn awk_sorted_in_string_index_order() {
    // Compact GNU Awk 5.2.1 reference results; no reference process runs here.
    for (order, expected) in [
        ("@ind_str_desc", "z 2\na 1\n"),
        ("@ind_str_asc", "a 1\nz 2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                r#"awk 'BEGIN{{a["z"]=2;a["a"]=1;PROCINFO["sorted_in"]="{order}";for(k in a)print k,a[k]}}'"#
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{order}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn awk_sorted_in_snapshots_order_at_loop_entry() {
    for (program, expected) in [
        (
            r#"BEGIN{a[2]=2;a[10]=10;PROCINFO["sorted_in"]="@ind_str_desc";for(k in a)print k}"#,
            "2\n10\n",
        ),
        (
            r#"BEGIN{a["z"]=2;a["a"]=1;PROCINFO["sorted_in"]="@ind_str_desc";for(k in a){print k;PROCINFO["sorted_in"]="@ind_str_asc";for(j in a)print k,j}}"#,
            "z\nz a\nz z\na\na a\na z\n",
        ),
        (
            r#"BEGIN{a["z"]=2;a["a"]=1;PROCINFO["sorted_in"]="@ind_str_desc";for(k in a){delete a[k];print k};print length(a);for(k in a)print "empty"}"#,
            "z\na\n0\n",
        ),
        (
            r#"BEGIN{a["z"]=2;a["a"]=1;PROCINFO["sorted_in"]="@ind_str_desc";for(k in a){if(k=="z")continue;print k};for(k in a){print k;break};PROCINFO["sorted_in"]="@ind_str_asc";for(k in a)print k}"#,
            "a\nz\na\nz\n",
        ),
        (
            r#"BEGIN{a["z"]=2;a["a"]=1;for(k in a)print k;print length(PROCINFO)}"#,
            "a\nz\n0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn awk_sorted_in_preserves_output_limits() {
    for limit in [3, 4] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec(
            r#"awk 'BEGIN{a["z"]=2;a["a"]=1;PROCINFO["sorted_in"]="@ind_str_desc";for(k in a)print k}'"#,
        );
        if limit == 4 {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, "z\na\n");
            assert!(!result.used_typescript_bridge);
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
}
