use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

fn fixture(literal: &str, sibling: &str) -> Shell {
    let fs = MemoryVfs::new();
    fs.write_file(&format!("/{literal}"), b"Selected invoice")
        .unwrap();
    fs.write_file(&format!("/{sibling}"), b"Different invoice")
        .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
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
        .exec("tar --delete -f accounts.tar './invoices[1]/'")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let result = shell.exec("tar tf accounts.tar").unwrap();
    assert_eq!(result.stdout, "invoices1/entry.csv\n");
}
