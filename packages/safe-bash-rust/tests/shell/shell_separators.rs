use safe_bash_rust::Shell;

#[test]
fn empty_commands_are_rejected_before_effects() {
    // Bash 5.3 audit expectations for direct input and $(); backtick and heredoc
    // continuation recorded with Bash 5.2. No external shell runs in these tests.
    for (source, code, stdout) in [
        ("printf begin; ; printf after", 2, ""),
        ("printf marker > marker; ; printf after", 2, ""),
        ("; printf after", 2, ""),
        ("(printf marker > marker; ;); printf after", 2, ""),
        ("if true; then printf marker > marker; ; fi", 2, ""),
        ("for i in a; ; do printf marker > marker; done", 2, ""),
        ("v=$(printf marker > marker; ;); printf after", 127, ""),
        ("v=`printf marker > marker; ;`; printf after", 0, "after"),
        (
            "cat <<EOF\n$(printf marker > marker; ;)\nEOF\nprintf after",
            0,
            "after",
        ),
        (
            "cat <<EOF\n`printf marker > marker; ;`\nEOF\nprintf after",
            0,
            "\nafter",
        ),
    ] {
        let (mut shell, storage) = Shell::with_memory_fs();
        let before = storage.export_entries().unwrap();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            storage.export_entries().unwrap(),
            before,
            "{source}: {result:?}"
        );
        assert_eq!(result.exit_code, code, "{source}: {result:?}");
        assert_eq!(result.stdout, stdout, "{source}: {result:?}");
        assert!(
            result.stderr.to_lowercase().contains("syntax error"),
            "{source}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn valid_separators_preserve_newlines_loops_and_case_terminators() {
    for (source, stdout) in [
        ("printf begin;\n\nprintf after", "beginafter"),
        ("printf begin;", "begin"),
        ("\n\n", ""),
        (
            "v=$(printf begin;\n\nprintf after); printf %s \"$v\"",
            "beginafter",
        ),
        ("for ((i=0; i<2; i++)); do printf %s \"$i\"; done", "01"),
        ("for i in a b;\n\ndo printf %s \"$i\"; done", "ab"),
        ("for ((;;)); do printf a; break; done", "a"),
        ("f()\n\n{ printf a; }; f", "a"),
        ("case a in a) printf a;; b) printf b;; esac", "a"),
        ("case a in a) printf a;& b) printf b;; esac", "ab"),
        ("case a in a) printf a;;& a) printf b;; esac", "ab"),
        ("case a in a) ;; esac", ""),
        ("case a in a) printf a;\n;; esac", "a"),
        ("case a in a) printf a; ;& b) printf b;; esac", "ab"),
        ("case a in a) printf a; ;;& a) printf b;; esac", "ab"),
        ("case a in a) printf a;\\\n; esac", "a"),
        ("case a in a) printf a;\\\n& b) printf b;; esac", "ab"),
        ("case a in a) printf a;;\\\n& a) printf b;; esac", "ab"),
        (
            "case a in a) case b in b) printf b;; esac; printf a;; esac",
            "ba",
        ),
        (
            "cat <<'EOF'\n$(printf marker > marker; ;)\nEOF",
            "$(printf marker > marker; ;)\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(source).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, stdout, ""),
            "{source}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn separated_semicolons_are_not_case_terminators() {
    for source in [
        "case a in a) printf marker > marker; ; esac",
        "case a in a) printf marker > marker; & esac",
        "case a in a) printf marker > marker; ; & esac",
        "case a in a) printf marker > marker;; ; esac",
        "case a in ; a) printf marker > marker;; esac",
    ] {
        let (mut shell, storage) = Shell::with_memory_fs();
        let before = storage.export_entries().unwrap();
        let result = shell.exec(source).unwrap();
        assert_eq!(result.exit_code, 2, "{source}: {result:?}");
        assert!(result.stdout.is_empty(), "{source}");
        assert!(!result.stderr.is_empty(), "{source}");
        assert_eq!(storage.export_entries().unwrap(), before, "{source}");
    }
}

#[test]
fn bash_command_and_file_modes_reject_empty_commands_before_effects() {
    for source in [
        "printf marker > marker; ; printf after",
        "v=$(printf marker > marker; ;); printf after",
    ] {
        for file_mode in [false, true] {
            let (mut shell, storage) = Shell::with_memory_fs();
            let command = if file_mode {
                assert_eq!(
                    shell
                        .exec(&format!("printf %s '{source}' > input.sh"))
                        .unwrap()
                        .exit_code,
                    0
                );
                "bash input.sh".to_string()
            } else {
                format!("bash -c '{source}'")
            };
            let before = storage.export_entries().unwrap();
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                result.exit_code,
                if !file_mode && source.contains("$(") {
                    127
                } else {
                    2
                },
                "{command}: {result:?}"
            );
            assert!(result.stdout.is_empty(), "{command}: {result:?}");
            assert!(
                result.stderr.to_lowercase().contains("syntax error"),
                "{command}: {result:?}"
            );
            assert_eq!(storage.export_entries().unwrap(), before, "{command}");
            assert!(!result.used_typescript_bridge);
        }
    }
}
