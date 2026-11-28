These Rust algorithms and regression cases adapt the GOffice 0.10.61 chart
geometry already ported in Poe Code's spreadsheet-engine at
5fd0eabde0bbf1da394b3e5bab9950cbf45a2792. They are GPL-2.0-or-later;
see `../../../../LICENSE.GNUMERIC`.

Original sources and authors:

- `goffice/graph/gog-axis.c`, Copyright (C) 2003-2004 Jody Goldberg.
- `goffice/math/go-math.c`, Morten Welinder (epsilon-aware rounding), GPL-2.0-or-3.0.
- `plugins/plot_pie/gog-pie.c`, Copyright (C) 2003-2004 Jody Goldberg.
- `goffice/graph/gog-chart-map.c`, Copyright (C) 2006-2007 Emmanuel Pacaud.
- `goffice/utils/go-geometry.c`, Copyright (C) 2005 Emmanuel Pacaud.
- `goffice/utils/go-marker.c`, Copyright (C) 2003-2007 Emmanuel Pacaud.
- `goffice/graph/gog-error-bar.c`, Copyright (C) 2004 Jean Brefort.

The authenticated GOffice archive SHA-256 is
`558597fd9ca59b93ff562750218d1e7ea8ec3c8d0ed6a5cc096aa715ef909a15`.
Per-file hashes and the independent native oracle qualification are recorded in
`docs/ssconvert/chart-rendering-verification.json` at the above Poe Code revision.
Tests retain the source regression inputs and numerical expectations, including
native evaluation order. JavaScript runtime checks for enum values and integer
counts become Rust types. Generator cancellation becomes dropping a streaming
iterator; skipped input still consumes the caller's explicit work budget.

These modules cover explicit-bound axes, automatic linear bounds, single-ring
pie wedges, Cartesian straight/step paths, rotated label geometry, marker paths
and Cartesian error bars. The automatic-bound tests use values produced by
compiling the original `map_linear_auto_bound` C function from the authenticated
archive above with its epsilon-aware rounding helpers. These geometry modules
do not implement a complete chart renderer, chart persistence, or XLSX charts.
