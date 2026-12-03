Original resvg `text/textLength` fixtures from
https://github.com/linebender/resvg/tree/e627252fd9378872e71ec69b0dd1511d2200e744/crates/resvg/tests/tests.
Tests substitute the bundled monospace font for Noto Sans and compare authored
layout with explicitly positioned text. Zero lengths retain natural advances,
as in resvg and Chromium. Nested adjustments follow the SVG text layout rules;
browsers differ on nested spans and their DOM text measurement APIs.
See `../LICENSE.resvg` for the upstream MIT license.
