// Thai and Chinese word conversion, including rounding and workbook roundtrips.
use super::{Spreadsheet, Value};
const LIMIT: usize = 64 * 1024 * 1024;
fn check(formula: &str, expected: &[&[&str]]) {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    for (r, row) in expected.iter().enumerate() {
        for (c, value) in row.iter().enumerate() {
            assert_eq!(
                book.display(0, r, c, LIMIT).unwrap(),
                *value,
                "{formula} at {r},{c}"
            );
            assert!(matches!(
                book.cell(0, r, c).unwrap().value,
                Some(Value::Text(_)) | Some(Value::Error(_))
            ));
        }
    }
}

// All original expected values from Univer 4767b3b, text/bahttext and
// text/numberstring/__tests__/index.spec.ts (Apache-2.0, LICENSE.Univer).
// Null value objects become blank cells; value arrays become worksheet ranges.
#[test]
fn univer_bahttext_original_cases() {
    check("=BAHTTEXT(123.45)", &[&["หนึ่งร้อยยี่สิบสามบาทสี่สิบห้าสตางค์"]]);
    check("=BAHTTEXT(-2.34)", &[&["ลบสองบาทสามสิบสี่สตางค์"]]);
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "1"),
            (0, 0, 1, "' "),
            (0, 0, 2, "1.23"),
            (0, 0, 3, "TRUE"),
            (0, 0, 4, "FALSE"),
            (0, 1, 0, "0"),
            (0, 1, 1, "'100"),
            (0, 1, 2, "'2.34"),
            (0, 1, 3, "test"),
            (0, 1, 4, "-3"),
            (0, 1, 5, "=#NAME?"),
            (0, 3, 0, "=BAHTTEXT(A1:F2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for (row, values) in [
        [
            "หนึ่งบาทถ้วน",
            "#VALUE!",
            "หนึ่งบาทยี่สิบสามสตางค์",
            "หนึ่งบาทถ้วน",
            "ศูนย์บาทถ้วน",
            "ศูนย์บาทถ้วน",
        ],
        [
            "ศูนย์บาทถ้วน",
            "หนึ่งร้อยบาทถ้วน",
            "สองบาทสามสิบสี่สตางค์",
            "#VALUE!",
            "ลบสามบาทถ้วน",
            "#NAME?",
        ],
    ]
    .iter()
    .enumerate()
    {
        for (column, expected) in values.iter().enumerate() {
            assert_eq!(book.display(0, row + 3, column, LIMIT).unwrap(), *expected);
        }
    }
    check(
        "=BAHTTEXT({1234567890})",
        &[&["หนึ่งพันสองร้อยสามสิบสี่ล้านห้าแสนหกหมื่นเจ็ดพันแปดร้อยเก้าสิบบาทถ้วน"]],
    );
    check(
        "=BAHTTEXT({0.123,1111111;10000000,11})",
        &[
            &["สิบสองสตางค์", "หนึ่งล้านหนึ่งแสนหนึ่งหมื่นหนึ่งพันหนึ่งร้อยสิบเอ็ดบาทถ้วน"],
            &["สิบล้านบาทถ้วน", "สิบเอ็ดบาทถ้วน"],
        ],
    );
}

