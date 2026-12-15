use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftoppm/src/fixtures/cairo-levels.pdf");

#[test]
fn vector_outputs_use_the_exact_operand_and_preserve_other_files() {
    for format in ["pdf", "ps", "eps", "svg"] {
        for output in [
            "/out".to_owned(),
            format!("/out.{format}"),
            "/out.custom".to_owned(),
            format!("/out.{}", format.to_uppercase()),
            "-".to_owned(),
        ] {
            let fs = MemoryVfs::new().fuse();
            run_fuse_future(write_fuse_file(&fs, b"/in.pdf", INPUT, &Default::default())).unwrap();
            let mut names = vec![
                "/out".to_owned(),
                "/out.pdf".to_owned(),
                "/out.ps".to_owned(),
                "/out.eps".to_owned(),
                "/out.svg".to_owned(),
            ];
            if output != "-" && !names.contains(&output) {
                names.push(output.clone());
            }
            for name in &names {
                run_fuse_future(write_fuse_file(
                    &fs,
                    name.as_bytes(),
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
            }
            let args = [
                format!("-{format}"),
                "-f".into(),
                "1".into(),
                "-l".into(),
                "1".into(),
                "-r".into(),
                "72".into(),
                "/in.pdf".into(),
                output.clone(),
            ];
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                "pdftocairo",
                &args,
                "",
                "/",
                &Default::default(),
                &fs,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{format} {output}: {}", result.stderr);
            assert!(result.stderr.is_empty());
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            for name in &names {
                let bytes =
                    run_fuse_future(read_fuse_file(&fs, name.as_bytes(), &Default::default()))
                        .unwrap();
                if name == &output {
                    assert!(bytes.len() > 4, "{format} {output} was not replaced");
                    let text = String::from_utf8_lossy(&bytes);
                    assert!(text.contains(match format {
                        "pdf" => "%PDF-",
                        "svg" => "<svg",
                        _ => "%%EOF",
                    }));
                } else {
                    assert_eq!(bytes, b"KEEP", "changed {name}");
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/in.pdf", &Default::default())).unwrap(),
                INPUT
            );
            if output == "-" {
                assert!(!result.stdout.is_empty());
            } else {
                assert!(result.stdout.is_empty());
            }
        }
    }
}

#[test]
fn vector_defaults_and_raster_prefixes_keep_their_names() {
    for (command, flags, output, expected) in [
        ("pdftocairo", vec!["-pdf"], None, "/out.pdf"),
        ("pdftocairo", vec!["-ps"], None, "/input.bin.ps"),
        ("pdftocairo", vec!["-eps"], None, "/input.bin.eps"),
        ("pdftocairo", vec!["-svg"], None, "/input.bin.svg"),
        ("pdftocairo", vec!["-png"], Some("/out"), "/out-1.png"),
        (
            "pdftocairo",
            vec!["-png", "-singlefile"],
            Some("/out"),
            "/out.png",
        ),
        (
            "pdftoppm",
            vec!["-svg", "-singlefile"],
            Some("/out"),
            "/out.svg",
        ),
    ] {
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/input.bin",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let args = flags
            .into_iter()
            .chain(["-r", "72", "/input.bin"])
            .chain(output)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let budget = ExecutionBudget::default();
        let result =
            try_run_archive_command(command, &args, "", "/", &Default::default(), &fs, &budget)
                .unwrap();
        assert_eq!(result.exit_code, 0, "{command} {args:?}: {}", result.stderr);
        assert!(
            run_fuse_future(read_fuse_file(
                &fs,
                expected.as_bytes(),
                &Default::default()
            ))
            .unwrap()
            .len()
                > 4
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
