use safe_bash_rust::{MemoryVfs, SafeBashFs, commands::archive::try_run_archive_command};

#[test]
fn single_html_output_names_match_poppler() {
    for (flags, output, names) in [
        (vec![], Some("out"), vec!["out-html.html", "outs.html"]),
        (vec![], None, vec!["two-html.html", "twos.html"]),
        (vec![], Some("out.html"), vec!["out-html.html", "outs.html"]),
        (vec![], Some("out.HTML"), vec!["out-html.html", "outs.html"]),
        (
            vec![],
            Some("out.xml"),
            vec!["out.xml-html.html", "out.xmls.html"],
        ),
        (vec!["-noframes"], Some("out"), vec!["out.html"]),
        (vec!["-xml"], Some("out"), vec!["out.xml"]),
        (vec!["-c"], Some("out"), vec!["out-html.html"]),
        (vec!["-stdout"], Some("out"), vec![]),
        (vec![], Some("-"), vec![]),
    ] {
        let fs = MemoryVfs::new();
        let input =
            include_bytes!("../../pdf-ast/src/fixtures/qpdf-form-xobjects-no-resources.pdf");
        fs.write_file("/two.pdf", input).unwrap();
        let mut args = vec!["-q", "-s", "-i"];
        args.extend(&flags);
        args.push("two.pdf");
        args.extend(output);
        let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
        let result =
            try_run_archive_command("pdftohtml", &args, "", "/", &Default::default(), &fs).unwrap();
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        let mut expected = vec!["two.pdf"];
        expected.extend(&names);
        expected.sort();
        let mut actual = fs.read_dir("/").unwrap();
        actual.retain(|name| !fs.is_dir(&format!("/{name}")));
        actual.sort();
        assert_eq!(actual, expected, "{args:?}");
        assert_eq!(fs.read_file("/two.pdf").unwrap(), input);
        let html = if let Some(name) = names.first() {
            assert_eq!(result.stdout, "");
            String::from_utf8(fs.read_file(&format!("/{name}")).unwrap()).unwrap()
        } else {
            result.stdout
        };
        assert!(html.contains("FX1"), "{args:?}: {html}");
        if names.len() == 2 {
            let companion =
                String::from_utf8(fs.read_file(&format!("/{}", names[1])).unwrap()).unwrap();
            assert!(companion.contains("<body>"));
            assert!(companion.contains("</html>"));
            assert!(!companion.contains("FX1"));
        }
    }
}
