use super::*;

#[test]
fn sqlite_right_join_preserves_only_unmatched_right_rows() {
    // Engine rows keep SQL NULL separate from empty text.
    for (left, right, expected) in [
        (
            vec!["1", "3"],
            vec!["1", "2"],
            vec![["1", "1"], [SQL_NULL, "2"]],
        ),
        (vec![], vec!["2"], vec![[SQL_NULL, "2"]]),
        (vec!["1"], vec![], vec![]),
        (vec![], vec![], vec![]),
        (
            vec!["1", "1"],
            vec!["1", "2", "2"],
            vec![["1", "1"], ["1", "1"], [SQL_NULL, "2"], [SQL_NULL, "2"]],
        ),
        (
            vec![SQL_NULL],
            vec![SQL_NULL, "2"],
            vec![[SQL_NULL, SQL_NULL], [SQL_NULL, "2"]],
        ),
    ] {
        let tables = SqlDatabase {
            tables: [("a", &left), ("b", &right)]
                .into_iter()
                .map(|(name, values)| {
                    (
                        name.into(),
                        SqlTable {
                            columns: vec!["x".into()],
                            rows: values.iter().map(|value| vec![(*value).into()]).collect(),
                            ..SqlTable::default()
                        },
                    )
                })
                .collect(),
            ..SqlDatabase::default()
        };
        for from in [
            "a RIGHT JOIN b ON a.x=b.x",
            "a RIGHT OUTER JOIN b ON a.x=b.x",
            "a AS l RIGHT JOIN b AS r ON l.x=r.x",
            "a RIGHT JOIN b USING(x)",
            "a RIGHT OUTER JOIN b USING(x)",
            "a NATURAL RIGHT JOIN b",
            "a NATURAL RIGHT OUTER JOIN b",
        ] {
            let joined = resolve_sql_from_table(from, &tables, &BTreeMap::new())
                .unwrap()
                .unwrap();
            assert_eq!(
                joined.rows, expected,
                "{from}, left={left:?}, right={right:?}"
            );
        }
    }
}

#[test]
fn sqlite_full_join_still_preserves_unmatched_rows_on_both_sides() {
    let tables = SqlDatabase {
        tables: [("a", ["1", "3"]), ("b", ["1", "2"])]
            .into_iter()
            .map(|(name, values)| {
                (
                    name.into(),
                    SqlTable {
                        columns: vec!["x".into()],
                        rows: values.into_iter().map(|value| vec![value.into()]).collect(),
                        ..SqlTable::default()
                    },
                )
            })
            .collect(),
        ..SqlDatabase::default()
    };
    for from in ["a FULL JOIN b ON a.x=b.x", "a FULL OUTER JOIN b USING(x)"] {
        let joined = resolve_sql_from_table(from, &tables, &BTreeMap::new())
            .unwrap()
            .unwrap();
        assert_eq!(
            joined.rows,
            [["1", "1"], ["3", SQL_NULL], [SQL_NULL, "2"]],
            "{from}"
        );
    }
}
