# Fontconfig: actual font-file scanning — interim

The original fontconfig cell executes fc-pattern sans, which parses a pattern. This cohort instead runs upstream fc-scan on supplied font directories and checks every filename, family, style and PostScript name against native Fontconfig. Original pattern-parsing costs remain separate.

| Supplied font files | Node: peak RSS range MiB / median CPU s | Bun: peak RSS range MiB / median CPU s |
|---|---:|---:|
| 1 | 99.8–102.0 / 0.1985 (valid 10/10) | 85.9–92.1 / 0.1573 (valid 10/10) |
| 8 | 131.1–134.7 / 0.5671 (valid 10/10) | 141.7–152.5 / 0.8039 (valid 10/10) |
| 32 | 174.7–192.9 / 1.6988 (valid 10/10) | 247.8–265.4 / 3.0141 (valid 10/10) |

Three exact DejaVu font buffers are loaded and retained by the host in every profile; 1, 8 or 32 uniquely named virtual files vary the work. Complete metadata and record counts are independently checked outside measured processes. A negative control rejects incorrect metadata. This measures font-file scanning; it does not establish rasterization, shaping or multilingual coverage. Fixture and native-oracle hashes are in font-scan-fixture-receipt.json.

Supporting evidence: [font-scan-fixture-receipt.json](font-scan-fixture-receipt.json).
