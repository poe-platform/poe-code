use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

fn pdf(content: &str, state: &str, form: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 60] /Contents 4 0 R /Resources << /ExtGState << /G << {state} >> /Empty << >> >> /XObject << /Fm 5 0 R >> >> >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
        format!(
            "<< /Type /XObject /Subtype /Form /BBox [0 0 80 60] /Resources << /ExtGState << /G << /LW 9 /D [[2 3] 1] /LC 1 >> >> >> /Length {} >>\nstream\n{form}\nendstream",
            form.len()
        ),
        "6".to_owned(),
        "[8 0 R 4]".to_owned(),
        "4".to_owned(),
        "[7 0 R 0]".to_owned(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", i + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(
        format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
    );
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objects.len() + 1
        )
        .as_bytes(),
    );
    pdf
}

fn render(command: &str, input: &[u8]) -> (i32, Vec<u8>) {
    let fs = MemoryVfs::new();
    for (path, data) in [
        (b"/input.pdf".as_slice(), input),
        (b"/page.png", b"existing".as_slice()),
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
    }
    let budget = ExecutionBudget::new(Default::default(), None);
    let result = try_run_archive_command(
        command,
        &["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    let output = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.png",
        &Default::default(),
    ))
    .unwrap();
    if result.exit_code != 0 {
        assert_eq!(output, b"existing", "{command}: {}", result.stderr);
    }
    (result.exit_code, output)
}

const PATH: &str = "10 10 m 35 50 l 40 10 l S 50 20 m 70 20 l S";

#[test]
fn extgstate_stroke_matches_direct_operators() {
    for command in ["pdftoppm", "pdftocairo"] {
        for (direct, state) in [
            ("6 w", "/LW 6"),
            ("[4 4] 0 d", "/D [[4 4] 0]"),
            ("2 J", "/LC 2"),
            ("2 j", "/LJ 2"),
            ("1 M", "/ML 1"),
            (
                "6 w [4 4] 0 d 2 J 2 j 1 M",
                "/LW 6 /D [[4 4] 0] /LC 2 /LJ 2 /ML 1",
            ),
            ("6 w [4 4] 0 d", "/LW 6 0 R /D 9 0 R"),
        ] {
            let expected = render(command, &pdf(&format!("4 w {direct} {PATH}"), "", ""));
            let actual = render(command, &pdf(&format!("4 w /G gs {PATH}"), state, ""));
            assert_eq!(expected.0, 0);
            assert_eq!(actual.0, 0, "{command} {state}");
            assert!(actual.1 == expected.1, "{command} {state}");
        }
    }
}

#[test]
fn extgstate_stroke_preserves_missing_values_and_scopes() {
    for command in ["pdftoppm", "pdftocairo"] {
        for (direct, gs, form_direct, form_gs) in [
            (
                format!("6 w [3 4] 1 d 2 J 2 j 1 M {PATH}"),
                format!("6 w [3 4] 1 d 2 J 2 j 1 M /Empty gs {PATH}"),
                "",
                "",
            ),
            (
                format!("3 w q 6 w {PATH} Q 10 55 m 70 55 l S"),
                format!("3 w q /G gs {PATH} Q 10 55 m 70 55 l S"),
                "",
                "",
            ),
            (
                format!("6 w /Fm Do {PATH}"),
                format!("/G gs /Fm Do {PATH}"),
                "9 w [2 3] 1 d 1 J 10 30 m 70 30 l S",
                "/G gs 10 30 m 70 30 l S",
            ),
        ] {
            let expected = render(command, &pdf(&direct, "", form_direct));
            let actual = render(command, &pdf(&gs, "/LW 6", form_gs));
            assert_eq!(actual.0, 0);
            assert_eq!(expected.0, 0);
            assert!(actual.1 == expected.1, "{command}: {gs}");
        }
    }
}

#[test]
fn malformed_extgstate_strokes_match_direct_recovery_and_preserve_output() {
    for command in ["pdftoppm", "pdftocairo"] {
        for (direct, state) in [
            ("/bad w", "/LW /bad"),
            ("/bad J", "/LC /bad"),
            ("/bad j", "/LJ /bad"),
            ("/bad M", "/ML /bad"),
            ("[4 -1 /bad 3] /bad d", "/D [[4 -1 /bad 3] /bad]"),
            ("/bad 0 d", "/D [/bad 0]"),
            ("[0 0] 0 d", "/D [[0 0] 0]"),
        ] {
            let expected = render(command, &pdf(&format!("{direct} {PATH}"), "", ""));
            let actual = render(command, &pdf(&format!("/G gs {PATH}"), state, ""));
            assert_eq!(actual.0, expected.0, "{command} {state}");
            assert!(actual.1 == expected.1, "{command} {state}");
        }
    }
}
