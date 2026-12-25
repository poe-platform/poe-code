use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

const ELF32: &[u8] = include_bytes!("fixtures/strings-elf32.bin");
const ELF64: &[u8] = include_bytes!("fixtures/strings-elf64.bin");
const ALL: &str = "CODE_LOAD\nDATA_LOAD\nDEBUG_ONLY\n.text\n.data\n.debug_info\n.shstrtab\n";

fn shell(input: &[u8]) -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/obj",
        input,
        &Default::default(),
    ))
    .unwrap();
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (shell, fs)
}

#[test]
fn binary_target_scans_all_elf_sections_in_data_mode() {
    // Synthetic ELF32/64 fixtures and recorded GNU strings 2.44 output.
    // No host strings executable is invoked.
    for (input, target) in [(ELF32, "elf32-i386"), (ELF64, "elf64-x86-64")] {
        let (mut shell, fs) = shell(input);
        let before = fs.export_entries().unwrap();
        for (options, expected) in [
            ("-d -T binary".to_string(), ALL),
            ("-Tbinary -d".to_string(), ALL),
            ("--data --target=binary".to_string(), ALL),
            ("-a -T binary".to_string(), ALL),
            ("-d".to_string(), "CODE_LOAD\nDATA_LOAD\n"),
            (format!("-d -T {target}"), "CODE_LOAD\nDATA_LOAD\n"),
        ] {
            let result = shell
                .exec(&format!("LC_ALL=C TZ=UTC strings {options} obj"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{target}, {options}: {result:?}");
            assert_eq!(result.stdout, expected, "{target}, {options}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn binary_target_preserves_raw_bytes_offsets_and_operand_errors() {
    for input in [b"".as_slice(), b"\x7fELF\0RAW_DATA\0", b"\xffRAW_DATA\0"] {
        let (mut shell, _) = shell(input);
        let expected = shell.exec("strings -a -f -t x obj").unwrap();
        let actual = shell.exec("strings -d -T binary -f -t x obj").unwrap();
        assert_eq!(actual.exit_code, 0, "{actual:?}");
        assert_eq!(actual.stdout, expected.stdout);
        assert_eq!(actual.stderr, "");
        assert!(!actual.used_typescript_bridge);
    }
    let (mut shell, _) = shell(b"RAW_DATA\0");
    let invalid = shell.exec("strings -d -T unknown obj").unwrap();
    assert_eq!(invalid.exit_code, 1);
    assert_eq!(invalid.stdout, "");
    assert_eq!(invalid.stderr, "strings: unsupported target 'unknown'\n");

    let result = shell.exec("strings -d -T binary missing / obj").unwrap();
    assert_eq!(result.exit_code, 1);
    assert_eq!(result.stdout, "RAW_DATA\n");
    assert!(result.stderr.contains("ENOENT"));
    assert!(result.stderr.contains("EISDIR"));
    assert!(!result.used_typescript_bridge);
}

#[test]
fn binary_target_obeys_file_and_stream_limits() {
    for input in [ELF32, ELF64] {
        for operand in ["obj", ""] {
            for (max_input_bytes, max_output_bytes, error) in [
                (input.len(), ALL.len(), None),
                (input.len() - 1, ALL.len(), Some("maxInputBytes")),
                (input.len(), ALL.len() - 1, Some("maxOutputBytes")),
            ] {
                let (mut shell, _) = shell(input);
                shell.set_limits(ShellLimits {
                    max_input_bytes,
                    max_output_bytes,
                    ..Default::default()
                });
                let command = format!("strings -d -T binary {operand}");
                let result = if operand.is_empty() {
                    shell.exec_with_stream(&command, input.chunks(1).map(|b| Ok(b.to_vec())))
                } else {
                    shell.exec(&command)
                };
                if let Some(error) = error {
                    let actual = result.unwrap_err();
                    assert!(actual.contains(error), "{operand}: {actual}");
                } else {
                    let result = result.unwrap();
                    assert_eq!(result.exit_code, 0, "{result:?}");
                    assert_eq!(result.stdout, ALL);
                    assert_eq!(result.stderr, "");
                    assert!(!result.used_typescript_bridge);
                }
            }
        }
    }
}
