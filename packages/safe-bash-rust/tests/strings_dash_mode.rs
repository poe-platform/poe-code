use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const DATA: &str = "CODE_LOAD\nDATA_LOAD\n";
const ALL: &str = "CODE_LOAD\nDATA_LOAD\nDEBUG_ONLY\n.text\n.data\n.debug_info\n.shstrtab\n";
const ELFS: [&[u8]; 2] = [
    include_bytes!("fixtures/strings-dash-elf32.bin"),
    include_bytes!("fixtures/strings-dash-elf64.bin"),
];

fn shell(elf: &[u8]) -> Shell {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_stream(
            "cat > first; cp first second",
            [Ok(elf.to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    shell
}

#[test]
fn positional_dash_changes_only_subsequent_file_scans() {
    // Synthetic ELF32/ELF64 fixtures and recorded GNU binutils 2.44 output.
    // Options select the initial mode; each dash operand switches to full scans.
    for elf in ELFS {
        let mut shell = shell(elf);
        for (args, modes) in [
            ("-d first - second", vec![DATA, ALL]),
            ("-d first -- - second", vec![DATA, ALL]),
            ("first - -d second", vec![DATA, ALL]),
            ("- -d first second", vec![ALL, ALL]),
            ("-d first - - second -", vec![DATA, ALL]),
            ("-d first second -", vec![DATA, DATA]),
            ("-ad first second", vec![DATA, DATA]),
            ("-da first - second", vec![ALL, ALL]),
            ("--data first - second", vec![DATA, ALL]),
            ("-a first -d second", vec![DATA, DATA]),
            ("first second", vec![ALL, ALL]),
        ] {
            let result = shell
                .exec_with_stream(
                    &format!("LC_ALL=C TZ=UTC strings {args}"),
                    [Ok(b"STDIN_ONLY\0".to_vec())].into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{args}: {result:?}");
            assert_eq!(result.stdout, modes.concat(), "{args}, ELF{}", elf[4]);
            assert_eq!(result.stderr, "", "{args}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn dash_only_operands_still_require_a_file_and_no_operands_read_stdin() {
    let mut shell = shell(ELFS[0]);
    for args in ["-", "-d -", "-- - -", "- -d -"] {
        let result = shell.exec(&format!("strings {args}")).unwrap();
        assert_eq!(result.exit_code, 1, "{args}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("missing file operand after '-'"));
        assert!(!result.used_typescript_bridge);
    }
    let result = shell
        .exec_with_stream("strings -d", [Ok(b"STDIN_ONLY\0".to_vec())].into_iter())
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "STDIN_ONLY\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn missing_operand_does_not_lose_the_dash_transition() {
    for elf in ELFS {
        let result = shell(elf)
            .exec("strings -d first missing - second")
            .unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, format!("{DATA}{ALL}"));
        assert!(result.stderr.contains("ENOENT"), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn mixed_scan_modes_share_the_output_budget() {
    for elf in ELFS {
        for max_output_bytes in [DATA.len() + ALL.len(), DATA.len() + ALL.len() - 1] {
            let mut shell = shell(elf);
            shell.set_limits(ShellLimits {
                max_output_bytes,
                ..Default::default()
            });
            let result = shell.exec("strings -d first - second");
            if max_output_bytes == DATA.len() + ALL.len() {
                let result = result.unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, format!("{DATA}{ALL}"));
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
            } else {
                let error = result.unwrap_err();
                assert!(error.contains("maxOutputBytes"), "{error}");
            }
        }
    }
}
