# Playwright CLI: host and browser resources — interim

Ten fresh Chrome sessions passed the actual published CLI workload: open the local page, capture all 1,000 accessibility snapshot records, evaluate the count, and independently check every DOM value. Every session acquired and released its browser lease exactly once.

| Resource component | Memory observed across 10 trials | Median CPU | Measurement |
|---|---:|---:|---|
| Node host | 203.1–213.3 MiB peak RSS | 1.0057 s | Kernel wait4; includes browser service control, screenshot and cleanup |
| Chrome process tree | 392.0–395.9 MiB sampled complete PSS | 1.0300 s observed | Sampled lower-bound evidence; launch, screenshot and plugin cleanup excluded |
| Chrome process tree, summed RSS | 1062.5–1072.9 MiB sampled RSS | Same browser CPU above | Shared pages counted more than once; use PSS alongside this |

The Node and Chrome maxima must not be added: they were not measured as one synchronized aggregate peak. All before/after CDP process IDs must appear in the sampler. Sample intervals, missing-PSS counts, exact browser version, full command output and independent DOM values remain in the raw records.

The original failed qualification checked the initial blank tab even though the CLI had successfully opened another tab. The corrected harness locates the exact fixture URL in the same owned browser context and validates its complete contents. Original evidence remains preserved. No production code changed.

Sources: playwright-browser-v3-receipt.json, playwright-browser-summary.json, and browser-runs/browser-playwright-cli-cold-*/.

[Exact measured values](playwright-browser-summary.json) · [Independent archive-only verification](package-coverage-portable-integrity.json). All ten browser trials are checked against complete DOM/snapshot outputs and sampled process records; their host and browser peaks remain separate.

Supporting evidence: [playwright-browser-v3-receipt.json](playwright-browser-v3-receipt.json).
