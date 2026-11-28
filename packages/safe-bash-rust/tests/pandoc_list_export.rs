use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

fn export(source: &str, format: &str) -> String {
    let fs = MemoryVfs::new();
    fs.write_file("/procedure.md", source.as_bytes()).unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.clone()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let result = shell
        .exec(&format!(
            "pandoc -f markdown -t {format} procedure.md -o report.{format}"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "");
    String::from_utf8(fs.read_file(&format!("/report.{format}")).unwrap()).unwrap()
}

#[test]
fn rst_exports_numbered_payment_procedure() {
    assert_eq!(
        export("1. Verify invoice 42.\n2. Release payment 73.\n", "rst"),
        "1.  Verify invoice 42.\n\n2.  Release payment 73.\n"
    );
}

#[test]
fn latex_exports_numbered_payment_procedure() {
    assert_eq!(
        export("1. Verify invoice 42.\n2. Release payment 73.\n", "latex"),
        "\\begin{enumerate}\n\\item[1.] Verify invoice 42.\n\\item[2.] Release payment 73.\n\\end{enumerate}\n"
    );
}

#[test]
fn rst_preserves_nested_bullets_continuations_and_surrounding_blocks() {
    let source = "# Procedure\n\n3. Verify **invoice 42**.\n\n   Retain receipt.\n\n   - Account `A_1`.\n   - Release *payment 73*.\n\n4. Finish.\n\nAfter.\n";
    assert_eq!(
        export(source, "rst"),
        "Procedure\n=========\n\n3.  Verify **invoice 42**.\n\n    Retain receipt.\n\n    - Account ``A_1``.\n\n    - Release *payment 73*.\n\n4.  Finish.\n\nAfter.\n"
    );
}

#[test]
fn latex_preserves_nested_bullets_continuations_and_surrounding_blocks() {
    let source = "# Procedure\n\n3. Verify **invoice 42**.\n\n   Retain receipt.\n\n   - Account `A_1`.\n   - Release *payment 73*.\n\n4. Finish.\n\nAfter.\n";
    assert_eq!(
        export(source, "latex"),
        "\\section{Procedure}\n\n\\begin{enumerate}\n\\item[3.] Verify \\textbf{invoice 42}.\n\nRetain receipt.\n\n\\begin{itemize}\n\\item Account \\texttt{A\\_1}.\n\\item Release \\emph{payment 73}.\n\\end{itemize}\n\\item[4.] Finish.\n\\end{enumerate}\n\nAfter.\n"
    );
}

#[test]
fn exports_ordered_lists_nested_in_bullets() {
    let source = "- Before.\n\n  7. Invoice 42.\n  8. Payment 73.\n\n- After.\n";
    assert_eq!(
        export(source, "rst"),
        "- Before.\n\n  7.  Invoice 42.\n\n  8.  Payment 73.\n\n- After.\n"
    );
    assert_eq!(
        export(source, "latex"),
        "\\begin{itemize}\n\\item Before.\n\n\\begin{enumerate}\n\\item[7.] Invoice 42.\n\\item[8.] Payment 73.\n\\end{enumerate}\n\\item After.\n\\end{itemize}\n"
    );
}
