# Optional Python libraries: native and WASM interpreter — interim

Native: 180 successful of 180 attempted cold trials. Existing Pyodide: 180 successful of 180. Each route targets 180 trials across 18 profiles; fewer than ten per cell remains provisional.

Both interpreters use CPython3.14.2 and the same17direct library versions. Native wheels differ from the Emscripten wheels, including compiled dependencies. The scripts perform the same work and assertions; an AST check proves that only known fixture/output paths changed for the private native working directory. Every produced artifact receives the existing external validator. Checks without output artifacts remain exact assertions inside the interpreter.

Cells show whole-process peak RSS min–max MiB / median user+system CPU seconds (successful/attempted trials). Import/init and actual library work are included. The original Pyodide cohort is an earlier separate cohort; these are not contemporaneously shuffled native/WASM pairs.

| Library selection | Native CPython3.14.2 | Pyodide314.0.6 on Node26.15 |
|---|---:|---:|
| cffi | 21.3–22.1 / 0.0985 (10/10; target10) | 243.3–284.3 / 2.5389 (10/10; target10) |
| cryptography | 23.7–24.9 / 0.0401 (10/10; target10) | 310.8–367.4 / 2.7197 (10/10; target10) |
| defusedxml | 19.1–19.7 / 0.0458 (10/10; target10) | 237.3–295.2 / 2.5458 (10/10; target10) |
| etXmlfile | 17.1–18.9 / 0.0412 (10/10; target10) | 237.5–278.8 / 2.6029 (10/10; target10) |
| fonttools | 31.9–32.7 / 0.2429 (10/10; target10) | 273.9–316.4 / 2.9521 (10/10; target10) |
| fpdf2 | 66.2–67.7 / 1.1076 (10/10; target10) | 318.7–354.0 / 4.5110 (10/10; target10) |
| lxml | 22.3–23.4 / 0.0392 (10/10; target10) | 285.5–330.6 / 2.6534 (10/10; target10) |
| msoffcryptoTool | 31.6–32.7 / 0.3287 (10/10; target10) | 340.4–379.7 / 3.2360 (10/10; target10) |
| olefile | 19.5–20.3 / 0.0717 (10/10; target10) | 243.5–284.4 / 2.6045 (10/10; target10) |
| openpyxl | 39.8–41.0 / 0.3374 (10/10; target10) | 260.3–309.2 / 3.1146 (10/10; target10) |
| pillow | 28.9–29.8 / 0.1557 (10/10; target10) | 263.5–307.1 / 2.6869 (10/10; target10) |
| pycparser | 20.8–21.9 / 0.0930 (10/10; target10) | 232.8–267.2 / 2.4692 (10/10; target10) |
| pypdf | 72.3–74.8 / 0.4481 (10/10; target10) | 287.2–332.2 / 2.9169 (10/10; target10) |
| pythonDocx | 38.9–39.8 / 0.1999 (10/10; target10) | 310.9–353.6 / 3.1163 (10/10; target10) |
| six | 17.0–17.4 / 0.0273 (10/10; target10) | 220.4–289.8 / 2.4566 (10/10; target10) |
| typingExtensions | 22.3–23.0 / 0.0486 (10/10; target10) | 238.4–272.8 / 2.5484 (10/10; target10) |
| xlsxwriter | 36.4–37.6 / 0.1826 (10/10; target10) | 262.2–308.7 / 3.1379 (10/10; target10) |
| all | 121.3–123.7 / 1.9158 (10/10; target10) | 527.4–564.8 / 7.1890 (10/10; target10) |

The all profile performs every individual workload in one process; it is not the sum of per-library process peaks. Examples include complete5000-cell spreadsheets,300PDFtext lines,100formatted DOCX paragraphs, an exact gradient image, authenticated encryption and the provided encrypted XLSX fixture. The encrypted-XLSX re-encryption check is a same-implementation roundtrip; it does not establish broader Office interoperability.

These deployment contracts differ. Native CPython uses host files and excludes a Nodehost, SafeFS bridge, worker admission and production sandboxing. Pyodide uses the existing command worker with supplied SafeFS and an explicit trusted-runtime profile. Smaller native cost is not proof that its integration supplies equivalent isolation or limits, and the gap cannot be attributed solely to the WASM format.

Matching direct version pins: `lxml==6.0.2`, `pillow==12.2.0`, `typing-extensions==4.16.0`, `python-docx==1.2.0`, `et-xmlfile==2.0.0`, `openpyxl==3.1.5`, `xlsxwriter==3.2.9`, `pypdf==6.18.1`, `defusedxml==0.7.1`, `fonttools==4.65.0`, `fpdf2==2.8.8`, `pycparser==3.0`, `cffi==2.0.0`, `six==1.17.0`, `cryptography==47.0.0`, `olefile==0.47`, `msoffcrypto-tool==6.1.0`.

Exact nativewheel and interpreter hashes are in native-python-install-receipt.json/native-python-receipt.json. ExactWASM wheels are in native-python/wasm-wheel-identities.json and the original guest-cold-receipt.json. Inputs, source hashes, path-only AST edits and outputs are in native-python/jobs.json; every successful/failed trial key is retained in native-python-summary.json.

Artifact agreement: all17direct versions match, and10of17wheel archives are byte-identical. The7remaining native/WASM payloads differ. This is recorded in native-python-wheel-comparison.json; matching versions alone do not isolate the effect of the runtime.

Supporting evidence: [native-python-wheel-comparison.json](native-python-wheel-comparison.json).
