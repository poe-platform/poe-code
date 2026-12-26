use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn print_ignores_trailing_operands_and_preserves_aliases() {
    // Recorded Bash 5.3 output: -p lists once and ignores assignments and lookups.
    for (seed, script, stdout) in [
        (
            "alias a=old b=keep",
            "alias -p a=new new=value missing",
            "alias a='old'\nalias b='keep'\n",
        ),
        (":", "alias -p new=value", ""),
        (
            "set -o posix; alias a=old",
            "alias -p new=value",
            "alias a='old'\n",
        ),
        (
            "alias a=old b=keep",
            "alias -pp -p a",
            "alias a='old'\nalias b='keep'\n",
        ),
        (
            "alias 'a=$(printf unexpected)'",
            "alias -p -- 'a=$(printf changed)' missing",
            "alias a='$(printf unexpected)'\n",
        ),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec(seed).unwrap().exit_code, 0);
        let aliases = |shell: &Shell| {
            shell
                .env()
                .iter()
                .filter(|(key, _)| key.starts_with("\0alias__"))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect::<Vec<_>>()
        };
        let before = aliases(&shell);
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(aliases(&shell), before, "{script}");
    }
}

#[test]
fn invalid_alias_option_clusters_report_the_flag_and_preserve_aliases() {
    // Recorded Bash 5.3 diagnostic, with the reference script's prefix removed.
    for script in [
        "alias -px new=value",
        "alias -x new=value",
        "alias -ppxp a=new",
        "alias -p -px 'new=$(printf unexpected)'",
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, "", "{script}");
        assert_eq!(
            result.stderr,
            "alias: -x: invalid option\nalias: usage: alias [-p] [name[=value] ... ]\n",
            "{script}"
        );
        assert_eq!(result.exit_code, 2, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            [("a", "old"), ("b", "keep")],
            "{script}"
        );
    }
}

#[test]
fn ordinary_alias_operands_still_mutate_and_query() {
    let mut shell = shell();
    assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
    let result = shell.exec("alias a=new new=value a missing").unwrap();
    assert_eq!(result.stdout, "alias a='new'\n");
    assert_eq!(result.stderr, "alias: missing: not found\n");
    assert_eq!(result.exit_code, 1);
    assert!(!result.used_typescript_bridge);
    let result = shell.exec("alias").unwrap();
    assert_eq!(
        result.stdout,
        "alias a='new'\nalias b='keep'\nalias new='value'\n"
    );
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
}

#[test]
fn leading_equals_is_a_literal_lookup_and_later_operands_still_run() {
    // Recorded Bash 5.3 output, with the reference script's diagnostic prefix removed.
    for (script, stdout, state) in [
        (
            "alias '' =value a=v a",
            "alias a='v'\n",
            "alias a='v'\nalias b='keep'\n",
        ),
        (
            "alias '' =value empty= empty",
            "alias empty=''\n",
            "alias a='old'\nalias b='keep'\nalias empty=''\n",
        ),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, stdout);
        assert_eq!(
            result.stderr,
            "alias: : not found\nalias: =value: not found\n"
        );
        assert_eq!(result.exit_code, 1);
        assert!(!result.used_typescript_bridge);

        let result = shell.exec("alias").unwrap();
        assert_eq!(result.stdout, state);
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn lookup_and_assignment_preserve_literal_payloads() {
    let mut shell = shell();
    let result = shell
        .exec("alias '=value=$(printf unexpected)' 'a=$(printf unexpected)' a")
        .unwrap();
    assert_eq!(result.stdout, "alias a='$(printf unexpected)'\n");
    assert_eq!(
        result.stderr,
        "alias: =value=$(printf unexpected): not found\n"
    );
    assert_eq!(result.exit_code, 1);
    assert!(!result.used_typescript_bridge);
    assert_eq!(shell.exec("alias").unwrap().stdout, result.stdout);
}

#[test]
fn alias_names_preserve_carriage_returns() {
    // Recorded Bash 5.3 CR-name output, plus a literal-payload regression.
    for (value, stdout) in [
        ("value", "alias a\rb='value'\n"),
        (
            "$(printf unexpected)",
            "alias a\rb='$(printf unexpected)'\n",
        ),
    ] {
        let mut shell = shell();
        let result = shell.exec(&format!("alias 'a\rb={value}' 'a\rb'")).unwrap();
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes());
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.env().get("\0alias__a\rb").unwrap(), value);

        let result = shell.exec("alias").unwrap();
        assert_eq!(result.stdout.as_bytes(), stdout.as_bytes());
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}

