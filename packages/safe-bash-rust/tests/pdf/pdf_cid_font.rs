use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};
use std::collections::BTreeMap;
const PDF: &[u8] = include_bytes!("../fixtures/cid-truetype.pdf");
fn field(case: &Value, key: &str) -> String {
    let Some(Value::String(s)) = case.get(key) else {
        return String::new();
    };
    String::from_utf16(s).unwrap()
}

#[test]
fn identity_h_embedded_truetype_public_commands() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/cid-font-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for command in ["pdftoppm", "pdftocairo"] {
        let mut outputs = BTreeMap::new();
        for case in &cases {
            let name = field(case, "name");
            let mut bytes = PDF.to_vec();
            bytes.extend_from_slice(field(case, "update").as_bytes());
            let fs = MemoryVfs::new();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &bytes,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/page.png",
                b"existing",
                &Default::default(),
            ))
            .unwrap();
            let args =
                ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            let png = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default(),
            ))
            .unwrap();
            if field(case, "expected") == "error" {
                assert_ne!(result.exit_code, 0, "{command} {name}");
                if name == "distinct-font-budget" {
                    assert!(
                        result.stderr.contains("working-memory byte limit"),
                        "{}",
                        result.stderr
                    );
                }
                assert_eq!(png, b"existing", "{command} {name}");
            } else {
                assert_eq!(result.exit_code, 0, "{command} {name}: {}", result.stderr);
                if field(case, "expected") == "visible" {
                    assert!(png.len() > 300, "{command} {name}");
                }
                let same = field(case, "same");
                if !same.is_empty() {
                    assert_eq!(&png, outputs.get(&same).unwrap(), "{command} {name}");
                }
                outputs.insert(name, png);
            }
        }
    }
}

#[test]
fn raster_commands_honor_explicit_font_memory_and_release_reservations() {
    let Value::Array(cases) = json::parse(
        include_bytes!("../fixtures/cid-font-cases.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    for command in ["pdftoppm", "pdftocairo"] {
        let mut expected = None;
        for name in [
            "distinct-font-budget",
            "identity",
            "shared-font-aliases",
            "distinct-fonts",
        ] {
            let case = cases
                .iter()
                .find(|case| field(case, "name") == name)
                .unwrap();
            let mut input = PDF.to_vec();
            input.extend_from_slice(field(case, "update").as_bytes());
            // The scope retains decoder working allocations until return, so 32
            // distinct fonts exceed the default 64 MiB; 128 MiB admits all work.
            for maximum in [128 * 1024 * 1024, 64 * 1024 * 1024, 16 * 1024 * 1024, 0] {
                let fs = MemoryVfs::new();
                for (path, bytes) in [
                    (b"/input.pdf".as_slice(), input.as_slice()),
                    (b"/page.png", b"existing"),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let budget = ExecutionBudget::new(
                    ShellLimits {
                        max_memory_bytes: maximum,
                        ..Default::default()
                    },
                    None,
                );
                let args =
                    ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
                let result = try_run_archive_command(
                    command,
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &budget,
                )
                .unwrap();
                let png = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default(),
                ))
                .unwrap();
                assert_eq!(
                    budget.alloc_guard.current_bytes(),
                    0,
                    "{command} {name} {maximum}"
                );
                if maximum == 0 || (name == "distinct-font-budget" && maximum <= 64 * 1024 * 1024) {
                    assert_ne!(result.exit_code, 0, "{command} {name} {maximum}");
                    assert!(
                        result.stderr.contains("working-memory byte limit"),
                        "{command} {name} {maximum}: {}",
                        result.stderr
                    );
                    assert!(result.stdout.is_empty());
                    assert_eq!(png, b"existing", "{command} {name} {maximum}");
                } else {
                    assert_eq!(
                        result.exit_code, 0,
                        "{command} {name} {maximum}: {}",
                        result.stderr
                    );
                    assert_eq!(
                        &png,
                        expected.get_or_insert_with(|| png.clone()),
                        "{command} {name} {maximum}"
                    );
                }
            }
        }
        // Existing reservations share the same allowance; failed, repeated and
        // cancelled calls must leave it and the destination intact.
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            PDF,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/page.png",
            b"existing",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 16 * 1024 * 1024,
                ..Default::default()
            },
            None,
        );
        let held = budget.alloc_guard.scope();
        let reserved = budget.limits.max_memory_bytes - 1024;
        held.reserve(reserved).unwrap();
        let args = ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
        let failed = try_run_archive_command(
            command,
            &args,
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(failed.exit_code, 0, "{command}");
        assert!(
            failed.stderr.contains("working-memory byte limit"),
            "{}",
            failed.stderr
        );
        assert_eq!(budget.alloc_guard.current_bytes(), reserved);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default()
            ))
            .unwrap(),
            b"existing"
        );
        drop(held);
        for cancelled in [false, false, true] {
            if cancelled {
                budget.cancel_token.cancel();
            }
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                !cancelled,
                "{command}: {}",
                result.stderr
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                *expected.as_ref().unwrap()
            );
        }
    }
}
