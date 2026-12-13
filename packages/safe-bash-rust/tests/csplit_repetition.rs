use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

#[test]
fn numeric_range_errors_preserve_repetition_context_and_partial_files() {
    // Input lines are six bytes each. The expected piece lengths
    // cover exhaustion before reading, during a cut, and after publishing it.
    let cases = [
        (0, "", "", Some(0), &[0][..]),
        (1, "", "", Some(0), &[1]),
        (2, "", "", Some(0), &[2]),
        (2, "", "'{0}'", Some(0), &[2]),
        (2, "", "'{1}'", Some(0), &[2]),
        (2, "", "'{*}'", Some(0), &[2]),
        (4, "", "'{1}'", Some(1), &[2, 2]),
        (5, "", "'{1}'", Some(1), &[2, 3]),
        (4, "", "'{*}'", Some(1), &[2, 2]),
        (5, "", "'{*}'", Some(1), &[2, 3]),
        (7, "", "'{2}'", Some(2), &[2, 3, 2]),
        (8, "", "'{2}'", Some(2), &[2, 3, 3]),
        (7, "", "'{*}'", Some(2), &[2, 3, 2]),
        (8, "", "'{*}'", Some(2), &[2, 3, 3]),
        (3, "--suppress-matched", "'{1}'", Some(1), &[2, 0]),
        (3, "--suppress-matched", "'{*}'", Some(1), &[2, 0]),
        (6, "--suppress-matched", "'{2}'", Some(2), &[2, 2, 0]),
        (6, "--suppress-matched", "'{*}'", Some(2), &[2, 2, 0]),
        (5, "", "", None, &[2, 3]),
        (5, "", "'{0}'", None, &[2, 3]),
        (8, "", "'{1}'", None, &[2, 3, 3]),
    ];
    for profile in ["memory", "mount", "overlay"] {
        for &(line_count, flags, repeat, failure, pieces) in &cases {
            for keep in ["", "-k"] {
                let memory = Arc::new(MemoryVfs::new().fuse());
                let fs: Arc<dyn FuseFileSystem> = match profile {
                    "memory" => memory,
                    "mount" => Arc::new(
                        MountFuse::new(vec![FuseMount {
                            path: "/".into(),
                            core: memory,
                            read_only: false,
                        }])
                        .unwrap(),
                    ),
                    "overlay" => Arc::new(
                        OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap(),
                    ),
                    _ => unreachable!(),
                };
                let mut shell = Shell::new(
                    fs,
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let input: String = (1..=line_count).map(|n| format!("line{n}\n")).collect();
                let setup = shell
                    .exec(&format!(
                        "mkdir /work; cd /work; umask 022; printf '{input}' >input"
                    ))
                    .unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
                let command = format!("csplit {flags} {keep} -f part input 3 {repeat}");
                let result = shell.exec(&command).unwrap();
                let stderr = match failure {
                    None => String::new(),
                    Some(0) => "csplit: '3': line number out of range\n".into(),
                    Some(rep) => {
                        format!("csplit: '3': line number out of range on repetition {rep}\n")
                    }
                };
                let stdout: String = pieces.iter().map(|n| format!("{}\n", n * 6)).collect();
                assert_eq!(
                    (result.exit_code, &result.stdout, &result.stderr),
                    (i32::from(failure.is_some()), &stdout, &stderr),
                    "{profile}, {line_count} lines, {command}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(shell.exec("cat input").unwrap().stdout, input);
                let mut listing = String::from("input\n");
                if keep == "-k" || failure.is_none() {
                    let mut first_line = 1;
                    for (index, &length) in pieces.iter().enumerate() {
                        let name = format!("part{index:02}");
                        listing.push_str(&format!("{name}\n"));
                        let bytes: String = (first_line..first_line + length)
                            .map(|n| format!("line{n}\n"))
                            .collect();
                        let file = shell
                            .exec(&format!("cat {name}; stat -c '%a %h' {name}"))
                            .unwrap();
                        assert_eq!(file.exit_code, 0, "{file:?}");
                        assert_eq!(file.stderr, "");
                        assert_eq!(file.stdout, format!("{bytes}644 1\n"));
                        first_line += length + usize::from(!flags.is_empty());
                    }
                }
                let files = shell.exec("ls -1A").unwrap();
                assert_eq!(files.exit_code, 0, "{files:?}");
                assert_eq!(
                    files.stdout, listing,
                    "{profile}, {line_count} lines, {command}"
                );
                assert_eq!(files.stderr, "");
            }
        }
    }
}
