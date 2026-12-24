use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn sort_legacy_posix_keys_and_literal_plus_filenames() {
    for (version, script, expected) in [
        (
            "199209",
            r"printf 'y k b\nz k a\n' | sort +1 -3",
            "z k a\ny k b\n",
        ),
        (
            "199209",
            r"printf 'y k b\nz k a\n' | sort +1 -2",
            "y k b\nz k a\n",
        ),
        (
            "199209",
            r"printf 'y k b\ny k a\nz k a\n' | sort +0 -0 -u",
            "y k b\nz k a\n",
        ),
        ("199209", r"printf 'za\nyb\n' | sort +0.1 -0.2", "za\nyb\n"),
        (
            "199209",
            r"printf 'y 10\nz 2\n' | sort +1bn -2",
            "z 2\ny 10\n",
        ),
        (
            "199209",
            r"printf 'y k b\nz k a\n' | sort +1",
            "z k a\ny k b\n",
        ),
        (
            "199209",
            r"printf 'y k b\nz k a\n' | sort -k2,3",
            "z k a\ny k b\n",
        ),
        ("200112", r"printf 'b\na\n' > +1; sort +1", "a\nb\n"),
        ("199209", r"printf 'b\na\n' > +; sort +", "a\nb\n"),
        ("199209", r"printf 'b\na\n' > +1x; sort +1x", "a\nb\n"),
        ("199209", r"printf 'b\na\n' > +1; sort -- +1", "a\nb\n"),
        ("199209", r"printf 'b\na\n' | sort -o +1; cat +1", "a\nb\n"),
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
                script,
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("_POSIX2_VERSION".into(), version.into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{script}");
        assert_eq!(result.stderr, "", "{script}");
    }
}
