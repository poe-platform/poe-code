use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecOptions, Shell};

#[test]
fn yq_branches_share_node_updates() {
    for (input, expression, expected) in [
        ("b: 0\n", "(.b += 1), .b", "{\"b\":1}\n1\n"),
        ("b: 0\n", "(.b |= . + 1), .b", "{\"b\":1}\n1\n"),
        ("b: 0\n", "(.b += 1) | .b", "1\n"),
        ("b: 0\n", "(.b = 5), .b", "{\"b\":5}\n5\n"),
        (
            "b: 4\n",
            "(.b *= 2), (.b -= 1), .b",
            "{\"b\":7}\n{\"b\":7}\n7\n",
        ),
        ("b: 0\n", ".b, (.b += 1) | .b", "1\n1\n"),
        (
            "child: {b: 3}\n",
            ".child.b, (.child = {\"b\":4}) | .child.b",
            "3\n4\n",
        ),
        ("b: 0\n", ".b, (. = {\"b\":2}) | .b", "0\n2\n"),
        ("a: [1,2]\n", ".a[0], (.a = [3]) | .a[0]", "1\n3\n"),
        ("b: 0\n", "{} | ((.b = 1), .b)", "{\"b\":1}\n1\n"),
        ("b: 0\n", "(.b += 1), (.b += 1) | .b", "{\"b\":2}\n2\n"),
        (
            "child: {b: 3}\n",
            "(.child | .b += 1), .child.b",
            "{\"b\":4}\n4\n",
        ),
        ("b: 0\n", "(.b + 1) as $x | (.b += 2) | $x", "1\n"),
        ("b: 0\n", ".b as $x | (.b += 1) | $x", "0\n"),
    ] {
        for mode in ["eval", "eval-all"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec_with_options(
                    &format!("yq {mode} -ojson -I0 '{expression}'"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{mode} {expression}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn yq_logical_rhs_observes_previous_mutations_and_writes_in_place() {
    for (expression, expected) in [
        (
            "(.flag or (.b += 1)), .b",
            "true\ntrue\ntrue\ntrue\n2\n12\n",
        ),
        ("(.flag and (.b += 1)), .b", "false\nfalse\n0\n10\n"),
    ] {
        for inplace in [false, true] {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.yml",
                b"flag: false\nb: 0\n---\nflag: false\nb: 10\n",
                &Default::default(),
            ))
            .unwrap();
            let command = if inplace {
                format!("yq ea -i -ojson -I0 '{expression}' /input.yml; cat /input.yml")
            } else {
                format!("yq ea -ojson -I0 '{expression}' /input.yml")
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn jq_assignment_keeps_comma_inputs_immutable() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec_with_options(
            "jq -c '(.b += 1), .b'",
            ExecOptions {
                stdin: Some("{\"b\":0}".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "{\"b\":1}\n0\n", "")
    );
}
