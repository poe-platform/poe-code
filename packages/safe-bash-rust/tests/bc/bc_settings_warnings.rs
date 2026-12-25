use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn bc_warns_for_negative_settings_and_continues_the_same_line() {
    // Recorded GNU bc behavior; warning wording and bytecode addresses may differ.
    for (program, expected, settings) in [
        ("scale=-1;scale;7/2", "0\n3\n", vec!["scale"]),
        ("ibase=-1;10;1+1", "2\n2\n", vec!["ibase"]),
        ("obase=-1;1+1", "10\n", vec!["obase"]),
        (
            "scale=-1;ibase=-1;obase=-1;1+1",
            "10\n",
            vec!["scale", "ibase", "obase"],
        ),
        ("scale=1;scale-=2;7/2", "3\n", vec!["scale"]),
        (
            "define f(){ibase=-1;return(7);}\nf();1+1",
            "7\n2\n",
            vec!["ibase"],
        ),
        ("scale=0;ibase=2;obase=2;1+1", "10\n", vec![]),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..ShellOptions::default()
            },
        );
        let result = shell
            .exec(&format!("bc <<'INPUT'\n{program}\nINPUT"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr.lines().count(), settings.len(), "{program}");
        for (warning, setting) in result.stderr.lines().zip(settings) {
            assert!(warning.contains("warning"), "{program}: {warning}");
            assert!(warning.contains(setting), "{program}: {warning}");
        }
        assert!(!result.used_typescript_bridge, "{program}");
    }
}
