The four minimal one-page fixtures were generated with MuPDF 1.28.6. Each pairs
horizontal CJK text with an independent Helvetica ASCII control line.

PDFium independently extracted these text labels; qpdf accepted all four files:

| Fixtures | Text | Control |
| --- | --- | --- |
| `korean-utf16-minimal.pdf`, `korean-ucs2-control.pdf` | 한국어 테스트 KR-907 25000 KRW | CONTROL-ASCII-901 |
| `traditional-chinese-utf16.pdf`, `traditional-chinese-gb-control.pdf` | 繁體中文 台灣 TW-208 100元 | CONTROL-ASCII-902 |

The encodings are respectively UniKS-UTF16-H, UniKS-UCS2-H, UniCNS-UTF16-H and
UniGB-UTF16-H. None embeds a CJK raster font or supplies a ToUnicode map.
