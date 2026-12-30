use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn elements<'a>(nodes: &'a [Node], tag: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(element) = node {
            if element.tag == tag {
                found.push(element);
            }
            found.extend(elements(&element.children, tag));
        }
    }
    found
}

fn attr<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn check(input: &[u8], state: &str, axes: bool, expected_styles: &[u8; 9]) {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/input.ods",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (source, output) in [("input.ods", "direct.xlsx"), ("direct.xlsx", "again.xlsx")] {
        let result = shell
            .exec(&format!("ssconvert /{source} /{output}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(result.stdout.is_empty());
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.ods",
                &Default::default()
            ))
            .unwrap(),
            input
        );
        let bytes = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            format!("/{output}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let parts = parse_zip_archive(&bytes).unwrap();
        let part = |name| {
            let bytes = &parts.iter().find(|p| p.name == name).unwrap().content;
            xml::parse(std::str::from_utf8(bytes).unwrap(), None, None).unwrap()
        };
        let sheet = part("xl/worksheets/sheet1.xml");
        let styles = part("xl/styles.xml");
        let strings = parts
            .iter()
            .find(|p| p.name == "xl/sharedStrings.xml")
            .map(|_| part("xl/sharedStrings.xml"));
        let strings = strings
            .as_ref()
            .map(|s| elements(&s.nodes, "t"))
            .unwrap_or_default();
        let fonts = elements(&styles.nodes, "font");
        let fills = elements(&styles.nodes, "fill");
        let xfs = elements(&styles.nodes, "cellXfs");
        let xfs = elements(&xfs[0].children, "xf");
        if output == "direct.xlsx" {
            assert_eq!(
                attr(elements(&sheet.nodes, "dimension")[0], "ref"),
                Some("A1:C3")
            );
        }
        let cells = elements(&sheet.nodes, "c");
        assert_eq!(
            cells.len(),
            9,
            "{state} {output}: all nine cells retain formatting"
        );
        for row in 0..3 {
            for col in 0..3 {
                let address = format!("{}{}", (b'A' + col as u8) as char, row + 1);
                let cell = cells
                    .iter()
                    .find(|c| attr(c, "r") == Some(&address))
                    .unwrap();
                let xf = xfs[attr(cell, "s").unwrap().parse::<usize>().unwrap()];
                let font = fonts[attr(xf, "fontId").unwrap().parse::<usize>().unwrap()];
                let fill = fills[attr(xf, "fillId").unwrap().parse::<usize>().unwrap()];
                let (family, size, color, background) = match expected_styles[row * 3 + col] {
                    b'R' => ("Liberation Serif", "13", "FFFF0000", "FFFFEEDD"),
                    b'E' => ("Liberation Mono", "14", "FF008000", "FFCCFFCC"),
                    b'C' => ("DejaVu Sans", "12", "FF0000FF", "FFAABBCC"),
                    _ => panic!("unknown fixture style"),
                };
                assert_eq!(
                    attr(elements(&font.children, "name")[0], "val"),
                    Some(family),
                    "{output} {address}"
                );
                assert_eq!(attr(elements(&font.children, "sz")[0], "val"), Some(size));
                assert_eq!(
                    attr(elements(&font.children, "color")[0], "rgb"),
                    Some(color)
                );
                assert_eq!(
                    attr(elements(&fill.children, "patternFill")[0], "patternType"),
                    Some("solid")
                );
                assert_eq!(
                    attr(elements(&fill.children, "fgColor")[0], "rgb"),
                    Some(background)
                );
                let values = elements(&cell.children, "v");
                if state == "empty" || state == "mixed" && row == col {
                    assert!(
                        values.is_empty(),
                        "{output} {address}: styled blanks stay blank"
                    );
                    assert!(elements(&cell.children, "f").is_empty());
                } else {
                    let text = if attr(cell, "t") == Some("s") {
                        let Node::Text(index, _) = &values[0].children[0] else {
                            panic!("string index")
                        };
                        strings[index.parse::<usize>().unwrap()]
                    } else {
                        assert_eq!(attr(cell, "t"), Some("inlineStr"));
                        elements(&cell.children, "t")[0]
                    };
                    let Node::Text(value, _) = &text.children[0] else {
                        panic!("string value")
                    };
                    let expected = if expected_styles == b"RRRRRRRRR" {
                        "repeated-sale".to_string()
                    } else {
                        format!("sale-{row}-{col}")
                    };
                    assert_eq!(value, &expected);
                }
            }
        }
        for row in elements(&sheet.nodes, "row") {
            assert_eq!(
                attr(row, "s"),
                None,
                "row appearance must not override cell styles"
            );
            assert_eq!(attr(row, "ht"), axes.then_some("36"));
        }
        if axes {
            for column in elements(&sheet.nodes, "col") {
                if attr(column, "min") == Some("1") {
                    assert_eq!(attr(column, "max"), Some("3"));
                    let width = attr(column, "width").unwrap().parse::<f64>().unwrap();
                    assert!((width - 27.426923076923078).abs() < 1e-10);
                }
            }
        }
    }
}

