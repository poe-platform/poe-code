`50846-border_colours.xlsx` is Apache POI's Apache-2.0-licensed fixture from
https://github.com/apache/poi/blob/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/50846-border_colours.xlsx
(SHA256 dc7edf8efebcf6ba23705a459d7c416d445bd57b8c42fc4c473d961762c62d8a).

LibreOffice PDF strokes measure 0.75004 pt for the original thin borders;
changing only the two bottom styles to medium/thick gives 1.75008/2.49983 pt.
Tests apply these controls in memory and also exercise diagonal painting.
