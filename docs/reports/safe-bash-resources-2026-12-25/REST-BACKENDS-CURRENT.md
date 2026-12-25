# Additional published workloads on frozen Rust routes — interim

153/153 route qualifications finished: 122 pass, 31 fail. Cold cohort: 1220 successful, 0 failed attempts; 122 cells have ten attempts.

These 51 workloads already have published JS/TS measurements. This separate cohort checks the same input and invocation on the frozen native Rust and Rust/WASM engine. The complete independent output or filesystem validator runs after the measured process exits. A failed output cannot be ranked by its startup memory. Only qualified routes receive ten shuffled cold trials.

Cells: whole-process RSS range MiB / median process CPU seconds, with successful/attempted counts. Native Rust excludes a JS host/bridge. Rust/WASM uses Node or Bun and explicitly requires the native Rust route. Small signatures inside the existing JS driver remain included; full independent validation remains outside the process.

| Workload | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|
| ast-grep | 22.7–24.1 / 0.0191 (10/10; target10) | 222.2–239.6 / 0.3780 (10/10; target10) | 361.2–396.8 / 0.5727 (10/10; target10) |
| audio | 15.3–16.8 / 0.0158 (10/10; target10) | 222.7–233.9 / 0.3319 (10/10; target10) | 361.6–374.7 / 0.5065 (10/10; target10) |
| cal | 13.6–15.2 / 0.0029 (10/10; target10) | 222.1–226.6 / 0.2919 (10/10; target10) | 356.4–371.7 / 0.4665 (10/10; target10) |
| column | 12.8–15.5 / 0.0028 (10/10; target10) | 222.6–226.8 / 0.2986 (10/10; target10) | 356.9–373.4 / 0.4848 (10/10; target10) |
| diff | 143.4–145.3 / 0.0752 (10/10; target10) | 297.0–300.1 / 0.4320 (10/10; target10) | 365.3–448.2 / 0.5637 (10/10; target10) |
| diff3 | 21.9–23.3 / 0.0105 (10/10; target10) | 223.0–232.7 / 0.3202 (10/10; target10) | 349.2–382.6 / 0.5098 (10/10; target10) |
| diffpdf | 15.7–17.6 / 0.0032 (10/10; target10) | 222.5–228.9 / 0.3031 (10/10; target10) | 362.0–383.3 / 0.4880 (10/10; target10) |
| docx | Command unavailable | Command unavailable | Command unavailable |
| dot | 15.2–17.6 / 0.0032 (10/10; target10) | 222.3–229.0 / 0.3084 (10/10; target10) | 355.8–379.6 / 0.4933 (10/10; target10) |
| du | 14.6–16.5 / 0.0031 (10/10; target10) | 222.8–230.7 / 0.3129 (10/10; target10) | 363.6–375.6 / 0.4989 (10/10; target10) |
| env | Shell context differs | Shell context differs | Shell context differs |
| exiftool | Output labels differ | Output labels differ | Output labels differ |
| fd | 15.1–16.6 / 0.0032 (10/10; target10) | 223.4–230.3 / 0.3111 (10/10; target10) | 362.9–385.7 / 0.5014 (10/10; target10) |
| file | 14.2–15.6 / 0.0032 (10/10; target10) | 222.6–229.5 / 0.3028 (10/10; target10) | 362.1–377.4 / 0.4849 (10/10; target10) |
| find | Filesystem context differs | Filesystem context differs | Filesystem context differs |
| fmt | 14.3–15.6 / 0.0028 (10/10; target10) | 222.3–226.9 / 0.3002 (10/10; target10) | 358.0–373.2 / 0.4851 (10/10; target10) |
| getconf | 13.2–14.9 / 0.0027 (10/10; target10) | 221.9–226.1 / 0.2908 (10/10; target10) | 354.2–378.1 / 0.4721 (10/10; target10) |
| getopt | 13.7–15.1 / 0.0027 (10/10; target10) | 221.7–227.0 / 0.2945 (10/10; target10) | 361.6–370.9 / 0.4724 (10/10; target10) |
| git | 14.8–16.4 / 0.0031 (10/10; target10) | Command unavailable | Command unavailable |
| gpg | 15.3–16.8 / 0.0128 (10/10; target10) | 222.7–231.4 / 0.3341 (10/10; target10) | 354.4–381.5 / 0.5172 (10/10; target10) |
| html-to-markdown | 16.9–18.5 / 0.0047 (10/10; target10) | 222.7–235.3 / 0.3252 (10/10; target10) | 365.7–381.8 / 0.5376 (10/10; target10) |
| locale | 13.6–14.9 / 0.0028 (10/10; target10) | 222.0–226.4 / 0.2907 (10/10; target10) | 357.3–377.6 / 0.4696 (10/10; target10) |
| ls | Filesystem context differs | Filesystem context differs | Filesystem context differs |
| mdq | 17.1–19.5 / 0.0057 (10/10; target10) | 222.8–240.7 / 0.3525 (10/10; target10) | 372.2–384.6 / 0.5375 (10/10; target10) |
| mmdc | 16.6–18.1 / 0.0032 (10/10; target10) | 222.4–227.8 / 0.3048 (10/10; target10) | 360.8–375.4 / 0.4903 (10/10; target10) |
| neato | 16.0–17.7 / 0.0032 (10/10; target10) | 222.3–230.5 / 0.3081 (10/10; target10) | 363.3–383.0 / 0.4946 (10/10; target10) |
| ocrmypdf | Command unavailable | Command unavailable | Command unavailable |
| openssl | 15.3–16.5 / 0.0034 (10/10; target10) | 222.7–230.0 / 0.3151 (10/10; target10) | 356.9–383.6 / 0.4889 (10/10; target10) |
| pdfimages | 17.9–19.9 / 0.0117 (10/10; target10) | 222.3–233.3 / 0.3381 (10/10; target10) | 368.7–382.0 / 0.5452 (10/10; target10) |
| pdfinfo | 15.9–17.2 / 0.0030 (10/10; target10) | 222.8–227.1 / 0.3025 (10/10; target10) | 360.1–375.9 / 0.4829 (10/10; target10) |
| pdfseparate | 16.5–18.1 / 0.0033 (10/10; target10) | 221.7–229.1 / 0.3087 (10/10; target10) | 349.7–381.4 / 0.4878 (10/10; target10) |
| pdftk | 17.0–19.7 / 0.0036 (10/10; target10) | 223.0–229.7 / 0.3257 (10/10; target10) | 357.2–380.1 / 0.4884 (10/10; target10) |
| pdfunite | 16.2–17.8 / 0.0033 (10/10; target10) | 222.5–228.9 / 0.3071 (10/10; target10) | 359.8–376.4 / 0.4876 (10/10; target10) |
| pptx | Command unavailable | Command unavailable | Command unavailable |
| pr | 14.8–15.9 / 0.0044 (10/10; target10) | 223.0–233.8 / 0.3204 (10/10; target10) | 358.9–385.9 / 0.4976 (10/10; target10) |
| qrencode | 15.2–17.1 / 0.0032 (10/10; target10) | 221.9–227.9 / 0.3004 (10/10; target10) | 362.3–374.8 / 0.4775 (10/10; target10) |
| rsvg-convert | 18.7–20.8 / 0.0072 (10/10; target10) | 222.3–230.2 / 0.3339 (10/10; target10) | 337.4–380.7 / 0.5181 (10/10; target10) |
| sips | 30.0–32.3 / 0.0566 (10/10; target10) | 248.0–255.3 / 0.4408 (10/10; target10) | 347.6–403.8 / 0.6313 (10/10; target10) |
| sleep | 13.8–14.9 / 0.0027 (10/10; target10) | 221.5–226.7 / 0.2882 (10/10; target10) | 345.0–373.2 / 0.4768 (10/10; target10) |
| sqlite3 | 17.0–18.7 / 0.0050 (10/10; target10) | 221.8–249.3 / 0.3656 (10/10; target10) | 345.8–391.1 / 0.5770 (10/10; target10) |
| ssconvert | 42.3–44.2 / 0.0361 (10/10; target10) | 222.2–254.6 / 0.4591 (10/10; target10) | 383.0–425.0 / 0.7175 (10/10; target10) |
| stat | 14.3–15.4 / 0.0030 (10/10; target10) | 222.9–227.4 / 0.2976 (10/10; target10) | 364.7–374.8 / 0.4819 (10/10; target10) |
| svgo | 14.9–16.6 / 0.0030 (10/10; target10) | 222.0–226.6 / 0.3041 (10/10; target10) | 365.2–378.4 / 0.4940 (10/10; target10) |
| tesseract | Command unavailable | Command unavailable | Command unavailable |
| tree | Filesystem context differs | Filesystem context differs | Filesystem context differs |
| tsort | 13.6–15.4 / 0.0028 (10/10; target10) | 222.2–226.3 / 0.2860 (10/10; target10) | 358.8–376.1 / 0.4768 (10/10; target10) |
| wdiff | 13.9–15.5 / 0.0029 (10/10; target10) | 222.4–226.8 / 0.3068 (10/10; target10) | 340.2–377.2 / 0.4773 (10/10; target10) |
| whoami | 13.6–14.9 / 0.0027 (10/10; target10) | 222.2–226.3 / 0.2938 (10/10; target10) | 348.3–370.1 / 0.4763 (10/10; target10) |
| wkhtmltopdf | 17.6–20.7 / 0.0068 (10/10; target10) | Atomic observations unsupported | Atomic observations unsupported |
| xq | 15.9–18.1 / 0.0045 (10/10; target10) | 223.0–233.1 / 0.3353 (10/10; target10) | 367.3–384.3 / 0.5287 (10/10; target10) |
| yq | 17.0–18.6 / 0.0033 (10/10; target10) | 222.9–231.2 / 0.3067 (10/10; target10) | 348.5–377.5 / 0.4916 (10/10; target10) |

