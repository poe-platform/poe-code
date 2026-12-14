use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(literal: &str, sibling: &str) -> Shell {
    let fs = MemoryVfs::new();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = &format!("/{literal}");
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"Selected invoice",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    run_fuse_future(async {
        let fixture_fs = fs.fuse();
        let fixture_path = &format!("/{sibling}");
        mkdir_fuse_path(
            &fixture_fs,
            dirname_posix_path(fixture_path).as_bytes(),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        )
        .await?;
        write_fuse_file(
            &fixture_fs,
            fixture_path.as_bytes(),
            b"Different invoice",
            &Default::default(),
        )
        .await
    })
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let result = shell
        .exec(&format!("tar cf accounts.tar '{literal}' '{sibling}'"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    shell
}

#[test]
fn tar_delete_literal_names_preserves_other_invoice_contents() {
    for literal in ["invoice[1].csv", "invoice?.csv", "invoice*.csv"] {
        for options in ["", "--no-wildcards", "--wildcards --no-wildcards"] {
            let mut shell = fixture(literal, "invoice1.csv");
            let result = shell
                .exec(&format!(
                    "tar --delete {options} -f accounts.tar '{literal}'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{literal} {options}: {result:?}");
            let result = shell.exec("tar tf accounts.tar").unwrap();
            assert_eq!(result.stdout, "invoice1.csv\n", "{literal} {options}");
            let result = shell.exec("tar xOf accounts.tar invoice1.csv").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "Different invoice");
        }
    }
}

#[test]
fn tar_read_operations_select_only_literal_member() {
    let mut shell = fixture("invoice[1].csv", "invoice1.csv");
    for (operation, expected) in [("tf", "invoice[1].csv\n"), ("xOf", "Selected invoice")] {
        let result = shell
            .exec(&format!("tar {operation} accounts.tar 'invoice[1].csv'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
}

#[test]
fn tar_explicit_wildcards_still_select_matching_members() {
    let mut shell = fixture("invoice[1].csv", "invoice1.csv");
    let result = shell
        .exec("tar --delete --wildcards -f accounts.tar 'invoice[1].csv'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("tar tf accounts.tar").unwrap();
    assert_eq!(result.stdout, "invoice[1].csv\n");
}

#[test]
fn tar_literal_directory_selects_descendants_without_matching_sibling() {
    let mut shell = fixture("invoices[1]/entry.csv", "invoices1/entry.csv");
    let result = shell
        .exec("tar --delete -f accounts.tar 'invoices[1]/'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("tar tf accounts.tar").unwrap();
    assert_eq!(result.stdout, "invoices1/entry.csv\n");
}

#[test]
fn tar_delete_preserves_distinct_dot_prefixed_members() {
    for (selected, remaining, contents) in [
        ("receipt.txt", "./receipt.txt", "Archived receipt"),
        ("./receipt.txt", "receipt.txt", "Current receipt"),
        ("receipts", "./receipts/receipt.txt", "Archived receipt"),
        ("./receipts", "receipts/receipt.txt", "Current receipt"),
    ] {
        for options in ["", "--wildcards", "--occurrence=1"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let name = if selected.ends_with(".txt") {
                "receipt.txt"
            } else {
                "receipts/receipt.txt"
            };
            run_fuse_future(mkdir_fuse_path(
                &fs.fuse(),
                b"/receipts",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = &format!("/{name}");
                mkdir_fuse_path(
                    &fixture_fs,
                    dirname_posix_path(fixture_path).as_bytes(),
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                )
                .await?;
                write_fuse_file(
                    &fixture_fs,
                    fixture_path.as_bytes(),
                    b"Archived receipt",
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            let result = shell
                .exec(&format!("tar cf accounts.tar ./{name}"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            run_fuse_future(async {
                let fixture_fs = fs.fuse();
                let fixture_path = &format!("/{name}");
                mkdir_fuse_path(
                    &fixture_fs,
                    dirname_posix_path(fixture_path).as_bytes(),
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                )
                .await?;
                write_fuse_file(
                    &fixture_fs,
                    fixture_path.as_bytes(),
                    b"Current receipt",
                    &Default::default(),
                )
                .await
            })
            .unwrap();
            let result = shell.exec(&format!("tar rf accounts.tar {name}")).unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let operand = if options == "--wildcards" && !selected.ends_with(".txt") {
                format!("{selected}/*")
            } else {
                selected.to_owned()
            };
            let result = shell
                .exec(&format!(
                    "tar --delete {options} -f accounts.tar '{operand}'"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{selected} {options}: {result:?}");
            let result = shell.exec("tar tf accounts.tar").unwrap();
            assert_eq!(
                result.stdout,
                format!("{remaining}\n"),
                "{selected} {options}"
            );
            let result = shell.exec("tar xOf accounts.tar").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, contents, "{selected} {options}");
        }
    }
}
