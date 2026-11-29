// Original MockDataSource datasets and QueryEngineTest/TableAggregatorTest cases,
// google/google-visualization-java 5a303a08ab5409b75bd819eb05f893cfa0787c3d.
// Apache-2.0; ../../src/commands/spreadsheet/LICENSE.GoogleVisualization.
use super::{LIMIT, Spreadsheet};

fn fixture(source: &str, headers: &[&str], kinds: &[char]) -> Spreadsheet {
    let mut book = Spreadsheet::new();
    let mut cells = Vec::new();
    for (c, header) in headers.iter().enumerate() {
        cells.push((0, c, (*header).to_string()));
    }
    for (r, row) in source.lines().enumerate() {
        for (c, value) in row.split('\t').enumerate() {
            let input = match (value, kinds[c]) {
                ("", _) => String::new(),
                (_, 's') => format!("'{value}"),
                (_, 'd' | 'z') => {
                    let date = value[..10].replace('-', ",");
                    if kinds[c] == 'z' {
                        format!("=DATE({date})+TIME({})", value[11..].replace(':', ","))
                    } else {
                        format!("=DATE({date})")
                    }
                }
                (_, 't') => format!("=TIME({})", value.replace(':', ",")),
                _ => value.to_string(),
            };
            cells.push((r + 1, c, input));
        }
    }
    let edits: Vec<_> = cells
        .iter()
        .map(|(r, c, v)| (0, *r, *c, v.as_str()))
        .collect();
    book.edit(&edits, LIMIT).unwrap();
    for ((r, c), cell) in &mut book.sheets[0].cells {
        if *r != 0 {
            cell.format = match kinds[*c] {
                'd' => Some("yyyy-mm-dd".into()),
                't' => Some("hh:mm:ss".into()),
                'z' => Some("yyyy-mm-dd hh:mm:ss".into()),
                _ => None,
            };
        }
    }
    book
}

fn run(book: &mut Spreadsheet, range: &str, text: &str, expected: &[&[&str]]) {
    let formula = format!(r#"=QUERY({range},"{}",1)"#, text.replace('"', "\"\""));
    book.edit(&[(0, 0, 10, &formula)], LIMIT).unwrap();
    assert!(
        !book.display(0, 0, 10, LIMIT).unwrap().starts_with('#'),
        "{text}"
    );
    for (r, row) in expected.iter().enumerate() {
        for (c, value) in row.iter().enumerate() {
            assert_eq!(
                book.display(0, r + 1, 10 + c, LIMIT).unwrap(),
                *value,
                "{text}: row {r}, column {c}"
            );
        }
    }
    assert_eq!(
        book.display(0, expected.len() + 1, 10, LIMIT).unwrap(),
        "",
        "extra row: {text}"
    );
}

#[test]
fn google_original_skipping_pagination_and_filtering() {
    let mut book = fixture(
        include_str!("../fixtures/google-query-bands.tsv"),
        &["Year", "Band", "Songs", "Sales", "Fans"],
        &['s', 's', 'n', 'n', 'n'],
    );
    run(
        &mut book,
        "A1:E46",
        "select A,B,C skipping 10",
        &[
            &["1994", "Contraband", "2"],
            &["1994", "Youthanasia", "2"],
            &["1996", "Contraband", "2"],
            &["2003", "Collection", "2"],
            &["2003", "Collection", "2"],
        ],
    );
    run(
        &mut book,
        "A1:E46",
        "select A,B,C skipping 4 limit 4 offset 4",
        &[
            &["1996", "Contraband", "2"],
            &["1996", "Contraband", "2"],
            &["1996", "Youthanasia", "2"],
            &["1996", "Youthanasia", "2"],
        ],
    );
    run(
        &mut book,
        "A1:E46",
        "select A,B,C where E <= 3000 skipping 10",
        &[
            &["1994", "Contraband", "2"],
            &["1996", "Contraband", "2"],
            &["2003", "Collection", "2"],
            &["2003", "Collection", "2"],
        ],
    );
    run(
        &mut book,
        "A1:E46",
        "select sum(D) where A = '1994'",
        &[&["60"]],
    );
    run(
        &mut book,
        "A1:E46",
        "select sum(D) where A = '1994' and C = 2",
        &[&["48"]],
    );
    run(&mut book, "A1:E46", "select max(B)", &[&["Youthanasia"]]);
}

#[test]
fn google_original_null_group_keys_and_aggregates() {
    let mut book = fixture(
        include_str!("../fixtures/google-query-nulls.tsv"),
        &["Year", "Band", "Songs", "Sales", "Fans"],
        &['s', 's', 'n', 'n', 'n'],
    );
    run(&mut book, "A1:E4", "select sum(D)", &[&["4"]]);
    run(
        &mut book,
        "A1:E4",
        "select sum(D) where A = '1994'",
        &[&["4"]],
    );
    run(
        &mut book,
        "A1:E4",
        "select sum(D) where A = '1994' and C = 2",
        &[&["4"]],
    );
    run(
        &mut book,
        "A1:E4",
        "select sum(D) where A = '1994' and C is null",
        &[&["0"]],
    );
    run(
        &mut book,
        "A1:E4",
        "select A,C,sum(D),count(D) group by A,C",
        &[
            &["1994", "", "0", "1"],
            &["1994", "2", "4", "1"],
            &["2003", "2", "0", "0"],
        ],
    );
}

#[test]
fn google_original_modulo_selection_and_filter() {
    let mut book = fixture(
        include_str!("../fixtures/google-query-pets.tsv"),
        &["name", "weight", "isAlive", "height"],
        &['s', 'n', 'b', 'n'],
    );
    run(
        &mut book,
        "A1:D8",
        "select B,B%10",
        &[
            &["222", "2"],
            &["111", "1"],
            &["333", "3"],
            &["222", "2"],
            &["1234", "4"],
            &["1234", "4"],
            &["222", "2"],
        ],
    );
    run(
        &mut book,
        "A1:D8",
        "select A,B where B%2=0",
        &[
            &["aaa", "222"],
            &["ddd", "222"],
            &["eee", "1234"],
            &["eee", "1234"],
            &["bbb", "222"],
        ],
    );
}

#[test]
fn google_original_date_arithmetic_selection_grouping_and_filter() {
    let mut book = fixture(
        include_str!("../fixtures/google-query-employees.tsv"),
        &[
            "name",
            "dept",
            "lunchTime",
            "salary",
            "hireDate",
            "age",
            "isSenior",
            "seniorityStartTime",
        ],
        &['s', 's', 't', 'n', 'd', 'n', 'b', 'z'],
    );
    run(
        &mut book,
        "A1:H7",
        "select day(E)+F*hour(H),F",
        &[
            &["533", "35"],
            &["", "27"],
            &["", "30"],
            &["394", "32"],
            &["", "25"],
            &["346", "24"],
        ],
    );
    run(
        &mut book,
        "A1:H7",
        "select sum(F),day(E)-hour(H) group by day(E)-hour(H)",
        &[&["82", ""], &["35", "-7"], &["24", "-4"], &["32", "-2"]],
    );
    run(
        &mut book,
        "A1:H7",
        "select day(E),hour(H) where day(E)-hour(H)>-5",
        &[&["10", "12"], &["10", "14"]],
    );
}
