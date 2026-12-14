use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csv_export_options_preserve_exact_filesystem_effects() {
    for (option, status, output, error) in [
        (
            "unknown=raw",
            1,
            "keep",
            "ssconvert: Invalid export option \"unknown\" for format Gnumeric_stf:stf_csv\n",
        ),
        ("format=raw", 0, "name,value\n\"a,b\",1.2\n", ""),
        ("\"format\" = \"raw\"", 0, "name,value\n\"a,b\",1.2\n", ""),
        (
            "format=\"raw\"unknown=raw",
            1,
            "keep",
            "ssconvert: Invalid export option \"unknown\" for format Gnumeric_stf:stf_csv\n",
        ),
        (
            "format=bogus",
            1,
            "keep",
            "ssconvert: Invalid value for option format: \"bogus\"\n",
        ),
        (
            "format=\"raw",
            1,
            "keep",
            "ssconvert: Quoted string not terminated\n",
        ),
        ("broken", 1, "keep", "ssconvert: Syntax error\n"),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let input = b"name,value\n\"a,b\",1.20\n";
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.csv",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/output.csv",
            b"keep",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let mut expected = fs.export_entries().unwrap();
        expected
            .iter_mut()
            .find(|entry| entry.path == "/output.csv")
            .unwrap()
            .data = output.as_bytes().into();
        let result = shell
            .exec(&format!(
                "ssconvert -T Gnumeric_stf:stf_csv -O '{option}' /input.csv /output.csv"
            ))
            .unwrap();
        assert_eq!(result.exit_code, status, "{option}: {}", result.stderr);
        assert_eq!(result.stdout, "", "{option}");
        assert_eq!(result.stderr, error, "{option}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.csv",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/output.csv",
                &Default::default()
            ))
            .unwrap(),
            output.as_bytes()
        );
        assert_eq!(fs.export_entries().unwrap(), expected, "{option}");
    }
}

#[test]
fn invalid_csv_options_do_not_publish_single_split_or_merged_outputs() {
    let invalid = "ssconvert: Invalid export option \"unknown\" for format Gnumeric_stf:stf_csv\n";
    for (options, error) in [
        ("-O unknown=raw", invalid),
        (
            "-Ounknown=raw",
            "Unknown option -Ounknown=raw\nRun 'ssconvert --help' to see a full list of available command line options.\n",
        ),
        ("--export-options=unknown=raw", invalid),
        ("-O format=raw -O unknown=raw", invalid),
    ] {
        for operands in [
            "/input.csv /output.csv",
            "-S /input.csv /output.csv",
            "-M /output.csv /input.csv /input.csv",
        ] {
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.csv",
                b"value\n1.20\n",
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/output.csv",
                b"keep",
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let before = fs.export_entries().unwrap();
            let result = shell
                .exec(&format!("ssconvert {options} {operands}"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{options} {operands}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, error);
            assert_eq!(fs.export_entries().unwrap(), before, "{options} {operands}");
        }
    }
}
