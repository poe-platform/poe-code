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
additional checks cover duplicates and calendar-month gaps. Consecutive gaps
use linear interpolation, as in Gridcraft and Univer; the original long-gap
trend regression covers 2,000 and 4,000-point completed timelines.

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

`office_formula_ets_fit.rs` ports Univer's `basics/ets-model.ts` at
`b2d4af1a8284188a542896f4b9371cf13cae6adf` (Apache-2.0; LICENSE.Univer):
seasonal initialization, short-history completion, candidate smoothing weights,
holdout scoring and additive state updates. The unstable-trend fallback also
applies to seasonal models and anchors the last observation to its actual
seasonal phase; the original Microsoft workbook verifies this correction.
The forecast/statistic regression groups also adapt Gridcraft's `ets.rs` at the
revision cited above (MIT). The original numerical expectations in Univer's
`forecast-ets-stat/__tests__/index.spec.ts` cover short and partial seasons.

The Rust integration charges fitting passes against the existing work limit,
scales observations before fitting, and retains only the most recent fitted
history, with exact input and option comparisons before reuse. Prediction
intervals accumulate square roots of the innovation variance terms with
`hypot`, avoiding intermediate overflow and false zero-width intervals at
distant horizons. Regressions compare the closed form with independently
summed innovation variances and the random-walk limit.

The original Microsoft `Forecast_ets_example.xlsx` and all 77 formula caches
are retained in `tests/fixtures/Forecast_ets_example.xlsx` and
`tests/fixtures/excel-ets-forecast.tsv`. The latter records the download URL
and SHA-256. These independent values must not be regenerated from the engine.
They are checked after import, JSON reopening and Excel export/reopening;
only factual input numbers and cached results are used, not Microsoft code.