Five remaining workloads inject application metadata into the published factory: `df`, `hostname`, `id`, `nproc`, `uname`. This harness does not inject the same context into Rust. They remain explicitly unpaired; different default metadata is not called a performance failure.

Every failed qualification retains its raw stderr, actual output where produced, and failed assertion in the per-run evidence. An output mismatch does not by itself identify an engine defect: formatting, documented subsets, and oracle assumptions require inspection. The report does not alter expectations just to obtain a passing cost.

Exact fixtures, generated command scripts, runtime binaries and frozen Rust artifacts are hashed in rest-backend-receipt.json. Run keys and qualification details are in rest-backend-summary.json. Existing JS/TS results remain in MATRIX-CURRENT.md and RUNTIME-PAIRS-CURRENT.md.

Inspected failures are classified in [failure analysis](rest-backend-failure-analysis.json). The frozen native and both Rust/WASM routes report `docx: command not found` for the `docx text replace` workload. This is not a memory failure or a claim that all DOCX conversion is unavailable; other commands have separate DOCX measurements. Uninspected failures retain a generic label until their actual records are reviewed.

Other inspected differences: `env` preserves all six supplied values but the Rust shell also initializes `PWD=/` and `SHLVL=1`; the direct JS command sees only its supplied environment. `exiftool` reports the expected 1600×1200 PNG dimensions using `ImageWidth`/`ImageHeight`, while the direct-command oracle expects spaced labels. These original rows remain failed exact-work qualifications; no expectation was weakened and no successful resource cost is assigned.

