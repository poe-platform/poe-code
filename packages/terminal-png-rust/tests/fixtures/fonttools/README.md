`TestTTF-Regular.ttf` was compiled from fontTools 4.61.1
[`Tests/subset/data/TestTTF-Regular.ttx`](https://github.com/fonttools/fonttools/blob/4.61.1/Tests/subset/data/TestTTF-Regular.ttx)
with `TTFont(recalcTimestamp=False)`, `importXML` and `save`.
The adjacent license applies to the fixture and adapted retained-ID regression
from `Tests/subset/subset_test.py::test_retain_gids_ttf`.
Our PDF subset keeps original metric/GID slots but empties unused outlines;
unlike fontTools' general-purpose subset it does not expose a Unicode cmap.
