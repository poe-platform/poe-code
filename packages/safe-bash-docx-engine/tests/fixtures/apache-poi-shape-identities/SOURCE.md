Derived from Apache POI `test-data/document/shapes-with-text.docx` at commit
`d0aa8ad5e18dbf1e08021267a460bc9ade83a971`:
https://raw.githubusercontent.com/apache/poi/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document/shapes-with-text.docx

Licensed under the accompanying Apache License 2.0.

Both fixtures select VML Fallback branches instead of AlternateContent and
remove the first text-box paragraph's paragraph-mark rPr. `plain.docx` retains
that paragraph's w14:paraId and w14:textId; `noids.docx` removes only those two
attributes. These fixtures isolate paragraph identity preservation; they do
not represent editing support for the unmodified source document.
