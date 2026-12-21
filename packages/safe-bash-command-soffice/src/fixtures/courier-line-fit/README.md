Recorded actual Matbee LibreOffice WASM 2.7.2 / LibreOfficeDev 24.8.8.0.0,
wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no native or live oracle.

`edges.json` records regular Courier New 18pt lines at eight authored widths
(431.9–433pt), with 39/40/41 solid characters and two word-separated controls.
The six DOCX inputs were saved by the same WASM converter from corresponding
ODT inputs. Their reference PDF exports matched the ODT reference rasters at
72/144 DPI. Tests generate the equivalent Letter/54pt-margin ODT inputs in memory.

`margins.json` records 12pt Arial, Times New Roman and Courier New with paragraph
right margins of −12, 0, 72 and 300pt. Each line omits unpainted trailing blanks.
All fixtures preserve the text and order; tests also check page geometry,
Courier paint advances and baselines, source immutability and atomic output.

Courier's original advance is 1229/2048 em, while PDF paint keeps 600/1000 em.
At 432.05pt a complete 40-character portion fits after GetTextSize rounds its
432.0703125pt width to twips. GetTextBreak cuts a longer 41-character word at
39/2 using raw advances. At 432pt both wrap; at 432.1pt the first 40 fit.
The explanatory Writer paths are `guess.cxx` GetTextSize/GetTextBreak,
`fntcache.cxx` and `portxt.cxx` BreakCut at upstream revision
 d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 (not an attestation of the WASM build).
