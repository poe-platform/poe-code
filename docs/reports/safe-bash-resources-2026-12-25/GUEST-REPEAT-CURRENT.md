# Optional libraries across repeated command calls — interim

105 successful / 105 attempted processes, with 0 failures. Target: three fresh 20-call processes for each of 35 library selections. Completed processes validate 2100 invocations and independently check 3000 produced artifacts. Cells with fewer than three processes are provisional.

The exact original drivers, library selections, code and supplied SafeFS are reused. Each call performs the original complete task. Command cleanup runs between invocations, so these measurements include worker/interpreter reconstruction when the implementation performs it. They do not assume a persistent interpreter. No forced GC. Node all uses the previously qualified 10,000-operation allowance; Python uses pinned Pyodide 314.0.6 with the existing explicit trusted-runtime override.

Ranges are across separate processes. Later-call CPU is the range of within-process medians for calls 2–20; calls are not counted as independent process trials. The final RSS column is a **point reading about 500 ms after filesystem destruction while command references remain**, not a post-session idle measurement or the kernel high-water mark.

| Interpreter / selection | Successful / attempted / planned processes | Kernel peak RSS MiB | First-call CPU s | Later-call CPU s | Final point RSS MiB |
|---|---:|---:|---:|---:|---:|
| node / docx | 3 / 3 / 3 | 187.8–257.5 | 0.6394–0.6849 | 0.2423–0.2521 | 148.3–257.5 |
| node / jszip | 3 / 3 / 3 | 242.4–276.1 | 3.0085–3.0158 | 2.6624–2.6825 | 241.9–276.1 |
| node / pdfLib | 3 / 3 / 3 | 208.5–274.8 | 0.5120–0.5840 | 0.1959–0.2018 | 142.8–166.2 |
| node / pdfjs | 3 / 3 / 3 | 261.4–292.6 | 0.9842–1.0406 | 0.5141–0.5322 | 174.2–182.6 |
| node / pptxgenjs | 3 / 3 / 3 | 152.2–168.1 | 0.5503–0.6007 | 0.2020–0.2138 | 145.5–155.2 |
| node / react | 3 / 3 / 3 | 179.5–224.7 | 0.3716–0.4133 | 0.0870–0.0902 | 125.7–224.7 |
| node / reactDom | 3 / 3 / 3 | 182.7–198.3 | 0.4298–0.4713 | 0.1215–0.1280 | 137.8–182.7 |
| node / reactIcons | 3 / 3 / 3 | 274.1–378.0 | 0.5427–0.5977 | 0.2082–0.2169 | 226.9–378.0 |
| ruby / csv | 3 / 3 / 3 | 437.8–475.1 | 1.6303–1.8100 | 0.2753–0.3059 | 212.3–289.6 |
| ruby / chunkyPng | 3 / 3 / 3 | 448.8–472.3 | 2.2944–2.4680 | 0.5043–0.5907 | 275.7–327.2 |
| ruby / rubyzip | 3 / 3 / 3 | 439.0–473.1 | 1.7991–2.1786 | 0.3449–0.3605 | 317.2–383.8 |
| ruby / mustache | 3 / 3 / 3 | 448.8–467.0 | 1.5303–1.9317 | 0.2688–0.2853 | 223.1–240.2 |
| ruby / kramdown | 3 / 3 / 3 | 430.6–457.2 | 2.0139–2.3776 | 0.3446–0.4074 | 239.3–252.2 |
| ruby / rouge | 3 / 3 / 3 | 437.3–460.5 | 2.5726–2.8309 | 0.6476–0.6880 | 295.9–330.5 |
| ruby / rexml | 3 / 3 / 3 | 433.7–451.7 | 1.9331–2.2649 | 0.3104–0.3692 | 199.2–277.2 |
| node / all | 3 / 3 / 3 | 285.1–299.7 | 4.3101–4.4650 | 3.6761–3.7208 | 214.8–245.0 |
| ruby / all | 3 / 3 / 3 | 479.6–511.9 | 3.6093–3.8690 | 1.2801–1.3866 | 348.7–446.2 |
| python / cffi | 3 / 3 / 3 | 290.0–307.0 | 2.3172–2.9906 | 2.4669–2.8021 | 166.8–183.1 |
| python / cryptography | 3 / 3 / 3 | 402.2–416.9 | 2.6683–2.7881 | 2.6687–2.9106 | 242.5–265.3 |
| python / defusedxml | 3 / 3 / 3 | 297.6–301.3 | 2.1098–3.0677 | 2.1542–2.8860 | 160.8–196.6 |
| python / etXmlfile | 3 / 3 / 3 | 300.4–313.4 | 2.6071–2.8455 | 2.7748–2.8127 | 166.1–191.7 |
| python / fonttools | 3 / 3 / 3 | 329.6–341.9 | 2.8207–3.2637 | 2.7342–3.1971 | 180.6–239.7 |
| python / fpdf2 | 3 / 3 / 3 | 371.5–388.8 | 4.4993–4.7389 | 4.3957–4.8647 | 280.0–299.5 |
| python / lxml | 3 / 3 / 3 | 328.3–365.6 | 2.6163–2.7537 | 2.3118–2.7168 | 231.1–299.9 |
| python / msoffcryptoTool | 3 / 3 / 3 | 389.4–418.5 | 3.2965–3.8200 | 3.1111–3.5589 | 238.4–267.3 |
| python / olefile | 3 / 3 / 3 | 297.6–304.0 | 2.4743–2.9101 | 2.3798–2.7911 | 174.6–194.4 |
| python / openpyxl | 3 / 3 / 3 | 314.3–336.8 | 3.1330–3.6638 | 2.9314–3.4801 | 202.4–220.5 |
| python / pillow | 3 / 3 / 3 | 339.6–346.6 | 2.6963–3.4173 | 2.7090–3.0053 | 202.6–229.3 |
| python / pycparser | 3 / 3 / 3 | 286.6–306.2 | 2.3631–2.9581 | 2.2669–2.7491 | 155.1–175.7 |
| python / pypdf | 3 / 3 / 3 | 339.0–345.3 | 3.1314–3.2727 | 2.9894–3.2985 | 192.0–221.8 |
| python / pythonDocx | 3 / 3 / 3 | 376.5–398.9 | 3.2016–3.6471 | 3.0442–3.4526 | 263.4–321.0 |
| python / six | 3 / 3 / 3 | 297.4–304.7 | 2.3594–2.8166 | 2.1772–2.5667 | 174.3–191.9 |
| python / typingExtensions | 3 / 3 / 3 | 280.4–301.0 | 2.1897–2.6768 | 2.3728–2.6302 | 154.9–174.5 |
| python / xlsxwriter | 3 / 3 / 3 | 333.7–365.7 | 2.9015–3.1232 | 2.7566–2.9815 | 242.5–274.8 |
| python / all | 3 / 3 / 3 | 638.8–646.6 | 6.5098–8.0724 | 6.6607–7.6472 | 457.8–507.2 |

Every successful invocation passes its original guest assertions and exact AUDIT_OK stdout. Every produced artifact additionally passes the original independent validator after process exit. Selections that only compute/assert values have no separate output artifact; those checks are not mislabeled external validation. Encrypted XLSX re-encryption retains the earlier same-implementation roundtrip limitation.

All selections perform different work. The all row executes its complete combined workload in one process; its peak is not the sum of individual rows. Cold measurements remain in the package coverage and Python comparison reports. This cohort does not subtract baselines or claim exact marginal library allocations. Three processes provide a repeatability diagnostic, not a guaranteed bound or leak estimate.

Run keys, raw marker hashes, per-call artifact checks and exact driver/fixture receipts are preserved in guest-repeat-summary.json and guest-repeat-receipt.json. Failed initial processes prevent later repeats for that selection and remain explicit. No production/core changes.

Supporting evidence: [guest-repeat-receipt.json](guest-repeat-receipt.json) · [guest-repeat-summary.json](guest-repeat-summary.json).
