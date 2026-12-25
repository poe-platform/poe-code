use super::*;
use crate::commands::{FileCommandInput, InputSource};
use std::cell::RefCell;

#[test]
fn information_options_stop_parsing_without_reading_or_allocating_input() {
    for (args, prefix) in [
        (vec!["--help", "--bad"], "Usage: col"),
        (vec!["--version", "--bad"], "col (safe-bash"),
        (vec!["--help", "file"], "Usage: col"),
        (vec!["--version", "file"], "col (safe-bash"),
        (vec!["--he", "--bad"], "Usage: col"),
        (vec!["--ver", "--bad"], "col (safe-bash"),
        (vec!["-bH?"], "Usage: col"),
        (vec!["-bV?"], "col (safe-bash"),
        (vec!["-HV"], "Usage: col"),
        (vec!["-VH"], "col (safe-bash"),
        (vec!["--version", "--help"], "col (safe-bash"),
        (vec!["--help", "--version"], "Usage: col"),
        (vec!["-H", "--", "--bad"], "Usage: col"),
        (vec!["-V", "--", "--bad"], "col (safe-bash"),
        (vec!["-H", "-l"], "Usage: col"),
        (vec!["-V", "-lbad"], "col (safe-bash"),
        (vec!["file", "--help", "--bad"], "Usage: col"),
        (vec!["file", "--version", "--bad"], "col (safe-bash"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 0,
                max_input_bytes: 0,
                ..Default::default()
            },
            None,
        );
        let chunks =
            RefCell::new(|_: &ExecutionBudget| panic!("information options must not pull input"));
        let result = run(
            &args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>(),
            CommandInput {
                text: &mut String::new(),
                file: Some(FileCommandInput {
                    position: &RefCell::default(),
                    unread: &RefCell::default(),
                    source: InputSource::Chunks(&chunks),
                    budget: &budget,
                }),
            },
            &BTreeMap::new(),
            &budget,
            &mut |_, text, outcome| {
                outcome.stdout.push_str(text);
                true
            },
        );
        assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
        assert!(result.stdout.starts_with(prefix), "{args:?}: {result:?}");
        assert_eq!(result.stderr, "", "{args:?}");
        assert!(budget.check_exceeded().is_ok(), "{args:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0, "{args:?}");
    }
}

#[test]
fn information_options_preserve_earlier_errors_and_end_of_options() {
    for (args, error) in [
        ("--bad --help", "unrecognized option '--bad'"),
        ("--bad --version", "unrecognized option '--bad'"),
        (
            "-?H",
            "invalid option -- '?'\nTry 'col --help' for more information.",
        ),
        (
            "-?V",
            "invalid option -- '?'\nTry 'col --help' for more information.",
        ),
        ("-lbad -H", "bad -l argument"),
        ("-lH", "bad -l argument"),
        ("-lV", "bad -l argument"),
        ("--lines --help", "bad -l argument"),
        (
            "--help=yes",
            "option '--help=yes' does not take an argument",
        ),
        (
            "--version=yes",
            "option '--version=yes' does not take an argument",
        ),
        ("-- --help", "unexpected operand"),
        ("-- --version", "unexpected operand"),
        ("-- -HV", "unexpected operand"),
    ] {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        let result = shell.exec(&format!("col {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "", "{args}");
        assert_eq!(result.stderr, format!("col: {error}\n"), "{args}");
    }
}

#[test]
fn information_output_keeps_the_callers_output_allowance() {
    for args in ["--help --bad", "--version --bad"] {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        let result = shell.exec(&format!("col {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        let bytes = result.stdout.len();
        shell.set_limits(ShellLimits {
            max_output_bytes: bytes,
            ..Default::default()
        });
        assert_eq!(
            shell.exec(&format!("col {args}")).unwrap().stdout,
            result.stdout
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: bytes - 1,
            ..Default::default()
        });
        assert!(
            shell
                .exec(&format!("col {args}"))
                .unwrap_err()
                .contains("maxOutputBytes")
        );
    }
}
