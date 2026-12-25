use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_user_definitions_override_math_library_functions() {
    // Recorded GNU bc result: an explicit definition replaces the -l function.
    for (name, params, args) in [
        ("s", "x", "1"),
        ("c", "x", "1"),
        ("a", "x", "1"),
        ("l", "x", "1"),
        ("e", "x", "1"),
        ("j", "n,x", "0,1"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!(
                "printf %s 'define {name}({params}){{return(7)}}\n{name}({args})\n' | bc -l"
            ))
            .unwrap();
        assert!(!result.used_typescript_bridge, "{name}");
        assert_eq!(result.exit_code, 0, "{name}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{name}");
        assert_eq!(result.stdout, "7\n", "{name}");
    }
}

#[test]
fn bc_math_function_redefinitions_preserve_call_behavior() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec(
            "printf %s 's(0)\ndefine s(x){if(x>0)return(s(x-1));return(7)}\ny=0;s(++y);y\ndefine s(x){return(9)}\ns(1)\nsqrt(4)\n' | bc -l",
        )
        .unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "0\n7\n1\n9\n2.00000000000000000000\n");
}

#[test]
fn bc_calls_use_definitions_read_so_far() {
    for (program, expected) in [
        (
            "define f(){return(1);}\nf()\ndefine f(){return(2);}\nf()\n",
            "1\n2\n",
        ),
        (
            "define f(){return(1);}\ndefine g(){return(f());}\ng()\ndefine f(){return(2);}\ng()\n",
            "1\n2\n",
        ),
        (
            "define f(){\nif (1) {return(1);}\n}\nf(); define f(){return(2);} f()\n",
            "1\n2\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("printf %s '{program}' | bc"),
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
    }
}
