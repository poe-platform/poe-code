use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn patsplit_selects_fields_and_separators() {
    // Compact GNU Awk 5.2.1 captures (LC_ALL=C); no reference process in tests.
    for (program, expected) in [
        (
            r#"BEGIN{n=patsplit("1abc22de3",a,/[a-z]+/,s);print n,a[1],a[2],s[0],s[1],s[2]}"#,
            "2 abc de 1 22 3\n",
        ),
        (
            r#"BEGIN{a[9]="old";s[9]="old";n=patsplit("123",a,/[a-z]+/,s);print n,length(a),length(s),s[0];n=patsplit("",a,/x*/,s);print n,length(a),length(s)}"#,
            "0 0 1 123\n0 0 0\n",
        ),
        (
            r#"BEGIN{n=patsplit("ab",a,/x*/,s);print n,length(a),length(s);print "["a[1]"]["a[2]"]["a[3]"]";print "["s[0]"]["s[1]"]["s[2]"]["s[3]"]"}"#,
            "3 3 4\n[][][]\n[][a][b][]\n",
        ),
        (
            r#"BEGIN{n=patsplit("aaab",a,/a*/,s);print n;print "["a[1]"]["a[2]"]";print "["s[0]"]["s[1]"]["s[2]"]"}"#,
            "2\n[aaa][]\n[][b][]\n",
        ),
        (
            r#"BEGIN{n=patsplit("abc",a,/[a-z]+/,s);print n,length(s),0 in s,1 in s;print patsplit("ababa",a,/a|ab/,s),a[1],a[2],a[3],length(s)}"#,
            "1 2 1 1\n3 ab ab a 4\n",
        ),
        (
            r#"BEGIN{print patsplit("a b",a),a[1],a[2];FPAT="[0-9]+";print patsplit("a12b3",a),a[1],a[2];p="[a-z]+";print patsplit("1abc22de3",(a),p,(s)),a[1],a[2],s[0],s[1],s[2]}"#,
            "2 a b\n2 12 3\n2 abc de 1 22 3\n",
        ),
        (
            r#"BEGIN{n=patsplit("x01y02",a,/[a-z]/,s);print n,a[1],a[2],s[1]==1,s[2]==2;n=patsplit("x7y08",a,/[0-9]+/,s);print n,a[1]==7,a[2]==8,s[0],s[1],"["s[2]"]"}"#,
            "2 x y 1 1\n2 1 1 x y []\n",
        ),
        (
            r#"BEGIN{print split("a,b",a,/,/,s),a[1],a[2],s[1];print match("abc12",/[0-9]+/),RSTART,RLENGTH}"#,
            "2 a b ,\n4 4 2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {result:?}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(result.stderr.is_empty(), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn patsplit_rejects_invalid_arguments() {
    for program in [
        r#"BEGIN{patsplit("x")}"#,
        r#"BEGIN{patsplit("x",a,/x/,s,extra)}"#,
        r#"BEGIN{patsplit("x",1,/x/)}"#,
        r#"BEGIN{patsplit("x",a,/x/,1)}"#,
        r#"BEGIN{patsplit("x",a,/x/,a)}"#,
        r#"BEGIN{patsplit("x",a,"")}"#,
        r#"BEGIN{a=1;patsplit("x",a,/x/)}"#,
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 2, "{program}: {result:?}");
        assert_eq!(result.stdout, "", "{program}");
        assert!(!result.stderr.is_empty());
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn patsplit_obeys_work_array_memory_and_output_limits() {
    for (limit, message) in [
        ("work", "maxLoopIterations"),
        ("array", "maxExpansionFields"),
        ("memory", "Memory budget exceeded"),
        ("output", "maxOutputBytes"),
        ("none", ""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let mut limits = ShellLimits::default();
        match limit {
            "work" => limits.max_loop_iterations = 2,
            "array" => limits.max_expansion_fields = 4,
            "memory" => limits.max_memory_bytes = 128,
            "output" => limits.max_output_bytes = 1,
            _ => (),
        }
        shell.set_limits(limits);
        let result = shell.exec(r#"awk 'BEGIN{print patsplit("1abc22de3",a,/[a-z]+/,s)}'"#);
        if limit == "none" {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "2\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        } else {
            let error = result.unwrap_err();
            assert!(error.contains(message), "{limit}: {error}");
        }
    }
}

#[test]
fn patsplit_counts_both_arrays_and_releases_cleared_entries() {
    for (tail, succeeds) in [
        ("print patsplit(\"1abc22de3\",a,/[a-z]+/,s)", true),
        ("print patsplit(\"1abc22de3\",b,/[a-z]+/,t)", false),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_expansion_fields: 5,
            ..Default::default()
        });
        let result = shell.exec(&format!(
            r#"awk 'BEGIN{{delete ARGV;delete ENVIRON;patsplit("1abc22de3",a,/[a-z]+/,s);{tail}}}'"#
        ));
        if succeeds {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "2\n");
            assert!(!result.used_typescript_bridge);
        } else {
            assert_eq!(
                result.unwrap_err(),
                ShellLimits::limit_error("maxExpansionFields", 5)
            );
        }
    }
}
