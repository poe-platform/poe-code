# Workloads behind the primary table — interim

561 cells. Fixture hashes, exact case arguments, driver paths and validation evidence are in workloads-current.json. The table uses one representative run per cell; all cold process keys remain in matrix-current.json. Input size is unique retained fixture bytes, not total memory allocated by the command. Inline/generated inputs are explicitly marked.

| Capability | Route / size | Unique fixture bytes | Recorded invocation |
|---|---|---:|---|
| 7zip | upstream-wasm-bun / large | 4194304 | 7zz a -mx=5 /out.7z /input.bin |
| 7zip | upstream-wasm-bun / small | 1048576 | 7zz a -mx=5 /out.7z /input.bin |
| 7zip | upstream-wasm-node / large | 4194304 | 7zz a -mx=5 /out.7z /input.bin |
| 7zip | upstream-wasm-node / small | 1048576 | 7zz a -mx=5 /out.7z /input.bin |
| alias | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| apply-patch | native-rust-direct / small | 110 | apply-patch |
| apply-patch | published-node / small | 110 | apply-patch |
| apply-patch | rust-wasm-node / small | 110 | apply-patch |
| ast-grep | native-rust-direct / small | 29816 | ast-grep run --json --pattern 'add($A, $B)' --lang javascript /code.js |
| ast-grep | published-node / small | 29816 | ast-grep run --json --pattern add($A, $B) --lang javascript /code.js |
| ast-grep | rust-wasm-bun / small | 29816 | ast-grep run --json --pattern add($A, $B) --lang javascript /code.js |
| ast-grep | rust-wasm-node / small | 29816 | ast-grep run --json --pattern add($A, $B) --lang javascript /code.js |
| audio | native-rust-direct / small | 32044 | sox /input.wav -r 8000 /out.wav |
| audio | published-node / small | 32044 | sox /input.wav -r 8000 /out.wav |
| audio | rust-wasm-bun / small | 32044 | sox /input.wav -r 8000 /out.wav |
| audio | rust-wasm-node / small | 32044 | sox /input.wav -r 8000 /out.wav |
| awk | native-rust-direct / small | 102400 | awk '{n++} END {print n}' /text.txt |
| awk | published-node / small | 102400 | awk {n++} END {print n} /text.txt |
| awk | rust-wasm-node / small | 102400 | awk {n++} END {print n} /text.txt |
| base32 | native-rust-direct / small | 102400 | base32 /text.txt |
| base32 | published-node / small | 102400 | base32 /text.txt |
| base32 | rust-wasm-node / small | 102400 | base32 /text.txt |
| base64 | native-rust-direct / small | 102400 | base64 /text.txt |
| base64 | published-node / small | 102400 | base64 /text.txt |
| base64 | rust-wasm-node / small | 102400 | base64 /text.txt |
| basenc | native-rust-direct / small | 102400 | basenc --base64 /text.txt |
| basenc | published-node / small | 102400 | basenc --base64 /text.txt |
| basenc | rust-wasm-node / small | 102400 | basenc --base64 /text.txt |
| bc | native-rust-direct / small | 9 | bc |
| bc | published-node / small | 9 | bc |
| bc | rust-wasm-node / small | 9 | bc |
| bzip2 | native-rust-direct / small | 102400 | bzip2 -c /text.txt |
| bzip2 | published-node / small | 102400 | bzip2 -c /text.txt |
| bzip2 | rust-wasm-node / small | 102400 | bzip2 -c /text.txt |
| cal | native-rust-direct / small | Inline / driver-defined | cal 12 2026 |
| cal | published-node / small | Inline / driver-defined | cal 12 2026 |
| cal | rust-wasm-bun / small | Inline / driver-defined | cal 12 2026 |
| cal | rust-wasm-node / small | Inline / driver-defined | cal 12 2026 |
| caller | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| cat | native-rust-direct / small | 102400 | cat /text.txt |
| cat | published-node / small | 102400 | cat /text.txt |
| cat | rust-wasm-node / small | 102400 | cat /text.txt |
| chmod | native-rust-direct / small | 102400 | chmod 600 /text.txt |
| chmod | published-node / small | 102400 | chmod 600 /text.txt |
| chmod | rust-wasm-node / small | 102400 | chmod 600 /text.txt |
| cmp | native-rust-direct / small | 102400 | cmp /text.txt /text.txt |
| cmp | published-node / small | 102400 | cmp /text.txt /text.txt |
| cmp | rust-wasm-node / small | 102400 | cmp /text.txt /text.txt |
| col | native-rust-direct / small | 102400 | col |
| col | published-node / small | 102400 | col |
| col | rust-wasm-node / small | 102400 | col |
| colrm | native-rust-direct / small | 102400 | colrm |
| colrm | published-node / small | 102400 | colrm |
| colrm | rust-wasm-node / small | 102400 | colrm |
| column | native-rust-direct / small | 25 | column -t /table.txt |
| column | published-node / small | 25 | column -t /table.txt |
| column | rust-wasm-bun / small | 25 | column -t /table.txt |
| column | rust-wasm-node / small | 25 | column -t /table.txt |
| comm | native-rust-direct / small | 12 | comm /sorted.txt /sorted2.txt |
| comm | published-node / small | 12 | comm /sorted.txt /sorted2.txt |
| comm | rust-wasm-node / small | 12 | comm /sorted.txt /sorted2.txt |
| cp | native-rust-direct / small | 102400 | cp /text.txt /out.txt |
| cp | published-node / small | 102400 | cp /text.txt /out.txt |
| cp | rust-wasm-node / small | 102400 | cp /text.txt /out.txt |
| csplit | native-rust-direct / small | 102400 | csplit /text.txt 1001 |
| csplit | published-node / small | 102400 | csplit /text.txt 1001 |
| csplit | rust-wasm-node / small | 102400 | csplit /text.txt 1001 |
| csvcut | native-rust-direct / small | 49216 | csvcut -c category /data.csv |
| csvcut | published-node / small | 49216 | csvcut -c category /data.csv |
| csvcut | rust-wasm-node / small | 49216 | csvcut -c category /data.csv |
| csvgrep | native-rust-direct / small | 49216 | csvgrep -c category -m 3 /data.csv |
| csvgrep | published-node / small | 49216 | csvgrep -c category -m 3 /data.csv |
| csvgrep | rust-wasm-node / small | 49216 | csvgrep -c category -m 3 /data.csv |
| csvkit | native-rust-direct / small | 49216 | csvstat /data.csv |
| csvkit | published-node / small | 49216 | csvstat /data.csv |
| csvkit | rust-wasm-node / small | 49216 | csvstat /data.csv |
| curl | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| date | native-rust-direct / small | Inline / driver-defined | date -u -d 2026-12-24 +%F |
| date | published-node / small | Inline / driver-defined | date -u -d 2026-12-24 +%F |
| date | rust-wasm-node / small | Inline / driver-defined | date -u -d 2026-12-24 +%F |
| dd | native-rust-direct / small | 102400 | dd if=/text.txt of=/out.txt bs=4096 |
| dd | published-node / small | 102400 | dd if=/text.txt of=/out.txt bs=4096 |
| dd | rust-wasm-node / small | 102400 | dd if=/text.txt of=/out.txt bs=4096 |
| df | published-node / small | 102423 | df -B1 / |
| diff | native-rust-direct / small | 204800 | diff /diff-a.txt /diff-b.txt |
| diff | published-node / small | 204800 | diff /diff-a.txt /diff-b.txt |
| diff | rust-wasm-bun / small | 204800 | diff /diff-a.txt /diff-b.txt |
| diff | rust-wasm-node / small | 204800 | diff /diff-a.txt /diff-b.txt |
| diff3 | native-rust-direct / small | 26672 | diff3 -m /merge-mine.txt /merge-base.txt /merge-theirs.txt |
| diff3 | published-node / small | 26672 | diff3 -m /merge-mine.txt /merge-base.txt /merge-theirs.txt |
| diff3 | rust-wasm-bun / small | 26672 | diff3 -m /merge-mine.txt /merge-base.txt /merge-theirs.txt |
| diff3 | rust-wasm-node / small | 26672 | diff3 -m /merge-mine.txt /merge-base.txt /merge-theirs.txt |
| diffpdf | native-rust-direct / small | 8863 | diffpdf /input.pdf /input.pdf |
| diffpdf | published-node / small | 8863 | diffpdf /input.pdf /input.pdf |
| diffpdf | rust-wasm-bun / small | 8863 | diffpdf /input.pdf /input.pdf |
| diffpdf | rust-wasm-node / small | 8863 | diffpdf /input.pdf /input.pdf |
| docx | published-node / small | 32903 | docx text replace /input.docx --scope package --find Resource --with Measured --all -o /out.docx |
| dos2unix | native-rust-direct / small | 106496 | dos2unix /crlf.txt |
| dos2unix | published-node / small | 106496 | dos2unix /crlf.txt |
| dos2unix | rust-wasm-node / small | 106496 | dos2unix /crlf.txt |
| dot | native-rust-direct / small | 43 | dot -Tsvg /graph.dot -o /out.svg |
| dot | published-node / small | 43 | dot -Tsvg /graph.dot -o /out.svg |
| dot | rust-wasm-bun / small | 43 | dot -Tsvg /graph.dot -o /out.svg |
| dot | rust-wasm-node / small | 43 | dot -Tsvg /graph.dot -o /out.svg |
| du | native-rust-direct / small | 102423 | du -b -s / |
| du | published-node / small | 102423 | du -b -s / |
| du | rust-wasm-bun / small | 102423 | du -b -s / |
| du | rust-wasm-node / small | 102423 | du -b -s / |
| duckdb | upstream-wasm-bun / large | 196816 | duckdb -json -c select category, sum(amount)::integer as total from read_csv('/data.csv') group by category order by category |
| duckdb | upstream-wasm-bun / small | 49216 | duckdb -json -c select category, sum(amount)::integer as total from read_csv('/data.csv') group by category order by category |
| duckdb | upstream-wasm-node / large | 196816 | duckdb -json -c select category, sum(amount)::integer as total from read_csv('/data.csv') group by category order by category |
| duckdb | upstream-wasm-node / small | 49216 | duckdb -json -c select category, sum(amount)::integer as total from read_csv('/data.csv') group by category order by category |
| egrep | native-rust-direct / small | 102400 | egrep -c alpha /text.txt |
| egrep | published-node / small | 102400 | egrep -c alpha /text.txt |
| egrep | rust-wasm-node / small | 102400 | egrep -c alpha /text.txt |
| enable | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| env | published-node / small | Inline / driver-defined | env |
| env [cleared environment] | native-rust-direct / small | Inline / driver-defined | env -i LC_ALL=C TZ=UTC AUDIT=audit HOME=/home/audit USER=audit PATH=/bin:/usr/bin |
| env [cleared environment] | published-bun / small | Inline / driver-defined | env -i LC_ALL=C TZ=UTC AUDIT=audit HOME=/home/audit USER=audit PATH=/bin:/usr/bin |
| env [cleared environment] | published-node / small | Inline / driver-defined | env -i LC_ALL=C TZ=UTC AUDIT=audit HOME=/home/audit USER=audit PATH=/bin:/usr/bin |
| env [cleared environment] | rust-wasm-bun / small | Inline / driver-defined | env -i LC_ALL=C TZ=UTC AUDIT=audit HOME=/home/audit USER=audit PATH=/bin:/usr/bin |
| env [cleared environment] | rust-wasm-node / small | Inline / driver-defined | env -i LC_ALL=C TZ=UTC AUDIT=audit HOME=/home/audit USER=audit PATH=/bin:/usr/bin |
| envsubst | native-rust-direct / small | 7 | envsubst |
| envsubst | published-node / small | 7 | envsubst |
| envsubst | rust-wasm-node / small | 7 | envsubst |
| exiftool | published-node / small | 915296 | exiftool /input.png |
| exiftool [JSON dimensions] | native-rust-direct / small | 915296 | exiftool -j -ImageWidth -ImageHeight /input.png |
| exiftool [JSON dimensions] | published-bun / small | 915296 | exiftool -j -ImageWidth -ImageHeight /input.png |
| exiftool [JSON dimensions] | published-node / small | 915296 | exiftool -j -ImageWidth -ImageHeight /input.png |
| exiftool [JSON dimensions] | rust-wasm-bun / small | 915296 | exiftool -j -ImageWidth -ImageHeight /input.png |
| exiftool [JSON dimensions] | rust-wasm-node / small | 915296 | exiftool -j -ImageWidth -ImageHeight /input.png |
| expand | native-rust-direct / small | 45056 | expand /tabs.txt |
| expand | published-node / small | 45056 | expand /tabs.txt |
| expand | rust-wasm-node / small | 45056 | expand /tabs.txt |
| expr | native-rust-direct / small | Inline / driver-defined | expr 12345 '*' 67 |
| expr | published-node / small | Inline / driver-defined | expr 12345 * 67 |
| expr | rust-wasm-node / small | Inline / driver-defined | expr 12345 * 67 |
| factor | native-rust-direct / small | Inline / driver-defined | factor 123456789 |
| factor | published-node / small | Inline / driver-defined | factor 123456789 |
| factor | rust-wasm-node / small | Inline / driver-defined | factor 123456789 |
| fd | native-rust-direct / small | 102423 | fd text / |
| fd | published-node / small | 102423 | fd text / |
| fd | rust-wasm-bun / small | 102423 | fd text / |
| fd | rust-wasm-node / small | 102423 | fd text / |
| ffmpeg | native-rust-direct / small | 32044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | published-node / small | 32044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | rust-wasm-node / small | 32044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | upstream-wasm-bun / large | 128044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | upstream-wasm-bun / small | 32044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | upstream-wasm-node / large | 128044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffmpeg | upstream-wasm-node / small | 32044 | ffmpeg -i /input.wav -ar 8000 /out.wav |
| ffprobe | native-rust-direct / small | 32044 | ffprobe -of json -show_streams /input.wav |
| ffprobe | published-node / small | 32044 | ffprobe -of json -show_streams /input.wav |
| ffprobe | rust-wasm-node / small | 32044 | ffprobe -of json -show_streams /input.wav |
| fgrep | native-rust-direct / small | 102400 | fgrep -c alpha /text.txt |
| fgrep | published-node / small | 102400 | fgrep -c alpha /text.txt |
| fgrep | rust-wasm-node / small | 102400 | fgrep -c alpha /text.txt |
| file | native-rust-direct / small | 102400 | file /text.txt |
| file | published-node / small | 102400 | file /text.txt |
| file | rust-wasm-bun / small | 102400 | file /text.txt |
| file | rust-wasm-node / small | 102400 | file /text.txt |
| find | published-node / small | 102423 | find / |
| fmt | native-rust-direct / small | 67 | fmt -w 25 /wrap.txt |
| fmt | published-node / small | 67 | fmt -w 25 /wrap.txt |
| fmt | rust-wasm-bun / small | 67 | fmt -w 25 /wrap.txt |
| fmt | rust-wasm-node / small | 67 | fmt -w 25 /wrap.txt |
| fold | native-rust-direct / small | 102400 | fold -w 16 /text.txt |
| fold | published-node / small | 102400 | fold -w 16 /text.txt |
| fold | rust-wasm-node / small | 102400 | fold -w 16 /text.txt |
| fontconfig | upstream-wasm-bun / small | Inline / driver-defined | fc-pattern sans |
| fontconfig | upstream-wasm-node / small | Inline / driver-defined | fc-pattern sans |
| getconf | native-rust-direct / small | Inline / driver-defined | getconf ARG_MAX |
| getconf | published-node / small | Inline / driver-defined | getconf ARG_MAX |
| getconf | rust-wasm-bun / small | Inline / driver-defined | getconf ARG_MAX |
| getconf | rust-wasm-node / small | Inline / driver-defined | getconf ARG_MAX |
| getopt | native-rust-direct / small | Inline / driver-defined | getopt -o ab: -- -a -b value |
| getopt | published-node / small | Inline / driver-defined | getopt -o ab: -- -a -b value |
| getopt | rust-wasm-bun / small | Inline / driver-defined | getopt -o ab: -- -a -b value |
| getopt | rust-wasm-node / small | Inline / driver-defined | getopt -o ab: -- -a -b value |
| gh | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| git | native-rust-direct / small | Inline / driver-defined | git init /repo |
| git | published-node / small | Inline / driver-defined | git init /repo |
| gpg | native-rust-direct / small | 102400 | gpg --batch --yes --passphrase audit-password -c -o /out.gpg /text.txt |
| gpg | published-node / small | 102400 | gpg --batch --yes --passphrase audit-password -c -o /out.gpg /text.txt |
| gpg | rust-wasm-bun / small | 102400 | gpg --batch --yes --passphrase audit-password -c -o /out.gpg /text.txt |
| gpg | rust-wasm-node / small | 102400 | gpg --batch --yes --passphrase audit-password -c -o /out.gpg /text.txt |
| grep | native-rust-direct / small | 102400 | grep -c alpha /text.txt |
| grep | published-node / small | 102400 | grep -c alpha /text.txt |
| grep | rust-wasm-node / small | 102400 | grep -c alpha /text.txt |
| gzip | native-rust-direct / small | 102400 | gzip -c /text.txt |
| gzip | published-node / small | 102400 | gzip -c /text.txt |
| gzip | rust-wasm-node / small | 102400 | gzip -c /text.txt |
| head | native-rust-direct / small | 102400 | head -n 2 /text.txt |
| head | published-node / small | 102400 | head -n 2 /text.txt |
| head | rust-wasm-node / small | 102400 | head -n 2 /text.txt |
| hexdump | native-rust-direct / small | 102400 | hexdump -v -e '1/1 "%02x"' /text.txt |
| hexdump | published-node / small | 102400 | hexdump -v -e 1/1 "%02x" /text.txt |
| hexdump | rust-wasm-node / small | 102400 | hexdump -v -e 1/1 "%02x" /text.txt |
| hostname | published-node / small | Inline / driver-defined | hostname |
| html-to-markdown | native-rust-direct / small | 75916 | html-to-markdown /input.html |
| html-to-markdown | published-node / small | 75916 | html-to-markdown /input.html |
| html-to-markdown | rust-wasm-bun / small | 75916 | html-to-markdown /input.html |
| html-to-markdown | rust-wasm-node / small | 75916 | html-to-markdown /input.html |
| htmlq | native-rust-direct / small | 75916 | htmlq -t p |
| htmlq | published-node / small | 75916 | htmlq -t p |
| htmlq | rust-wasm-node / small | 75916 | htmlq -t p |
| iconv | native-rust-direct / small | 102400 | iconv -f UTF-8 -t UTF-16LE /text.txt |
| iconv | published-node / small | 102400 | iconv -f UTF-8 -t UTF-16LE /text.txt |
| iconv | rust-wasm-node / small | 102400 | iconv -f UTF-8 -t UTF-16LE /text.txt |
| id | published-node / small | Inline / driver-defined | id |
| imagemagick | native-rust-direct / small | 5760017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | published-node / small | 5760017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | rust-wasm-node / small | 5760017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | upstream-wasm-bun / large | 23040017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | upstream-wasm-bun / small | 5760017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | upstream-wasm-node / large | 23040017 | magick /input.ppm -resize 50% /out.png |
| imagemagick | upstream-wasm-node / small | 5760017 | magick /input.ppm -resize 50% /out.png |
| install | native-rust-direct / small | 102400 | install /text.txt /out.txt |
| install | published-node / small | 102400 | install /text.txt /out.txt |
| install | rust-wasm-node / small | 102400 | install /text.txt /out.txt |
| join | native-rust-direct / small | 12 | join /sorted.txt /sorted2.txt |
| join | published-node / small | 12 | join /sorted.txt /sorted2.txt |
| join | rust-wasm-node / small | 12 | join /sorted.txt /sorted2.txt |
| jpegtran | published-node / small | 110843 | jpegtran -copy all -rotate 90 -trim -outfile /out.jpg /input.jpg |
| jq | native-rust-direct / small | 53280 | jq -c 'map(select(.active)) &#124; length' /data.json |
| jq | published-node / small | 53280 | jq -c map(select(.active)) &#124; length /data.json |
| jq | rust-wasm-node / small | 53280 | jq -c map(select(.active)) &#124; length /data.json |
| jq | upstream-wasm-bun / large | 219780 | jq -c map(select(.active)) &#124; length /data.json |
| jq | upstream-wasm-bun / small | 53280 | jq -c map(select(.active)) &#124; length /data.json |
| jq | upstream-wasm-node / large | 219780 | jq -c map(select(.active)) &#124; length /data.json |
| jq | upstream-wasm-node / small | 53280 | jq -c map(select(.active)) &#124; length /data.json |
| less | native-rust-direct / small | 102400 | less /text.txt |
| less | published-node / small | 102400 | less /text.txt |
| less | rust-wasm-node / small | 102400 | less /text.txt |
| libvips | upstream-wasm-bun / large | 23040017 | vips resize /input.ppm /out.png 0.5 |
| libvips | upstream-wasm-bun / small | 5760017 | vips resize /input.ppm /out.png 0.5 |
| libvips | upstream-wasm-node / large | 23040017 | vips resize /input.ppm /out.png 0.5 |
| libvips | upstream-wasm-node / small | 5760017 | vips resize /input.ppm /out.png 0.5 |
| llm | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| locale | native-rust-direct / small | Inline / driver-defined | locale -a |
| locale | published-node / small | Inline / driver-defined | locale -a |
| locale | rust-wasm-bun / small | Inline / driver-defined | locale -a |
| locale | rust-wasm-node / small | Inline / driver-defined | locale -a |
| ls | published-node / small | 102423 | ls / |
| mcp | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| mcpfs | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| md5sum | native-rust-direct / small | 102400 | md5sum /text.txt |
| md5sum | published-node / small | 102400 | md5sum /text.txt |
| md5sum | rust-wasm-node / small | 102400 | md5sum /text.txt |
| mdq | native-rust-direct / small | 84301 | mdq '# Resource report' /input.md |
| mdq | published-node / small | 84301 | mdq # Resource report /input.md |
| mdq | rust-wasm-bun / small | 84301 | mdq # Resource report /input.md |
| mdq | rust-wasm-node / small | 84301 | mdq # Resource report /input.md |
| media | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| mktemp | native-rust-direct / small | Inline / driver-defined | mktemp /audit.XXXXXX |
| mktemp | published-node / small | Inline / driver-defined | mktemp /audit.XXXXXX |
| mktemp | rust-wasm-node / small | Inline / driver-defined | mktemp /audit.XXXXXX |
| mmdc | native-rust-direct / small | 30 | mmdc -i /graph.mmd -o /out.svg |
| mmdc | published-node / small | 30 | mmdc -i /graph.mmd -o /out.svg |
| mmdc | rust-wasm-bun / small | 30 | mmdc -i /graph.mmd -o /out.svg |
| mmdc | rust-wasm-node / small | 30 | mmdc -i /graph.mmd -o /out.svg |
| more [file] | published-node / small | 102400 | more /text.txt |
| more [stdin] | native-rust-direct / small | 102400 | more |
| more [stdin] | published-node / small | 102400 | more |
| more [stdin] | rust-wasm-node / small | 102400 | more |
| mupdf | upstream-wasm-bun / large | 34635 | mutool draw -q -r 96 -o /out-%d.png /input.pdf |
| mupdf | upstream-wasm-bun / small | 8863 | mutool draw -q -r 96 -o /out-%d.png /input.pdf |
| mupdf | upstream-wasm-node / large | 34635 | mutool draw -q -r 96 -o /out-%d.png /input.pdf |
| mupdf | upstream-wasm-node / small | 8863 | mutool draw -q -r 96 -o /out-%d.png /input.pdf |
| neato | native-rust-direct / small | 43 | neato -Tsvg /graph.dot -o /out.svg |
| neato | published-node / small | 43 | neato -Tsvg /graph.dot -o /out.svg |
| neato | rust-wasm-bun / small | 43 | neato -Tsvg /graph.dot -o /out.svg |
| neato | rust-wasm-node / small | 43 | neato -Tsvg /graph.dot -o /out.svg |
| nl | native-rust-direct / small | 102400 | nl /text.txt |
| nl | published-node / small | 102400 | nl /text.txt |
| nl | rust-wasm-node / small | 102400 | nl /text.txt |
| nproc | published-node / small | Inline / driver-defined | nproc |
| numfmt | native-rust-direct / small | Inline / driver-defined | numfmt --to=iec 1048576 |
| numfmt | published-node / small | Inline / driver-defined | numfmt --to=iec 1048576 |
| numfmt | rust-wasm-node / small | Inline / driver-defined | numfmt --to=iec 1048576 |
| ocrmypdf | published-node / small | 8863 | ocrmypdf --skip-text --output-type pdf /input.pdf /out.pdf |
| od | native-rust-direct / small | 102400 | od -An -v -tx1 /text.txt |
| od | published-node / small | 102400 | od -An -v -tx1 /text.txt |
| od | rust-wasm-node / small | 102400 | od -An -v -tx1 /text.txt |
| op | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| openssl | native-rust-direct / small | 102400 | openssl dgst -sha256 /text.txt |
| openssl | published-node / small | 102400 | openssl dgst -sha256 /text.txt |
| openssl | rust-wasm-bun / small | 102400 | openssl dgst -sha256 /text.txt |
| openssl | rust-wasm-node / small | 102400 | openssl dgst -sha256 /text.txt |
| pandoc | native-rust-direct / small | 84301 | pandoc /input.md -o /out.docx |
| pandoc | published-node / small | 84301 | pandoc /input.md -o /out.docx |
| pandoc | rust-wasm-node / small | 84301 | pandoc /input.md -o /out.docx |
| pandoc | upstream-wasm-bun / large | 339802 | pandoc /input.md -o /out.docx |
| pandoc | upstream-wasm-bun / small | 84301 | pandoc /input.md -o /out.docx |
| pandoc | upstream-wasm-node / large | 339802 | pandoc /input.md -o /out.docx |
| pandoc | upstream-wasm-node / small | 84301 | pandoc /input.md -o /out.docx |
| paste | native-rust-direct / small | 12 | paste /sorted.txt /sorted2.txt |
| paste | published-node / small | 12 | paste /sorted.txt /sorted2.txt |
| paste | rust-wasm-node / small | 12 | paste /sorted.txt /sorted2.txt |
| patch | native-rust-direct / small | 106 | patch /short.txt |
| patch | published-node / small | 106 | patch /short.txt |
| patch | rust-wasm-node / small | 106 | patch /short.txt |
| pathchk | native-rust-direct / small | 102400 | pathchk /text.txt |
| pathchk | published-node / small | 102400 | pathchk /text.txt |
| pathchk | rust-wasm-node / small | 102400 | pathchk /text.txt |
| pdfimages | native-rust-direct / small | 15982 | pdfimages -png /embedded.pdf /extracted |
| pdfimages | published-node / small | 15982 | pdfimages -png /embedded.pdf /extracted |
| pdfimages | rust-wasm-bun / small | 15982 | pdfimages -png /embedded.pdf /extracted |
| pdfimages | rust-wasm-node / small | 15982 | pdfimages -png /embedded.pdf /extracted |
| pdfinfo | native-rust-direct / small | 8863 | pdfinfo /input.pdf |
| pdfinfo | published-node / small | 8863 | pdfinfo /input.pdf |
| pdfinfo | rust-wasm-bun / small | 8863 | pdfinfo /input.pdf |
| pdfinfo | rust-wasm-node / small | 8863 | pdfinfo /input.pdf |
| pdfseparate | native-rust-direct / small | 8863 | pdfseparate /input.pdf /out-%d.pdf |
| pdfseparate | published-node / small | 8863 | pdfseparate /input.pdf /out-%d.pdf |
| pdfseparate | rust-wasm-bun / small | 8863 | pdfseparate /input.pdf /out-%d.pdf |
| pdfseparate | rust-wasm-node / small | 8863 | pdfseparate /input.pdf /out-%d.pdf |
| pdftk | native-rust-direct / small | 8863 | pdftk /input.pdf cat output /out.pdf |
| pdftk | published-node / small | 8863 | pdftk /input.pdf cat output /out.pdf |
| pdftk | rust-wasm-bun / small | 8863 | pdftk /input.pdf cat output /out.pdf |
| pdftk | rust-wasm-node / small | 8863 | pdftk /input.pdf cat output /out.pdf |
| pdftoppm | native-rust-direct / small | 8863 | pdftoppm -png -r 96 /input.pdf /out |
| pdftoppm | published-node / small | 8863 | pdftoppm -png -r 96 /input.pdf /out |
| pdftoppm | rust-wasm-node / small | 8863 | pdftoppm -png -r 96 /input.pdf /out |
| pdftotext | native-rust-direct / small | 8863 | pdftotext /input.pdf - |
| pdftotext | published-node / small | 8863 | pdftotext /input.pdf - |
| pdftotext | rust-wasm-node / small | 8863 | pdftotext /input.pdf - |
| pdfunite | native-rust-direct / small | 8863 | pdfunite /input.pdf /input.pdf /out.pdf |
| pdfunite | published-node / small | 8863 | pdfunite /input.pdf /input.pdf /out.pdf |
| pdfunite | rust-wasm-bun / small | 8863 | pdfunite /input.pdf /input.pdf /out.pdf |
| pdfunite | rust-wasm-node / small | 8863 | pdfunite /input.pdf /input.pdf /out.pdf |
| poppler | upstream-wasm-bun / large | 34635 | pdftoppm -png -r 96 /input.pdf /out |
| poppler | upstream-wasm-bun / small | 8863 | pdftoppm -png -r 96 /input.pdf /out |
| poppler | upstream-wasm-node / large | 34635 | pdftoppm -png -r 96 /input.pdf /out |
| poppler | upstream-wasm-node / small | 8863 | pdftoppm -png -r 96 /input.pdf /out |
| pptx | published-node / small | 36464 | pptx inspect /small.pptx |
| pr | native-rust-direct / small | 102400 | pr -t /text.txt |
| pr | published-node / small | 102400 | pr -t /text.txt |
| pr | rust-wasm-bun / small | 102400 | pr -t /text.txt |
| pr | rust-wasm-node / small | 102400 | pr -t /text.txt |
| printenv | native-rust-direct / small | Inline / driver-defined | printenv AUDIT |
| printenv | published-node / small | Inline / driver-defined | printenv AUDIT |
| printenv | rust-wasm-node / small | Inline / driver-defined | printenv AUDIT |
| printf | native-rust-direct / small | Inline / driver-defined | printf '%s:%04d ⏎ ' audit 42 |
| printf | published-node / small | Inline / driver-defined | printf %s:%04d ⏎  audit 42 |
| printf | rust-wasm-node / small | Inline / driver-defined | printf %s:%04d ⏎  audit 42 |
| qpdf | native-rust-direct / small | 8863 | qpdf /input.pdf /out.pdf |
| qpdf | published-node / small | 8863 | qpdf /input.pdf /out.pdf |
| qpdf | rust-wasm-node / small | 8863 | qpdf /input.pdf /out.pdf |
| qpdf | upstream-wasm-bun / large | 34635 | qpdf /input.pdf /out.pdf |
| qpdf | upstream-wasm-bun / small | 8863 | qpdf /input.pdf /out.pdf |
| qpdf | upstream-wasm-node / large | 34635 | qpdf /input.pdf /out.pdf |
| qpdf | upstream-wasm-node / small | 8863 | qpdf /input.pdf /out.pdf |
| qrencode | native-rust-direct / small | Inline / driver-defined | qrencode -o /out.png audit |
| qrencode | published-node / small | Inline / driver-defined | qrencode -o /out.png audit |
| qrencode | rust-wasm-bun / small | Inline / driver-defined | qrencode -o /out.png audit |
| qrencode | rust-wasm-node / small | Inline / driver-defined | qrencode -o /out.png audit |
| readlink | native-rust-direct / small | 102400 | readlink -f /text.txt |
| readlink | published-node / small | 102400 | readlink -f /text.txt |
| readlink | rust-wasm-node / small | 102400 | readlink -f /text.txt |
| realpath | native-rust-direct / small | 102400 | realpath /text.txt |
| realpath | published-node / small | 102400 | realpath /text.txt |
| realpath | rust-wasm-node / small | 102400 | realpath /text.txt |
| rev | native-rust-direct / small | 102400 | rev /text.txt |
| rev | published-node / small | 102400 | rev /text.txt |
| rev | rust-wasm-node / small | 102400 | rev /text.txt |
| rg | native-rust-direct / small | 102400 | rg -c alpha /text.txt |
| rg | published-node / small | 102400 | rg -c alpha /text.txt |
| rg | rust-wasm-node / small | 102400 | rg -c alpha /text.txt |
| rgrep | native-rust-direct / small | 102400 | rgrep -c alpha /text.txt |
| rgrep | published-node / small | 102400 | rgrep -c alpha /text.txt |
| rgrep | rust-wasm-node / small | 102400 | rgrep -c alpha /text.txt |
| rsvg-convert | native-rust-direct / small | 160 | rsvg-convert -o /out.png /input.svg |
| rsvg-convert | published-node / small | 160 | rsvg-convert -o /out.png /input.svg |
| rsvg-convert | rust-wasm-bun / small | 160 | rsvg-convert -o /out.png /input.svg |
| rsvg-convert | rust-wasm-node / small | 160 | rsvg-convert -o /out.png /input.svg |
| safejs | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| sed | native-rust-direct / small | 102400 | sed s/alpha/gamma/g /text.txt |
| sed | published-node / small | 102400 | sed s/alpha/gamma/g /text.txt |
| sed | rust-wasm-node / small | 102400 | sed s/alpha/gamma/g /text.txt |
| seq | native-rust-direct / small | Inline / driver-defined | seq 1 10000 |
| seq | published-node / small | Inline / driver-defined | seq 1 10000 |
| seq | rust-wasm-node / small | Inline / driver-defined | seq 1 10000 |
| sha1sum | native-rust-direct / small | 102400 | sha1sum /text.txt |
| sha1sum | published-node / small | 102400 | sha1sum /text.txt |
| sha1sum | rust-wasm-node / small | 102400 | sha1sum /text.txt |
| sha256sum | native-rust-direct / small | 102400 | sha256sum /text.txt |
| sha256sum | published-node / small | 102400 | sha256sum /text.txt |
| sha256sum | rust-wasm-node / small | 102400 | sha256sum /text.txt |
| sha512sum | native-rust-direct / small | 102400 | sha512sum /text.txt |
| sha512sum | published-node / small | 102400 | sha512sum /text.txt |
| sha512sum | rust-wasm-node / small | 102400 | sha512sum /text.txt |
| shuf | native-rust-direct / small | 6 | shuf /sorted.txt |
| shuf | published-node / small | 6 | shuf /sorted.txt |
| shuf | rust-wasm-node / small | 6 | shuf /sorted.txt |
| sips | native-rust-direct / small | 915296 | sips -z 600 800 /input.png --out /out.png |
| sips | published-node / small | 915296 | sips -z 600 800 /input.png --out /out.png |
| sips | rust-wasm-bun / small | 915296 | sips -z 600 800 /input.png --out /out.png |
| sips | rust-wasm-node / small | 915296 | sips -z 600 800 /input.png --out /out.png |
| sleep | native-rust-direct / small | Inline / driver-defined | sleep 0 |
| sleep | published-node / small | Inline / driver-defined | sleep 0 |
| sleep | rust-wasm-bun / small | Inline / driver-defined | sleep 0 |
| sleep | rust-wasm-node / small | Inline / driver-defined | sleep 0 |
| soffice | native-rust-direct / small | 10854 | soffice --headless --convert-to pdf /input.rtf |
| soffice | published-node / small | 10854 | soffice --headless --convert-to pdf /input.rtf |
| soffice | rust-wasm-node / small | 10854 | soffice --headless --convert-to pdf /input.rtf |
| soffice | upstream-wasm-bun / large | 43554 | soffice --headless --convert-to pdf /input.rtf |
| soffice | upstream-wasm-bun / small | 10854 | soffice --headless --convert-to pdf /input.rtf |
| soffice | upstream-wasm-node / large | 43554 | soffice --headless --convert-to pdf /input.rtf |
| soffice | upstream-wasm-node / small | 10854 | soffice --headless --convert-to pdf /input.rtf |
| sort | native-rust-direct / small | 102400 | sort -r /text.txt |
| sort | published-node / small | 102400 | sort -r /text.txt |
| sort | rust-wasm-node / small | 102400 | sort -r /text.txt |
| sox | native-rust-direct / small | 32044 | sox /input.wav -r 8000 /out.wav |
| sox | published-node / small | 32044 | sox /input.wav -r 8000 /out.wav |
| sox | rust-wasm-node / small | 32044 | sox /input.wav -r 8000 /out.wav |
| sox | upstream-wasm-bun / large | 128044 | sox /input.wav -r 8000 /out.wav |
| sox | upstream-wasm-bun / small | 32044 | sox /input.wav -r 8000 /out.wav |
| sox | upstream-wasm-node / large | 128044 | sox /input.wav -r 8000 /out.wav |
| sox | upstream-wasm-node / small | 32044 | sox /input.wav -r 8000 /out.wav |
| soxi | native-rust-direct / small | 32044 | soxi /input.wav |
| soxi | published-node / small | 32044 | soxi /input.wav |
| soxi | rust-wasm-node / small | 32044 | soxi /input.wav |
| split | native-rust-direct / small | 102400 | split -l 1000 /text.txt /out- |
| split | published-node / small | 102400 | split -l 1000 /text.txt /out- |
| split | rust-wasm-node / small | 102400 | split -l 1000 /text.txt /out- |
| sponge | native-rust-direct / small | 102400 | sponge /out.txt |
| sponge | published-node / small | 102400 | sponge /out.txt |
| sponge | rust-wasm-node / small | 102400 | sponge /out.txt |
| sqlite3 | native-rust-direct / small | Inline / driver-defined | sqlite3 :memory: 'select sum(value) from generate_series(1,10000);' |
| sqlite3 | published-node / small | Inline / driver-defined | sqlite3 :memory: select sum(value) from generate_series(1,10000); |
| sqlite3 | rust-wasm-bun / small | Inline / driver-defined | sqlite3 :memory: select sum(value) from generate_series(1,10000); |
| sqlite3 | rust-wasm-node / small | Inline / driver-defined | sqlite3 :memory: select sum(value) from generate_series(1,10000); |
| ssconvert | native-rust-direct / small | 49216 | ssconvert /data.csv /out.xlsx |
| ssconvert | published-node / small | 49216 | ssconvert /data.csv /out.xlsx |
| ssconvert | rust-wasm-bun / small | 49216 | ssconvert /data.csv /out.xlsx |
| ssconvert | rust-wasm-node / small | 49216 | ssconvert /data.csv /out.xlsx |
| ssh | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| stat | native-rust-direct / small | 102400 | stat -c '%s %a %F' /text.txt |
| stat | published-node / small | 102400 | stat -c %s %a %F /text.txt |
| stat | rust-wasm-bun / small | 102400 | stat -c %s %a %F /text.txt |
| stat | rust-wasm-node / small | 102400 | stat -c %s %a %F /text.txt |
| stdbuf | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| strings | native-rust-direct / small | 102400 | strings /text.txt |
| strings | published-node / small | 102400 | strings /text.txt |
| strings | rust-wasm-node / small | 102400 | strings /text.txt |
| svgo | native-rust-direct / small | 160 | svgo /input.svg -o /out.svg |
| svgo | published-node / small | 160 | svgo /input.svg -o /out.svg |
| svgo | rust-wasm-bun / small | 160 | svgo /input.svg -o /out.svg |
| svgo | rust-wasm-node / small | 160 | svgo /input.svg -o /out.svg |
| tac | native-rust-direct / small | 102400 | tac /text.txt |
| tac | published-node / small | 102400 | tac /text.txt |
| tac | rust-wasm-node / small | 102400 | tac /text.txt |
| tail | native-rust-direct / small | 102400 | tail -n 2 /text.txt |
| tail | published-node / small | 102400 | tail -n 2 /text.txt |
| tail | rust-wasm-node / small | 102400 | tail -n 2 /text.txt |
| tar | native-rust-direct / small | 102400 | tar -cf /out.tar /text.txt |
| tar | published-node / small | 102400 | tar -cf /out.tar /text.txt |
| tar | rust-wasm-node / small | 102400 | tar -cf /out.tar /text.txt |
| tesseract | published-node / small | 7058 | tesseract /scan.png /out tsv |
| timeout | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| touch | native-rust-direct / small | 102400 | touch /text.txt |
| touch | published-node / small | 102400 | touch /text.txt |
| touch | rust-wasm-node / small | 102400 | touch /text.txt |
| trash | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| tree | published-node / small | 102423 | tree / |
| truncate | native-rust-direct / small | 102400 | truncate -s 16 /text.txt |
| truncate | published-node / small | 102400 | truncate -s 16 /text.txt |
| truncate | rust-wasm-node / small | 102400 | truncate -s 16 /text.txt |
| tsort | native-rust-direct / small | 8 | tsort |
| tsort | published-node / small | 8 | tsort |
| tsort | rust-wasm-bun / small | 8 | tsort |
| tsort | rust-wasm-node / small | 8 | tsort |
| typst | upstream-wasm-bun / large | 44711 | typst compile /input.typ /out.pdf |
| typst | upstream-wasm-bun / small | 11111 | typst compile /input.typ /out.pdf |
| typst | upstream-wasm-node / large | 44711 | typst compile /input.typ /out.pdf |
| typst | upstream-wasm-node / small | 11111 | typst compile /input.typ /out.pdf |
| unalias | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| uname | published-node / small | Inline / driver-defined | uname -s |
| unexpand | native-rust-direct / small | 45056 | unexpand -a /tabs.txt |
| unexpand | published-node / small | 45056 | unexpand -a /tabs.txt |
| unexpand | rust-wasm-node / small | 45056 | unexpand -a /tabs.txt |
| unix2dos | native-rust-direct / small | 106496 | unix2dos /crlf.txt |
| unix2dos | published-node / small | 106496 | unix2dos /crlf.txt |
| unix2dos | rust-wasm-node / small | 106496 | unix2dos /crlf.txt |
| unrtf | native-rust-direct / small | 10854 | unrtf --text /input.rtf |
| unrtf | published-node / small | 10854 | unrtf --text /input.rtf |
| unrtf | rust-wasm-node / small | 10854 | unrtf --text /input.rtf |
| unzip | native-rust-direct / small | 10731 | unzip -p /input.zip text.txt |
| unzip | published-node / small | 10731 | unzip -p /input.zip text.txt |
| unzip | rust-wasm-node / small | 10731 | unzip -p /input.zip text.txt |
| versions | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| wc | native-rust-direct / small | 102400 | wc -l /text.txt |
| wc | published-node / small | 102400 | wc -l /text.txt |
| wc | rust-wasm-node / small | 102400 | wc -l /text.txt |
| wdiff | native-rust-direct / small | 48 | wdiff /short.txt /short-other.txt |
| wdiff | published-node / small | 48 | wdiff /short.txt /short-other.txt |
| wdiff | rust-wasm-bun / small | 48 | wdiff /short.txt /short-other.txt |
| wdiff | rust-wasm-node / small | 48 | wdiff /short.txt /short-other.txt |
| wget | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| which | native-rust-direct / small | Inline / driver-defined | which /bin/audit |
| which | published-node / small | Inline / driver-defined | which /bin/audit |
| which | rust-wasm-node / small | Inline / driver-defined | which /bin/audit |
| whoami | native-rust-direct / small | Inline / driver-defined | whoami |
| whoami | published-node / small | Inline / driver-defined | whoami |
| whoami | rust-wasm-bun / small | Inline / driver-defined | whoami |
| whoami | rust-wasm-node / small | Inline / driver-defined | whoami |
| wkhtmltopdf | native-rust-direct / small | 75916 | wkhtmltopdf /input.html /out.pdf |
| wkhtmltopdf | published-node / small | 75916 | wkhtmltopdf /input.html /out.pdf |
| xan | native-rust-direct / small | 49216 | xan count /data.csv |
| xan | published-node / small | 49216 | xan count /data.csv |
| xan | rust-wasm-node / small | 49216 | xan count /data.csv |
| xmllint | native-rust-direct / small | 26903 | xmllint --xpath 'count(/root/item)' /input.xml |
| xmllint | published-node / small | 26903 | xmllint --xpath count(/root/item) /input.xml |
| xmllint | rust-wasm-node / small | 26903 | xmllint --xpath count(/root/item) /input.xml |
| xmllint | upstream-wasm-bun / large | 110903 | xmllint --xpath count(/root/item) /input.xml |
| xmllint | upstream-wasm-bun / small | 26903 | xmllint --xpath count(/root/item) /input.xml |
| xmllint | upstream-wasm-node / large | 110903 | xmllint --xpath count(/root/item) /input.xml |
| xmllint | upstream-wasm-node / small | 26903 | xmllint --xpath count(/root/item) /input.xml |
| xq | native-rust-direct / small | 26903 | xq '.root.item[0]' /input.xml |
| xq | published-node / small | 26903 | xq .root.item[0] /input.xml |
| xq | rust-wasm-bun / small | 26903 | xq .root.item[0] /input.xml |
| xq | rust-wasm-node / small | 26903 | xq .root.item[0] /input.xml |
| xxd | native-rust-direct / small | 102400 | xxd -p /text.txt |
| xxd | published-node / small | 102400 | xxd -p /text.txt |
| xxd | rust-wasm-node / small | 102400 | xxd -p /text.txt |
| xz | native-rust-direct / small | 102400 | xz -c /text.txt |
| xz | published-node / small | 102400 | xz -c /text.txt |
| xz | rust-wasm-node / small | 102400 | xz -c /text.txt |
| yes | published-node / small | Inline / driver-defined | Driver-specific local API/adapter calls; see exact driver and validation |
| yq | native-rust-direct / small | 40 | yq .name /data.yaml |
| yq | published-node / small | 40 | yq .name /data.yaml |
| yq | rust-wasm-bun / small | 40 | yq .name /data.yaml |
| yq | rust-wasm-node / small | 40 | yq .name /data.yaml |
| zcmp | native-rust-direct / small | 10635 | zcmp /text.gz /text.gz |
| zcmp | published-node / small | 10635 | zcmp /text.gz /text.gz |
| zcmp | rust-wasm-node / small | 10635 | zcmp /text.gz /text.gz |
| zdiff | native-rust-direct / small | 10635 | zdiff /text.gz /text.gz |
| zdiff | published-node / small | 10635 | zdiff /text.gz /text.gz |
| zdiff | rust-wasm-node / small | 10635 | zdiff /text.gz /text.gz |
| zegrep | native-rust-direct / small | 10635 | zegrep -c alpha /text.gz |
| zegrep | published-node / small | 10635 | zegrep -c alpha /text.gz |
| zegrep | rust-wasm-node / small | 10635 | zegrep -c alpha /text.gz |
| zfgrep | native-rust-direct / small | 10635 | zfgrep -c alpha /text.gz |
| zfgrep | published-node / small | 10635 | zfgrep -c alpha /text.gz |
| zfgrep | rust-wasm-node / small | 10635 | zfgrep -c alpha /text.gz |
| zgrep | native-rust-direct / small | 10635 | zgrep -c alpha /text.gz |
| zgrep | published-node / small | 10635 | zgrep -c alpha /text.gz |
| zgrep | rust-wasm-node / small | 10635 | zgrep -c alpha /text.gz |
| zip | native-rust-direct / small | 102400 | zip /out.zip /text.txt |
| zip | published-node / small | 102400 | zip /out.zip /text.txt |
| zip | rust-wasm-node / small | 102400 | zip /out.zip /text.txt |
| zless | native-rust-direct / small | 10635 | zless /text.gz |
| zless | published-node / small | 10635 | zless /text.gz |
| zless | rust-wasm-node / small | 10635 | zless /text.gz |
| zmore | native-rust-direct / small | 10635 | zmore /text.gz |
| zmore | published-node / small | 10635 | zmore /text.gz |
| zmore | rust-wasm-node / small | 10635 | zmore /text.gz |
| zstd | native-rust-direct / small | 102400 | zstd -c /text.txt |
| zstd | published-node / small | 102400 | zstd -c /text.txt |
| zstd | rust-wasm-node / small | 102400 | zstd -c /text.txt |

The [case-file check](workload-case-integrity.json) covers 320 primary cells across six definition files. Ninety cells use small/large definitions that exactly match the retained initial reproduction archive; the small definitions also match the initial report commit. Other definitions match recorded receipt digests. This is artifact identity evidence, separate from actual input-marker and output checks; native scripts and inline/API workloads are outside this particular check.

Every primary cell names the original driver bytes and a pinned receipt chain. The 32 early core cells use their preserved exact driver copy rather than the later file at the original invocation path. The JSON keeps both paths. [Driver identity verification](workload-driver-integrity.json) checks the digest against the original receipt; substituting the later driver fails. This verifies driver identity, not every historical case-file or transitive dependency byte.

Feature caveats remain part of comparison: native Rust office rendering changes layout; native Rust is a compatibility subset; injected host adapters exclude remote-service resources. Browser aggregate PSS, direct helpers, guest libraries and sustained/concurrent runs have separate fixtures and validation records.

Supporting evidence: [workloads-current.json](workloads-current.json).
