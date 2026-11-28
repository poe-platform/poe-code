//! Native chart geometry for workbook rendering and previews.
//!
//! GOffice 0.10.61 algorithms, GPL-2.0-or-later. See chart/NOTICE.md.
//! These are resolved geometry operations, not a complete chart renderer or
//! an XLSX chart codec. Axis bounds, styles, text measurement and clipping are
//! supplied by the caller. Data iterators use constant auxiliary memory and
//! charge every input, including missing and invalid points, to the work budget.
#[path = "chart/axis.rs"]
mod axis;
#[path = "chart/error_bar.rs"]
mod error_bar;
#[path = "chart/layout.rs"]
mod layout;
#[path = "chart/line.rs"]
mod line;
#[path = "chart/marker.rs"]
mod marker;
#[path = "chart/pie.rs"]
mod pie;

pub use axis::{AxisMap, AxisRequest, AxisScale, automatic_linear_bounds};
pub use error_bar::{
    ErrorBarBounds, ErrorBarData, ErrorBarDirection, ErrorBarDisplay, ErrorBarKind,
    ErrorBarRequest, cartesian_error_bar_segments, error_bar_bounds,
};
pub use layout::{
    LabelAnchor, LabelSide, OrientedRectangle, Rectangle, oriented_bounds, position_label,
    rectangles_overlap,
};
pub use line::{Interpolation, PathCommand, SeriesPath, SeriesRequest, cartesian_series_path};
pub use marker::{MarkerCommand, MarkerGeometry, marker_geometry};
pub use pie::{NegativeMode, PieRequest, PieWedge, PieWedges, pie_wedges};

fn charge(work: &mut usize) -> Result<(), String> {
    *work = work.checked_sub(1).ok_or("Chart work limit exceeded")?;
    Ok(())
}
