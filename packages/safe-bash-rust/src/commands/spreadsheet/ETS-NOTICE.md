`office_formula_ets.rs` adapts `ScETSForecastCalculation::CalcPeriodLen` and the
sorting, aggregation and gap-filling approach in LibreOffice
`sc/source/core/tool/interpr8.cxx` at
`d074a941cc9581f5ca073c04fe5ea5f992e6f95d` (MPL-2.0; LICENSE.LibreOffice).
The Rust port bounds memory and calculation work, scales observations before
subtraction, averages all duplicate observations, counts singleton groups,
validates every gap, and handles calendar month ends in both Excel date systems.
It ignores rounding noise relative to the magnitudes of the compared observations,
without a fixed absolute threshold that would erase small-valued cycles.
It does not invoke the unrelated Holt-Winters fitting code to detect a period.
The 30% missing-point allowance is measured against the completed timeline,
not the supplied observations. Duplicate timestamps do not enlarge this limit.

The missing-point boundary regression adapts Gridcraft's
`series_completes_a_long_gap_at_the_missing_point_limit` in
`crates/functions/src/ets.rs` at `623061303f437ed91124d44fb1a092b3aeeb18ac`
(MIT; LICENSE.Gridcraft). Constant observations and shorter timelines isolate
the acceptance limit from the different forecasting and interpolation methods;
additional checks cover duplicates and calendar-month gaps.

`tests/fixtures/libreoffice-ets-seasonality.tsv` retains Sheet2 S1:T39 of the
original upstream `sc/qa/unit/data/functions/statistical/fods/forecast.ets.add.fods`
at that revision, including its repeated timestamps. Its nine-point cycle is
checked by the original `CalcPeriodLen` algorithm. That workbook tests forecasting;
it does not contain an independent cached SEASONALITY formula result.

`tests/fixtures/excel-ets-seasonality.tsv` contains the numeric observations and
dates in A4:B60 of Microsoft's publicly downloadable `Forecast_ets_example.xlsx`:
https://download.microsoft.com/download/7/8/E/78E7FB59-A554-4586-B3F4-AEAEBC4036AF/Forecast_ets_example.xlsx
The original workbook's cached I75 result is 12 for
`FORECAST.ETS.SEASONALITY($B$4:$B$60,$A$4:$A$60,1,1)`.
Only the factual input numbers are reproduced; no Microsoft implementation is
copied. Additional tests use constructed repeating, trending and constant data.
