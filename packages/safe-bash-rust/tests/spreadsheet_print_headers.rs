use safe_bash_rust::commands::spreadsheet::{
    PrintHeaderFields, PrintHeaderRun, Style, print_header_runs,
};

const LIMIT: usize = 1_000_000;
fn fields() -> PrintHeaderFields<'static> {
    PrintHeaderFields {
        page: 7,
        pages: 12,
        sheet: "Revenue &P",
        file: "Sales.xlsx",
        path: "/Reports/",
        date: "12/2/2026",
        time: "10:15 AM",
    }
}
fn parse(source: &str) -> [Vec<PrintHeaderRun>; 3] {
    print_header_runs(source, &fields(), &Style::default(), None, LIMIT).unwrap()
}
fn text(runs: &[PrintHeaderRun]) -> String {
    runs.iter().map(|r| r.text.as_str()).collect()
}
fn font<'a>(run: &'a PrintHeaderRun, key: &str) -> Option<&'a str> {
    run.style
        .font
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v.as_str())
}

#[test]
fn fields_offsets_and_escaped_codes_are_not_reparsed() {
    let runs = parse("&L&P/&N &P+2 &P-8&C&A&&P&&[PAGE]&Q&&&R&Z&F &D &T");
    assert_eq!(text(&runs[0]), "7/12 9 -1");
    assert_eq!(text(&runs[1]), "Revenue &P&P&[PAGE]&Q&");
    assert_eq!(text(&runs[2]), "/Reports/Sales.xlsx 12/2/2026 10:15 AM");
}

