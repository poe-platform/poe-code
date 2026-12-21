These compact measurements were recorded from 18 actual
`@matbee/libreoffice-converter` 2.7.2 WebAssembly exports, reporting
LibreOfficeDev 24.8.8.0.0 (wrapper revision
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`). No native reference is used.
The test reconstructs the small ODT inputs in memory and checks both the
synchronous API and retained command. Coordinates are points, top-down, with
recorded PDF floating-point precision retained in `reference.json`.

Arial 18 H and Times New Roman 18 H/A have physical advances of
12.9990234375pt. Truncating those directly to 0.1pt produces 12.9pt; Writer
first rounds to its formatting-device grid, producing 13pt. Whole paragraphs
and named character spans share the rule. Arial A, both proportional-font BC
pairs, and Courier New H/A/BC are passing controls. Glyph identities, fonts,
sizes, origins, colors and stroke origins, Y and thickness remain asserted.

The explanatory LibreOffice revision
[`d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1`](https://github.com/LibreOffice/core/tree/d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1)
is not an attestation of the exact WASM build. Its relevant sequence is:

- `vcl/source/font/LogicalFontInstance.cxx`: `GetScale` maps the font's
  original HarfBuzz advances to device units; `CommonSalLayout.cxx` applies
  that scale without integer rounding when subpixel positioning is enabled.
- `vcl/source/gdi/virdev.cxx`: MSO1 uses `6 * 1440` DPI; PDF1 uses 720 DPI.
  `sw/source/core/doc/DocumentDeviceManager.cxx` selects MSO1 for Writer's
  reference device.
- `sw/source/core/txtnode/fntcache.cxx`: `SwFntObj::DrawText` retains the
  reference device's six subunits per twip in `KernArray`.
- `vcl/source/outdev/text.cxx`: `GetTextArray` sums cumulative advances and
  rounds them into that array. `ImplLayout` passes them back as justification
  advances without another integer rounding. `GenericSalLayout` applies the
  differences, and `GetTextWidth` in `sallayout.cxx` sums the adjusted widths.
- `vcl/source/gdi/pdfwriter_impl.cxx`: `drawLayout` assigns `GetTextWidth()`
  to an integer before calling `drawTextLine`, truncating at the 720 DPI grid.

Thus the final cumulative physical width is rounded to `1 / 120`pt before
truncation to `1 / 10`pt. Rounding individual glyphs separately would accumulate
error. The existing eligibility rules keep shaping, tracking, whitespace
continuity and other decoration paths separate from this calculation.
