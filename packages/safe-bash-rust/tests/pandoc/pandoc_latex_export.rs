use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn latex_export_writes_revenue_cells_as_a_parseable_table() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let result = shell
        .exec("printf %s '| Col_A | Col_B |\n|:------|------:|\n| North | 185 |\n| West | 94 |\n\n: Quarterly revenue\n' > source.md\npandoc -f markdown -t latex -o result.latex source.md")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "");
    let latex = String::from_utf8(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/result.latex",
            &Default::default(),
        ))
        .unwrap(),
    )
    .unwrap();
    for expected in [
        r"Col\_A & Col\_B",
        "North & 185",
        "West & 94",
        "Quarterly revenue",
    ] {
        assert!(latex.contains(expected), "missing {expected}: {latex}");
    }
    let parsed = shell
        .exec(r#"pandoc -f latex -t json result.latex | jq -c '[.blocks[]|select(.t=="Table")|{align: [.c[2][][0].t], rows: [.c[4][0][3][][1]|map([.[4][]|..|objects|select(.t?=="Str")|.c])]}]'"#)
        .unwrap();
    assert_eq!(parsed.exit_code, 0, "{parsed:?}");
    assert_eq!(parsed.stderr, "");
    assert_eq!(
        parsed.stdout,
        "[{\"align\":[\"AlignLeft\",\"AlignRight\"],\"rows\":[[[\"Col_A\"],[\"Col_B\"]],[[\"North\"],[\"185\"]],[[\"West\"],[\"94\"]]]}]\n"
    );
}

#[test]
fn latex_export_preserves_empty_cells_inline_formatting_and_literal_delimiters() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec_with_options(
            "pandoc -f markdown -t latex",
            ExecOptions {
                stdin: Some("Before\n\n| Label | Rate | Other |\n|---|:---:|---:|\n| **A & B** | 50% | |\n| | *C_D* | `x_y&#$%{}~^` |\n\nAfter\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(
        result.stdout,
        "Before\n\n\\begin{tabular}{lcr}\nLabel & Rate & Other \\\\\n\\textbf{A \\& B} & 50\\% &  \\\\\n & \\emph{C\\_D} & \\texttt{x\\_y\\&\\#\\$\\%\\{\\}\\textasciitilde{}\\textasciicircum{}} \\\\\n\\end{tabular}\n\nAfter\n"
    );
}
