use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

#[test]
fn yq_binary_operators_evaluate_empty_contexts_without_inventing_operands() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.yml",
        b"a: 1\n---\na: 2\n",
        &Default::default(),
    ))
    .unwrap();
    for mode in ["eval", "eval-all"] {
        for (body, expected) in [
            ("1 + 2", "3\n"),
            ("\"x\" + \"y\"", "\"xy\"\n"),
            ("1 - 2", "-1\n"),
            ("2 * 3", "6\n"),
            ("4 / 2", "2.0\n"),
            ("5 % 2", "1\n"),
            ("1 == 1", "true\n"),
            ("1 != 1", "false\n"),
            ("1 < 2", "true\n"),
            ("2 <= 2", "true\n"),
            ("2 > 1", "true\n"),
            ("2 >= 2", "true\n"),
            ("null // 3", "3\n"),
            ("false and (\"x\" - 1)", "false\n"),
            ("true or (\"x\" - 1)", "true\n"),
            (". + 1", ""),
            ("1 + .", ""),
            (". == null", ""),
            (". // 1", ""),
            (". or true", ""),
            (". and true", ""),
            (". + (\"x\" - 1)", ""),
            ("1 == .", "false\n"),
            ("1 < .", "false\n"),
            ("true and .", "false\n"),
            ("false or .", "false\n"),
            ("true or .", "true\n"),
            ("false and .", "false\n"),
        ] {
            let result = shell
                .exec(&format!(
                    "yq {mode} -ojson -I0 'select(false) | ({body})' /input.yml"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode} {body}: {result:?}");
            assert_eq!(
                result.stdout,
                expected.repeat(if mode == "eval" { 2 } else { 1 }),
                "{mode} {body}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
        for (expression, expected) in [
            ("$missing <= $missing", "true\n"),
            ("$missing < $missing", "false\n"),
            (
                "($missing <= $missing) | [filename,fileIndex,documentIndex]",
                "[\"\",0,0]\n",
            ),
        ] {
            let result = shell
                .exec(&format!("yq {mode} -ojson -I0 '{expression}' /input.yml"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                result.stdout,
                expected.repeat(if mode == "eval" { 2 } else { 1 })
            );
            assert_eq!(result.stderr, "");
        }
        for expression in ["($missing < .a)", "(.a < $missing)"] {
            let result = shell.exec(&format!("yq {mode} -ojson -I0 '{expression} | [filename,fileIndex,documentIndex]' /input.yml")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                result.stdout,
                "[\"/input.yml\",0,0]\n[\"/input.yml\",0,1]\n"
            );
            assert_eq!(result.stderr, "");
        }
    }
}
