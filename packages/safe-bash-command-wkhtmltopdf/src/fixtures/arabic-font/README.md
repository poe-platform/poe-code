`regular.ttf` is a test-only DejaVu Sans subset containing ASCII, Arabic letters, marks and Arabic-Indic digits. It retains the DejaVu name and is licensed under the adjacent Bitstream Vera license; DejaVu changes are public domain.

The recorded input `فاتورة تجريبية` previously succeeded with every glyph present, but emitted isolated glyphs in logical left-to-right order. This fixture verifies explicit rejection by the static renderer, whose documented profile does not implement shaping or bidi, and successful selectable ASCII with the same supplied font.
