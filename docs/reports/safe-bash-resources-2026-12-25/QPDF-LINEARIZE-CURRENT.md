# Same-work QPDF linearization comparison — interim

Both artifacts run `--linearize` on identical inputs and preserve all checked page contents. Each cell shows whole-process peak RSS min–max MiB / median total CPU seconds, with validated cold trial count. Counts below ten are provisional.

| PDF pages | Existing QPDF 12.4.3 / Node | Standalone QPDF 11.0.0 / Node | Existing QPDF 12.4.3 / Bun | Standalone QPDF 11.0.0 / Bun |
|---|---:|---:|---:|---:|
| 3 | 103.7–105.6 / 0.2060 (10/10) | 67.8–70.8 / 0.0733 (10/10) | 94.2–104.0 / 0.1759 (10/10) | 64.9–66.6 / 0.0852 (10/10) |
| 12 | 109.1–111.8 / 0.2336 (10/10) | 69.4–72.1 / 0.0823 (10/10) | 99.9–110.5 / 0.2060 (10/10) | 67.7–70.3 / 0.1002 (10/10) |
| 48 | 114.3–119.8 / 0.2899 (10/10) | 75.2–78.2 / 0.1205 (10/10) | 109.9–117.4 / 0.2487 (10/10) | 73.9–76.2 / 0.1321 (10/10) |

Safe Bash package 0.0.6 already provides QPDF 12.4.3. It runs in a disposable worker over supplied SafeFS with its existing resource limits and cancellation. The standalone candidate’s wrapper 0.0.2 was published in 2022 and contains QPDF 11.0.0. It has a different API/worker/budget boundary. The observed gap includes both that boundary and the engine version; it does not isolate the cost of a particular safeguard or version change.

Every cold output is checked for page count, each expected text occurrence and the linearization dictionary. Native MuPDF independently rendered all 126 pages of each artifact’s six qualification outputs, and every RGB pixel matched the original. This establishes equal work on this corpus, not general PDF feature parity. Actual engine version commands were recorded separately and never used as performance results.

For inclusion, prefer the existing bounded integration over adding an older duplicate solely for a lower standalone peak. This is an alternate artifact/interface comparison, not a missing QPDF implementation. No core/package changes were made.

Evidence: qpdf-linearize-receipt.json, qpdf-linearize-summary.json, qpdf-linearize-raster-qualification.json, imagepdf-existing-versions.json and imagepdf-cold-receipt.json.

Supporting evidence: [imagepdf-cold-receipt.json](imagepdf-cold-receipt.json) · [imagepdf-existing-versions.json](imagepdf-existing-versions.json) · [qpdf-linearize-raster-qualification.json](qpdf-linearize-raster-qualification.json) · [qpdf-linearize-receipt.json](qpdf-linearize-receipt.json).
