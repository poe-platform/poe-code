use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_array_parameters_respect_copy_and_reference_semantics() {
    // Recorded GNU bc 1.07.1 regression output, followed by alias/scope controls.
    for (program, expected) in [
        (
            "define f(*b[]){b[0]+=2;return(b[0])}\na[0]=3;f(a[]);a[0];b[0]",
            "5\n5\n0\n",
        ),
        (
            "define f(*a[]){a[0]+=2;return a[0];}\na[0]=3;f(a[]);a[0];f(c[]);c[0]",
            "5\n5\n2\n2\n",
        ),
        (
            "define f(*b[]){b[0]++;b[7]=9;return ++b[0];}\na[0]=3;b[0]=8;f(a[]);a[0];a[7];b[0];b[7]",
            "3\n5\n5\n9\n8\n0\n",
        ),
        (
            "define f(*b[],*c[]){b[0]=7;return c[0];}\na[0]=3;f(a[],a[]);a[0];b[0];c[0]",
            "7\n7\n0\n0\n",
        ),
        (
            "define f(*a[],*b[]){a[0]+=1;b[0]+=2;return a[0]+b[0];}\na[0]=3;b[0]=7;f(b[],a[]);a[0];b[0]",
            "13\n5\n8\n",
        ),
        (
            "define g(*c[]){c[0]+=2;return c[0];}\ndefine f(*b[]){auto a[];a[0]=9;return g(b[])+a[0];}\na[0]=3;f(a[]);a[0];b[0];c[0]",
            "14\n5\n0\n0\n",
        ),
        (
            "define f(*b[],n){auto x;if(n>0){x=f(b[],n-1);}b[0]+=1;return b[0];}\na[0]=3;b[0]=9;f(a[],3);a[0];b[0]",
            "7\n7\n9\n",
        ),
        (
            "define g(*b[]){b[0]+=2;return b[0];}\ndefine f(a[]){auto x;x=g(a[]);return x+a[0];}\na[0]=3;f(a[]);a[0];b[0]",
            "10\n3\n0\n",
        ),
        (
            "define g(b[]){b[0]+=2;return b[0];}\ndefine f(*b[]){auto x;x=g(b[]);return x+b[0];}\na[0]=3;f(a[]);a[0];b[0]",
            "8\n3\n0\n",
        ),
        (
            "define f(a[]){a[0]=8;return a[0];}\na[0]=3; f(a[]); a[0]",
            "8\n3\n",
        ),
        (
            "define f(b[]){b[0]+=5;b[7]=9;return b[0]+b[2];}\na[0]=3;a[2]=4;b[0]=6;f(a[]);a[0];a[7];b[0];b[7]",
            "12\n3\n0\n6\n0\n",
        ),
        (
            "define f(a[],b[]){a[0]+=1;return b[0];}\na[0]=3;b[0]=7;f(b[],a[]);a[0];b[0]",
            "3\n3\n7\n",
        ),
        (
            "define g(a[]){a[0]+=5;return a[0];}\ndefine f(a[]){auto x;x=g(a[]);return x+a[0];}\na[0]=3;f(a[]);a[0]",
            "11\n3\n",
        ),
        (
            "define f(a[]){a+=1;a[0]+=5;return a[0];}\na=10;a[0]=3;f(a[]);a;a[0]",
            "8\n11\n3\n",
        ),
        (
            "define f(a){a[0]+=5;return a;}\na=10;a[0]=3;f(2);a;a[0]",
            "2\n10\n8\n",
        ),
        (
            "define f(a[]){auto b[];b[0]=a[0]+1;return b[0];}\nb[0]=9;f(c[]);b[0];c[0]",
            "1\n9\n0\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("bc <<'INPUT'\n{program}\nINPUT\n"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
        assert!(!result.used_typescript_bridge, "{program}");
    }
}

#[test]
fn bc_reference_array_bindings_unwind_after_runtime_errors() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("bc <<'INPUT'\ndefine f(*b[]){b[0]=5;return 1/0;}\na[0]=3;b[0]=9;f(a[])\na[0];b[0]\nINPUT")
        .unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "5\n9\n");
    assert_eq!(result.stderr.lines().count(), 1);
    assert!(result.stderr.trim_end().ends_with("Divide by zero"));
    assert!(!result.used_typescript_bridge);
}