#[test]
fn univer_numberstring_original_cases() {
    for (formula, expected) in [
        ("=NUMBERSTRING(123,1)", "一百二十三"),
        ("=NUMBERSTRING(123,2)", "壹佰贰拾叁"),
        ("=NUMBERSTRING(123,3)", "一二三"),
        ("=NUMBERSTRING(123,4)", "#NUM!"),
        ("=NUMBERSTRING(\"a123\",1)", "#VALUE!"),
        ("=NUMBERSTRING(123,\"a1\")", "#VALUE!"),
        ("=NUMBERSTRING(B100,1)", "〇"),
        ("=NUMBERSTRING(#NAME?,1)", "#NAME?"),
        ("=NUMBERSTRING(123,#NAME?)", "#NAME?"),
        ("=NUMBERSTRING(102300000000003,1)", "一百〇二兆三千亿〇三"),
        ("=NUMBERSTRING(10230000000000000,1)", "一〇二三〇兆"),
        ("=NUMBERSTRING(10230,1)", "一万〇二百三十"),
        ("=NUMBERSTRING(102300,2)", "壹拾万贰仟叁佰"),
        ("=NUMBERSTRING(10000000,2)", "壹仟万"),
    ] {
        check(formula, &[&[expected]]);
    }
    check(
        "=NUMBERSTRING({123456.7,TRUE;FALSE,#NAME?},{1;2;3})",
        &[
            &["一十二万三千四百五十七", "一"],
            &["零", "#NAME?"],
            &["#N/A", "#N/A"],
        ],
    );
}
#[test]
fn thai_currency_words_round_cents_and_group_millions() {
    for (formula, value) in [
        ("=BAHTTEXT(123.45)", "หนึ่งร้อยยี่สิบสามบาทสี่สิบห้าสตางค์"),
        ("=BAHTTEXT(-2.34)", "ลบสองบาทสามสิบสี่สตางค์"),
        ("=BAHTTEXT(0)", "ศูนย์บาทถ้วน"),
        ("=BAHTTEXT(0.123)", "สิบสองสตางค์"),
        ("=BAHTTEXT(0.995)", "หนึ่งบาทถ้วน"),
        ("=BAHTTEXT(1.995)", "สองบาทถ้วน"),
        ("=BAHTTEXT(-0.001)", "ศูนย์บาทถ้วน"),
        ("=BAHTTEXT(11)", "สิบเอ็ดบาทถ้วน"),
        ("=BAHTTEXT(21)", "ยี่สิบเอ็ดบาทถ้วน"),
        ("=BAHTTEXT(101)", "หนึ่งร้อยเอ็ดบาทถ้วน"),
        ("=BAHTTEXT(1000001)", "หนึ่งล้านเอ็ดบาทถ้วน"),
        ("=BAHTTEXT(1E12)", "หนึ่งล้านล้านบาทถ้วน"),
        (
            "=BAHTTEXT(1234567890)",
            "หนึ่งพันสองร้อยสามสิบสี่ล้านห้าแสนหกหมื่นเจ็ดพันแปดร้อยเก้าสิบบาทถ้วน",
        ),
        ("=BAHTTEXT(\"100\")", "หนึ่งร้อยบาทถ้วน"),
        ("=BAHTTEXT(TRUE)", "หนึ่งบาทถ้วน"),
        ("=BAHTTEXT(\"bad\")", "#VALUE!"),
        ("=BAHTTEXT(1/0)", "#DIV/0!"),
        ("=BAHTTEXT()", "#VALUE!"),
        ("=BAHTTEXT(1,2)", "#VALUE!"),
    ] {
        check(formula, &[&[value]]);
    }
    check(
        "=BAHTTEXT({1,0;2,#N/A})",
        &[&["หนึ่งบาทถ้วน", "ศูนย์บาทถ้วน"], &["สองบาทถ้วน", "#N/A"]],
    );
}
#[test]
fn chinese_number_styles_round_and_broadcast() {
    check(
        "=NUMBERSTRING({123;10230;0},{1,2,3})",
        &[
            &["一百二十三", "壹佰贰拾叁", "一二三"],
            &["一万〇二百三十", "壹万零贰佰叁拾", "一〇二三〇"],
            &["〇", "零", "〇"],
        ],
    );
    for (formula, value) in [
        ("=NUMBERSTRING(123456.7,1)", "一十二万三千四百五十七"),
        ("=NUMBERSTRING(102300000000003,1)", "一百〇二兆三千亿〇三"),
        ("=NUMBERSTRING(10230000000000000,1)", "一〇二三〇兆"),
        ("=NUMBERSTRING(1E20,1)", "一〇〇〇〇〇〇〇〇兆"),
        ("=NUMBERSTRING(\"12.5\",3)", "一三"),
        ("=NUMBERSTRING(12,2.9)", "壹拾贰"),
        ("=NUMBERSTRING(-0.1,1)", "#NUM!"),
        ("=NUMBERSTRING(1,4)", "#NUM!"),
        ("=NUMBERSTRING(\"bad\",1)", "#VALUE!"),
        ("=NUMBERSTRING(1,#N/A)", "#N/A"),
        ("=NUMBERSTRING(1)", "#VALUE!"),
    ] {
        check(formula, &[&[value]]);
    }
}
#[test]
fn currency_words_recalculate_and_survive_json_and_excel() {
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "123"),
            (0, 1, 0, "0"),
            (0, 0, 2, "=BAHTTEXT(A1:A2)"),
            (0, 0, 4, "=NUMBERSTRING(A1:A2,2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for cycle in 0..3 {
        for (r, c, want) in [
            (0, 2, "หนึ่งร้อยยี่สิบสามบาทถ้วน"),
            (1, 2, "ศูนย์บาทถ้วน"),
            (0, 4, "壹佰贰拾叁"),
            (1, 4, "零"),
        ] {
            assert_eq!(book.display(0, r, c, LIMIT).unwrap(), want, "cycle {cycle}");
        }
        book = if cycle == 0 {
            Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap()
        } else {
            Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap()
        };
    }
    book.edit(&[(0, 0, 0, "21")], LIMIT).unwrap();
    assert_eq!(book.display(0, 0, 2, LIMIT).unwrap(), "ยี่สิบเอ็ดบาทถ้วน");
    assert_eq!(book.display(0, 0, 4, LIMIT).unwrap(), "贰拾壹");
    let before = book.to_json();
    assert!(
        book.edit(&[(0, 0, 2, "=BAHTTEXT(SEQUENCE(10000))")], 10_000)
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn large_numbers_use_digits_and_array_arguments_are_bounded() {
    check("=BAHTTEXT(1E21)", &[&["หนึ่งพันล้านล้านล้านบาทถ้วน"]]);
    check("=NUMBERSTRING(1E21,1)", &[&["一〇〇〇〇〇〇〇〇〇兆"]]);
    check(
        "=NUMBERSTRING(1E21,3)",
        &[&["一〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇〇"]],
    );
    check(
        "=NUMBERSTRING({123,TRUE;0,#NAME?},{1;2;3})",
        &[&["一百二十三", "一"], &["零", "#NAME?"], &["#N/A", "#N/A"]],
    );
    let mut book = Spreadsheet::new();
    book.edit(
        &[
            (0, 0, 0, "=BAHTTEXT(1E308)"),
            (0, 1, 0, "=NUMBERSTRING(1E308,2)"),
        ],
        LIMIT,
    )
    .unwrap();
    for row in 0..2 {
        let value = book.display(0, row, 0, LIMIT).unwrap();
        assert!(
            value.len() < 32767 && value.chars().all(|c| !c.is_ascii()),
            "{value}"
        );
    }
}

#[test]
fn word_errors_precede_conversion_and_half_cents_carry() {
    check("=NUMBERSTRING(\"bad\",#N/A)", &[&["#N/A"]]);
    check(
        "=NUMBERSTRING({\"bad\";1},{1;#DIV/0!})",
        &[&["#VALUE!"], &["#DIV/0!"]],
    );
    for (formula, value) in [
        ("=BAHTTEXT(0.005)", "หนึ่งสตางค์"),
        ("=BAHTTEXT(0.0049)", "ศูนย์บาทถ้วน"),
        ("=BAHTTEXT(0.9949)", "เก้าสิบเก้าสตางค์"),
        ("=BAHTTEXT(-0.995)", "ลบหนึ่งบาทถ้วน"),
        ("=BAHTTEXT(3.005)", "สามบาทหนึ่งสตางค์"),
    ] {
        check(formula, &[&[value]]);
    }
}
