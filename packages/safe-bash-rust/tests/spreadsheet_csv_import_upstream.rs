// Default-dialect cases from rust-csv/csv-core/src/reader.rs at 05612e87e6e92910d40d7214b70952b8434fef9b.
// Copyright (c) 2015 Andrew Gallant; MIT (LICENSE.RustCSV).
// Spreadsheet imports preserve blank rows; custom quoting/escapes are separate dialects.
use safe_bash_rust::commands::spreadsheet::{Spreadsheet, parse_delimited};
const LIMIT: usize = 32 * 1024 * 1024;
macro_rules! csv {
    ($([$($field:expr),* $(,)?]),* $(,)?) => { vec![$(vec![$($field),*]),*] };
}
macro_rules! parses_to {
    ($name:ident, $source:expr, $expected:expr) => {
        #[test]
        fn $name() {
            let expected = $expected;
            assert_eq!(parse_delimited($source, ',').unwrap(), expected);
            let book = Spreadsheet::import_csv($source.as_bytes(), ',', false, LIMIT).unwrap();
            for (r, row) in expected.iter().enumerate() {
                for (c, value) in row.iter().enumerate() {
                    assert_eq!(book.display(0, r, c, LIMIT).unwrap(), *value);
                }
            }
        }
    };
}
parses_to!(one_row_one_field, "a", csv![["a"]]);
parses_to!(one_row_many_fields, "a,b,c", csv![["a", "b", "c"]]);
parses_to!(one_row_trailing_comma, "a,b,", csv![["a", "b", ""]]);
parses_to!(one_row_one_field_lf, "a\n", csv![["a"]]);
parses_to!(one_row_many_fields_lf, "a,b,c\n", csv![["a", "b", "c"]]);
parses_to!(one_row_trailing_comma_lf, "a,b,\n", csv![["a", "b", ""]]);
parses_to!(one_row_one_field_crlf, "a\r\n", csv![["a"]]);
parses_to!(one_row_many_fields_crlf, "a,b,c\r\n", csv![["a", "b", "c"]]);
parses_to!(
    one_row_trailing_comma_crlf,
    "a,b,\r\n",
    csv![["a", "b", ""]]
);
parses_to!(one_row_one_field_cr, "a\r", csv![["a"]]);
parses_to!(one_row_many_fields_cr, "a,b,c\r", csv![["a", "b", "c"]]);
parses_to!(one_row_trailing_comma_cr, "a,b,\r", csv![["a", "b", ""]]);

parses_to!(many_rows_one_field, "a\nb", csv![["a"], ["b"]]);
parses_to!(
    many_rows_many_fields,
    "a,b,c\nx,y,z",
    csv![["a", "b", "c"], ["x", "y", "z"]]
);
parses_to!(
    many_rows_trailing_comma,
    "a,b,\nx,y,",
    csv![["a", "b", ""], ["x", "y", ""]]
);
parses_to!(many_rows_one_field_lf, "a\nb\n", csv![["a"], ["b"]]);
parses_to!(
    many_rows_many_fields_lf,
    "a,b,c\nx,y,z\n",
    csv![["a", "b", "c"], ["x", "y", "z"]]
);
parses_to!(
    many_rows_trailing_comma_lf,
    "a,b,\nx,y,\n",
    csv![["a", "b", ""], ["x", "y", ""]]
);
parses_to!(many_rows_one_field_crlf, "a\r\nb\r\n", csv![["a"], ["b"]]);
parses_to!(
    many_rows_many_fields_crlf,
    "a,b,c\r\nx,y,z\r\n",
    csv![["a", "b", "c"], ["x", "y", "z"]]
);
parses_to!(
    many_rows_trailing_comma_crlf,
    "a,b,\r\nx,y,\r\n",
    csv![["a", "b", ""], ["x", "y", ""]]
);
parses_to!(many_rows_one_field_cr, "a\rb\r", csv![["a"], ["b"]]);
parses_to!(
    many_rows_many_fields_cr,
    "a,b,c\rx,y,z\r",
    csv![["a", "b", "c"], ["x", "y", "z"]]
);
parses_to!(
    many_rows_trailing_comma_cr,
    "a,b,\rx,y,\r",
    csv![["a", "b", ""], ["x", "y", ""]]
);

parses_to!(bom_at_start, "\u{feff}a", csv![["a"]]);
parses_to!(bom_in_field, "a\u{feff}", csv![["a\u{feff}"]]);
parses_to!(bom_at_field_start, "a,\u{feff}b", csv![["a", "\u{feff}b"]]);

parses_to!(quote_empty, "\"\"", csv![[""]]);
parses_to!(quote_lf, "\"\"\n", csv![[""]]);
parses_to!(quote_space, "\" \"", csv![[" "]]);
parses_to!(quote_inner_space, "\" a \"", csv![[" a "]]);
parses_to!(quote_outer_space, "  \"a\"  ", csv![["  \"a\"  "]]);
