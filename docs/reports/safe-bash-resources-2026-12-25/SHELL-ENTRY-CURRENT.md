# Shell import choice with actual execution — interim

Both exports execute the same 1,000-iteration arithmetic sum and conditional through the same frozen Shell class and SafeFS options. A deliberately wrong expected sum must return failure before qualification. The measurement includes actual shell execution.

| Runtime | Full root export | Command-free /shell export |
|---|---:|---:|
| node | 246.6–282.2 / 0.9643 (valid 10/10) | 124.5–134.2 / 0.3026 (valid 10/10) |
| bun | 201.8–212.3 / 0.7595 (valid 10/10) | 102.4–107.5 / 0.2733 (valid 10/10) |

Cells show process peak RSS min–max MiB / median CPU seconds (valid / attempted cold trials). Fewer than ten trials is provisional. The root export includes additional command exports and initialization; /shell is documented for composing selected plugins. An unconfigured command-free shell does not include every command. Peaks describe complete processes; subtracting them does not establish marginal allocations. Exact exports and scripts are hashed in shell-entry-receipt.json.

Supporting evidence: [shell-entry-receipt.json](shell-entry-receipt.json).
