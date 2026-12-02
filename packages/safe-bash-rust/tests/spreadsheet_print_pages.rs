use safe_bash_rust::commands::spreadsheet::{
    Axis, Print, PrintAxis, PrintLayout, PrintPageSettings, Scale,
};
use std::collections::{BTreeMap, BTreeSet};
const LIMIT: usize = 8 * 1024 * 1024;

#[test]
fn gnumeric_page_order_and_landscape_centering() {
    // Ported from spreadsheet-engine/src/rendering/print/layout.test.ts;
    // expected geometry follows Gnumeric print.c compute_sheet_pages/print_page.
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [0, 3],
        repeat: None,
        breaks: &breaks,
    };
    let mut print = Print {
        margins: Some([Some(10.); 4]),
        ..Default::default()
    };
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [41., 41.],
            headings: [0.; 2],
            center: [false; 2],
            across_then_down: false,
        },
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        layout
            .pages()
            .map(|p| (p.rows.range, p.columns.range))
            .collect::<Vec<_>>(),
        [
            ([0, 1], [0, 1]),
            ([2, 3], [0, 1]),
            ([0, 1], [2, 3]),
            ([2, 3], [2, 3])
        ]
    );
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [41., 41.],
            headings: [0.; 2],
            center: [false; 2],
            across_then_down: true,
        },
        LIMIT,
    )
    .unwrap();
    assert_eq!(
        layout
            .pages()
            .map(|p| (p.rows.range, p.columns.range))
            .collect::<Vec<_>>(),
        [
            ([0, 1], [0, 1]),
            ([0, 1], [2, 3]),
            ([2, 3], [0, 1]),
            ([2, 3], [2, 3])
        ]
    );
    print.orientation = Some("landscape");
    print.scale = Some(Scale::Percentage(50.));
    print.first_page_number = Some(7);
    print.use_first_page_number = true;
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [41., 60.],
            headings: [0.; 2],
            center: [true; 2],
            across_then_down: false,
        },
        LIMIT,
    )
    .unwrap();
    assert_eq!(layout.paper, [60., 41.]);
    assert_eq!(layout.scale, 0.5);
    assert_eq!(layout.pages().len(), 1);
    let page = layout.pages().next().unwrap();
    assert_eq!(page.number, 7);
    assert_eq!(page.origin, [20., 10.5]);
}

#[test]
fn gnumeric_fit_uses_one_scale_and_a_two_point_single_page_allowance() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [0, 3],
        repeat: None,
        breaks: &breaks,
    };
    let mut print = Print {
        margins: Some([Some(10.); 4]),
        scale: Some(Scale::Fit(1., 1.)),
        ..Default::default()
    };
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [40., 40.],
            headings: [0.; 2],
            center: [false; 2],
            across_then_down: false,
        },
        LIMIT,
    )
    .unwrap();
    assert!((layout.scale - 20. / 42.).abs() < 1e-12);
    assert_eq!(layout.pages().len(), 1);
    // Headings are scaled with the sheet and reserve space on both axes.
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [40., 40.],
            headings: [10., 5.],
            center: [false; 2],
            across_then_down: false,
        },
        LIMIT,
    )
    .unwrap();
    assert!((layout.scale - 20. / 52.).abs() < 1e-12);
    assert_eq!(layout.pages().len(), 1);
    // Gnumeric normalizes a percentage that underflows to zero to 100%.
    print.scale = Some(Scale::Percentage(f64::from_bits(1)));
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [40., 40.],
            headings: [0.; 2],
            center: [false; 2],
            across_then_down: false,
        },
        LIMIT,
    )
    .unwrap();
    assert_eq!(layout.scale, 1.);
}

#[test]
fn repeated_titles_and_oversized_cells_keep_their_page_geometry() {
    let sizes = BTreeMap::from([(
        2,
        Axis {
            size: Some(70.),
            ..Default::default()
        },
    )]);
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [2, 3],
        repeat: Some([0, 0]),
        breaks: &breaks,
    };
    let print = Print::default();
    let layout = PrintLayout::new(
        &axis,
        &axis,
        &PrintPageSettings {
            print: &print,
            paper: [51., 51.],
            headings: [10., 5.],
            center: [true; 2],
            across_then_down: true,
        },
        LIMIT,
    )
    .unwrap();
    let pages: Vec<_> = layout.pages().collect();
    assert_eq!(pages.len(), 9);
    assert_eq!(pages[0].rows.repeat_size, 10.);
    assert_eq!(pages[0].columns.repeat_size, 10.);
    assert_eq!(pages[0].columns.size, 30.);
    assert_eq!(pages[1].columns.offset, 30.);
    assert_eq!(pages[3].rows.offset, 35.);
    assert!(pages.iter().all(|p| p.origin[0] >= 0. && p.origin[1] >= 0.));
}

#[test]
fn page_products_numbers_and_invalid_geometry_are_bounded() {
    let sizes = BTreeMap::new();
    let hidden = BTreeSet::new();
    let breaks = BTreeSet::new();
    let mut axis = PrintAxis {
        sizes: &sizes,
        default_size: 10.,
        hidden: &hidden,
        extent: [0, 99],
        repeat: None,
        breaks: &breaks,
    };
    let mut print = Print::default();
    fn settings(print: &Print) -> PrintPageSettings<'_> {
        PrintPageSettings {
            print,
            paper: [11., 11.],
            headings: [0.; 2],
            center: [false; 2],
            across_then_down: false,
        }
    }
    assert!(PrintLayout::new(&axis, &axis, &settings(&print), 100_000).is_err());
    axis.extent = [0, 1];
    print.use_first_page_number = true;
    print.first_page_number = Some(u32::MAX);
    assert!(PrintLayout::new(&axis, &axis, &settings(&print), LIMIT).is_err());
    print.use_first_page_number = false;
    assert_eq!(
        PrintLayout::new(&axis, &axis, &settings(&print), LIMIT)
            .unwrap()
            .pages()
            .next()
            .unwrap()
            .number,
        1
    );
    for value in [f64::NAN, f64::INFINITY, -1.] {
        print.margins = Some([Some(value); 4]);
        assert!(PrintLayout::new(&axis, &axis, &settings(&print), LIMIT).is_err());
    }
    print.margins = None;
    for value in [f64::NAN, f64::INFINITY, -1., 0.5] {
        print.scale = Some(Scale::Fit(value, 1.));
        assert!(PrintLayout::new(&axis, &axis, &settings(&print), LIMIT).is_err());
    }
    print.scale = None;
    axis.default_size = 0.;
    assert_eq!(
        PrintLayout::new(&axis, &axis, &settings(&print), LIMIT)
            .unwrap()
            .pages()
            .len(),
        0
    );
}
