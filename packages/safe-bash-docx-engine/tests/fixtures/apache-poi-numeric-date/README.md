`input.docx` derives from Apache POI's `test-data/document/Bug54849.docx`
at revision `d0aa8ad5e18dbf1e08021267a460bc9ade83a971`:
https://github.com/apache/poi/blob/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document/Bug54849.docx

Two tables were removed to isolate scalar content controls. The original seventh
control retains its `M/d/yyyy` format, `en-US` language, Gregorian calendar,
`dateTime` mapping, ID, and `4/16/2013` cached display. Distributed under the
accompanying Apache License 2.0.
