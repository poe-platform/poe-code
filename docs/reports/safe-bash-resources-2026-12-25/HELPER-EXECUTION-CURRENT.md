# Shared helpers during actual command execution — interim

29 / 29 shared helper packages have named or nested function calls observed between engine-ready and the completed-command marker. 23 / 23 instrumented caller runs passed. These diagnostics do not contribute memory or CPU figures.

This strengthens the earlier full-session attribution, which included imports and initialization. Synchronous V8 coverage resets exclude startup, and collection stops before output checks and teardown. A control proves that an actually called startup-only function is excluded while an operation function remains visible. Lazy initialization inside command execution remains included.

| Shared helper | Operation-phase witness | Callers |
|---|---|---|
| safe-bash-base-encoding-engine | Observed | wide-base32 |
| safe-bash-byte-codec-engine | Observed | core-gzip, rest-docx, rest-pptx, rest-rsvg-convert, wide-base32, wide-unzip |
| safe-bash-byte-engine | Observed | core-grep, core-jq, rest-column, rest-diff, rest-file |
| safe-bash-byte-input-engine | Observed | wide-base32 |
| safe-bash-calendar-engine | Observed | rest-cal |
| safe-bash-checksum-engine | Observed | rest-docx, rest-pptx, rest-rsvg-convert, wide-unzip |
| safe-bash-compression-engine | Observed | core-gzip |
| safe-bash-contracts | Observed | core-csvkit, core-grep, core-gzip, core-jq, core-pandoc, host-media, rest-cal, rest-column, rest-diff, rest-docx, rest-dot, rest-file, rest-pptx, rest-rsvg-convert, rest-stat, special-curl, wasm-7zip, wide-base32, wide-dos2unix, wide-less, wide-rev, wide-unzip, wide-xmllint |
| safe-bash-csv-engine | Observed | core-csvkit |
| safe-bash-diff-engine | Observed | rest-diff |
| safe-bash-docx-engine | Observed | rest-docx |
| safe-bash-graphviz-engine | Observed | rest-dot |
| safe-bash-io-engine | Observed | core-grep, core-gzip, rest-diff, rest-pptx, rest-stat, special-curl, wide-base32, wide-rev, wide-unzip |
| safe-bash-line-ending-engine | Observed | wide-dos2unix |
| safe-bash-markdown-engine | Observed | core-pandoc |
| safe-bash-media-engine | Observed | host-media |
| safe-bash-media-wasm | Observed | wasm-7zip |
| safe-bash-metadata-engine | Observed | rest-stat |
| safe-bash-mime-engine | Observed | rest-file |
| safe-bash-network-engine | Observed | special-curl |
| safe-bash-pager-engine | Observed | wide-less |
| safe-bash-presentation-engine | Observed | rest-pptx |
| safe-bash-query-engine | Observed | core-jq |
| safe-bash-regex-engine | Observed | core-grep |
| safe-bash-svg-engine | Observed | rest-rsvg-convert |
| safe-bash-table-text-engine | Observed | rest-column |
| safe-bash-text-stream-engine | Observed | wide-rev |
| safe-bash-xml-engine | Observed | wide-xmllint |
| safe-bash-zip-engine | Observed | wide-unzip |

Exact function offsets, counts, module hashes and package identities are in operation-attribution-summary.json. These are whole-caller measurements elsewhere in the report; there is no standalone helper peak to add. Native/WASM bodies and worker internals are outside this JavaScript coverage mechanism.

[Exact operation witnesses](operation-attribution-summary.json), [startup/worker control](operation-coverage-worker-selfcheck.json) and [standalone package-coverage verification](package-coverage-portable-integrity.json) accompany the report. The delivered observer sources and 23 recorded module/function profiles preserve the evidence behind the helper rows. Raw V8 traces and installed runtime sources are not reconstructed by this check.
