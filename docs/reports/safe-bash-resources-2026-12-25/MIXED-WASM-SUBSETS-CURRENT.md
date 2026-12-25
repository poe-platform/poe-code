# Cost of using six of the seven WASM libraries

Each process runs either all seven frozen small tasks or a six-task subset that omits one library. The remaining tasks use identical inputs, defaults and relative order. Every included output must independently validate. All trials keep normal module caches, separate SafeFS sessions, one call per library and two seconds of final idle. These are different capability sets; a lower cost also means one task was not performed. All packages remain installed. The omitted command is not invoked or explicitly imported by the driver; this measures which capabilities are used, not a pruned dependency installation or bundle size.

For each of ten shuffled task orders, all eight capability sets run on Node and Bun. Set order and adjacent host-pair order are randomized. Whole-process peak RSS and user-plus-system CPU include initialization, output capture and cleanup. Do not interpret peak differences as allocations belonging to an omitted library.

Cells show **peak RSS range in MiB / median total CPU seconds (qualified/attempted processes)**. Complete cells require ten successful fresh processes.

| Included capability set | Node | Bun |
|---|---:|---:|
| All seven | 1328.1–1732.1 / 8.679 (10/10) | 1709.7–2038.8 / 11.520 (10/10) |
| Six, omitting 7zip | 1340.3–1716.7 / 8.243 (10/10) | 1714.7–2393.9 / 11.135 (10/10) |
| Six, omitting libvips | 1349.3–1672.1 / 8.250 (10/10) | 1707.0–2380.8 / 10.939 (10/10) |
| Six, omitting mupdf | 1335.4–1683.7 / 8.164 (10/10) | 1696.6–2297.0 / 11.049 (10/10) |
| Six, omitting typst | 1356.4–1726.6 / 7.918 (10/10) | 1716.8–2027.4 / 10.664 (10/10) |
| Six, omitting pandoc | 1351.0–1714.1 / 7.086 (10/10) | 1663.3–2081.9 / 8.997 (10/10) |
| Six, omitting duckdb | 1342.7–1582.6 / 7.129 (10/10) | 1708.0–1848.3 / 9.434 (10/10) |
| Six, omitting soffice | 653.0–785.5 / 4.558 (10/10) | 989.8–1381.3 / 6.983 (10/10) |

## Within-block subset versus all-seven ratios

Each ratio uses the same host and same relative task order within one randomized block. Lower means the subset used less of that resource; it does not establish equivalent capability or a marginal allocation.

| Omitted task | Host | Qualified pairs | Median peak ratio (range) | Median CPU ratio (range) |
|---|---|---:|---:|---:|
| 7zip | node | 10 | 0.997 (0.973–1.022) | 0.969 (0.852–1.063) |
| 7zip | bun | 10 | 0.999 (0.980–1.188) | 0.970 (0.924–1.060) |
| libvips | node | 10 | 0.979 (0.952–1.044) | 0.941 (0.846–1.043) |
| libvips | bun | 10 | 0.993 (0.978–1.181) | 0.944 (0.915–0.986) |
| mupdf | node | 10 | 0.992 (0.969–1.029) | 0.936 (0.852–1.032) |
| mupdf | bun | 10 | 0.991 (0.963–1.127) | 0.963 (0.900–1.012) |
| typst | node | 10 | 0.997 (0.975–1.031) | 0.917 (0.805–0.979) |
| typst | bun | 10 | 0.996 (0.981–1.009) | 0.930 (0.883–0.948) |
| pandoc | node | 10 | 0.993 (0.968–1.045) | 0.811 (0.752–0.857) |
| pandoc | bun | 10 | 0.986 (0.973–1.021) | 0.780 (0.751–0.811) |
| duckdb | node | 10 | 0.992 (0.914–1.032) | 0.835 (0.736–0.911) |
| duckdb | bun | 10 | 0.984 (0.902–1.003) | 0.818 (0.790–0.857) |
| soffice | node | 10 | 0.489 (0.386–0.570) | 0.542 (0.476–0.570) |
| soffice | bun | 10 | 0.626 (0.486–0.796) | 0.607 (0.574–0.623) |

A sampled 4 GiB audit stop remains separate from package admission limits. Stopped or invalid attempts do not contribute successful costs. Cold inclusion choices do not establish sustained-use bounds; see the [five-cycle study](MIXED-WASM-CURRENT.md), its [stopped-run diagnostics](MIXED-WASM-DIAGNOSTIC-CURRENT.md), [larger inputs](MIXED-WASM-LARGE-CURRENT.md) and [controlled task ordering](MIXED-WASM-ORDER-CURRENT.md).

[Exact artifacts and recipe](mixed-wasm-subsets-receipt.json) · [Full observations](mixed-wasm-subsets-summary.json).
