use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn awk_file_lifecycle_matches_recorded_gnu_results() {
    // Compact GNU awk 5.2.1 results; reference tools are not run by this test.
    for (program, operands, status, expected) in [
        (
            r#"BEGINFILE{print "B",ARGIND,FNR}ENDFILE{print "E",FNR}"#,
            "empty",
            0,
            "B 1 0\nE 0\n",
        ),
        (
            r#"BEGINFILE{print "B",FILENAME,ARGIND,FNR} {print $0} ENDFILE{print "E",FILENAME,FNR}"#,
            "a empty b",
            0,
            "B a 1 0\na1\na2\nE a 2\nB empty 2 0\nE empty 0\nB b 3 0\nb1\nE b 1\n",
        ),
        (
            r#"BEGINFILE{print "B",FILENAME,ARGIND,FNR,NR,NF,length($0)}{print NR,FNR,$0}ENDFILE{print "E",FILENAME,FNR,NR}"#,
            "a empty b",
            0,
            "B a 1 0 0 0 0\n1 1 a1\n2 2 a2\nE a 2 2\nB empty 2 0 2 0 0\nE empty 0 2\nB b 3 0 2 0 0\n3 1 b1\nE b 1 3\n",
        ),
        (
            r#"BEGINFILE{print "B",ARGIND; if(ARGIND==2)nextfile}{print $0;nextfile}ENDFILE{print "E",ARGIND,FNR}"#,
            "a empty b",
            0,
            "B 1\na1\nE 1 1\nB 2\nE 2 0\nB 3\nb1\nE 3 1\n",
        ),
        (
            r#"BEGIN{while((getline x)>0)print "G",x,NR,FNR}BEGINFILE{print "B",ARGIND,FNR}ENDFILE{print "E",ARGIND,FNR}"#,
            "a empty b",
            0,
            "B 1 0\nG a1 1 1\nG a2 2 2\nE 1 2\nB 2 0\nE 2 0\nB 3 0\nG b1 3 1\nE 3 1\n",
        ),
        (
            r#"BEGINFILE{print "B",ARGIND}{print $0;exit 3}ENDFILE{print "E"}END{print "END"}"#,
            "a b",
            3,
            "B 1\na1\nEND\n",
        ),
        (
            r#"BEGINFILE{print "B",ARGIND,FNR,x}ENDFILE{print "E",ARGIND,FNR}"#,
            "x=3 empty x=5 b",
            0,
            "B 2 0 3\nE 2 0\nB 4 0 5\nE 4 1\n",
        ),
        (
            "BEGINFILE\n{print \"B\",ARGIND}\nBEGINFILE{print \"B2\"}ENDFILE\n{print \"E\"}ENDFILE{print \"E2\"}",
            "empty",
            0,
            "B 1\nB2\nE\nE2\n",
        ),
        (
            r#"BEGINFILE{print "B",ARGIND,FNR;FNR=4;NR=8}{print NR,FNR}ENDFILE{print "E",NR,FNR}"#,
            "a empty",
            0,
            "B 1 0\n9 5\n10 6\nE 10 6\nB 2 0\nE 8 4\n",
        ),
        (
            r#"{print}END{print "END",NF,length($0),$0}"#,
            "a empty",
            0,
            "a1\na2\nEND 1 2 a2\n",
        ),
        (
            r#"BEGINFILE{} {print}END{print "END",NF,length($0),$0}"#,
            "a empty",
            0,
            "a1\na2\nEND 0 0 \n",
        ),
        (
            r#"ENDFILE{} {print}END{print "END",NF,length($0),$0}"#,
            "a empty",
            0,
            "a1\na2\nEND 1 2 a2\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "printf 'a1\\na2\\n' > a; : > empty; printf 'b1\\n' > b; awk '{program}' {operands}"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (status, ""),
            "{program}"
        );
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn awk_file_lifecycle_includes_standard_input() {
    for (operands, input, expected) in [
        ("", "", "B 0 9\nE 9\n"),
        ("", "s1\ns2\n", "B 0 9\nE 11\n"),
        ("-", "s1\ns2\n", "B 1 0\nE 2\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec_with_options(
            &format!(r#"awk 'BEGIN{{FNR=9}}BEGINFILE{{print "B",ARGIND,FNR}}ENDFILE{{print "E",FNR}}' {operands}"#),
            ExecOptions { stdin: Some(input.into()), ..Default::default() },
        ).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected);
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn awk_file_lifecycle_preserves_limits() {
    for (limits, program, expected) in [
        (
            ShellLimits {
                max_loop_iterations: 8,
                ..Default::default()
            },
            r#"BEGINFILE{ARGV[ARGC++]="empty";nextfile}"#,
            "maxLoopIterations",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            r#"BEGINFILE{print "begin"}"#,
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            r#"ENDFILE{print "end"}"#,
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            r#"BEGINFILE{print "begin"}{print}ENDFILE{print "end"}"#,
            "maxInputBytes",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.exec("printf 'a1\\na2\\n' > a; : > empty").unwrap();
        shell.set_limits(limits);
        let error = match shell.exec(&format!("awk '{program}' empty a")) {
            Ok(result) => result.stderr,
            Err(error) => error,
        };
        assert!(error.contains(expected), "{program}: {error}");
    }
}

#[test]
fn awk_file_lifecycle_rejects_recursive_input_controls() {
    for program in [
        "BEGINFILE{getline x}",
        "ENDFILE{getline x}",
        "BEGINFILE{next}",
        "ENDFILE{next}",
        "ENDFILE{nextfile}",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_ne!(result.exit_code, 0, "{program}");
        assert!(
            result.stderr.contains("invalid"),
            "{program}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}
