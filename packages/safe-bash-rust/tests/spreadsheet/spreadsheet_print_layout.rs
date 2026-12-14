use safe_bash_rust::commands::spreadsheet::{Axis, PrintAxis};
use std::collections::{BTreeMap, BTreeSet};
const LIMIT: usize = 8 * 1024 * 1024;

#[test]
fn print_pages_keep_rows_intact_and_do_not_repeat_the_title_twice() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [0, 9],
        repeat: None,
        breaks: &breaks,
    };
    let ranges = |axis: &PrintAxis<'_>| {
        axis.pages(61., LIMIT)
            .unwrap()
            .iter()
            .map(|p| p.range)
            .collect::<Vec<_>>()
    };
    assert_eq!(ranges(&axis), [[0, 2], [3, 5], [6, 8], [9, 9]]);
    axis.repeat = Some([0, 0]);
    let pages = axis.pages(61., LIMIT).unwrap();
    assert_eq!(
        pages.iter().map(|p| p.range).collect::<Vec<_>>(),
        [[0, 2], [3, 4], [5, 6], [7, 8], [9, 9]]
    );
    assert_eq!(pages[0].repeat, None);
    assert_eq!(pages[1].repeat, Some([0, 0]));
    axis.extent = [2, 7];
    axis.repeat = Some([0, 3]);
    // Only the part of the title before the body is repeated. If the title
    // alone exceeds a page, report it rather than looping or losing content.
    assert!(axis.pages(61., LIMIT).is_err());
    let scale = axis.fit(61., 1, 1., LIMIT).unwrap();
    assert_eq!(axis.pages(61. / scale, LIMIT).unwrap().len(), 1);
}

#[test]
fn hidden_axes_and_manual_breaks_use_original_cell_identities() {
    let sizes = BTreeMap::from([(
        3,
        Axis {
            size: Some(40.),
            ..Default::default()
        },
    )]);
    let hidden = BTreeSet::from([0, 1, 4, 9]);
    let breaks = BTreeSet::from([2, 6, 20]);
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [0, 9],
        repeat: None,
        breaks: &breaks,
    };
    let pages = axis.pages(61., LIMIT).unwrap();
    assert_eq!(
        pages.iter().map(|p| p.range).collect::<Vec<_>>(),
        [[2, 4], [5, 5], [6, 8]]
    );
    assert_eq!(
        pages.iter().map(|p| p.size).collect::<Vec<_>>(),
        [60., 20., 60.]
    );
}

#[test]
fn fitting_accounts_for_repeated_rows_on_every_page() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [0, 9],
        repeat: None,
        breaks: &breaks,
    };
    let scale = axis.fit(61., 2, 1., LIMIT).unwrap();
    assert!((scale - 61. / 101.).abs() < 0.001, "{scale}");
    assert_eq!(axis.pages(61. / scale, LIMIT).unwrap().len(), 2);
    axis.repeat = Some([0, 0]);
    let scale = axis.fit(61., 2, 1., LIMIT).unwrap();
    assert!((scale - 61. / 121.).abs() < 0.001, "{scale}");
    assert_eq!(axis.pages(61. / scale, LIMIT).unwrap().len(), 2);
    assert_eq!(axis.fit(1000., 1, 1., LIMIT).unwrap(), 1.);
}

#[test]
fn oversized_cells_are_split_without_discarding_their_contents() {
    let sizes = BTreeMap::from([(
        0,
        Axis {
            size: Some(150.),
            ..Default::default()
        },
    )]);
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [0, 1],
        repeat: None,
        breaks: &breaks,
    };
    let pages = axis.pages(61., LIMIT).unwrap();
    assert_eq!(
        pages
            .iter()
            .map(|p| (p.range, p.offset, p.size))
            .collect::<Vec<_>>(),
        [([0, 0], 0., 60.), ([0, 0], 60., 60.), ([0, 1], 120., 50.)]
    );
}

#[test]
fn print_pagination_is_bounded_and_rejects_invalid_geometry() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [0, 1_048_575],
        repeat: None,
        breaks: &breaks,
    };
    assert!(axis.pages(61., 128).is_err());
    for invalid in [0., -1., f64::NAN, f64::INFINITY] {
        assert!(axis.pages(invalid, LIMIT).is_err());
    }
    axis.extent = [1, 0];
    assert!(axis.pages(61., LIMIT).is_err());
}

#[test]
fn fit_shrinks_when_titles_leave_no_room_at_intermediate_scales() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 20.,
        hidden: &hidden,
        extent: [10, 19],
        repeat: Some([0, 9]),
        breaks: &breaks,
    };
    let scale = axis.fit(61., 2, 1., LIMIT).unwrap();
    assert!((scale - 61. / 301.).abs() < 1e-8, "{scale}");
    assert_eq!(axis.pages(61. / scale, LIMIT).unwrap().len(), 2);
    // Even the initial grid rule cannot fit at 100%, but shrinking can fit it.
    axis.repeat = None;
    let scale = axis.fit(0.5, 1, 1., LIMIT).unwrap();
    assert_eq!(axis.pages(0.5 / scale, LIMIT).unwrap().len(), 1);
}

