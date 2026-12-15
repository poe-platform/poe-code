use super::{PageSource, Value, write_objects};
use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn fixture(default: &str) -> Vec<u8> {
    use mcp_protocol_rust::json;
    let json::Value::Array(items) = json::parse(
        include_bytes!("../../../../tests/fixtures/media/optional-content-merge.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let bodies: Vec<Vec<u8>> = items
        .iter()
        .map(|item| {
            let json::Value::String(text) = item else {
                panic!()
            };
            String::from_utf16(text)
                .unwrap()
                .replace("/BaseState /ON /OFF [5 0 R]", default)
                .into_bytes()
        })
        .collect();
    write_objects("1.7", &bodies, 65536).unwrap()
}
fn array<'a>(source: &mut PageSource<'a>, value: &Value<'a>, key: &[u8]) -> Vec<Value<'a>> {
    let Value::Array(items) = source.objects.resolve(value.get(key).unwrap()).unwrap() else {
        panic!()
    };
    items
}
#[test]
fn optional_content_merge_commands_preserve_occurrence_states() {
    for command in [
        "qpdf a.pdf --pages . 1 b.pdf 1 -- out.pdf",
        "qpdf --empty --pages a.pdf 1 b.pdf 1 -- out.pdf",
        "qpdf --empty --pages a.pdf 1 a.pdf 1 -- out.pdf",
        "pdfunite a.pdf b.pdf out.pdf",
        "pdftk a.pdf b.pdf cat output out.pdf",
        "pdftk a.pdf b.pdf shuffle output out.pdf",
    ] {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        shell.exec("cd /").unwrap();
        for (path, bytes) in [
            (b"/a.pdf".as_slice(), fixture("/BaseState /ON /OFF [5 0 R]")),
            (b"/b.pdf", fixture("/BaseState /OFF")),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                path,
                &bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        let bytes = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            &Default::default(),
        ))
        .unwrap();
        let mut source = PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
        let props = source
            .objects
            .resolve(&source.catalog.get(b"OCProperties").unwrap().clone())
            .unwrap();
        let groups = array(&mut source, &props, b"OCGs");
        assert_eq!(groups.len(), 2, "{command}");
        assert_ne!(groups[0].reference(), groups[1].reference());
        let defaults = source.objects.resolve(props.get(b"D").unwrap()).unwrap();
        let off = array(&mut source, &defaults, b"OFF");
        assert_eq!(
            off.iter().map(Value::reference).collect::<Vec<_>>(),
            groups.iter().map(Value::reference).collect::<Vec<_>>(),
            "{command}"
        );
        let configs = array(&mut source, &props, b"Configs");
        assert_eq!(configs.len(), 2);
        for (i, page) in source.pages.clone().iter().enumerate() {
            let page = source.objects.object(*page).unwrap().0;
            let resources = source
                .objects
                .resolve(page.get(b"Resources").unwrap())
                .unwrap();
            let properties = source
                .objects
                .resolve(resources.get(b"Properties").unwrap())
                .unwrap();
            assert_eq!(
                properties.get(b"Layer").unwrap().reference(),
                groups[i].reference()
            );
            let membership = source
                .objects
                .resolve(properties.get(b"Membership").unwrap())
                .unwrap();
            assert_eq!(
                array(&mut source, &membership, b"VE")[1].reference(),
                groups[i].reference()
            );
            let config = source.objects.resolve(&configs[i]).unwrap();
            assert_eq!(
                config.get(b"BaseState").and_then(Value::word),
                Some(b"/Unchanged".as_slice())
            );
            assert_eq!(
                array(&mut source, &config, b"ON")[0].reference(),
                groups[i].reference()
            );
        }
    }
}

#[test]
fn optional_content_merge_visible_and_failure_controls() {
    use crate::commands::archive::try_run_archive_command;
    use crate::{ExecutionBudget, ShellLimits};
    for (default, memory, output, cancelled, success) in [
        (
            "/BaseState /OFF /ON [5 0 R]",
            64 << 20,
            1 << 20,
            false,
            true,
        ),
        ("/BaseState /ON /AS []", 64 << 20, 1 << 20, false, false),
        ("/BaseState /Unchanged", 64 << 20, 1 << 20, false, false),
        (
            "/BaseState /ON /Intent /Design",
            64 << 20,
            1 << 20,
            false,
            false,
        ),
        (
            "/BaseState /ON /ON [5 0 R] /OFF [5 0 R]",
            64 << 20,
            1 << 20,
            false,
            false,
        ),
        ("/BaseState /OFF", 0, 1 << 20, false, false),
        ("/BaseState /OFF", 64 << 20, 100, false, false),
        ("/BaseState /OFF", 64 << 20, 1 << 20, true, false),
    ] {
        let (shell, _) = crate::Shell::with_memory_fs();
        let first = fixture("/BaseState /ON /OFF [5 0 R]");
        let second = fixture(default);
        for (path, bytes) in [
            (b"/a.pdf".as_slice(), first.as_slice()),
            (b"/b.pdf", second.as_slice()),
            (b"/out.pdf", b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                shell.fs().as_ref(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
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
        let result = try_run_archive_command(
            "pdfunite",
            &["a.pdf".into(), "b.pdf".into(), "out.pdf".into()],
            "",
            "/",
            &Default::default(),
            shell.fs().as_ref(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            success,
            "{default}: {}",
            result.stderr
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let bytes = run_fuse_future(read_fuse_file(
            shell.fs().as_ref(),
            b"/out.pdf",
            &Default::default(),
        ))
        .unwrap();
        if success {
            let mut source =
                PageSource::open(&bytes, "", false, None, &Default::default(), None).unwrap();
            let props = source
                .objects
                .resolve(&source.catalog.get(b"OCProperties").unwrap().clone())
                .unwrap();
            let groups = array(&mut source, &props, b"OCGs");
            let defaults = source.objects.resolve(props.get(b"D").unwrap()).unwrap();
            assert_eq!(
                array(&mut source, &defaults, b"OFF")[0].reference(),
                groups[0].reference()
            );
            assert_eq!(
                array(&mut source, &defaults, b"ON")[0].reference(),
                groups[1].reference()
            );
        } else {
            assert_eq!(bytes, b"KEEP");
        }
        for (path, expected) in [(b"/a.pdf".as_slice(), first), (b"/b.pdf", second)] {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    shell.fs().as_ref(),
                    path,
                    &Default::default()
                ))
                .unwrap(),
                expected
            );
        }
    }
}
