These four unchanged Writer ODT inputs cover PNG/JPEG paragraph anchors on
the first and second pages. `reference.json` records direct ODT-to-PDF output
from `@matbee/libreoffice-converter` 2.7.2 (wrapper gitHead
`b72a3d584bc28c5111afafcf25def7a24fb5fcb0`), including input hashes, image
bounds and decoded RGB hashes. No native LibreOffice is used in tests.

The source pictures are 24 × 12 pixels, displayed at 72 × 36 points, with
offsets of 24 × 36 points from their paragraph. The recorded origin is
(78, 72) points on the owning page. Writer's PDF height rounds to 35.95
points; the command retains the authored 36-point frame. Font rounding
differences are outside this fixture's scope. Text layout is compared against
the existing no-picture controls in `../odt-docx-page-picture/`.
