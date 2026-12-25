use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn asorti_numeric_order_matches_recorded_gnu_results() {
    // GNU Awk 5.2.1, LC_ALL=C. Keys remain strings even when compared numerically.
    for (program, expected) in [
        (
            r#"BEGIN{a["10"]=4;a["2"]=7;a["1"]=3;n=asorti(a,b,"@ind_num_asc");for(i=1;i<=n;i++)print b[i]}"#,
            "1\n2\n10\n",
        ),
        (
            r#"BEGIN{a["02"]=4;a[2]=7;a["2x"]=3;a["z"]=8;a["a"]=9;a[-1]=1;a[10]=2;n=asorti(a,b,"@ind_num_asc");for(i=1;i<=n;i++)print b[i],a[b[i]];print length(a)}"#,
            "-1 1\na 9\nz 8\n02 4\n2 7\n2x 3\n10 2\n7\n",
        ),
        (
            r#"BEGIN{a["-nan"]=1;a["+nan"]=2;a["-inf"]=3;a["+inf"]=4;a[-2]=5;a[2]=6;a["z"]=7;n=asorti(a,b,"@ind_num_asc");for(i=1;i<=n;i++)print b[i]}"#,
            "-inf\n-2\nz\n2\n+inf\n+nan\n-nan\n",
        ),
        (
            r#"BEGIN{a[10]=4;a[2]=7;a[1]=3;print asorti(a,b),b[1],b[2],b[3];print asorti(a,b,""),b[1],b[2],b[3];print asorti(a,b,"@ind_str_asc"),b[1],b[2],b[3];print asorti(a,a,"@ind_num_asc"),a[1],a[2],a[3];print asort(a),a[1],a[2],a[3]}"#,
            "3 1 10 2\n3 1 10 2\n3 1 10 2\n3 1 2 10\n3 1 10 2\n",
        ),
        (
            r#"function order(){calls++;return "@ind_num_asc"} BEGIN{a[10]=1;a[2]=2;b[9]=0;print asorti(a,b,order()),calls,b[1],b[2],length(b);print asorti(empty,b,"@ind_num_asc"),length(b)}"#,
            "2 1 2 10 2\n0 0\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(&format!("LC_ALL=C awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr, "", "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn asorti_rejects_unsupported_orderings_and_invalid_array_arguments() {
    for (program, message) in [
        (
            r#"BEGIN{asorti(a,b,"@val_num_asc")}"#,
            "unsupported asorti ordering '@val_num_asc'",
        ),
        (
            r#"function compare(a,b,c,d){return 0} BEGIN{asorti(a,b,"compare")}"#,
            "unsupported asorti ordering 'compare'",
        ),
        (
            r#"BEGIN{print "ran"} 0{asorti(a,42,"@ind_num_asc")}"#,
            "asort/asorti requires array variables",
        ),
        (
            r#"BEGIN{print "ran"} 0{asorti(a,b,"@ind_num_asc",1)}"#,
            "invalid argument count for 'asorti'",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 2, "{program}: {result:?}");
        assert_eq!(result.stdout, "", "{program}");
        assert_eq!(result.stderr, format!("awk: {message}\n"), "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn asorti_retains_input_work_memory_and_output_limits() {
    let (mut shell, _) = Shell::with_memory_fs();
    assert_eq!(
        shell
            .exec("printf '10 4\\n2 7\\n1 3\\n' > /records")
            .unwrap()
            .exit_code,
        0
    );
    let program = r#"awk '{a[$1]=$2} END{n=asorti(a,b,"@ind_num_asc");for(i=1;i<=n;i++)print b[i]}' /records"#;
    for (limits, expected) in [
        (ShellLimits::default(), None),
        (
            ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            },
            Some("maxInputBytes"),
        ),
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            Some("maxLoopIterations"),
        ),
        (
            ShellLimits {
                max_memory_bytes: 1,
                ..Default::default()
            },
            Some("Memory budget exceeded"),
        ),
        (
            ShellLimits {
                max_output_bytes: 2,
                ..Default::default()
            },
            Some("maxOutputBytes"),
        ),
    ] {
        shell.set_limits(limits);
        let result = shell.exec(program);
        if let Some(expected) = expected {
            let error = match result {
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{expected}: {result:?}");
                    result.stderr
                }
                Err(error) => error,
            };
            assert!(error.contains(expected), "{expected}: {error}");
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "1\n2\n10\n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn asorti_releases_temporary_sort_memory_between_calls() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_memory_bytes: 512,
        max_loop_iterations: 100,
        ..Default::default()
    });
    let result = shell.exec(r#"awk 'BEGIN{a[10]=1;a[2]=2;for(i=0;i<20;i++)asorti(a,b,"@ind_num_asc");print b[1],b[2]}'"#).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "2 10\n", "")
    );
    assert!(!result.used_typescript_bridge);
}
