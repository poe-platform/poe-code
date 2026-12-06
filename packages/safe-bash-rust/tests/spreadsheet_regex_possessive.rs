use safe_bash_rust::commands::{search::ZeroRegex, spreadsheet::Spreadsheet};
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn excel_possessive_quantifiers_stay_greedy_inside_ungreedy_scopes() {
    // Independently checked with PCRE2 10.42. Possessive operators ignore U.
    for (pattern, expected) in [
        ("(?U)a*+", Some("aaa")),
        ("(?U)a++", Some("aaa")),
        ("(?U)a?+", Some("a")),
        ("(?U)a{1,3}+", Some("aaa")),
        ("(?U)(a)++", Some("aaa")),
        ("(?U:a*+)a", None),
        ("(?U:a{1,3}+)a", None),
    ] {
        let mut work = LIMIT;
        let regex = ZeroRegex::excel(pattern, false, &mut work)
            .unwrap()
            .unwrap();
        let matches = regex.office_matches("aaa", false, true, &mut work).unwrap();
        assert_eq!(
            matches
                .first()
                .and_then(|c| c[0])
                .map(|(a, b)| &"aaa"[a..b]),
            expected,
            "{pattern}"
        );
        let mut book = Spreadsheet::new();
        book.edit(
            &[(0, 0, 0, pattern), (0, 0, 1, "=REGEXEXTRACT(\"aaa\",A1,0)")],
            LIMIT,
        )
        .unwrap();
        for current in [
            &book,
            &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(
                current.display(0, 0, 1, LIMIT).unwrap(),
                expected.unwrap_or("#N/A"),
                "{pattern}"
            );
        }
    }
}
