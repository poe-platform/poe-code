use safe_bash_rust::Shell;

#[test]
fn nounset_status_tracks_command_input_and_preserves_local_options() {
    for (source, status, stdout, prefix) in [
        ("f() { set -u; }; f; echo \"$missing\"", 127, "", "shell"),
        ("set -eu; echo \"$missing\"", 127, "", "shell"),
        (
            "f() { local -; set -u; echo \"$missing\"; }; f",
            127,
            "",
            "shell",
        ),
        ("(set -u; echo \"$missing\"); echo $?", 0, "1\n", "shell"),
        (
            "set -u; value=$(echo \"$missing\"); echo $?",
            0,
            "1\n",
            "shell",
        ),
        ("bash -uc 'echo \"$missing\"'", 127, "", "bash"),
        (
            "printf 'set -u; echo \"$missing\"\\n' | bash",
            1,
            "",
            "bash",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (
                status,
                stdout.into(),
                format!("{prefix}: line 1: missing: unbound variable\n")
            ),
            "{source}"
        );
    }

    for (body, status, stderr) in [
        ("set -n", 0, ""),
        (
            "set -u; echo \"$missing\"",
            127,
            "shell: line 1: missing: unbound variable\n",
        ),
        ("set +h; exit 3", 3, ""),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec(&format!("f() {{ local -; {body}; }}; f"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (status, "", stderr),
            "{body}"
        );
        let restored = shell
            .exec("[[ ! -o nounset && ! -o noexec && -o hashall ]] && echo restored")
            .unwrap();
        assert_eq!(
            (
                restored.exit_code,
                restored.stdout.as_str(),
                restored.stderr.as_str()
            ),
            (0, "restored\n", ""),
            "{body}"
        );
    }
}
