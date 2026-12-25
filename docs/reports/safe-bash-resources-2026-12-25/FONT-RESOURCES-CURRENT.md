# Fonts, visible output and resource cost — interim

The pinned LibreOffice WASM runtime contains **126 font resources totaling 52,617,932 bytes (50.18 MiB)**. They occupy 54.6% of its 91.88 MiB runtime data image. This is shipped payload, not a measured marginal RSS cost. The engine caches the complete data image; removing fonts would require a separately validated build and cannot be assigned an equal peak-memory saving.

Every font was read from its exact byte range in the pinned runtime image and inspected with native Fontconfig. Temporary extracted copies were removed. The table tests individual code points, not complete languages:

| Test character | Shipped font resources with character-map coverage |
|---|---:|
| A · U+0041 | 120 |
| Α · U+0391 | 62 |
| П · U+041F | 62 |
| 中 · U+4E2D | 0 |
| 文 · U+6587 | 0 |
| ا · U+0627 | 18 |
| क · U+0915 | 4 |

This agrees with the rich DOCX render failure: the DOCX preserves `中文`, but the default PDF displays blank glyphs. The bundle contains no font mapping either of those two characters.

## Explicitly supplied font checks

The existing host Droid Sans Fallback font is 4,033,420 bytes and carries an Apache-2.0 notice. Its bytes were copied explicitly into supplied SafeFS; the WASM engine never receives ambient host-font access. No package was installed or production bundle changed.

LibreOffice still failed the Chinese output check after placing the font under `/usr/share/fonts`, after adding a Fontconfig include/directory, and with `SAL_FONTPATH`. Corrected filesystem tracing confirms lookup of the font name for the latter two probes, but the resulting PDFs still omit the glyphs. This does not establish a generally supported external-font route or isolate the remaining renderer/adapter cause. Failed quality probes receive no successful performance ranking.

Typst’s documented `--font-path` option works for an authored one-page source containing Latin, Greek, Cyrillic and the Chinese phrase. Both Node and Bun qualification pages were visually inspected. Every cold output must preserve all text, identify the embedded fallback font, and match every RGB pixel of the independently rendered qualification page. This is an authored-document route, not an office-file converter.

| Typst with supplied font | Valid cold trials | Peak RSS range MiB | Median process CPU seconds | PDF bytes |
|---|---:|---:|---:|---:|
| bun | 10/10 | 337.7–380.7 | 0.5510 | 15026–15026 |
| node | 10/10 | 273.1–279.1 | 0.4556 | 15026–15026 |

Counts below ten are provisional. Peak RSS and CPU include the host, engine startup, font/source buffers and conversion. They are complete profile costs, not the incremental cost of the 3.85 MiB supplied font. One short phrase does not qualify general CJK, complex-script shaping or arbitrary Unicode fonts.

Evidence: soffice-font-coverage.json, soffice-font-fixture-receipt.json, font-trace-selfcheck.json, font-resources-summary.json and typst-font-receipt.json. Earlier zero-access trace observations are excluded after a reproduced observer mistake; conversion/fidelity results remain preserved.

Supporting evidence: [font-trace-selfcheck.json](font-trace-selfcheck.json) · [soffice-font-coverage.json](soffice-font-coverage.json) · [soffice-font-fixture-receipt.json](soffice-font-fixture-receipt.json) · [typst-font-receipt.json](typst-font-receipt.json).
