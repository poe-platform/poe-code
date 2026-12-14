use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};
use std::fmt::Write;

fn input(default: &str) -> Vec<u8> {
    let content = "/OC /Layer BDC 1 0 0 rg 20 30 60 40 re f EMC\n";
    let objects = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [7 0 R] /D << {default} /Order [(Layers) 7 0 R] /Locked [7 0 R] /RBGroups [[7 0 R]] >> /Configs [<< /Name (Alternate) /BaseState /OFF /ON [7 0 R] /Order [7 0 R] >>] >> >>"
        ),
        "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources 5 0 R /Contents 6 0 R >>"
            .into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources 5 0 R /Contents 6 0 R >>"
            .into(),
        "<< /Properties << /Layer 7 0 R /Membership 8 0 R >> >>".into(),
        format!(
            "<< /Length {} >>\nstream\n{content}endstream",
            content.len()
        ),
        "<< /Type /OCG /Name (Shared layer) >>".into(),
        "<< /Type /OCMD /OCGs [7 0 R] /P /AllOn /VE [/And 7 0 R [/Not 7 0 R]] >>".into(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer << /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn run(
    fs: &MemoryVfs,
    command: &str,
    budget: &ExecutionBudget,
) -> safe_bash_rust::shell::builtins::BuiltinOutcome {
    let mut words = command.split_whitespace();
    try_run_archive_command(
        words.next().unwrap(),
        &words.map(String::from).collect::<Vec<_>>(),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        budget,
    )
    .unwrap()
}
fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array: {value:?}")
    };
    value
}
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object.get("value").unwrap();
    }
    value
}

#[test]
fn selected_pages_share_layer_and_membership_identities_with_configurations() {
    for default in [
        "/BaseState /ON /OFF [7 0 R]",
        "/BaseState /OFF",
        "/BaseState /OFF /ON [7 0 R]",
    ] {
        for (selection, count) in [
            ("cat", 2),
            ("cat 1-2", 2),
            ("cat 2-1", 2),
            ("cat 1 1", 2),
            ("cat 2", 1),
            ("shuffle 1-2 2-1", 4),
        ] {
            let fs = MemoryVfs::new();
            let input = input(default);
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &input,
                &Default::default(),
            ))
            .unwrap();
            let budget = ExecutionBudget::default();
            let result = run(
                &fs,
                &format!("pdftk in.pdf {selection} output out.pdf"),
                &budget,
            );
            assert_eq!(result.exit_code, 0, "{selection}: {}", result.stderr);
            let report = run(
                &fs,
                "qpdf out.pdf --json --json-key=pages --json-key=qpdf",
                &budget,
            );
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let objects = &array(report.get("qpdf").unwrap())[1];
            let catalog = resolve(
                objects,
                objects
                    .get("trailer")
                    .unwrap()
                    .get("value")
                    .unwrap()
                    .get("/Root")
                    .unwrap(),
            );
            let properties = resolve(objects, catalog.get("/OCProperties").unwrap());
            let group = &array(resolve(objects, properties.get("/OCGs").unwrap()))[0];
            let config = resolve(objects, properties.get("/D").unwrap());
            assert_eq!(&array(config.get("/Order").unwrap())[1], group);
            assert_eq!(&array(config.get("/Locked").unwrap())[0], group);
            assert_eq!(
                &array(&array(config.get("/RBGroups").unwrap())[0])[0],
                group
            );
            let expected_state = if default.starts_with("/BaseState /ON") {
                "/ON"
            } else {
                "/OFF"
            };
            assert_eq!(text(config.get("/BaseState").unwrap()), expected_state);
            for key in ["/ON", "/OFF"] {
                if default.contains(&format!("{key} [")) {
                    assert_eq!(array(config.get(key).unwrap()), std::slice::from_ref(group));
                } else {
                    assert!(config.get(key).is_none());
                }
            }
            let alternate = resolve(
                objects,
                &array(resolve(objects, properties.get("/Configs").unwrap()))[0],
            );
            assert_eq!(text(alternate.get("/Name").unwrap()), "u:Alternate");
            assert_eq!(
                array(alternate.get("/ON").unwrap()),
                std::slice::from_ref(group)
            );
            assert_eq!(
                array(alternate.get("/Order").unwrap()),
                std::slice::from_ref(group)
            );
            let pages = array(report.get("pages").unwrap());
            assert_eq!(pages.len(), count);
            let mut membership = None;
            for page in pages {
                let page = resolve(objects, page.get("object").unwrap());
                let resources = resolve(objects, page.get("/Resources").unwrap());
                let properties = resolve(objects, resources.get("/Properties").unwrap());
                assert_eq!(
                    properties.get("/Layer").unwrap(),
                    group,
                    "{selection}: every page must use the catalog layer"
                );
                let reference = properties.get("/Membership").unwrap();
                assert_eq!(
                    membership.get_or_insert(reference),
                    &reference,
                    "shared OCMD"
                );
                let member = resolve(objects, reference);
                assert_eq!(
                    array(member.get("/OCGs").unwrap()),
                    std::slice::from_ref(group)
                );
                let ve = array(member.get("/VE").unwrap());
                assert_eq!(&ve[1], group);
                assert_eq!(&array(&ve[2])[1], group);
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn failed_layer_assembly_keeps_input_and_output_and_releases_memory() {
    let input = input("/BaseState /ON /OFF [7 0 R]");
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    for (memory, output, cancelled, selection) in [
        (0, 1 << 20, false, "cat"),
        (64 << 10, 1 << 20, false, "cat"),
        (64 << 20, 100, false, "cat"),
        (64 << 20, 1 << 20, true, "cat"),
        (64 << 20, 1 << 20, false, "cat 3"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = run(
            &fs,
            &format!("pdftk in.pdf {selection} output out.pdf"),
            &budget,
        );
        assert_ne!(
            result.exit_code, 0,
            "{memory}/{output}/{cancelled}/{selection}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
