use safe_bash_rust::{Shell, ShellLimits};

#[test]
fn isarray_inspects_array_and_scalar_identity() {
    // Compact GNU Awk 5.2.1 results; no reference process runs in this test.
    for (program, expected) in [
        (
            "BEGIN{a[1]=2;print isarray(a),isarray(x),isarray(1)}",
            "1 0 0\n",
        ),
        (
            "BEGIN{print isarray(x);x=7;print isarray(x),x;print isarray(y);y[1]=2;print isarray(y),y[1]}",
            "0\n0 7\n0\n1 2\n",
        ),
        (
            "BEGIN{print typeof(x),isarray(x),typeof(x);x[1]=2;print isarray(x),typeof(x)}",
            "untyped 0 untyped\n1 array\n",
        ),
        (
            "BEGIN{a[1]=2;print isarray(a),isarray(a[1]),isarray(\"a\"),length(a);delete a[1];print isarray(a),length(a);a[2]=3;delete a;print isarray(a),length(a)}",
            "1 0 0 1\n1 0\n1 0\n",
        ),
        (
            "function inspect(v){return isarray(v)} BEGIN{a[1]=2;print inspect(a),inspect(x),inspect(1),isarray(ARGV),isarray(ENVIRON)}",
            "1 0 0 1 1\n",
        ),
        (
            "BEGIN{print isarray(++n),n;print isarray(a[n++]),n,isarray(a),length(a);split(\"\",empty);print isarray(empty),length(empty)}",
            "0 1\n0 2 1 1\n1 0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn isarray_requires_one_argument() {
    for program in ["BEGIN{print isarray()}", "BEGIN{print isarray(a,b)}"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("awk '{program}'")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "awk: invalid argument count for 'isarray'\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn isarray_preserves_output_limits() {
    for limit in [3, 4] {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.set_limits(ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        });
        let result = shell.exec("awk 'BEGIN{a[1]=2;print isarray(a),isarray(x)}'");
        if limit == 4 {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, "1 0\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        } else {
            assert!(result.unwrap_err().contains("maxOutputBytes"));
        }
    }
}
