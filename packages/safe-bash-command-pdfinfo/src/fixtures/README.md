# PDF fixtures

`verapdf-tagged-portuguese.pdf` derives from [veraPDF corpus 8.4.4-t02-pass-j.pdf](https://github.com/veraPDF/veraPDF-corpus/blob/bb75f4f0073d9350dfd058c0162a367e6fadf25e/PDF_UA-2/8.4%20Text%20representation%20for%20content/8.4.4%20Declaring%20natural%20language/8.4.4-t02-pass-j.pdf).
The original SHA256 is `4fb030313021b91feb423f32fcfbd784b8ccc9920cd3b18d39312075b1e626bc`.
This derivative repairs the cross-reference stream's missing self-entry and balances
`q`/`Q` around marked content, retaining the original embedded LiberationSerif font,
ToUnicode map, and visible Portuguese text. Poppler 26.08 emits the structure-text
payload `Lang no Catálogo de Documentos`.

Fixture SHA256: `10da58972f317cce601ff6225252417d6ba8e11cf780aa0b476b70581e3ef2a6`.
