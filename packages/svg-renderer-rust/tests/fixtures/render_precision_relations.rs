// Each pair has byte-exact Chromium raster and equal direct geometry API observations.
[
    ("relative-large", "M16777216 10l1 1l-16777176 10", "M16777216 10L16777216 11L40 21", "0 0 80 50", "xMidYMid meet"),
    ("implicit-relative", "m16777216 10 1 1 -16777176 10", "M16777216 10L16777216 11L40 21", "0 0 80 50", "xMidYMid meet"),
    ("relative-horizontal", "M16777216 10h1h-16777176", "M16777216 10H16777216H40", "0 0 80 50", "xMidYMid meet"),
    ("relative-vertical", "M10 16777216v1v-16777176", "M10 16777216V16777216V40", "0 0 80 50", "xMidYMid meet"),
    ("relative-negative", "M-16777216 10l-1 1l16777256 10", "M-16777216 10L-16777216 11L40 21", "0 0 80 50", "xMidYMid meet"),
    ("relative-close-move", "M16777216 10l1 1zm-16777176 0l5 5", "M16777216 10L16777216 11ZM40 10L45 15", "0 0 80 50", "xMidYMid meet"),
    ("cubic-reflection", "M0 0C1 2 3 4 16777216 10S16777216 20 16777216 30", "M0 0C1 2 3 4 16777216 10C33554428 16 16777216 20 16777216 30", "-1000000 -2 36000000 36", "none"),
    ("quadratic-reflection", "M0 0Q3 4 16777216 10T16777216 30", "M0 0Q3 4 16777216 10Q33554428 16 16777216 30", "-1000000 -2 36000000 36", "none"),
    ("smooth-reset", "M10 10Q20 30 30 10L40 10T60 10", "M10 10Q20 30 30 10L40 10Q40 10 60 10", "0 0 80 50", "xMidYMid meet"),
    ("smooth-cubic-reset", "M10 10C20 30 30 30 40 10L50 10S60 20 70 10", "M10 10C20 30 30 30 40 10L50 10C50 10 60 20 70 10", "0 0 80 50", "xMidYMid meet"),
    ("arc-relative-endpoint", "M16777216 10a3 4 25 0 1 1 1", "M16777216 10A3 4 25 0 1 16777216 11", "0 0 80 50", "xMidYMid meet"),
]