#[test]
fn alias_names_still_reject_blanks_newlines_and_metacharacters() {
    for character in " \t\n/$`;|&()<>'\"\\".chars() {
        let mut shell = shell();
        let name = format!("a{character}b");
        let quoted = name.replace('\'', "'\\''");
        let result = shell
            .exec(&format!("alias '{quoted}=value' '{quoted}'"))
            .unwrap();
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("alias: `{name}': invalid alias name\nalias: {name}: not found\n")
        );
        assert_eq!(result.exit_code, 1);
        assert!(!result.used_typescript_bridge);
        assert!(!shell.env().keys().any(|key| key.starts_with("\0alias__")));
    }
}

#[test]
fn hyphen_leading_alias_names_print_option_terminators() {
    // Recorded Bash 5.3 output; alias payloads are stored and inspected, never run.
    for (seed, script, stdout, aliases) in [
        (
            ":",
            "alias -- -x=payload -=dash -x -",
            "alias -- -x='payload'\nalias -- -='dash'\n",
            &[("-", "dash"), ("-x", "payload")][..],
        ),
        (
            "alias -- --help=literal a=v",
            "alias -- --help a",
            "alias -- --help='literal'\nalias a='v'\n",
            &[("--help", "literal"), ("a", "v")][..],
        ),
    ] {
        let mut shell = shell();
        assert_eq!(shell.exec(seed).unwrap().exit_code, 0);
        let result = shell.exec(script).unwrap();
        assert_eq!(result.stdout, stdout, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            aliases,
            "{script}"
        );
    }
}

#[test]
fn hyphen_leading_alias_listing_preserves_quoted_payloads() {
    let mut shell = shell();
    let result = shell
        .exec(r#"alias -- '-x=it'\''s $(printf unexpected)' 'a=it'\''s $(printf unexpected)'"#)
        .unwrap();
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    for script in ["alias -- -x a", "alias", "alias -p"] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            result.stdout,
            "alias -- -x='it'\\''s $(printf unexpected)'\nalias a='it'\\''s $(printf unexpected)'\n",
            "{script}"
        );
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.exit_code, 0, "{script}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            [
                ("-x", "it's $(printf unexpected)"),
                ("a", "it's $(printf unexpected)")
            ],
            "{script}"
        );
    }
}

#[test]
fn invalid_alias_names_are_quoted_and_later_definitions_still_run() {
    // Recorded Bash 5.3 output, with the reference script's diagnostic prefix removed.
    for value in ["last", "$(printf unexpected)"] {
        let mut shell = shell();
        assert_eq!(shell.exec("alias a=old b=keep").unwrap().exit_code, 0);
        let result = shell
            .exec(&format!(
                "alias good=first 'bad name=no' 'bad/name=no' 'good={value}' good"
            ))
            .unwrap();
        assert_eq!(result.stdout, format!("alias good='{value}'\n"));
        assert_eq!(
            result.stderr,
            "alias: `bad name': invalid alias name\nalias: `bad/name': invalid alias name\n"
        );
        assert_eq!(result.exit_code, 1);
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            shell
                .env()
                .iter()
                .filter_map(|(key, value)| key
                    .strip_prefix("\0alias__")
                    .map(|name| (name, value.as_str())))
                .collect::<Vec<_>>(),
            [("a", "old"), ("b", "keep"), ("good", value)]
        );
    }
}

#[test]
fn alias_operands_preserve_cancellation_and_command_admission() {
    for script in [
        "alias -px new=value",
        "alias '' =value 'a\rb=value' 'a\rb'",
        "alias -p a=new new=value missing",
        "alias good=first 'bad name=no' 'bad/name=no' good=last good",
        "alias -- -x=payload -=dash -x -",
    ] {
        let mut shell = shell();
        let token = CancellationToken::new();
        token.cancel();
        assert_eq!(
            shell
                .exec_cancellable(script, ExecOptions::default(), token)
                .unwrap_err(),
            "Execution aborted: cancelled"
        );
        shell.set_limits(ShellLimits {
            max_commands: 0,
            ..Default::default()
        });
        assert_eq!(
            shell.exec(script).unwrap_err(),
            ShellLimits::limit_error("maxCommands", 0)
        );
        shell.set_limits(ShellLimits::default());
        let result = shell.exec("alias").unwrap();
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
    }
}
