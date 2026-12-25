# Actual runtime observations — interim

Of 175 published Node workload rows, 56 have positive main-thread WASM evidence. Calling the entire published column pure TypeScript would be inaccurate. Tesseract separately loads a native Rust addon around Tesseract/Leptonica.

Authoring language and runtime deployment are different axes. Rust can be native or WASM; a JS/TS wrapper may load either.
Positive main-thread memory/instantiation observations prove WASM presence at marked points during the actual workload. Worker-only WASM and short-lived memories can be invisible. Absence of telemetry does not prove pure TypeScript.
Installed .node binaries include multiple platforms and unused SafeFS retained-seek bindings. Installation alone is not execution evidence; do not label every dependent command a native engine.
Tesseract native binding is independently identified in OCR source/runtime evidence. Native Rust shell and Rust/WASM shell are separately frozen builds; neither supports the OCR command in this audit.
These observations do not replace process peak RSS or identify an additive per-engine allocation. Full ten-trial CPU/RSS remains in the main matrix.

| Published workload | Observed runtime evidence | Cold trials with main-thread WASM evidence |
|---|---|---:|
| alias | No main-thread WASM observed; engine absence not established | 0 / 10 |
| apply-patch | No main-thread WASM observed; engine absence not established | 0 / 10 |
| ast-grep | Main-thread WASM observed | 10 / 10 |
| audio | Main-thread WASM observed | 10 / 10 |
| awk | No main-thread WASM observed; engine absence not established | 0 / 10 |
| base32 | Main-thread WASM observed | 10 / 10 |
| base64 | Main-thread WASM observed | 10 / 10 |
| basenc | Main-thread WASM observed | 10 / 10 |
| bc | No main-thread WASM observed; engine absence not established | 0 / 10 |
| bzip2 | Main-thread WASM observed | 10 / 10 |
| cal | No main-thread WASM observed; engine absence not established | 0 / 10 |
| caller | No main-thread WASM observed; engine absence not established | 0 / 10 |
| cat | No main-thread WASM observed; engine absence not established | 0 / 10 |
| chmod | No main-thread WASM observed; engine absence not established | 0 / 10 |
| cmp | No main-thread WASM observed; engine absence not established | 0 / 10 |
| col | No main-thread WASM observed; engine absence not established | 0 / 10 |
| colrm | No main-thread WASM observed; engine absence not established | 0 / 10 |
| column | No main-thread WASM observed; engine absence not established | 0 / 10 |
| comm | No main-thread WASM observed; engine absence not established | 0 / 10 |
| cp | No main-thread WASM observed; engine absence not established | 0 / 10 |
| csplit | No main-thread WASM observed; engine absence not established | 0 / 10 |
| csvcut | No main-thread WASM observed; engine absence not established | 0 / 10 |
| csvgrep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| csvkit | No main-thread WASM observed; engine absence not established | 0 / 10 |
| curl | No main-thread WASM observed; engine absence not established | 0 / 10 |
| date | No main-thread WASM observed; engine absence not established | 0 / 10 |
| dd | No main-thread WASM observed; engine absence not established | 0 / 10 |
| df | No main-thread WASM observed; engine absence not established | 0 / 10 |
| diff | No main-thread WASM observed; engine absence not established | 0 / 10 |
| diff3 | No main-thread WASM observed; engine absence not established | 0 / 10 |
| diffpdf | No main-thread WASM observed; engine absence not established | 0 / 10 |
| docx | Main-thread WASM observed | 10 / 10 |
| dos2unix | No main-thread WASM observed; engine absence not established | 0 / 10 |
| dot | No main-thread WASM observed; engine absence not established | 0 / 10 |
| du | No main-thread WASM observed; engine absence not established | 0 / 10 |
| egrep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| enable | No main-thread WASM observed; engine absence not established | 0 / 10 |
| env | No main-thread WASM observed; engine absence not established | 0 / 10 |
| envsubst | No main-thread WASM observed; engine absence not established | 0 / 10 |
| exiftool | Main-thread WASM observed | 10 / 10 |
| expand | No main-thread WASM observed; engine absence not established | 0 / 10 |
| expr | No main-thread WASM observed; engine absence not established | 0 / 10 |
| factor | No main-thread WASM observed; engine absence not established | 0 / 10 |
| fd | No main-thread WASM observed; engine absence not established | 0 / 10 |
| ffmpeg | Main-thread WASM observed | 10 / 10 |
| ffprobe | Main-thread WASM observed | 10 / 10 |
| fgrep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| file | No main-thread WASM observed; engine absence not established | 0 / 10 |
| find | No main-thread WASM observed; engine absence not established | 0 / 10 |
| fmt | No main-thread WASM observed; engine absence not established | 0 / 10 |
| fold | No main-thread WASM observed; engine absence not established | 0 / 10 |
| getconf | No main-thread WASM observed; engine absence not established | 0 / 10 |
| getopt | No main-thread WASM observed; engine absence not established | 0 / 10 |
| gh | Main-thread WASM observed | 10 / 10 |
| git | Main-thread WASM observed | 10 / 10 |
| gpg | Main-thread WASM observed | 10 / 10 |
| grep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| gzip | Main-thread WASM observed | 10 / 10 |
| head | No main-thread WASM observed; engine absence not established | 0 / 10 |
| hexdump | No main-thread WASM observed; engine absence not established | 0 / 10 |
| hostname | No main-thread WASM observed; engine absence not established | 0 / 10 |
| html-to-markdown | No main-thread WASM observed; engine absence not established | 0 / 10 |
| htmlq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| iconv | No main-thread WASM observed; engine absence not established | 0 / 10 |
| id | No main-thread WASM observed; engine absence not established | 0 / 10 |
| imagemagick | Main-thread WASM observed | 10 / 10 |
| install | No main-thread WASM observed; engine absence not established | 0 / 10 |
| join | No main-thread WASM observed; engine absence not established | 0 / 10 |
| jpegtran | No main-thread WASM observed; engine absence not established | 0 / 10 |
| jq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| less | No main-thread WASM observed; engine absence not established | 0 / 10 |
| llm | No main-thread WASM observed; engine absence not established | 0 / 10 |
| locale | No main-thread WASM observed; engine absence not established | 0 / 10 |
| ls | No main-thread WASM observed; engine absence not established | 0 / 10 |
| mcp | No main-thread WASM observed; engine absence not established | 0 / 10 |
| mcpfs | No main-thread WASM observed; engine absence not established | 0 / 10 |
| md5sum | Main-thread WASM observed | 10 / 10 |
| mdq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| media | Main-thread WASM observed | 10 / 10 |
| mktemp | No main-thread WASM observed; engine absence not established | 0 / 10 |
| mmdc | No main-thread WASM observed; engine absence not established | 0 / 10 |
| more [file] | No main-thread WASM observed; engine absence not established | 0 / 10 |
| more [stdin] | No main-thread WASM observed; engine absence not established | 0 / 10 |
| neato | No main-thread WASM observed; engine absence not established | 0 / 10 |
| nl | No main-thread WASM observed; engine absence not established | 0 / 10 |
| nproc | No main-thread WASM observed; engine absence not established | 0 / 10 |
| numfmt | Main-thread WASM observed | 10 / 10 |
| ocrmypdf | No main-thread WASM observed; engine absence not established | 0 / 10 |
| od | No main-thread WASM observed; engine absence not established | 0 / 10 |
| op | No main-thread WASM observed; engine absence not established | 0 / 10 |
| openssl | Main-thread WASM observed | 10 / 10 |
| pandoc | Main-thread WASM observed | 10 / 10 |
| paste | No main-thread WASM observed; engine absence not established | 0 / 10 |
| patch | No main-thread WASM observed; engine absence not established | 0 / 10 |
| pathchk | No main-thread WASM observed; engine absence not established | 0 / 10 |
| pdfimages | Main-thread WASM observed | 10 / 10 |
| pdfinfo | Main-thread WASM observed | 10 / 10 |
| pdfseparate | Main-thread WASM observed | 10 / 10 |
| pdftk | No main-thread WASM observed; engine absence not established | 0 / 10 |
| pdftoppm | Main-thread WASM observed | 10 / 10 |
| pdftotext | Main-thread WASM observed | 10 / 10 |
| pdfunite | Main-thread WASM observed | 10 / 10 |
| pptx | Main-thread WASM observed | 10 / 10 |
| pr | No main-thread WASM observed; engine absence not established | 0 / 10 |
| printenv | No main-thread WASM observed; engine absence not established | 0 / 10 |
| printf | Main-thread WASM observed | 10 / 10 |
| qpdf | Main-thread WASM observed | 10 / 10 |
| qrencode | Main-thread WASM observed | 10 / 10 |
| readlink | No main-thread WASM observed; engine absence not established | 0 / 10 |
| realpath | No main-thread WASM observed; engine absence not established | 0 / 10 |
| rev | No main-thread WASM observed; engine absence not established | 0 / 10 |
| rg | No main-thread WASM observed; engine absence not established | 0 / 10 |
| rgrep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| rsvg-convert | Main-thread WASM observed | 10 / 10 |
| safejs | Main-thread WASM observed | 10 / 10 |
| sed | No main-thread WASM observed; engine absence not established | 0 / 10 |
| seq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| sha1sum | Main-thread WASM observed | 10 / 10 |
| sha256sum | Main-thread WASM observed | 10 / 10 |
| sha512sum | Main-thread WASM observed | 10 / 10 |
| shuf | Main-thread WASM observed | 10 / 10 |
| sips | Main-thread WASM observed | 10 / 10 |
| sleep | No main-thread WASM observed; engine absence not established | 0 / 10 |
| soffice | Main-thread WASM observed | 10 / 10 |
| sort | No main-thread WASM observed; engine absence not established | 0 / 10 |
| sox | Main-thread WASM observed | 10 / 10 |
| soxi | No main-thread WASM observed; engine absence not established | 0 / 10 |
| split | No main-thread WASM observed; engine absence not established | 0 / 10 |
| sponge | No main-thread WASM observed; engine absence not established | 0 / 10 |
| sqlite3 | No main-thread WASM observed; engine absence not established | 0 / 10 |
| ssconvert | Main-thread WASM observed | 10 / 10 |
| ssh | Main-thread WASM observed | 10 / 10 |
| stat | No main-thread WASM observed; engine absence not established | 0 / 10 |
| stdbuf | Main-thread WASM observed | 10 / 10 |
| strings | No main-thread WASM observed; engine absence not established | 0 / 10 |
| svgo | Main-thread WASM observed | 10 / 10 |
| tac | No main-thread WASM observed; engine absence not established | 0 / 10 |
| tail | No main-thread WASM observed; engine absence not established | 0 / 10 |
| tar | No main-thread WASM observed; engine absence not established | 0 / 10 |
| tesseract | Native Tesseract/Leptonica via Rust .node addon; see OCR-CURRENT.md | 0 / 10 |
| timeout | Main-thread WASM observed | 10 / 10 |
| touch | No main-thread WASM observed; engine absence not established | 0 / 10 |
| trash | No main-thread WASM observed; engine absence not established | 0 / 10 |
| tree | No main-thread WASM observed; engine absence not established | 0 / 10 |
| truncate | Main-thread WASM observed | 10 / 10 |
| tsort | No main-thread WASM observed; engine absence not established | 0 / 10 |
| unalias | No main-thread WASM observed; engine absence not established | 0 / 10 |
| uname | No main-thread WASM observed; engine absence not established | 0 / 10 |
| unexpand | No main-thread WASM observed; engine absence not established | 0 / 10 |
| unix2dos | No main-thread WASM observed; engine absence not established | 0 / 10 |
| unrtf | No main-thread WASM observed; engine absence not established | 0 / 10 |
| unzip | Main-thread WASM observed | 10 / 10 |
| versions | No main-thread WASM observed; engine absence not established | 0 / 10 |
| wc | No main-thread WASM observed; engine absence not established | 0 / 10 |
| wdiff | No main-thread WASM observed; engine absence not established | 0 / 10 |
| wget | No main-thread WASM observed; engine absence not established | 0 / 10 |
| which | No main-thread WASM observed; engine absence not established | 0 / 10 |
| whoami | No main-thread WASM observed; engine absence not established | 0 / 10 |
| wkhtmltopdf | Main-thread WASM observed | 10 / 10 |
| xan | No main-thread WASM observed; engine absence not established | 0 / 10 |
| xmllint | No main-thread WASM observed; engine absence not established | 0 / 10 |
| xq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| xxd | No main-thread WASM observed; engine absence not established | 0 / 10 |
| xz | Main-thread WASM observed | 10 / 10 |
| yes | No main-thread WASM observed; engine absence not established | 0 / 10 |
| yq | No main-thread WASM observed; engine absence not established | 0 / 10 |
| zcmp | Main-thread WASM observed | 10 / 10 |
| zdiff | Main-thread WASM observed | 10 / 10 |
| zegrep | Main-thread WASM observed | 10 / 10 |
| zfgrep | Main-thread WASM observed | 10 / 10 |
| zgrep | Main-thread WASM observed | 10 / 10 |
| zip | Main-thread WASM observed | 10 / 10 |
| zless | Main-thread WASM observed | 10 / 10 |
| zmore | Main-thread WASM observed | 10 / 10 |
| zstd | No main-thread WASM observed; engine absence not established | 0 / 10 |
