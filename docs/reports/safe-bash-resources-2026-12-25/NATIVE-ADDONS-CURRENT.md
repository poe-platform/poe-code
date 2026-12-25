# Native addon and WASM counterparts — interim

Updated 2026-12-25T06:56:26.319883+00:00. All 80 cold trials and 60 warm outputs passed independent decoding/geometry checks. Native addons and WASM engines use the same Node 26.15 host; operating-system capabilities and browser availability differ. Cold cells include startup and in-process preparation/validation.

| Task / size | Native addon peak RSS min–max / median CPU | WASM Node peak RSS / median CPU | Fidelity |
|---|---:|---:|---|
| resvg-native / large | 90.9–91.7 MiB / 0.0782 s (n=10) | 115.6 MiB max / 0.1915 s (n=10) | Every decoded RGBA pixel matches resvg WASM |
| resvg-native / medium | 66.9–67.5 MiB / 0.0451 s (n=10) | 93.8 MiB max / 0.1281 s (n=10) | Every decoded RGBA pixel matches resvg WASM |
| resvg-native / small | 59.1–60.0 MiB / 0.0344 s (n=10) | 87.0 MiB max / 0.0976 s (n=10) | Every decoded RGBA pixel matches resvg WASM |
| sharp-resize / large | 99.8–100.9 MiB / 0.0978 s (n=10) | 345.3–387.5 MiB / 0.7172 s (n=10) | Independent dimensions and full-image error against Pillow; raw RGB API vs PPM CLI |
| sharp-resize / small | 76.6–82.0 MiB / 0.0735 s (n=10) | 243.2–261.3 MiB / 0.5188 s (n=10) | Independent dimensions and full-image error against Pillow; raw RGB API vs PPM CLI |
| sharp-svg / large | 89.7–95.4 MiB / 0.0790 s (n=10) | 115.6 MiB max / 0.1915 s (n=10) | Geometry passes; maximum RGB MAE 0.010459 vs resvg WASM |
| sharp-svg / medium | 81.7–82.7 MiB / 0.0677 s (n=10) | 93.8 MiB max / 0.1281 s (n=10) | Geometry passes; maximum RGB MAE 0.020391 vs resvg WASM |
| sharp-svg / small | 76.5–78.2 MiB / 0.0626 s (n=10) | 87.0 MiB max / 0.0976 s (n=10) | Geometry passes; maximum RGB MAE 0.079865 vs resvg WASM |

The SVG fixtures are geometric, without a broad text/font corpus. resvg native and WASM wrappers are 2.6.2; every decoded output pixel matched on these fixtures. Sharp uses native libvips and librsvg for SVG, so it is a different renderer. Do not infer complete renderer equivalence from this corpus.

For resize, Sharp consumes RGB samples parsed by the measured JS harness from the same PPM. The WASM route runs the actual vips CLI with its PPM parser and SafeFS/worker adapter. These deployment boundaries are part of their observed cost; this is not an isolated C-kernel comparison.

Exact native addon artifacts and platform dependency closure are in native-counterpart-install-receipt.json; actual linked-library versions are saved in each engine-ready event and native-counterpart-cold-summary.json. Runs of 20 repeated calls remain separate; they are not extra independent cold trials.

## Repeated use

Each row is one process performing twenty small-input calls. Every output was checked. These are total process peaks and CPU, not independent cold trials or proof of long-term retention behavior.

| Native addon / small input | Process peak RSS MiB | Total process CPU s | Validated calls |
|---|---:|---:|---:|
| resvg-native | 65.2 | 0.0679 | 20 |
| sharp-svg | 84.7 | 0.1137 | 20 |
| sharp-resize | 92.9 | 0.2102 | 20 |

[Exact cold trial keys](native-counterpart-cold-summary.json) · [Repeated process keys](native-counterpart-warm-summary.json) · [Native installation receipt](native-counterpart-install-receipt.json) · [Frozen driver and validators](native-counterpart-run-receipt.json).