#[test]
fn libreoffice_mixed_header_fonts_keep_each_sections_state() {
    // Port of soffice/xlsx-header-fonts.test.ts, based on LibreOffice's
    // sc/qa/unit/data/xlsx/hidden_sheets.xlsx (existing MPL-2.0 attribution).
    let runs = parse(
        r#"&L&"Times New Roman,Bold Italic"&12Left&C&"Times New Roman,Regular"&12one&24two&&[PAGE]&&P&Q&R&P/&N"#,
    );
    assert_eq!(text(&runs[0]), "Left");
    assert_eq!(text(&runs[1]), "onetwo&[PAGE]&P&Q");
    assert_eq!(text(&runs[2]), "7/12");
    assert_eq!(runs[0][0].style.family, "Times New Roman");
    assert_eq!(font(&runs[0][0], "Bold"), Some("1"));
    assert_eq!(font(&runs[0][0], "Italic"), Some("1"));
    assert_eq!(font(&runs[1][0], "Unit"), Some("12"));
    assert_eq!(font(&runs[1][1], "Unit"), Some("24"));
    assert!(runs[2][0].style.family.is_empty());
    let runs = parse(r#"&L&Bleft&Ccenter&Lstill bold&"-,Regular"plain"#);
    assert_eq!(font(&runs[0][1], "Bold"), None);
    assert_eq!(text(&runs[0]), "leftstill boldplain");
}

#[test]
fn apache_poi_colors_and_formatting_are_preserved() {
    // Ported from the Apache POI HeaderFooterComplexFormats.xlsx regression
    // exercised by soffice/xlsx-header-colors.test.ts (Apache-2.0).
    let runs = parse(
        r#"&C&"Arial,Bold"Header Bold &U&KFF0000RedUnderlined&U&K01+000&"-,Bold Italic" Bolditalics"#,
    );
    assert_eq!(text(&runs[1]), "Header Bold RedUnderlined Bolditalics");
    assert_eq!(font(&runs[1][1], "Underline"), Some("1"));
    assert!(
        runs[1][1]
            .style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Fore" && v == "FFFF0000")
    );
    assert_eq!(font(&runs[1][2], "Underline"), Some("0"));
    assert_eq!(font(&runs[1][2], "Italic"), Some("1"));
    assert!(
        runs[1][2]
            .style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Fore" && v == "FF000000")
    );
}

#[test]
fn styles_toggles_unicode_and_line_breaks_survive() {
    let runs = parse(
        "&C&Uunder&Uplain&Edouble&Eplain&Sstrike&Splain&Xsuper&Xplain&Ysub&Yplain&Ooutline&Oplain&Hshadow&Hplain\n山 &",
    );
    for (i, key, value) in [
        (0, "Underline", "1"),
        (2, "Underline", "2"),
        (4, "StrikeThrough", "1"),
        (6, "Script", "1"),
        (8, "Script", "-1"),
        (10, "Outline", "1"),
        (12, "Shadow", "1"),
    ] {
        assert_eq!(font(&runs[1][i], key), Some(value));
    }
    assert!(text(&runs[1]).ends_with("plain\n山 &"));
}

#[test]
fn malformed_controls_remain_literal_and_images_report_missing_support() {
    for source in [
        "&0text",
        "&410text",
        "&999999999999999999999text",
        "&K12山text",
        "&\"unfinished",
        "&",
        "&Q",
        "&P+",
    ] {
        let expected = if source == "&P+" { "7+" } else { source };
        assert_eq!(text(&parse(source)[1]), expected, "{source}");
    }
    assert!(
        print_header_runs("&G", &fields(), &Style::default(), None, LIMIT)
            .err()
            .unwrap()
            .contains("image")
    );
}

#[test]
fn header_expansion_and_style_copies_obey_memory_limits() {
    assert!(
        print_header_runs(
            "&A".repeat(1000).as_str(),
            &fields(),
            &Style::default(),
            None,
            1024
        )
        .is_err()
    );
    assert!(
        print_header_runs(
            "&Btext".repeat(1000).as_str(),
            &fields(),
            &Style::default(),
            None,
            1024
        )
        .is_err()
    );
    let mut style = Style::default();
    style.family = "W".repeat(4000);
    assert!(print_header_runs("&Lx&Cy&Rz", &fields(), &style, None, 1024).is_err());
}

#[test]
fn apache_poi_fixture_uses_its_authored_theme_and_fonts() {
    use safe_bash_rust::commands::spreadsheet::Spreadsheet;
    let book = Spreadsheet::import_xlsx(
        include_bytes!(
            "../../safe-bash-command-soffice/src/fixtures/HeaderFooterComplexFormats.xlsx"
        ),
        50_000_000,
    )
    .unwrap();
    let labels = book.sheets[0].header_footer.as_ref().unwrap();
    let header = print_header_runs(
        labels.odd_header.as_deref().unwrap(),
        &fields(),
        &Style::default(),
        book.options.theme.as_deref(),
        LIMIT,
    )
    .unwrap();
    let footer = print_header_runs(
        labels.odd_footer.as_deref().unwrap(),
        &fields(),
        &Style::default(),
        book.options.theme.as_deref(),
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        header.iter().map(|s| text(s)).collect::<String>(),
        "Header Bold RedUnderlined Bolditalics"
    );
    assert_eq!(
        footer.iter().map(|s| text(s)).collect::<String>(),
        "Footer ArialBlue TahomaBoldGreen"
    );
    let blue = footer
        .iter()
        .flatten()
        .find(|r| r.text.contains("ArialBlue"))
        .unwrap();
    assert_eq!(blue.style.family, "Arial");
    assert!(
        blue.style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Fore" && v.eq_ignore_ascii_case("FF1F497D"))
    );
    let green = footer
        .iter()
        .flatten()
        .find(|r| r.text.contains("TahomaBoldGreen"))
        .unwrap();
    assert_eq!(green.style.family, "Tahoma");
    assert_eq!(font(green, "Bold"), Some("1"));
    assert!(
        green
            .style
            .attributes
            .iter()
            .any(|(k, v)| *k == "Fore" && v == "FF00B050")
    );
}

#[test]
fn libreoffice_default_alignment_font_reset_and_lowercase_controls() {
    // LibreOffice sc/source/filter/oox/pagesettings.cxx: HeaderFooterParser
    // starts in HF_CENTER, accepts lowercase controls, resets the font when
    // changing sections, and treats font name '-' as the document font.
    let style = Style {
        family: "Arial".into(),
        ..Default::default()
    };
    let runs = print_header_runs(
        r#"Centered &p&L&"Times New Roman,Bold"Serif&"-,Regular"Default&Cmiddle&Lplain"#,
        &fields(),
        &style,
        None,
        LIMIT,
    )
    .unwrap();
    assert_eq!(text(&runs[1]), "Centered 7middle");
    assert_eq!(runs[0][0].style.family, "Times New Roman");
    assert_eq!(runs[0][1].style.family, "Arial");
    assert_eq!(font(runs[0].last().unwrap(), "Bold"), None);
}
