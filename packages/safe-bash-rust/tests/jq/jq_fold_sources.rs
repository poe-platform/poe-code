use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn jq_fold_sources_match_recorded_jq_1_8_2_results() {
    for (filter, expected) in [
        ("[foreach .[] / .[] as $i (0; . + $i)]", "[1,3,3.5,4.5]\n"),
        ("[reduce .[] / .[] as $i (0; . + $i)]", "[4.5]\n"),
        ("[foreach .[] + .[] * 2 as $i (0; . + $i)]", "[3,7,12,18]\n"),
        ("[foreach .[] // 0 as $i (0; . + $i)]", "[1,3]\n"),
        ("[foreach (.[] | . + 1) as $i (0; . + $i)]", "[2,5]\n"),
        ("[reduce .[] + 1 as $i (0; . + $i) * 2]", "[10]\n"),
        (
            "[foreach reduce .[] / .[] as $j (0; . + $j) as $i (1; . * $i)]",
            "[4.5]\n",
        ),
        (
            "[foreach .[] / (.[] as $x | $x) as $i (0; . + $i)]",
            "[1,3,3.5,4.5]\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '[1,2]' | jq -c '{filter}'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{filter}"
        );
        assert_eq!(result.stdout, expected, "{filter}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn jq_fold_sources_require_parenthesized_pipes_and_commas() {
    for source in [".[] | . + 1", ".[], 3"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &format!("printf %s '[1,2]' | jq -c '[foreach {source} as $i (0; . + $i)]'"),
                ExecOptions::default(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 3, "{source}");
        assert!(
            result.stderr.contains("expected 'as'"),
            "{source}: {}",
            result.stderr
        );
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
    }
}
