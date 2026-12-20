use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

#[test]
fn fill_and_flatten_keep_values_but_split_all_pdf_line_endings() {
    for (value, rows) in [
        ("First\rSecond\rThird", vec!["First", "Second", "Third"]),
        ("\rFirst\r\rSecond\r", vec!["", "First", "", "Second", ""]),
        ("\nFirst\n\nSecond\n", vec!["", "First", "", "Second", ""]),
        (
            "\r\nFirst\r\n\r\nSecond\r\n",
            vec!["", "First", "", "Second", ""],
        ),
        (
            "\rFirst\r\nSecond\n\rThird\r",
            vec!["", "First", "Second", "", "Third", ""],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = include_bytes!("../fixtures/pdf-form-line-endings.pdf");
        let xfdf = format!(
            "<xfdf><fields><field name=\"value\"><value>{}</value></field></fields></xfdf>",
            value.replace('\r', "&#13;").replace('\n', "&#10;")
        );
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/data.xfdf", xfdf.as_bytes()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        for command in [
            "pdftk /in.pdf fill_form /data.xfdf output /filled.pdf uncompress",
            "pdftk /in.pdf fill_form /data.xfdf output /together.pdf flatten uncompress",
            "pdftk /filled.pdf output /separate.pdf flatten uncompress",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{command}: {value:?}"
            );
        }
        let fields = shell
            .exec("pdftk /filled.pdf dump_data_fields_utf8")
            .unwrap();
        assert_eq!(fields.exit_code, 0, "{fields:?}");
        assert!(
            fields.stdout.contains(&format!("FieldValue: {value}")),
            "{fields:?}"
        );
        for path in [
            b"/filled.pdf".as_slice(),
            b"/together.pdf",
            b"/separate.pdf",
        ] {
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
            let output = String::from_utf8_lossy(&bytes);
            assert!(
                output.contains(&format!("({}) Tj", rows.join(") Tj 0 -16.184 Td ("))),
                "{value:?}: {output}"
            );
        }
        let unchanged =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap();
        assert_eq!(unchanged, input);
    }
}
