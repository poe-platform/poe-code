`get-1024.bin` records stdout from the original-tool GET reproduction: bytes
0..255 repeated four times, exit status 0, empty stderr, for
`wget -q -O - http://127.0.0.1:PORT/1024` with ambient proxies removed.
The same recorded pattern passed at 262,144 and 4,194,304 bytes. Tests inject these
responses; they do not start an original tool or make network requests.
