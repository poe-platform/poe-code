`text-box.docx` is the unchanged Mammoth fixture from
https://github.com/mwilliamson/mammoth.js/blob/46b90953765e0bbd64be32b07f167ca83464aa41/test/test-data/text-box.docx.

SHA-256: `a94f4c516bec29b7c2e2e219ad1799700f0eecd0ebf25ef7f8fc59c14db8fdc9`.
The accompanying BSD-2-Clause license covers the original and derivatives.

`vml-only.docx` replaces the AlternateContent container with its fallback children.
`plain-control.docx` replaces it with an ordinary text run.
Native Pandoc 3.14 exports `Datum plane` once for all three.
