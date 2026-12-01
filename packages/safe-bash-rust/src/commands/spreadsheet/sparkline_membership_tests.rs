// SPDX-License-Identifier: MPL-2.0
// LibreOffice ucalc_sparkline.cxx, 94a89768afa24e0b0626e417d2b771331157071b.
use super::{Sparkline, SparklineGroup, regroup_sparklines};
use std::collections::BTreeMap;
const LIMIT: usize = 1_000_000;
fn group() -> SparklineGroup {
    SparklineGroup {
        uid: Some("original".into()),
        attributes: [("type".into(), "column".into())].into(),
        colors: [("colorHigh".into(), Some("FF123456".into()))].into(),
        formula: Some("Dates!A1:A6".into()),
        sparklines: (0..4)
            .map(|column| Sparkline {
                row: 6,
                column,
                formula: format!("Data!{0}1:{0}6", char::from(b'A' + column as u8)),
            })
            .collect(),
    }
}
fn memberships(groups: &[SparklineGroup]) -> BTreeMap<usize, String> {
    groups
        .iter()
        .flat_map(|g| {
            g.sparklines
                .iter()
                .map(|l| (l.column, g.uid.clone().unwrap()))
        })
        .collect()
}
#[test]
fn libreoffice_ungroup_then_join_an_existing_group_retains_sources_and_settings() {
    let groups = vec![group()];
    let separate = regroup_sparklines(
        &groups,
        &[(6, 2, Some("third".into())), (6, 3, Some("fourth".into()))],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        memberships(&separate),
        [
            (0, "original".into()),
            (1, "original".into()),
            (2, "third".into()),
            (3, "fourth".into())
        ]
        .into()
    );
    for g in &separate {
        assert_eq!(g.attributes, groups[0].attributes);
        assert_eq!(g.colors, groups[0].colors);
        assert_eq!(g.formula, groups[0].formula);
        for l in &g.sparklines {
            assert!(groups[0].sparklines.contains(l));
        }
    }
    let joined = regroup_sparklines(
        &separate,
        &[(6, 1, Some("fourth".into())), (6, 2, Some("fourth".into()))],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        memberships(&joined),
        [
            (0, "original".into()),
            (1, "fourth".into()),
            (2, "fourth".into()),
            (3, "fourth".into())
        ]
        .into()
    );
    assert!(groups[0] == group());
}
#[test]
fn regrouping_uses_destination_settings_without_rewriting_unselected_members() {
    let mut other = group();
    other.uid = Some("other".into());
    other.attributes.insert("type".into(), "line".into());
    other.sparklines = vec![Sparkline {
        row: 9,
        column: 0,
        formula: "#REF!".into(),
    }];
    let groups = vec![group(), other.clone()];
    let joined = regroup_sparklines(&groups, &[(6, 2, Some("other".into()))], LIMIT).unwrap();
    assert_eq!(joined[1].attributes, other.attributes);
    assert!(joined[1].sparklines.contains(&other.sparklines[0]));
    assert_eq!(joined[1].sparklines.len(), 2);
    assert_eq!(joined[0].sparklines.len(), 3);
}
#[test]
fn removing_members_keeps_other_groups_and_empty_assignments_are_exact_noops() {
    let groups = vec![group()];
    assert!(regroup_sparklines(&groups, &[], LIMIT).unwrap() == groups);
    let kept = regroup_sparklines(&groups, &[(6, 0, None), (6, 3, None)], LIMIT).unwrap();
    assert_eq!(kept[0].sparklines.len(), 2);
    assert_eq!(kept[0].sparklines[0].column, 1);
    assert!(
        regroup_sparklines(
            &groups,
            &(0..4).map(|c| (6, c, None)).collect::<Vec<_>>(),
            LIMIT
        )
        .unwrap()
        .is_empty()
    );
}
#[test]
fn invalid_memberships_and_exhausted_budgets_leave_the_original_unchanged() {
    let groups = vec![group()];
    for changes in [
        vec![(6, 0, None), (6, 0, Some("new".into()))],
        vec![(9, 9, None)],
        vec![(6, 0, Some("".into()))],
        vec![(6, 0, Some("bad\n".into()))],
    ] {
        assert!(regroup_sparklines(&groups, &changes, LIMIT).is_err());
    }
    assert!(regroup_sparklines(&groups, &[(6, 0, Some("new".into()))], 1).is_err());
    assert!(groups[0] == group());
    let mut duplicate = group();
    duplicate.uid = Some("duplicate".into());
    assert!(regroup_sparklines(&[group(), duplicate], &[], LIMIT).is_err());
}
#[test]
fn new_groups_inherit_the_first_matching_source_and_unchanged_members_keep_order() {
    let mut other = group();
    other.uid = Some("other".into());
    other.attributes.insert("type".into(), "line".into());
    for line in &mut other.sparklines {
        line.row = 9;
    }
    let result = regroup_sparklines(
        &[group(), other],
        &[(9, 0, Some("new".into())), (6, 1, Some("new".into()))],
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        result[2].attributes.get("type").map(String::as_str),
        Some("column")
    );
    assert_eq!(
        result[2]
            .sparklines
            .iter()
            .map(|l| (l.row, l.column))
            .collect::<Vec<_>>(),
        [(6, 1), (9, 0)]
    );
    assert_eq!(
        result[0]
            .sparklines
            .iter()
            .map(|l| l.column)
            .collect::<Vec<_>>(),
        [0, 2, 3]
    );
}
#[test]
fn ungrouping_cannot_multiply_large_shared_settings_beyond_the_budget() {
    let mut original = group();
    original.formula = Some("source".repeat(1024));
    original.sparklines = (0..256)
        .map(|column| Sparkline {
            row: 6,
            column,
            formula: "Data!A1:A6".into(),
        })
        .collect();
    let requests = (0..256)
        .map(|c| (6, c, Some(format!("group-{c}"))))
        .collect::<Vec<_>>();
    assert!(regroup_sparklines(std::slice::from_ref(&original), &requests, LIMIT).is_err());
    assert_eq!(original.sparklines.len(), 256);
}