## Additional explicit modes

These are separate comparable tasks; the original default-mode failures above remain unchanged. `env -i` clears inherited shell context before supplying the same six variables. `exiftool -j -ImageWidth -ImageHeight` requests the same JSON field set and numeric dimensions. Complete result maps are checked, including absence of extra environment values. Wrong dimensions and string-valued dimensions fail the independent oracle.

Cells use the same RSS range / median CPU format; ten cold trials per qualified route. No cold cost is assigned before qualification and actual execution.

| Explicit workload | Published JS · Node | Published JS · Bun | Native Rust | Rust/WASM · Node | Rust/WASM · Bun |
|---|---:|---:|---:|---:|---:|
| env · cleared base, six values | 85.3–86.9 / 0.1538 (10/10; target 10) | 48.4–56.7 / 0.0696 (10/10; target 10) | 12.0–13.7 / 0.0029 (10/10; target 10) | 221.8–225.2 / 0.2937 (10/10; target 10) | 354.0–379.7 / 0.4852 (10/10; target 10) |
| exiftool · JSON dimensions | 133.8–141.8 / 0.2586 (10/10; target 10) | 68.4–77.9 / 0.1129 (10/10; target 10) | 16.4–17.9 / 0.0049 (10/10; target 10) | 229.8–231.5 / 0.3108 (10/10; target 10) | 351.2–388.9 / 0.4960 (10/10; target 10) |

Explicit argument lists, original-driver equivalence and frozen runtime/fixture hashes are in rest-matched-receipt.json; every new result key is in rest-matched-summary.json. These measurements are not pooled with default env/exiftool cohorts.

The full-root `find /` comparison also has different filesystem contents. Every intended fixture path is present, but standalone Rust lists six additional device paths and Rust/WASM lists `/dev` and `/dev/null`. The direct-command fixture has no device entries. These results remain excluded from equivalent-work cost cells; they do not demonstrate missing fixture files.

`git init /repo` qualifies on standalone native Rust, but both Rust/WASM hosts return command-not-found. The exact frozen revision conditionally excludes the Git dependency, module and dispatch for `wasm32`. The same source revision therefore does not establish the same command set across compilation targets. Source hashes and excerpts accompany the two failure records.

The frozen Rust/WASM `wkhtmltopdf` file-to-file workload fails on both hosts because HostFs inherits unsupported atomic observations. The command requests retained input revision and ancestor guards before rendering. Native Rust qualifies with its own filesystem. This is a specific bridge capability limitation, not missing command dispatch or a memory failure. Exact source excerpts and failed records are retained.

Supporting evidence: [rest-backend-receipt.json](rest-backend-receipt.json) · [rest-matched-receipt.json](rest-matched-receipt.json) · [rest-matched-summary.json](rest-matched-summary.json).
