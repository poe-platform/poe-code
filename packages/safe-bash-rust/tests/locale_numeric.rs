use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

// Recorded GNU glibc 2.39 C-profile bytes; no host locale command is run.
const C_NUMERIC: [(&str, &str, &str); 6] = [
    ("decimal_point", ".", "decimal_point=\".\"\n"),
    ("thousands_sep", "", "thousands_sep=\"\"\n"),
    ("grouping", "-1", "grouping=-1\n"),
    (
        "numeric-decimal-point-wc",
        "46",
        "numeric-decimal-point-wc=46\n",
    ),
    (
        "numeric-thousands-sep-wc",
        "0",
        "numeric-thousands-sep-wc=0\n",
    ),
    (
        "numeric-codeset",
        "ANSI_X3.4-1968",
        "numeric-codeset=\"ANSI_X3.4-1968\"\n",
    ),
];

#[test]
fn c_numeric_category_and_every_keyword_match_recorded_bytes() {
    let mut shell = shell();
    for (flags, category, keywords) in [
        ("", false, false),
        ("-k", false, true),
        ("-c", true, false),
        ("-ck", true, true),
    ] {
        let values = C_NUMERIC.map(|(_, value, keyed)| {
            if keywords {
                keyed.to_owned()
            } else {
                format!("{value}\n")
            }
        });
        let mut queries = vec![("LC_NUMERIC", values.concat())];
        queries.extend(
            C_NUMERIC
                .iter()
                .zip(values)
                .map(|((key, _, _), value)| (*key, value)),
        );
        for (query, value) in queries {
            let source = format!("LC_ALL=C locale {flags} {query}");
            let result = shell.exec(&source).unwrap();
            let expected = if category {
                format!("LC_NUMERIC\n{value}")
            } else {
                value
            };
            assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{source}");
            assert_eq!(result.stderr, "", "{source}");
            assert_eq!(result.exit_code, 0, "{source}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn numeric_codeset_uses_numeric_locale_precedence() {
    let mut shell = shell();
    for (env, expected) in [
        ("LC_ALL=C LC_NUMERIC=C.UTF-8 LANG=C.UTF-8", "ANSI_X3.4-1968"),
        ("LC_ALL=POSIX LANG=C.UTF-8", "ANSI_X3.4-1968"),
        (
            "LC_ALL= LC_NUMERIC=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
            "ANSI_X3.4-1968",
        ),
        ("LC_ALL= LC_NUMERIC=C.UTF-8 LC_CTYPE=C LANG=C", "UTF-8"),
        ("LC_ALL= LC_NUMERIC= LANG=C", "ANSI_X3.4-1968"),
        ("LC_ALL= LC_NUMERIC= LANG=C.utf8", "UTF-8"),
    ] {
        let result = shell
            .exec(&format!("{env} locale numeric-codeset"))
            .unwrap();
        assert_eq!(result.stdout, format!("{expected}\n"), "{env}");
        assert_eq!(result.stderr, "", "{env}");
        assert_eq!(result.exit_code, 0, "{env}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn numeric_profiles_do_not_invent_c_values_for_other_locales() {
    let mut shell = shell();
    // The existing TS command's explicit virtual en_US.utf8 numeric profile.
    let result = shell
        .exec("LC_ALL=en_US.utf8 locale -k LC_NUMERIC")
        .unwrap();
    assert_eq!(
        result.stdout,
        "decimal_point=\".\"\nthousands_sep=\",\"\ngrouping=3\nnumeric-decimal-point-wc=46\nnumeric-thousands-sep-wc=44\nnumeric-codeset=\"UTF-8\"\n"
    );
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    for query in ["LC_NUMERIC", "decimal_point", "numeric-codeset"] {
        let result = shell
            .exec(&format!("LC_ALL=fr_FR.UTF-8 locale -k {query}"))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("unsupported LC_NUMERIC locale"));
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c_character_profile_remains_independent() {
    let result = shell()
        .exec("LC_ALL=C locale -k charmap mb_cur_max")
        .unwrap();
    assert_eq!(result.stdout, "charmap=\"ANSI_X3.4-1968\"\nmb_cur_max=1\n");
    assert_eq!(result.stderr, "");
    assert_eq!(result.exit_code, 0);
    assert!(!result.used_typescript_bridge);
}

#[test]
fn numeric_category_preserves_output_limits_and_cancellation() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 50,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -k LC_NUMERIC")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    let token = CancellationToken::new();
    token.cancel();
    assert_eq!(
        shell
            .exec_cancellable(
                "LC_ALL=C locale -k LC_NUMERIC",
                ExecOptions::default(),
                token
            )
            .unwrap_err(),
        "Execution aborted: cancelled"
    );
}
