# Recorded comment ranges

Recorded with [python-docx 1.2.0](https://pypi.org/project/python-docx/1.2.0/)
on 2026-12-25. The two DOCX files are unmodified python-docx saves of the
`overlap` and `nested` cases in `recorded.json`, including its default template.
The template's MIT license is retained in `LICENSE`.

Each case starts with `docx.Document()`. Each string in `paragraphs` becomes
one paragraph, with one `add_run()` per character. `ranges` selects inclusive
endpoints in the flattened original run list. For range index `i`, call
`document.add_comment([runs[first], runs[last]], text=f"Note {i}",
author=f"Author {i}", initials=f"A{i}")`. Set its XML `w:date` to
`2026-12-24T00:00:00Z` before saving to an in-memory buffer.

The recorded metadata comes from reopening that buffer with python-docx.
The events come from reading `word/document.xml` with lxml, in document order:
paragraph boundaries, text, comment range starts/ends, and references with IDs.
They retain insertion order when ranges share endpoints. Maintained tests use
only these records and fixtures; they never launch Python or Word.
