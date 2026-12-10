use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn yq_env_requires_nonempty_exported_values() {
    for mode in ["eval", "eval-all"] {
        for (setup, value) in [
            ("unset YQ_PARITY_VALUE; ", None),
            ("YQ_PARITY_VALUE=local; ", None),
            ("export YQ_PARITY_VALUE=''; ", None),
            ("YQ_PARITY_VALUE='' ", None),
            ("export YQ_PARITY_VALUE=' '; ", Some(" ")),
            ("YQ_PARITY_VALUE=' ' ", Some(" ")),
            ("export YQ_PARITY_VALUE=true; ", Some("true")),
            ("YQ_PARITY_VALUE=true ", Some("true")),
        ] {
            for function in ["env", "strenv"] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                // Whitespace must be accepted; YAML presentation is a separate concern.
                let suffix = if function == "env" && value == Some(" ") {
                    " | \"accepted\""
                } else {
                    ""
                };
                let command = format!("{setup}yq {mode} -n '{function}(YQ_PARITY_VALUE){suffix}'");
                let result = shell.exec(&command).unwrap();
                let expected = match (function, value) {
                    ("env", None) => (
                        1,
                        String::new(),
                        "Error: value for env variable 'YQ_PARITY_VALUE' not provided in env()\n"
                            .to_string(),
                    ),
                    ("env", Some(" ")) => (0, "accepted\n".to_string(), String::new()),
                    _ => (0, format!("{}\n", value.unwrap_or_default()), String::new()),
                };
                assert_eq!(
                    (result.exit_code, result.stdout, result.stderr),
                    expected,
                    "{command}"
                );
                assert!(!result.used_typescript_bridge, "{command}");
            }
        }
    }
}
