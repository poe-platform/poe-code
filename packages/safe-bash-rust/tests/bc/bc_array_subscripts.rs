use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_array_subscripts_reject_negative_and_nonzero_values_below_one() {
    // Recorded GNU bc 1.07.1 outputs; native diagnostics omit bytecode addresses.
    for (input, expected) in [
        ("a[-1]=8;99\n4\n", "4\n"),
        ("a[.2]=8;99\n4\n", "4\n"),
        ("a[0]=7\na[-.5]=8;99\na[0]\n", "7\n"),
        ("a[0]=7\na[.9];99\na[0]\n", "7\n"),
        ("a[0]=7\na[.2]++;99\na[0]\n", "7\n"),
        ("a[0]=7\n++a[-.2];99\na[0]\n", "7\n"),
        ("x=-1\na[x++]=8;99\nx\n", "0\n"),
        ("x=0\na[-1]=(x=9);99\nx\n", "9\n"),
        ("x=0\na[-1]+=(x=9);99\nx\n", "0\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("bc <<'INPUT'\n{input}INPUT")).unwrap();
        assert_eq!(result.stdout, expected, "{input:?}");
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(result.stderr.lines().count(), 1, "{input:?}");
        assert!(
            result
                .stderr
                .ends_with("Array a subscript out of bounds.\n"),
            "{input:?}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn bc_array_subscripts_truncate_valid_fractions_and_accept_zero() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("bc <<'INPUT'\na[0.00]=7;a[1.9]=8;a[2]=9;a[0];a[1];a[1.9];a[2]\nINPUT")
        .unwrap();
    assert_eq!(result.stdout, "7\n8\n8\n9\n");
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn bc_array_subscripts_apply_increment_and_decrement_side_effects_once() {
    for (input, expected) in [
        ("i=0;a[i++]=5;a[i++]=7;i;a[0];a[1]", "2\n5\n7\n"),
        ("i=0;a[++i]=5;a[++i]=7;i;a[0];a[1];a[2]", "2\n0\n5\n7\n"),
        ("i=2;a[i--]=5;a[--i]=7;i;a[0];a[1];a[2]", "0\n7\n0\n5\n"),
        ("i=0;a[i++]+=5;a[i++]+=7;i;a[0];a[1]", "2\n5\n7\n"),
        ("i=0;a[i++]=i;i;a[0];a[1]", "1\n1\n0\n"),
        ("i=0;a[i++]+=i;i;a[0];a[1]", "1\n1\n0\n"),
        ("i=0;a[i++ + 1]=5;a[2*++i]=7;i;a[1];a[4]", "2\n5\n7\n"),
        ("i=0;a[i+++1]=5;a[i++-1]=7;i;a[0];a[1]", "2\n7\n5\n"),
        ("i=0;a[0]=5;a[1]=7;a[i++];a[++i-1];i", "5\n7\n2\n"),
        ("i=0;j[0]=1;a[j[i++]++]=5;i;j[0];a[1];a[2]", "1\n2\n5\n0\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("bc <<'INPUT'\n{input}\nINPUT"),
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
        assert_eq!(result.exit_code, 0, "{input}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{input}");
        assert_eq!(result.stderr, "", "{input}");
    }
}
