use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn wc_files0_preserves_empty_lists_and_records() {
    // Recorded GNU wc outputs, exercised entirely in memory.
    let cases: &[(&str, &str, &str, bool, &[usize])] = &[
        ("", "", "0", false, &[]),
        ("\0", "", "0", false, &[1]),
        ("\0a\0", "1 a\n", "1", true, &[1]),
        ("a\0\0", "1 a\n", "1", true, &[2]),
        ("a\0\0b\0", "1 a\n2 b\n", "3", true, &[2]),
        ("\0\0", "", "0", true, &[1, 2]),
        ("a\0\0\0b\0", "1 a\n2 b\n", "3", true, &[2, 3]),
        ("a\0", "1 a\n", "1", false, &[]),
        ("a", "1 a\n", "1", false, &[]),
        ("a\0b\0", "1 a\n2 b\n", "3", true, &[]),
        ("a\0b", "1 a\n2 b\n", "3", true, &[]),
    ];
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.exec("printf A > a; printf BC > b").unwrap();
    for &(list, rows, total, auto, errors) in cases {
        shell
            .exec(&format!("printf '{}' > list0", list.replace('\0', "\\0")))
            .unwrap();
        for source in ["list0", "-"] {
            for mode in ["auto", "never", "always", "only"] {
                let script = format!("wc -c --files0-from={source} --total={mode}");
                let input = if source == "-" { list } else { "unused stdin" };
                let result = shell
                    .exec_with_stream(&script, [Ok(input.as_bytes().to_vec())].into_iter())
                    .unwrap();
                let stdout = if mode == "only" {
                    format!("{total}\n")
                } else if mode == "always" || (mode == "auto" && auto) {
                    format!("{rows}{total} total\n")
                } else {
                    rows.to_string()
                };
                let stderr: String = errors
                    .iter()
                    .map(|position| {
                        format!("wc: {source}:{position}: invalid zero-length file name\n")
                    })
                    .collect();
                assert_eq!(
                    (result.exit_code, result.stdout, result.stderr),
                    (i32::from(!errors.is_empty()), stdout, stderr),
                    "{script}: {list:?}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    shell.exec("printf '' > list0").unwrap();
    let input = std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
        panic!("empty list must not read stdin")
    });
    let result = shell
        .exec_with_stream("wc -c --files0-from=list0", input)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    let result = shell
        .exec_with_stream("wc -c", [Ok(b"unused stdin".to_vec())].into_iter())
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "12\n", "")
    );
}