#[test]
fn manual_breaks_cannot_be_removed_by_fitting_and_hidden_sheets_have_no_pages() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::from([2, 4]);
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [0, 5],
        repeat: None,
        breaks: &breaks,
    };
    assert_eq!(
        axis.fit(100., 1, 1., LIMIT).unwrap_err(),
        "Manual page breaks exceed the requested page count"
    );
    assert_eq!(axis.fit(100., 0, 1., LIMIT).unwrap(), 1.);
    axis.default_size = 0.;
    assert!(axis.pages(100., LIMIT).unwrap().is_empty());
    assert_eq!(axis.fit(100., 1, 1., LIMIT).unwrap(), 1.);
}

#[test]
fn upstream_gnumeric_title_and_hidden_row_pagination() {
    // Ported from spreadsheet-engine/src/rendering/print/pagination.test.ts,
    // whose expectations exercise Gnumeric print.c's paginate/adjust_repetition.
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::from([1]);
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [0, 5],
        repeat: Some([0, 1]),
        breaks: &breaks,
    };
    let pages = axis.pages(31., LIMIT).unwrap();
    assert_eq!(
        pages
            .iter()
            .map(|p| (p.range, p.size, p.repeat, p.repeat_size))
            .collect::<Vec<_>>(),
        [([0, 3], 30., None, 0.), ([4, 5], 20., Some([0, 1]), 10.)]
    );
}

#[test]
fn sparse_full_height_axis_fits_without_visiting_each_row() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 15.,
        hidden: &hidden,
        extent: [0, 1_048_575],
        repeat: None,
        breaks: &breaks,
    };
    let scale = axis.fit(720., 1, 1., 32_768).unwrap();
    let pages = axis.pages(720. / scale, 512).unwrap();
    assert_eq!(pages.len(), 1);
    assert_eq!(pages[0].range, axis.extent);
    assert_eq!(pages[0].size, 15. * 1_048_576.);
}

#[test]
fn sparse_pagination_matches_gnumeric_row_walk() {
    // A direct row-by-row oracle follows compute_group/adjust_repetition from
    // Gnumeric print.c. Unlike the implementation it does not compress runs.
    // Keep boundary rows visible and every row/title smaller than a page, so
    // Gnumeric's oversized-row truncation is not part of this comparison.
    for mask in 0..64 {
        let hidden: BTreeSet<_> = (1..7).filter(|r| mask & (1 << (r - 1)) != 0).collect();
        let sizes = BTreeMap::from([
            (
                2,
                Axis {
                    size: Some(15.),
                    ..Default::default()
                },
            ),
            (
                5,
                Axis {
                    size: Some(5.),
                    ..Default::default()
                },
            ),
        ]);
        for capacity in [36., 41., 61.] {
            for titles in [None, Some([0, 0]), Some([0, 1])] {
                for breaks in [BTreeSet::new(), BTreeSet::from([3, 6])] {
                    let axis = PrintAxis {
                        sizes: &sizes,
                        default_size: 10.,
                        hidden: &hidden,
                        extent: [0, 7],
                        repeat: titles,
                        breaks: &breaks,
                    };
                    let size = |r| {
                        if hidden.contains(&r) {
                            0.
                        } else {
                            sizes.get(&r).and_then(|s| s.size).unwrap_or(10.)
                        }
                    };
                    let mut expected = Vec::new();
                    let mut start = 0;
                    while start < 8 {
                        while start < 8 && size(start) == 0. {
                            start += 1;
                        }
                        if start == 8 {
                            break;
                        }
                        let repeat =
                            titles.and_then(|[a, b]| (a < start).then(|| [a, b.min(start - 1)]));
                        let repeat_size = repeat.map_or(0., |[a, b]| (a..=b).map(size).sum());
                        let mut end = start;
                        let mut occupied = 0.;
                        while end < 8 {
                            if end > start
                                && (breaks.contains(&end)
                                    || 1. + repeat_size + occupied + size(end) > capacity)
                            {
                                break;
                            }
                            occupied += size(end);
                            end += 1;
                        }
                        expected.push(safe_bash_rust::commands::spreadsheet::PrintBand {
                            range: [start, end - 1],
                            offset: 0.,
                            size: occupied,
                            repeat,
                            repeat_size,
                        });
                        start = end;
                    }
                    assert_eq!(
                        axis.pages(capacity, LIMIT).unwrap(),
                        expected,
                        "hidden={hidden:?} capacity={capacity} titles={titles:?} breaks={breaks:?}"
                    );
                }
            }
        }
    }
}
