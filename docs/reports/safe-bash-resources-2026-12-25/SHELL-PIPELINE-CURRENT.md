# Selected plugins with an actual pipeline — interim

Both exports register the same grep and sort plugins and execute `grep '^00 ' /text.txt | sort -r > /out.txt`. The root route imports the full package export; /shell imports the documented command-free shell. Neither route registers the general agent command collection. Every output byte is checked against an independent oracle after process exit.

| Runtime / input | Root export + selected plugins | /shell + selected plugins |
|---|---:|---:|
| node / 1 MiB | 261.9–273.3 / 0.9963 (valid 10/10) | 121.3–138.5 / 0.3495 (valid 10/10) |
| node / 16 MiB | 293.6–342.3 / 1.1964 (valid 10/10) | 181.9–220.3 / 0.5081 (valid 10/10) |
| bun / 1 MiB | 187.2–201.1 / 0.8422 (valid 10/10) | 89.3–102.0 / 0.2453 (valid 10/10) |
| bun / 16 MiB | 280.5–317.3 / 0.8845 (valid 10/10) | 195.5–216.4 / 0.3919 (valid 10/10) |

Cells show whole-process peak RSS range in MiB / median CPU seconds and valid / attempted trial counts. Counts below ten are provisional. Source buffers stay alive in both routes. Complete output comparison, sorting the reference and hashing are outside the measured process. The arithmetic-only cohort remains separate in SHELL-ENTRY-CURRENT.md.

This comparison measures the selected-plugin deployment route with real parsing, piping and redirection. It does not demonstrate the cost or compatibility of every general agent command. Artifact and driver hashes are in shell-pipeline-receipt.json.

Supporting evidence: [shell-pipeline-receipt.json](shell-pipeline-receipt.json).
