use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn archive_shell(fs: &MemoryVfs, prefix: &str) -> Shell {
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!(
            "mkdir billing old && printf PAID > billing/paid.csv && printf OLD > old/paid.csv && tar -cf accounts.tar {prefix}billing {prefix}old"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    shell
}

#[test]
fn tar_delete_preserves_descendants_when_recursion_is_disabled() {
    for prefix in ["", "./"] {
        for operand in ["billing", "billing/"] {
            for (options, retained) in [("--no-recursion", true), ("", false)] {
                let fs = MemoryVfs::new();
                let mut shell = archive_shell(&fs, prefix);
                let result = shell
                    .exec(&format!(
                        "tar --delete -f accounts.tar {options} {prefix}{operand}"
                    ))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{prefix} {operand} {options}: {result:?}"
                );
                assert_eq!(result.stderr, "");
                assert!(!result.used_typescript_bridge);
                let result = shell.exec("tar -tf accounts.tar").unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let expected = if retained {
                    format!("{prefix}billing/paid.csv\n{prefix}old/\n{prefix}old/paid.csv\n")
                } else {
                    format!("{prefix}old/\n{prefix}old/paid.csv\n")
                };
                assert_eq!(result.stdout, expected, "{prefix} {operand} {options}");
                let result = shell
                    .exec("mkdir restored && tar -xf accounts.tar -C restored")
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/restored/old/paid.csv",
                        &Default::default()
                    ))
                    .unwrap(),
                    b"OLD"
                );
                if retained {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/restored/billing/paid.csv",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"PAID"
                    );
                } else {
                    assert!(
                        stat_fuse_path(&fs.fuse(), b"/restored/billing", &Default::default())
                            .map(|stat| stat.metadata)
                            .is_err()
                    );
                }
            }
        }
    }
}

#[test]
fn tar_delete_applies_recursion_to_each_operand_including_file_lists() {
    for operands in [
        "billing",
        "-T names",
        "-Tnames",
        "--files-from names",
        "--files-from=names",
    ] {
        let fs = MemoryVfs::new();
        let mut shell = archive_shell(&fs, "");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/names",
            b"billing\n",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!(
                "tar --delete -f accounts.tar --no-recursion {operands} --recursion old"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        let result = shell
            .exec("tar -tf accounts.tar && tar -xOf accounts.tar billing/paid.csv")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "billing/paid.csv\nPAID");
    }
}

#[test]
fn tar_read_operations_do_not_select_descendants_without_recursion() {
    let fs = MemoryVfs::new();
    let mut shell = archive_shell(&fs, "");
    let result = shell
        .exec("tar -tf accounts.tar --no-recursion billing")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "billing/\n");
    let result = shell
        .exec("mkdir restored && tar -xf accounts.tar -C restored --no-recursion billing")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(
        stat_fuse_path(&fs.fuse(), b"/restored/billing", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
    assert!(
        stat_fuse_path(
            &fs.fuse(),
            b"/restored/billing/paid.csv",
            &Default::default()
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    let result = shell
        .exec("printf CHANGED > billing/paid.csv && tar -df accounts.tar --no-recursion billing")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
}

#[test]
fn tar_creation_preserves_the_recursion_setting_of_file_lists() {
    let fs = MemoryVfs::new();
    let mut shell = archive_shell(&fs, "");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/names",
        b"billing\n",
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("tar -cf selected.tar --no-recursion -T names --recursion old && mkdir restored && tar -xf selected.tar -C restored")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(
        stat_fuse_path(&fs.fuse(), b"/restored/billing", &Default::default())
            .map(|stat| stat.metadata)
            .is_ok()
    );
    assert!(
        stat_fuse_path(
            &fs.fuse(),
            b"/restored/billing/paid.csv",
            &Default::default()
        )
        .map(|stat| stat.metadata)
        .is_err()
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/restored/old/paid.csv",
            &Default::default()
        ))
        .unwrap(),
        b"OLD"
    );
}