// Independently authored ODS fixtures, recorded against Gnumeric 1.12.56.
// Cases 8/9/10 are empty forms, 12/13 have blank diagonals; 1/2 are populated
// controls. The row and column styles deliberately reuse cell-family names.
#[test]
fn empty_forms_keep_explicit_and_inherited_styles() {
    check(
        include_bytes!("fixtures/ods-blank-styles/empty.ods"),
        "empty",
        false,
        b"ERRCECRRE",
    );
    check(
        include_bytes!("fixtures/ods-blank-styles/empty-axes.ods"),
        "empty",
        true,
        b"ERRCECRRE",
    );
    check(
        include_bytes!("fixtures/ods-blank-styles/empty-repeated.ods"),
        "empty",
        true,
        b"RRRRRRRRR",
    );
}

#[test]
fn blank_diagonal_inside_populated_table_keeps_styles() {
    check(
        include_bytes!("fixtures/ods-blank-styles/mixed.ods"),
        "mixed",
        false,
        b"ERRCECRRE",
    );
    check(
        include_bytes!("fixtures/ods-blank-styles/mixed-axes.ods"),
        "mixed",
        true,
        b"ERRCECRRE",
    );
}

#[test]
fn populated_controls_keep_values_styles_and_axis_sizes() {
    check(
        include_bytes!("fixtures/ods-blank-styles/populated-axes.ods"),
        "populated",
        true,
        b"ERRCECRRE",
    );
    check(
        include_bytes!("fixtures/ods-blank-styles/populated-repeated.ods"),
        "populated",
        true,
        b"RRRRRRRRR",
    );
}

fn with_table(table: &str) -> Vec<u8> {
    let mut parts = parse_zip_archive(include_bytes!(
        "fixtures/ods-blank-styles/empty-repeated.ods"
    ))
    .unwrap();
    let content = parts.iter_mut().find(|p| p.name == "content.xml").unwrap();
    let prefix = std::str::from_utf8(&content.content)
        .unwrap()
        .split_once("<office:body>")
        .unwrap()
        .0;
    content.content = format!(r#"{prefix}<office:body><office:spreadsheet><table:table table:name="Sales">{table}</table:table></office:spreadsheet></office:body></office:document-content>"#).into_bytes();
    // These derived cases test only named styles, without the fixture's
    // separate workbook default (which itself has meaningful formatting).
    parts.iter_mut().find(|p| p.name == "styles.xml").unwrap().content =
        br#"<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:styles/></office:document-styles>"#.to_vec();
    office_package_rust::write_zip_stored(
        &parts
            .iter()
            .map(|p| (p.name.as_str(), p.content.as_slice()))
            .collect::<Vec<_>>(),
    )
}

#[test]
fn repeated_blank_cells_split_at_column_default_boundaries() {
    let input = with_table(
        r#"<table:table-column table:default-cell-style-name="C"/>
        <table:table-column table:default-cell-style-name="E"/>
        <table:table-column table:default-cell-style-name="R"/>
        <table:table-row table:number-rows-repeated="3"><table:table-cell table:number-columns-repeated="3"/></table:table-row>"#,
    );
    check(&input, "empty", false, b"CERCERCER");
}

#[test]
fn large_blank_runs_are_bounded_and_unformatted_defaults_stay_sparse() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_input_bytes: 128 * 1024,
        ..Default::default()
    });
    // Defaults with no appearance must not allocate the repeated cell area.
    for (style, styled) in [("", false), ("Plain", false), ("E", true)] {
        let table = format!(
            r#"<table:table-row table:number-rows-repeated="1048575" table:default-cell-style-name="{style}"><table:table-cell table:number-columns-repeated="16383"/></table:table-row>"#
        );
        let mut input = with_table(&table);
        if style == "Plain" {
            let mut parts = parse_zip_archive(&input).unwrap();
            let styles = parts.iter_mut().find(|p| p.name == "content.xml").unwrap();
            let content = std::str::from_utf8(&styles.content).unwrap();
            styles.content = content.replace("<office:automatic-styles>",
                r#"<office:automatic-styles><style:style style:name="Plain" style:family="table-cell"/>"#).into_bytes();
            input = office_package_rust::write_zip_stored(
                &parts
                    .iter()
                    .map(|p| (p.name.as_str(), p.content.as_slice()))
                    .collect::<Vec<_>>(),
            );
        }
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/input.ods",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("ssconvert /input.ods /bounded.xlsx").unwrap();
        assert!(!result.used_typescript_bridge);
        if styled {
            assert_ne!(result.exit_code, 0);
            assert!(
                result
                    .stderr
                    .contains("workbook style range exceeds byte limit"),
                "{}",
                result.stderr
            );
        } else {
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let result = shell
                .exec("unzip -p /bounded.xlsx xl/worksheets/sheet1.xml")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let sheet = xml::parse(&result.stdout, None, None).unwrap();
            assert!(elements(&sheet.nodes, "c").is_empty());
            assert_eq!(
                attr(elements(&sheet.nodes, "dimension")[0], "ref"),
                Some("A1")
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                fs.as_ref(),
                b"/input.ods",
                &Default::default()
            ))
            .unwrap(),
            input
        );
    }
}
