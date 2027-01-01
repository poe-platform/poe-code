#[path = "mermaid/radar.rs"]
pub mod radar;
// Mermaid diagram parsing and graph layout.
use super::escape_mmdc_xml as esc;
#[path = "mermaid/architecture.rs"]
mod architecture;
#[path = "mermaid/vector.rs"]
mod vector;
use std::{collections::BTreeMap, fmt::Write};

#[path = "mermaid/c4.rs"]
mod c4;
#[path = "mermaid/block.rs"]
mod block;

#[path = "mermaid/card.rs"]
mod card;
#[path = "mermaid/class.rs"]
mod class;
#[path = "mermaid/config.rs"]
pub mod config;
#[path = "mermaid/er.rs"]
mod er;
#[path = "mermaid/gantt.rs"]
pub mod gantt;
#[path = "mermaid/git_graph.rs"]
mod git_graph;
#[path = "mermaid/groups.rs"]
mod groups;
#[path = "mermaid/linear.rs"]
mod linear;
use groups::Group;

#[path = "mermaid/labels.rs"]
mod labels;
#[path = "mermaid/kanban.rs"]
pub mod kanban;
#[path = "mermaid/mindmap.rs"]
mod mindmap;
#[path = "mermaid/xychart.rs"]
pub mod xychart;
#[path = "mermaid/treemap.rs"]
pub mod treemap;
#[path = "mermaid/pie.rs"]
pub mod pie;
#[path = "mermaid/packet.rs"]
pub mod packet;
#[path = "mermaid/info.rs"]
pub mod info;
#[path = "mermaid/quadrant.rs"]
pub mod quadrant;
#[path = "mermaid/ranks.rs"]
mod ranks;
#[path = "mermaid/requirement.rs"]
mod requirement;
#[path = "mermaid/raster.rs"]
mod raster;
#[path = "mermaid/route.rs"]
mod route;

#[path = "mermaid/sankey.rs"]
pub mod sankey;
#[path = "mermaid/scanner.rs"]
pub mod scanner;
use scanner::Statement;
#[path = "mermaid/sequence.rs"]
pub mod sequence;
#[path = "mermaid/source.rs"]
pub mod source;
#[path = "mermaid/state.rs"]
mod state;
#[path = "mermaid/styles.rs"]
mod styles;
use styles::Styles;
pub use styles::css_color;
pub(crate) use styles::readable_text;

pub struct Scene {
    pub width: f64,
    pub height: f64,
    pub elements: Vec<String>,
    paint: Vec<raster::Paint>,
}
#[derive(Default)]
struct Node {
    group: Option<usize>,
    id: String,
    order: usize,
    label: String,
    shape: Shape,
    accent: bool,
    attributes: Vec<card::Member>,
    methods: Vec<card::Member>,
    stereotype: String,
    lines: Vec<String>,
    w: i32,
    h: i32,
    x: i32,
    y: i32,
    from: Vec<usize>,
    to: Vec<usize>,
    loops: usize,
    parallel: bool,
    radius: f64,
}
impl Node {
    fn center(&self, x: bool) -> i32 {
        if x {
            self.x + self.w / 2
        } else {
            self.y + self.h / 2
        }
    }
}
#[derive(Default, Clone, Copy, PartialEq)]
enum Shape {
    #[default]
    Rect,
    Rounded,
    Stadium,
    StateStart,
    StateEnd,
    Entity,
    Class,
    Circle,
    Diamond,
    Cylinder,
    Hexagon,
    Subroutine,
}

const ADVANCES: &[[u8; 6]] = include_bytes!("mermaid/advances.bin").as_chunks::<6>().0;
fn glyph_index(c: char) -> usize {
    let cp = c as u32;
    if let Ok(i) =
        ADVANCES.binary_search_by_key(&cp, |r| u32::from(u16::from_le_bytes([r[0], r[1]])))
    {
        i
    } else if matches!(cp,0x1100..=0x11ff|0x2e80..=0x9fff|0xac00..=0xd7af|0xf900..=0xfaff|0x1f300..=0x1faff)
    {
        ADVANCES.len() + cp as usize % 4
    } else {
        glyph_index('?')
    }
}
fn advance(c: char, bold: bool) -> u32 {
    let Some(r) = ADVANCES.get(glyph_index(c)) else {
        return 980;
    };
    let n = if bold { 4 } else { 2 };
    u16::from_le_bytes([r[n], r[n + 1]]) as u32
}
fn number(text: &str) -> f64 {
    let text = text.trim();
    if text.is_empty() {
        return 0.;
    }
    for (radix, prefix) in [(16, "0x"), (8, "0o"), (2, "0b")] {
        if text
            .get(..2)
            .is_some_and(|p| p.eq_ignore_ascii_case(prefix))
        {
            let digits = &text[2..];
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits
                .chars()
                .try_fold(0., |n, c| {
                    Some(n * f64::from(radix) + f64::from(c.to_digit(radix)?))
                })
                .unwrap_or(f64::NAN);
        }
    }
    text.parse().unwrap_or(f64::NAN)
}
// ECMAScript switches to exponent notation at these bounds for SVG attributes and labels.
fn nonnegative_number(value: f64) -> String {
    if value >= 1e21 {
        format!("{value:e}").replace('e', "e+")
    } else if value > 0. && value < 1e-6 {
        format!("{value:e}")
    } else {
        value.abs().to_string()
    }
}
// GalleryInk-Regular.woff2 advances in thousandths of an em.
pub(crate) fn gallery_advance(c: char, bold: bool) -> u32 {
    const WIDTHS: [u16; 95] = [
        300, 280, 400, 710, 610, 750, 740, 230, 360, 360, 530, 620, 260, 460, 260, 500,
        590, 365, 570, 560, 590, 570, 590, 550, 590, 590, 280, 280, 570, 620, 570, 570,
        870, 784, 549, 670, 630, 557, 492, 692, 567, 310, 461, 555, 506, 784, 615, 766,
        526, 781, 553, 550, 647, 645, 626, 931, 587, 565, 707, 360, 500, 360, 600, 600,
        300, 573, 506, 511, 511, 523, 449, 449, 473, 196, 393, 489, 180, 823, 573, 580,
        503, 521, 419, 447, 393, 552, 529, 837, 544, 525, 603, 440, 260, 440, 660,
    ];
    match c {
        ' '..='~' => u32::from(WIDTHS[c as usize - 32]),
        '\u{300}' | '\u{301}' | '\u{302}' | '\u{303}' | '\u{304}' | '\u{306}' | '\u{307}' | '\u{308}' | '\u{309}' | '\u{30a}' | '\u{30b}' | '\u{30c}' | '\u{30f}' | '\u{311}' | '\u{31b}' | '\u{323}' | '\u{324}' | '\u{325}' | '\u{326}' | '\u{327}' | '\u{328}' | '\u{32d}' | '\u{32e}' | '\u{330}' | '\u{331}' | '\u{332}' => 0,
        '\u{13a}' | '\u{13c}' | '\u{13e}' | '\u{142}' | '\u{1e37}' | '\u{1e39}' | '\u{1e3b}' | '\u{1e3d}' => 180,
        '\u{ec}' | '\u{ed}' | '\u{ee}' | '\u{ef}' | '\u{129}' | '\u{12b}' | '\u{12d}' | '\u{12f}' | '\u{131}' | '\u{1d0}' | '\u{209}' | '\u{20b}' | '\u{1e2d}' | '\u{1e2f}' | '\u{1ec9}' | '\u{1ecb}' => 196,
        '\u{2018}' | '\u{2019}' => 250,
        '\u{140}' => 295,
        '\u{a0}' => 300,
        '\u{cc}' | '\u{cd}' | '\u{ce}' | '\u{cf}' | '\u{128}' | '\u{12a}' | '\u{12c}' | '\u{12e}' | '\u{130}' | '\u{1cf}' | '\u{208}' | '\u{20a}' | '\u{1e2c}' | '\u{1e2e}' | '\u{1ec8}' | '\u{1eca}' => 310,
        '\u{b0}' => 370,
        '\u{2022}' => 380,
        '\u{135}' | '\u{163}' | '\u{165}' | '\u{167}' | '\u{1f0}' | '\u{21b}' | '\u{237}' | '\u{1e6b}' | '\u{1e6d}' | '\u{1e6f}' | '\u{1e71}' | '\u{1e97}' => 393,
        '\u{155}' | '\u{157}' | '\u{159}' | '\u{211}' | '\u{213}' | '\u{1e59}' | '\u{1e5b}' | '\u{1e5d}' | '\u{1e5f}' => 419,
        '\u{201c}' | '\u{201d}' | '\u{201e}' => 430,
        '\u{15b}' | '\u{15d}' | '\u{15f}' | '\u{161}' | '\u{219}' | '\u{1e61}' | '\u{1e63}' | '\u{1e65}' | '\u{1e67}' | '\u{1e69}' => 447,
        '\u{11d}' | '\u{11f}' | '\u{121}' | '\u{123}' | '\u{17f}' | '\u{1e7}' | '\u{1f5}' | '\u{1e1f}' | '\u{1e21}' | '\u{1e9b}' => 449,
        '\u{134}' => 461,
        '\u{125}' | '\u{127}' | '\u{21f}' | '\u{1e23}' | '\u{1e25}' | '\u{1e27}' | '\u{1e29}' | '\u{1e2b}' | '\u{1e96}' => 473,
        '\u{138}' => 480,
        '\u{137}' | '\u{1e9}' | '\u{1e31}' | '\u{1e33}' | '\u{1e35}' => 489,
        '\u{1e1e}' => 492,
        '\u{fe}' | '\u{1e55}' | '\u{1e57}' => 503,
        '\u{139}' | '\u{13b}' | '\u{13d}' | '\u{141}' | '\u{1e03}' | '\u{1e05}' | '\u{1e07}' | '\u{1e36}' | '\u{1e38}' | '\u{1e3a}' | '\u{1e3c}' => 506,
        '\u{133}' => 509,
        '\u{e7}' | '\u{107}' | '\u{109}' | '\u{10b}' | '\u{10d}' | '\u{10f}' | '\u{111}' | '\u{1e09}' | '\u{1e0b}' | '\u{1e0d}' | '\u{1e0f}' | '\u{1e11}' | '\u{1e13}' => 511,
        '\u{e8}' | '\u{e9}' | '\u{ea}' | '\u{eb}' | '\u{113}' | '\u{115}' | '\u{117}' | '\u{119}' | '\u{11b}' | '\u{205}' | '\u{207}' | '\u{229}' | '\u{1e15}' | '\u{1e17}' | '\u{1e19}' | '\u{1e1b}' | '\u{1e1d}' | '\u{1eb9}' | '\u{1ebb}' | '\u{1ebd}' | '\u{1ebf}' | '\u{1ec1}' | '\u{1ec3}' | '\u{1ec5}' | '\u{1ec7}' => 523,
        '\u{fd}' | '\u{ff}' | '\u{177}' | '\u{233}' | '\u{1e8f}' | '\u{1e99}' | '\u{1ef3}' | '\u{1ef5}' | '\u{1ef7}' | '\u{1ef9}' => 525,
        '\u{de}' | '\u{1e54}' | '\u{1e56}' => 526,
        '\u{1e7d}' | '\u{1e7f}' => 529,
        '\u{1e8b}' | '\u{1e8d}' => 544,
        '\u{1e02}' | '\u{1e04}' | '\u{1e06}' => 549,
        '\u{15a}' | '\u{15c}' | '\u{15e}' | '\u{160}' | '\u{218}' | '\u{1e60}' | '\u{1e62}' | '\u{1e64}' | '\u{1e66}' | '\u{1e68}' => 550,
        '\u{f9}' | '\u{fa}' | '\u{fb}' | '\u{fc}' | '\u{169}' | '\u{16b}' | '\u{16d}' | '\u{16f}' | '\u{171}' | '\u{173}' | '\u{1b0}' | '\u{1d4}' | '\u{1d6}' | '\u{1d8}' | '\u{1da}' | '\u{1dc}' | '\u{215}' | '\u{217}' | '\u{1e73}' | '\u{1e75}' | '\u{1e77}' | '\u{1e79}' | '\u{1e7b}' | '\u{1ee5}' | '\u{1ee7}' | '\u{1ee9}' | '\u{1eeb}' | '\u{1eed}' | '\u{1eef}' | '\u{1ef1}' => 552,
        '\u{154}' | '\u{156}' | '\u{158}' | '\u{210}' | '\u{212}' | '\u{1e58}' | '\u{1e5a}' | '\u{1e5c}' | '\u{1e5e}' => 553,
        '\u{136}' | '\u{1e8}' | '\u{1e30}' | '\u{1e32}' | '\u{1e34}' => 555,
        '\u{c8}' | '\u{c9}' | '\u{ca}' | '\u{cb}' | '\u{112}' | '\u{114}' | '\u{116}' | '\u{118}' | '\u{11a}' | '\u{204}' | '\u{206}' | '\u{228}' | '\u{1e14}' | '\u{1e16}' | '\u{1e18}' | '\u{1e1a}' | '\u{1e1c}' | '\u{1eb8}' | '\u{1eba}' | '\u{1ebc}' | '\u{1ebe}' | '\u{1ec0}' | '\u{1ec2}' | '\u{1ec4}' | '\u{1ec6}' => 557,
        '\u{dd}' | '\u{176}' | '\u{178}' | '\u{232}' | '\u{1e8e}' | '\u{1ef2}' | '\u{1ef4}' | '\u{1ef6}' | '\u{1ef8}' => 565,
        '\u{df}' => 566,
        '\u{124}' | '\u{126}' | '\u{21e}' | '\u{1e22}' | '\u{1e24}' | '\u{1e26}' | '\u{1e28}' | '\u{1e2a}' => 567,
        '\u{e0}' | '\u{e1}' | '\u{e2}' | '\u{e3}' | '\u{e4}' | '\u{e5}' | '\u{f1}' | '\u{101}' | '\u{103}' | '\u{105}' | '\u{144}' | '\u{146}' | '\u{148}' | '\u{14b}' | '\u{1ce}' | '\u{1df}' | '\u{1e1}' | '\u{1f9}' | '\u{1fb}' | '\u{201}' | '\u{203}' | '\u{227}' | '\u{1e01}' | '\u{1e45}' | '\u{1e47}' | '\u{1e49}' | '\u{1e4b}' | '\u{1ea1}' | '\u{1ea3}' | '\u{1ea5}' | '\u{1ea7}' | '\u{1ea9}' | '\u{1eab}' | '\u{1ead}' | '\u{1eaf}' | '\u{1eb1}' | '\u{1eb3}' | '\u{1eb5}' | '\u{1eb7}' => 573,
        '\u{f0}' | '\u{f2}' | '\u{f3}' | '\u{f4}' | '\u{f5}' | '\u{f6}' | '\u{f8}' | '\u{14d}' | '\u{14f}' | '\u{151}' | '\u{1a1}' | '\u{1d2}' | '\u{1eb}' | '\u{1ed}' | '\u{1ff}' | '\u{20d}' | '\u{20f}' | '\u{22b}' | '\u{22d}' | '\u{22f}' | '\u{231}' | '\u{1e4d}' | '\u{1e4f}' | '\u{1e51}' | '\u{1e53}' | '\u{1ecd}' | '\u{1ecf}' | '\u{1ed1}' | '\u{1ed3}' | '\u{1ed5}' | '\u{1ed7}' | '\u{1ed9}' | '\u{1edb}' | '\u{1edd}' | '\u{1edf}' | '\u{1ee1}' | '\u{1ee3}' => 580,
        '\u{1e8a}' | '\u{1e8c}' => 587,
        '\u{17a}' | '\u{17c}' | '\u{17e}' | '\u{1e91}' | '\u{1e93}' | '\u{1e95}' => 603,
        '\u{a3}' => 610,
        '\u{d1}' | '\u{143}' | '\u{145}' | '\u{147}' | '\u{14a}' | '\u{1f8}' | '\u{1e44}' | '\u{1e46}' | '\u{1e48}' | '\u{1e4a}' => 615,
        '\u{d7}' | '\u{f7}' | '\u{2191}' | '\u{2193}' | '\u{2212}' => 620,
        '\u{13f}' => 621,
        '\u{1e7c}' | '\u{1e7e}' => 626,
        '\u{d0}' | '\u{10e}' | '\u{110}' | '\u{1e0a}' | '\u{1e0c}' | '\u{1e0e}' | '\u{1e10}' | '\u{1e12}' => 630,
        '\u{1e9e}' => 642,
        '\u{d9}' | '\u{da}' | '\u{db}' | '\u{dc}' | '\u{168}' | '\u{16a}' | '\u{16c}' | '\u{16e}' | '\u{170}' | '\u{172}' | '\u{1af}' | '\u{1d3}' | '\u{1d5}' | '\u{1d7}' | '\u{1d9}' | '\u{1db}' | '\u{214}' | '\u{216}' | '\u{1e72}' | '\u{1e74}' | '\u{1e76}' | '\u{1e78}' | '\u{1e7a}' | '\u{1ee4}' | '\u{1ee6}' | '\u{1ee8}' | '\u{1eea}' | '\u{1eec}' | '\u{1eee}' | '\u{1ef0}' => 645,
        '\u{162}' | '\u{164}' | '\u{166}' | '\u{21a}' | '\u{1e6a}' | '\u{1e6c}' | '\u{1e6e}' | '\u{1e70}' => 647,
        '\u{2013}' | '\u{20ac}' => 650,
        '\u{c7}' | '\u{106}' | '\u{108}' | '\u{10a}' | '\u{10c}' | '\u{1e08}' => 670,
        '\u{149}' => 688,
        '\u{132}' => 691,
        '\u{11c}' | '\u{11e}' | '\u{120}' | '\u{122}' | '\u{1e6}' | '\u{1f4}' | '\u{1e20}' => 692,
        '\u{179}' | '\u{17b}' | '\u{17d}' | '\u{1e90}' | '\u{1e92}' | '\u{1e94}' => 707,
        '\u{2026}' => 740,
        '\u{d2}' | '\u{d3}' | '\u{d4}' | '\u{d5}' | '\u{d6}' | '\u{d8}' | '\u{14c}' | '\u{14e}' | '\u{150}' | '\u{1a0}' | '\u{1d1}' | '\u{1ea}' | '\u{1ec}' | '\u{1fe}' | '\u{20c}' | '\u{20e}' | '\u{22a}' | '\u{22c}' | '\u{22e}' | '\u{230}' | '\u{1e4c}' | '\u{1e4e}' | '\u{1e50}' | '\u{1e52}' | '\u{1ecc}' | '\u{1ece}' | '\u{1ed0}' | '\u{1ed2}' | '\u{1ed4}' | '\u{1ed6}' | '\u{1ed8}' | '\u{1eda}' | '\u{1edc}' | '\u{1ede}' | '\u{1ee0}' | '\u{1ee2}' => 766,
        '\u{c0}' | '\u{c1}' | '\u{c2}' | '\u{c3}' | '\u{c4}' | '\u{c5}' | '\u{100}' | '\u{102}' | '\u{104}' | '\u{1cd}' | '\u{1de}' | '\u{1e0}' | '\u{1fa}' | '\u{200}' | '\u{202}' | '\u{226}' | '\u{1e00}' | '\u{1e3e}' | '\u{1e40}' | '\u{1e42}' | '\u{1ea0}' | '\u{1ea2}' | '\u{1ea4}' | '\u{1ea6}' | '\u{1ea8}' | '\u{1eaa}' | '\u{1eac}' | '\u{1eae}' | '\u{1eb0}' | '\u{1eb2}' | '\u{1eb4}' | '\u{1eb6}' => 784,
        '\u{1e3f}' | '\u{1e41}' | '\u{1e43}' => 823,
        '\u{175}' | '\u{1e81}' | '\u{1e83}' | '\u{1e85}' | '\u{1e87}' | '\u{1e89}' | '\u{1e98}' => 837,
        '\u{2190}' | '\u{2192}' => 860,
        '\u{174}' | '\u{1e80}' | '\u{1e82}' | '\u{1e84}' | '\u{1e86}' | '\u{1e88}' => 931,
        '\u{2014}' => 960,
        '\u{e6}' | '\u{1e3}' | '\u{1fd}' => 1016,
        '\u{153}' => 1023,
        '\u{152}' => 1243,
        '\u{c6}' | '\u{1e2}' | '\u{1fc}' => 1261,
        _ => advance(c, bold),
    }
}
fn measure(s: &str, size: f64, bold: bool) -> f64 {
    measure_with(s, size, bold, advance)
}
fn measure_with(s: &str, size: f64, bold: bool, advance: fn(char, bool) -> u32) -> f64 {
    let units = s.chars().map(|c| u64::from(advance(c, bold))).sum::<u64>() as f64;
    (units / 1000. * size * 100.).ceil() / 100.
}
fn snap(v: f64) -> i32 {
    (v / 8.).ceil() as i32 * 8
}
#[cfg(test)]
mod quote_tests {
    #[test]
    fn gallery_ink_wraps_at_real_advances() {
        let classic = super::measure("AAAA", 15., false);
        let (lines, width) = super::text_block_with("AAAA", 15., false, 45., 2, super::gallery_advance).unwrap();
        assert_eq!(lines, ["AAA", "A"]);
        assert_eq!(width, 35.28);
        assert!(classic < 45.);
        assert_eq!(super::measure_with("AAAA", 15., true, super::gallery_advance), 47.04);
        assert_eq!(super::gallery_advance('Ř', false), super::gallery_advance('R', false));
        assert_eq!(super::gallery_advance('ế', true), super::gallery_advance('e', true));
        assert_eq!(super::gallery_advance('漢', false), super::advance('漢', false));
    }
    #[test]
    fn quote_escapes_are_decoded_before_wrapping() {
        assert_eq!(
            super::text_block(
                "Search query: cheap flights #quot;new york#quot;",
                14., false, 240., 10,
            ),
            super::text_block(
                "Search query: cheap flights \"new york\"",
                14., false, 240., 10,
            )
        );
    }
}

fn text_block(
    text: &str,
    size: f64,
    bold: bool,
    wrapping_width: f64,
    max_lines: usize,
) -> Option<(Vec<String>, f64)> {
    text_block_with(text, size, bold, wrapping_width, max_lines, advance)
}
fn text_block_with(
    text: &str,
    size: f64,
    bold: bool,
    wrapping_width: f64,
    max_lines: usize,
    advance: fn(char, bool) -> u32,
) -> Option<(Vec<String>, f64)> {
    let mut normalized = String::with_capacity(text.len());
    let mut tail = text;
    while !tail.is_empty() {
        if let Some(rest) = tail.strip_prefix("#quot;") {
            normalized.push('"');
            tail = rest;
            continue;
        }
        let skip = if tail.starts_with("\\n") || tail.starts_with("\r\n") {
            2
        } else if tail.starts_with('\r') {
            1
        } else if tail.starts_with('<') {
            ["<br>", "<br/>", "<br />"]
                .into_iter()
                .find(|tag| {
                    tail.get(..tag.len())
                        .is_some_and(|p| p.eq_ignore_ascii_case(tag))
                })
                .map_or(0, str::len)
        } else {
            0
        };
        if skip > 0 {
            normalized.push('\n');
            tail = &tail[skip..];
        } else {
            let c = tail.chars().next().unwrap();
            normalized.push(c);
            tail = &tail[c.len_utf8()..];
        }
    }
    let mut lines = Vec::new();
    let width = |units: u64| (units as f64 / 1000. * size * 100.).ceil() / 100.;
    let mut widest = 0_f64;
    let space = u64::from(advance(' ', bold));
    let mut append = |line, units| {
        if lines.len() >= max_lines {
            return None;
        }
        widest = widest.max(width(units));
        lines.push(line);
        Some(())
    };
    for raw in normalized.split('\n') {
        let mut line = String::new();
        let mut units = 0;
        for word in raw.trim().split(' ') {
            let word_units: u64 = word.chars().map(|c| u64::from(advance(c, bold))).sum();
            let candidate = units + word_units + if line.is_empty() { 0 } else { space };
            if width(candidate) <= wrapping_width {
                if !line.is_empty() {
                    line.push(' ');
                }
                line.push_str(word);
                units = candidate;
                continue;
            }
            if !line.is_empty() {
                append(std::mem::take(&mut line), units)?;
                units = 0;
            }
            for c in word.chars() {
                let add = u64::from(advance(c, bold));
                if !line.is_empty() && width(units + add) > wrapping_width {
                    append(std::mem::take(&mut line), units)?;
                    units = 0;
                }
                line.push(c);
                units += add;
            }
        }
        append(line, units)?;
    }
    Some((lines, widest))
}
fn dimensions(
    n: &mut Node,
    horizontal: bool,
    wrapping_width: f64,
    remaining_lines: &mut usize,
    (font_size, secondary): (f64, f64),
    line_height: f64,
    corner: f64,
    font_weight: Option<f64>,
    advance: fn(char, bool) -> u32,
) -> Option<()> {
    if matches!(n.shape, Shape::StateStart | Shape::StateEnd) {
        (n.w, n.h, n.radius) = (28, 28, 14.);
        return Some(());
    }
    let tallest;
    (n.lines, tallest) = text_block_with(
        &n.label,
        font_size,
        font_weight.map_or(matches!(n.shape, Shape::Entity | Shape::Class), |w| w >= 600.),
        wrapping_width,
        *remaining_lines,
        advance,
    )?;
    *remaining_lines -= n.lines.len();
    let text_height = n.lines.len() as f64 * line_height;
    if tallest.max(text_height) > f64::from(i32::MAX / 16) {
        return None;
    }
    (n.w, n.h) = match n.shape {
        Shape::Entity | Shape::Class => {
            let width = n
                .attributes
                .iter()
                .map(|a| a.width(secondary, false))
                .chain(n.methods.iter().map(|m| m.width(secondary, true)))
                .fold(
                    tallest.max(measure(&n.stereotype, secondary, false)) + 36.,
                    f64::max,
                );
            let height = card::header_height(n, text_height)
                + if n.attributes.is_empty() && n.shape == Shape::Class {
                    0.
                } else {
                    12. + n.attributes.len() as f64 * 22.
                }
                + if n.methods.is_empty() {
                    0.
                } else {
                    12. + n.methods.len() as f64 * 22.
                };
            if width.max(height) > f64::from(i32::MAX / 16) {
                return None;
            }
            (snap(width).max(128), snap(height).max(48))
        }
        Shape::Diamond => (
            snap((tallest + 36.) * 1.68).max(120),
            snap((text_height + 22.) * 1.68).max(72),
        ),
        Shape::Circle => {
            let d = snap((tallest + 28.).hypot(text_height + 24.)).max(64);
            (d, d)
        }
        Shape::Cylinder => (
            snap(tallest + 30.).max(104),
            snap(text_height + 38.).max(60),
        ),
        Shape::Hexagon | Shape::Subroutine => {
            (snap(tallest + 48.).max(88), snap(text_height + 22.).max(40))
        }
        _ => (snap(tallest + 36.).max(88), snap(text_height + 22.).max(40)),
    };
    n.radius = match n.shape {
        Shape::Circle | Shape::Stadium => f64::from(n.h / 2),
        Shape::Entity | Shape::Class => 8.,
        Shape::Diamond => 4.,
        Shape::Rounded => 12.,
        _ => corner,
    };
    let degree = n.from.len().max(n.to.len());
    if degree > 4 {
        let min = snap(((degree - 1) * 12 + 36) as f64);
        if horizontal {
            n.h = n.h.max(min);
        } else {
            n.w = n.w.max(min);
        }
    }
    if n.parallel {
        n.w = n.w.max(128);
        n.h = n.h.max(64);
    }
    Some(())
}
const EDGE_OPS: &[&str] = &[
    "<-.->", "<-->", "<==>", "-..->", "-.->", "--->", "===>", "-.-", "-->", "---", "==>", "===",
    "--x", "--o",
];

fn identifier_len(s: &str, class: bool) -> usize {
    s.char_indices()
        .find(|&(i, c)| {
            !(c.is_alphanumeric()
                || !c.is_ascii()
                || matches!(c, '_' | '.')
                || (class && c == ',')
                || (c == '-' && !EDGE_OPS.iter().any(|op| s[i..].starts_with(op))))
        })
        .map_or(s.len(), |(i, _)| i)
}
fn parse_node<'a>(
    s: &'a str,
    stmt: &Statement,
    styles: &mut Styles<'a>,
    group_id: Option<usize>,
    nodes: &mut Vec<Node>,
    ids: &mut BTreeMap<String, usize>,
) -> Result<(usize, &'a str), String> {
    let s = s.trim_start();
    let end = identifier_len(s, false);
    if end == 0 {
        let text = String::from_utf16_lossy(&s.encode_utf16().take(16).collect::<Vec<_>>());
        return Err(stmt.error(
            "E_SYNTAX",
            s,
            &format!("Expected node identifier at '{text}'"),
        ));
    }
    let id = &s[..end];
    let i = *ids.entry(id.into()).or_insert_with(|| {
        nodes.push(Node {
            id: id.into(),
            order: nodes.len(),
            label: id.into(),
            ..Node::default()
        });
        nodes.len() - 1
    });
    nodes[i].group = nodes[i].group.or(group_id);
    let mut rest = &s[end..];
    let mut raw_label = None;
    for (open, close, shape) in [
        ("((", "))", Shape::Circle),
        ("([", "])", Shape::Stadium),
        ("[(", ")]", Shape::Cylinder),
        ("[[", "]]", Shape::Subroutine),
        ("{{", "}}", Shape::Hexagon),
        ("[", "]", Shape::Rect),
        ("(", ")", Shape::Rounded),
        ("{", "}", Shape::Diamond),
    ] {
        if let Some(tail) = rest.strip_prefix(open) {
            let mut quote = None;
            let mut chars = tail.char_indices();
            let closing = loop {
                let Some((pos, c)) = chars.next() else {
                    return Err(stmt.error(
                        "E_SYNTAX",
                        s,
                        &format!("Unclosed node shape '{open}...{close}'"),
                    ));
                };
                if let Some(q) = quote {
                    if c == '\\' {
                        chars.next();
                    } else if c == q {
                        quote = None;
                    }
                } else if c == '"' || (c == '\'' && !tail[..pos].chars().last().is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))) {
                    quote = Some(c);
                } else if tail[pos..].starts_with(close) {
                    break pos;
                }
            };
            let after = &tail[closing + close.len()..];
            raw_label = Some(&tail[..closing]);
            nodes[i].shape = shape;
            rest = after;
            break;
        }
    }
    if let Some(classes) = rest.strip_prefix(":::") {
        let len = identifier_len(classes, true);
        let mut names = classes[..len]
            .split(',')
            .filter(|n| !n.is_empty())
            .peekable();
        if names.peek().is_none() {
            return Err(stmt.error("E_SYNTAX", s, "Missing inline class name"));
        }
        for name in names {
            styles.assign(id, name)?;
        }
        rest = &classes[len..];
    }
    if let Some(raw) = raw_label {
        nodes[i].label = scanner::label(raw, stmt, s)?;
    }
    Ok((i, rest.trim_start()))
}
fn parse_group<'a>(
    mut rest: &'a str,
    stmt: &Statement,
    styles: &mut Styles<'a>,
    group_id: Option<usize>,
    nodes: &mut Vec<Node>,
    ids: &mut BTreeMap<String, usize>,
) -> Result<(Vec<usize>, &'a str), String> {
    let mut group = Vec::new();
    loop {
        let (node, tail) = parse_node(rest, stmt, styles, group_id, nodes, ids)?;
        group.push(node);
        let Some(next) = tail.strip_prefix('&') else {
            return Ok((group, tail));
        };
        rest = next;
    }
}
fn interaction_href(source: &str) -> Result<Option<&str>, String> {
    let text = source.trim();
    let text = text.strip_prefix("href ").map(str::trim).unwrap_or(text);
    let Some(quote) = text.chars().next().filter(|q| matches!(q, '\'' | '"')) else {
        return Ok(None);
    };
    let tail = &text[1..];
    let Some(end) = tail
        .match_indices(quote)
        .find_map(|(i, _)| (!tail[..i].ends_with('\\')).then_some(i))
    else {
        return Err("mmdc: E_SYNTAX: Unclosed link URL\n".into());
    };
    let href = &tail[..end];
    if let Some((scheme, _)) = href.split_once(':')
        && !["http", "https", "mailto"]
            .iter()
            .any(|s| s.eq_ignore_ascii_case(scheme))
    {
        return Err("mmdc: E_UNSUPPORTED: Unsupported link URL scheme\n".into());
    }
    Ok(Some(href))
}
#[derive(Clone, Copy, PartialEq)]
enum Marker {
    Arrow,
    Open,
    Cross,
}
impl Marker {
    fn paint(
        self,
        (ex, ey): (f64, f64),
        angle: f64,
        (edge, edge_color): (&str, [u8; 4]),
        el: &mut String,
        edge_paint: &mut Vec<raster::Paint>,
    ) {
        let (sin, cos) = angle.sin_cos();
        let degrees = route::hundredth(angle.to_degrees());
        let marker = |local: &[(f64, f64)], filled: bool, width: f64| raster::Paint::Path {
            points: local
                .iter()
                .map(|&(a, b)| (ex + (a * cos - b * sin), ey + (a * sin + b * cos)))
                .collect(),
            fill: filled.then_some(edge_color),
            stroke: edge_color,
            width,
            dashed: false,
        };
        match self {
            Self::Arrow => {
                edge_paint.push(marker(
                    &[(-9., -3.5), (0., 0.), (-9., 3.5), (-6.8, 0.)],
                    true,
                    0.9,
                ));
                write!(el,r#"<g transform="translate({ex}, {ey}) rotate({degrees})"><path d="M 0 0 L 9 3.5 L 0 7 L 2.2 3.5 Z" transform="translate(-9, -3.5)" fill="{edge}" stroke="{edge}" stroke-width="1" stroke-linejoin="round"/></g>"#).unwrap();
            }
            Self::Open => {
                edge_paint.push(marker(&[(-8., -3.5), (0., 0.), (-8., 3.5)], false, 1.5));
                write!(el,r#"<g transform="translate({ex}, {ey}) rotate({degrees})"><path d="M -8 -3.5 L 0 0 L -8 3.5" fill="none" stroke="{edge}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></g>"#).unwrap();
            }
            Self::Cross => {
                for points in [[(-9., -4.), (-1., 4.)], [(-9., 4.), (-1., -4.)]] {
                    edge_paint.push(marker(&points, false, 1.75));
                }
                write!(el,r#"<g transform="translate({ex}, {ey}) rotate({degrees})"><path d="M -9 -4 L -1 4 M -9 4 L -1 -4" fill="none" stroke="{edge}" stroke-width="1.75" stroke-linecap="round"/></g>"#).unwrap();
            }
        }
    }
}
type Edge<'a> = (usize, usize, &'a str, Option<Pill>);
#[derive(Clone)]
struct Pill {
    text: String,
    line_height: f64,
    size: f64,
    weight: u16,
    radius: i32,
    width: f64,
    height: f64,
    rank_size: (f64, f64),
    lines: Vec<String>,
}
impl Pill {
    fn new(
        label: &str,
        wrapping_width: f64,
        secondary_size: f64,
        max_lines: usize,
    ) -> Option<Self> {
        let short = label.len() <= 4
            && label
                .bytes()
                .all(|b| b.is_ascii_digit() || b".*nN".contains(&b));
        let (size, weight, radius, pad) = if short {
            (11., 600, 4, 16.)
        } else {
            (secondary_size, 500, 5, 18.)
        };
        let (lines, text_width) = text_block(label, size, short, wrapping_width, max_lines)?;
        let rank_size = if short {
            let (rank_lines, w) = text_block(label, secondary_size, false, wrapping_width, 4)?;
            (w, rank_lines.len() as f64 * 16.)
        } else {
            (text_width, lines.len() as f64 * 16.)
        };
        if text_width.max(rank_size.0) > f64::from(i32::MAX / 16) {
            return None;
        }
        Some(Self {
            text: label.into(),
            line_height: 16.,
            size,
            weight,
            radius,
            width: (text_width + pad).ceil(),
            height: lines.len() as f64 * 16. + 7.,
            rank_size,
            lines,
        })
    }
}
pub struct Graph<'a> {
    connections: Vec<architecture::Connection>,
    block: Option<block::Grid>,
    edge_id: fn(usize) -> String,
    notes: Vec<state::Note>,
    endpoints: labels::Endpoints,
    groups: Vec<Group>,
    nodes: Vec<Node>,
    edges: Vec<Edge<'a>>,
    hrefs: BTreeMap<&'a str, &'a str>,
    styles: Styles<'a>,
    dir: &'a str,
    remaining_lines: usize,
    wrapping_width: f64,
}

impl<'a> Graph<'a> {
    fn core(wrapping_width: f64, limit: usize) -> Self {
        Self {
            connections: Vec::new(),
            block: None,
            notes: Vec::new(),
            endpoints: Default::default(),
            edge_id: |i| format!("edge_{i}"),
            dir: "LR",
            nodes: Vec::new(),
            edges: Vec::new(),
            groups: Vec::new(),
            styles: Styles::new(limit),
            hrefs: Default::default(),
            remaining_lines: limit / 256,
            wrapping_width,
        }
    }

    fn connect(&mut self, from: usize, to: usize, marker: &'a str) {
        if from == to {
            self.nodes[from].loops += 1;
        } else {
            self.nodes[from].to.push(to);
            self.nodes[to].from.push(from);
        }
        self.edges.push((from, to, marker, None));
    }
}

pub fn parse<'a>(
    lines: &'a [Statement],
    title: &mut Option<String>,
    description: &mut Option<String>,
    wrapping_width: f64,
    secondary_size: f64,
    limit: usize,
) -> Result<Graph<'a>, String> {
    let mut stmts = lines.iter();
    let header_stmt = stmts
        .next()
        .ok_or("mmdc: E_SYNTAX (line 1, column 1): Diagram source is empty\n")?;
    let header = header_stmt.text.trim_end();
    let keyword = header.split_ascii_whitespace().next().unwrap_or("");
    if matches!(
        keyword,
        "C4Context" | "C4Container" | "C4Component" | "C4Dynamic" | "C4Deployment"
    ) {
        return c4::parse(
            lines, title, description, wrapping_width, secondary_size, limit,
        );
    }
    if matches!(keyword, "block" | "block-beta") {
        return block::parse(lines, title, description, wrapping_width, secondary_size, limit);
    }
    if matches!(keyword, "architecture" | "architecture-beta") {
        return architecture::parse(lines, wrapping_width, secondary_size, limit);
    }
    if keyword == "classDiagram" {
        return class::parse(lines, wrapping_width, secondary_size, limit);
    }
    if keyword == "requirementDiagram" {
        return requirement::parse(lines, title, description, wrapping_width, secondary_size, limit);
    }
    if keyword == "erDiagram" {
        return er::parse(lines, wrapping_width, secondary_size, limit);
    }
    if matches!(keyword, "stateDiagram" | "stateDiagram-v2") {
        return state::parse(lines, wrapping_width, secondary_size, limit);
    }
    if keyword == "gitGraph" {
        return git_graph::parse(lines, wrapping_width, limit);
    }
    if keyword == "mindmap" {
        return mindmap::parse(lines, wrapping_width, limit);
    }
    if matches!(keyword, "timeline" | "journey") {
        return linear::parse(keyword, lines, title, wrapping_width, limit);
    }
    if !matches!(keyword, "graph" | "flowchart") {
        return Err(header_stmt.error(
            "E_UNSUPPORTED",
            header,
            &format!("Unsupported or unrecognized Mermaid diagram family '{keyword}'"),
        ));
    }
    let valid_direction = |value: &str| matches!(value, "TB" | "TD" | "BT" | "LR" | "RL");
    let rest = header[keyword.len()..].trim_start();
    let mut dir = "TB";
    if let Some(word) = rest.split_ascii_whitespace().next() {
        if !valid_direction(word) {
            return Err(header_stmt.error(
                "E_SYNTAX",
                word,
                &format!("Invalid flowchart direction '{word}'. Supported: TB, TD, BT, LR, RL"),
            ));
        }
        dir = word;
        let trailing = rest[word.len()..].trim_start();
        if !trailing.is_empty() {
            return Err(header_stmt.error(
                "E_SYNTAX",
                trailing,
                &format!("Unexpected tokens after flowchart header: '{trailing}'"),
            ));
        }
    }
    let mut groups = Vec::<Group>::new();
    let mut current = None;
    let mut auto = 0;
    let mut hrefs = BTreeMap::new();
    let mut styles = Styles::new(limit);
    let mut nodes = Vec::new();
    let mut ids = BTreeMap::new();
    let mut edges = vec![];
    let mut label_bytes = 0usize;
    // Each line generates a text element and a raster draw operation.
    let mut remaining_lines = limit / 256;
    for stmt in stmts {
        let text = stmt.text.trim_end();
        let keyword = text.split_ascii_whitespace().next().unwrap_or("");
        if stmt.read_metadata(title, description)? {
            continue;
        }
        if keyword == "direction" {
            let value = text["direction".len()..].trim();
            if !valid_direction(value) {
                return Err(stmt.error("E_SYNTAX", text, &format!("Invalid direction '{value}'")));
            }
            if current.is_none() {
                dir = value;
            }
            continue;
        }
        if matches!(keyword, "click" | "callback") {
            scanner::check_label(text, stmt, text)?;
            if keyword == "click" {
                let rest = text[keyword.len()..].trim();
                if let Some(id) = rest.split_ascii_whitespace().next() {
                    if let Some(href) = interaction_href(&rest[id.len()..])? {
                        hrefs.insert(id, href);
                    }
                }
            }
            continue;
        }
        if matches!(keyword, "class" | "style" | "classDef" | "linkStyle") {
            styles.declaration(keyword, text, stmt)?;
            continue;
        }
        if keyword == "subgraph" {
            let index = groups.len();
            if index >= limit / 300 {
                return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
            }
            groups.push(Group::parse(
                text, stmt, index, &groups, current, &mut auto,
            )?);
            current = Some(index);
            continue;
        }
        if keyword == "end" {
            let tail = text[3..].trim();
            if !tail.is_empty() {
                return Err(stmt.error(
                    "E_SYNTAX",
                    text,
                    &format!("Unexpected tokens after 'end': '{tail}'"),
                ));
            }
            let Some(index) = current else {
                return Err(stmt.error(
                    "E_SYNTAX",
                    text,
                    "Unexpected 'end' without matching 'subgraph'",
                ));
            };
            current = groups[index].parent;
            continue;
        }
        let (mut sources, mut rest) =
            parse_group(text, stmt, &mut styles, current, &mut nodes, &mut ids)?;
        while !rest.is_empty() {
            let inline = || {
                let (arrow, line, arrow_op) = match rest.as_bytes().get(..2)? {
                    b"--" => ("-->", "---", "-->"),
                    b"-." => (".->", "-.-", "-.->"),
                    b"==" => ("==>", "===", "==>"),
                    _ => return None,
                };
                let tail = &rest[2..];
                let i = tail
                    .as_bytes()
                    .windows(3)
                    .position(|s| s == arrow.as_bytes() || s == line.as_bytes())?;
                let op = if tail[i..].starts_with(arrow) {
                    arrow_op
                } else {
                    line
                };
                Some((op, &tail[i + 3..], &tail[..i]))
            };
            let Some((op, tail, label)) = EDGE_OPS
                .iter()
                .copied()
                .find_map(|op| rest.strip_prefix(op).map(|tail| (op, tail, "")))
                .or_else(inline)
            else {
                let near =
                    String::from_utf16_lossy(&rest.encode_utf16().take(24).collect::<Vec<_>>());
                return Err(stmt.error(
                    "E_SYNTAX",
                    rest,
                    &format!("Unexpected flowchart syntax near '{near}'"),
                ));
            };
            let (label, tail) = if let Some(piped) = tail.trim_start().strip_prefix('|') {
                let Some(pair) = piped.split_once('|') else {
                    return Err(stmt.error("E_SYNTAX", rest, "Unclosed edge label pipe '|'"));
                };
                pair
            } else {
                (label, tail)
            };
            let label = scanner::label(label, stmt, rest)?;
            let (targets, tail) =
                parse_group(tail, stmt, &mut styles, current, &mut nodes, &mut ids)?;
            let count = sources.len().saturating_mul(targets.len());
            label_bytes = label_bytes.saturating_add(label.len().saturating_mul(count));
            if edges.len().saturating_add(count) > limit / 300 || label_bytes > limit {
                return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
            }
            let pill = if label.is_empty() {
                None
            } else {
                let Some(pill) = Pill::new(
                    &label,
                    wrapping_width,
                    secondary_size,
                    remaining_lines / count,
                ) else {
                    return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
                };
                remaining_lines -= pill.lines.len() * count;
                Some(pill)
            };
            for &a in &sources {
                for &b in &targets {
                    if a == b {
                        nodes[a].loops += 1;
                    } else {
                        nodes[a].to.push(b);
                        nodes[b].from.push(a);
                    }
                    edges.push((a, b, op, pill.clone()));
                }
            }
            sources = targets;
            rest = tail;
        }
    }
    if let Some(index) = current {
        return Err(header_stmt.error(
            "E_SYNTAX",
            header,
            &format!("Unclosed subgraph '{}' at end of diagram", groups[index].id),
        ));
    }
    if nodes.len() > limit / 300 {
        return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
    }
    Ok(Graph {
        connections: Vec::new(),
        block: None,
        notes: Vec::new(),
        endpoints: Default::default(),
        edge_id: |i| format!("edge_{}", i + 1),
        groups,
        nodes,
        edges,
        hrefs,
        styles,
        dir,
        remaining_lines,
        wrapping_width,
    })
}

pub fn layout(
    graph: Graph<'_>,
    theme: &config::Theme,
    prefix: &str,
    title: Option<&str>,
    gaps: (f64, f64),
    padding: f64,
    limit: usize,
) -> Result<Scene, String> {
    let Graph {
        connections,
        block,
        mut notes,
        mut endpoints,
        edge_id,
        mut groups,
        mut nodes,
        mut edges,
        hrefs,
        mut styles,
        dir,
        mut remaining_lines,
        wrapping_width,
    } = graph;
    // Leave room for explicit port stubs outside architecture group boundaries.
    let gaps = if connections.is_empty() {
        gaps
    } else {
        (gaps.0.max(128.), gaps.1)
    };
    let mut pairs = BTreeMap::new();
    for &(a, b, _, _) in &edges {
        if a != b {
            let total = pairs.entry((a.min(b), a.max(b))).or_insert(0);
            *total += 1;
            if *total > 1 {
                nodes[a].parallel = true;
                nodes[b].parallel = true;
            }
        }
    }
    let glyph: fn(char, bool) -> u32 = if theme.gallery_ink { gallery_advance } else { advance };
    let measure = |text: &str, size, bold| measure_with(text, size, bold, glyph);
    let horizontal = matches!(dir, "LR" | "RL");
    let reversed = matches!(dir, "BT" | "RL");
    let font_size = theme.numbers.get("fontSize").copied().unwrap_or(13.);
    let line_height = theme.numbers.get("lineHeight").copied().unwrap_or(20.);
    let corner = theme.numbers.get("cornerRadius").copied().unwrap_or(8.);
    let elbow = theme.numbers.get("elbowRadius").copied().unwrap_or(10.);
    let stroke_width = theme.numbers.get("strokeWidth").copied().unwrap_or(1.25);
    let secondary = theme
        .numbers
        .get("secondaryFontSize")
        .copied()
        .unwrap_or(13.);
    for (index, (_, _, _, pill)) in edges.iter_mut().enumerate() {
        let styled = styles.edge(index);
        if let Some(pill) = pill
            && (theme.gallery_ink || styled.font_size.is_some() || styled.font_weight.is_some())
        {
            let size = styled.font_size.unwrap_or(pill.size);
            if let Some(weight) = styled.font_weight {
                pill.weight = if weight >= 600. { 700 } else { 400 };
            }
            let line_height = styled.font_size.map_or(pill.line_height, |size| size * 16. / 13.);
            remaining_lines += pill.lines.len();
            let Some((lines, width)) = text_block_with(&pill.text, size, pill.weight >= 600, wrapping_width, remaining_lines, glyph) else {
                return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
            };
            let height = lines.len() as f64 * line_height;
            if width.max(height) > f64::from(i32::MAX / 16) {
                return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
            }
            remaining_lines -= lines.len();
            pill.lines = lines;
            pill.size = size;
            pill.line_height = line_height;
            pill.width = (width + if pill.radius == 4 { 16. } else { 18. }).ceil();
            pill.height = (height + 7.).ceil();
            pill.rank_size = (width, height);
        }
    }
    for n in &mut nodes {
        let styled = styles.node(&n.id);
        let size = styled.font_size;
        if dimensions(
            n,
            horizontal,
            wrapping_width,
            &mut remaining_lines,
            (size.unwrap_or(font_size), secondary),
            size.map_or(line_height, |size| size * line_height / font_size),
            corner,
            styled.font_weight,
            glyph,
        )
        .is_none()
        {
            return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
        }
    }
    let is_block = block.is_some();
    let group_order = if let Some(grid) = block {
        grid.place(&mut nodes, &mut groups, gaps, limit)?
    } else {
        if ranks::place(
            &mut nodes,
            &edges,
            &groups,
            (horizontal, reversed),
            &endpoints,
            gaps,
            limit,
        )
        .is_none()
        {
            return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
        }
        let Some(group_order) = groups::place(&mut groups, &mut nodes, limit) else {
            return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
        };
        group_order
    };
    if (!groups.is_empty() || (!horizontal && gaps.0 < 24.))
        && let Err(error) = groups::verify_nodes(&nodes, horizontal, limit)
    {
        return Err(error);
    }
    let routes = if is_block {
        block::routes(&nodes, &groups, &edges, &pairs, edge_id, limit)
    } else {
        route::waypoints(
            &nodes,
            &groups,
            &edges,
            &pairs,
            &connections,
            (horizontal, reversed),
            edge_id,
            limit,
        )
    };
    let Some(route::Routes {
        paths: mut waypoints,
        labels: reserved_labels,
        intersection,
    }) = routes else {
        return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
    };
    let positions = labels::place(
        &nodes, &groups, &edges, &waypoints, &endpoints, edge_id, reserved_labels, limit,
    )?;
    groups::verify(&groups, &group_order, &nodes, &positions, edge_id, limit)?;
    state::place_notes(&mut notes, &nodes, &groups, &positions, &waypoints, limit)?;
    let (mut min_x, mut min_y, mut max_x, mut max_y) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    let mut include = |x: f64, y: f64, w: f64, h: f64| {
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        max_x = max_x.max(x + w);
        max_y = max_y.max(y + h);
    };
    for [x, y, w, h] in groups
        .iter()
        .map(|g| g.bounds)
        .chain(nodes.iter().map(|n| [n.x, n.y, n.w, n.h]))
    {
        include(x.into(), y.into(), w.into(), h.into());
    }
    for &(x, y) in waypoints.iter().flatten() {
        include(x - 4., y - 4., 8., 8.);
    }
    for &[x, y, w, h] in positions.values() {
        include(x, y, w, h);
    }
    for n in &notes {
        let [x, y, w, h] = n.bounds;
        include(x, y, w, h);
    }
    if !min_x.is_finite() {
        (min_x, min_y, max_x, max_y) = (0., 0., 120., 80.);
    }
    if padding > f64::from(i32::MAX / 4) {
        return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
    }
    let width = (max_x - min_x + 2. * padding).ceil();
    let height = (max_y - min_y + 2. * padding).ceil();
    let (dx, dy) = (
        (padding - min_x + 0.5).floor() as i32,
        (padding - min_y + 0.5).floor() as i32,
    );
    if dx != 0 || dy != 0 {
        for n in &mut nodes {
            n.x += dx;
            n.y += dy;
        }
        for p in waypoints.iter_mut().flatten() {
            p.0 = route::hundredth(p.0 + f64::from(dx));
            p.1 = route::hundredth(p.1 + f64::from(dy));
        }
    }
    if title.is_some() && padding < 24. {
        for n in &nodes {
            let clearance = height - f64::from(n.y + n.h);
            if clearance < 23.99 {
                return Err(format!(
                    "mmdc: E_LIMIT: Scene geometry verification failed: Invariant 1 (node clearance): nodes '{}' and 'mmdc_title' have clearance {clearance:.2}px (< 24px)\n",
                    n.id
                ));
            }
        }
    }
    let font = &theme.font;
    let (edge, edge_color) = theme.color("edge");
    let shadow = theme.color("shadowColor").1;
    let labels = groups.iter().filter(|g| !g.label.is_empty()).count();
    let mut group_attrs = vec![(font.as_str(), labels), (theme.color("text").0, labels)];
    for (k, count) in [
        ("groupSurface", 1),
        ("groupHeaderSurface", 1),
        ("groupBorder", 2),
    ] {
        group_attrs.push((theme.color(k).0, groups.len() * count));
    }
    config::charge_attributes(&mut styles.budget, &group_attrs)?;
    let mut elements = vec![];
    let mut pills = Vec::new();
    use raster::{BoxStyle, Paint};
    let mut paint = Vec::new();
    if !groups.is_empty()
        && waypoints
            .iter()
            .map(Vec::len)
            .sum::<usize>()
            .saturating_mul(groups.len())
            > limit
    {
        return Err("mmdc: E_LIMIT: Render work budget exceeded\n".into());
    }
    for (idx, group) in group_order.into_iter().enumerate() {
        elements.push(groups[group].paint(idx, prefix, theme, (dx, dy), &waypoints, &mut paint));
    }
    let mut edge_paint = Vec::new();
    let mut pill_paint = Vec::new();
    for (idx, ((a, b, op, label), mut points)) in edges.into_iter().zip(waypoints).enumerate() {
        let styled = styles.edge(idx);
        let font_style = styled.font_style.map_or(String::new(), |value| format!(r#" font-style="{value}""#));
        let (edge, edge_color) = styled.stroke.unwrap_or((edge, edge_color));
        let uml = (nodes[a].shape == Shape::Class)
            .then(|| class::Uml::from_operator(op))
            .flatten();
        let arrow = uml.is_none() && op.ends_with('>');
        let start_arrow = uml.is_none() && op.starts_with('<');
        let open_arrow = uml.is_none() && matches!(op, "--o" | "..o");
        let contains = op == "contains";
        let copies = 1
            + 2 * usize::from(start_arrow)
            + 2 * usize::from(arrow)
            + usize::from(open_arrow || op == "--x")
            + 2 * usize::from(contains);
        config::charge_attributes(&mut styles.budget, &[(edge, copies)])?;
        let (x, y) = points[0];
        let (ex, ey) = *points.last().expect("edge route has endpoints");
        let next = points[1];
        let prev = points[points.len() - 2];
        let start_angle = (y - next.1).atan2(x - next.0);
        let angle = (ey - prev.1).atan2(ex - prev.0);
        let id = edge_id(idx);
        if let Some(message) =
            route::attachment_error(&points, &nodes[a], &nodes[b], &id, &groups, (dx, dy))
        {
            return Err(format!(
                "mmdc: E_LIMIT: Scene geometry verification failed: Invariant 4 {message}\n"
            ));
        }
        let stroke = styled
            .width
            .unwrap_or(theme.numbers.get("edgeStrokeWidth").copied().unwrap_or(stroke_width) + f64::from(u8::from(op.contains("=="))));
        config::charge_attributes(&mut styles.budget, &[(styled.dash.unwrap_or(""), 16)])?;
        let authored_dash = styled.dash.map(styles::dash_array).transpose()?;
        let dash = styled.dash.or_else(|| op.contains('.').then_some("5 4"))
            .map(|value| format!(r#" stroke-dasharray="{}""#, esc(value)))
            .unwrap_or_default();
        let mut pull = [
            if contains { 12. } else if start_arrow { 6.8 } else { 0. },
            if arrow { 6.8 } else { 0. },
        ];
        if let Some((start, ref shape)) = uml {
            pull[usize::from(!start)] = shape.pullback();
        }
        let route = route::Route::rounded(&mut points, pull, elbow);
        let path = route.svg();
        let mut stroke_color = edge_color;
        stroke_color[3] = (f64::from(stroke_color[3]) * styled.stroke_opacity.unwrap_or(1.)).round() as u8;
        edge_paint.push(Paint::Edge {
            route,
            stroke: stroke_color,
            width: stroke,
            dashed: op.contains('.'),
            dash: authored_dash,
        });
        let stroke = nonnegative_number(stroke);
        let stroke_opacity = styled.stroke_opacity.map_or_else(String::new, |value| format!(r#" stroke-opacity="{value}""#));
        let opacity = styled.opacity.map_or_else(String::new, |value| format!(r#" opacity="{value}""#));
        let fill_opacity = styled.fill_opacity.map(|value| format!(r#" fill-opacity="{value}""#)).unwrap_or_default();
        let mut el = format!(
            r#"<g class="mmdc-edge" data-id="{id}"{opacity}><path d="{path}" fill="none"{fill_opacity} stroke="{edge}" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round"{stroke_opacity}{dash}/>"#
        );
        for (kind, tip, rotation) in [
            (start_arrow.then_some(Marker::Arrow), (x, y), start_angle),
            (
                if arrow {
                    Some(Marker::Arrow)
                } else if open_arrow {
                    Some(Marker::Open)
                } else if op == "--x" {
                    Some(Marker::Cross)
                } else {
                    None
                },
                (ex, ey),
                angle,
            ),
        ] {
            if let Some(kind) = kind {
                kind.paint(tip, rotation, (edge, edge_color), &mut el, &mut edge_paint);
            }
        }
        if contains {
            requirement::paint_contains((x, y), start_angle, (edge, edge_color), &mut el, &mut edge_paint);
        }
        if let Some((left, right)) = er::cardinalities(op) {
            for (card, tip, rotation) in [(left, (x, y), start_angle), (right, (ex, ey), angle)] {
                card.paint(
                    tip,
                    rotation,
                    (edge, edge_color),
                    theme,
                    &mut styles.budget,
                    &mut el,
                    &mut edge_paint,
                )?;
            }
        }
        if let Some((start, shape)) = uml {
            let (tip, angle) = if start {
                ((x, y), start_angle)
            } else {
                ((ex, ey), angle)
            };
            shape.paint(
                tip,
                angle,
                (edge, edge_color),
                theme,
                &mut styles.budget,
                &mut el,
                &mut edge_paint,
            )?;
        }
        for (slot, label) in [
            (labels::Slot::Center, label),
            (
                labels::Slot::Source,
                endpoints.remove(&(idx, labels::Slot::Source)),
            ),
            (
                labels::Slot::Target,
                endpoints.remove(&(idx, labels::Slot::Target)),
            ),
        ] {
            let (
                Some([px, py, w, h]),
                Some(Pill {
                    size,
                    line_height: pill_line_height,
                    weight,
                    radius: rx,
                    lines,
                    ..
                }),
            ) = (positions.get(&(idx, slot)).copied(), label)
            else {
                continue;
            };
            let short = rx == 4;
            let left = px + f64::from(dx);
            let top = py + f64::from(dy);
            let (fill, fill_rgba) = theme.color("edgeLabelBackground");
            let (border, border_rgba) = theme.color("edgeLabelBorder");
            let (color, text_rgba) = styled.color.unwrap_or_else(|| theme.color("text"));
            let count = lines.iter().filter(|s| !s.is_empty()).count();
            config::charge_attributes(
                &mut styles.budget,
                &[(fill, 1), (border, 1), (color, count), (font, count)],
            )?;
            pill_paint.push(Paint::Box {
                bounds: [left, top, w, h],
                shape: Shape::Rounded,
                shadow: None,
                style: BoxStyle {
                    dash: None,
                    dashed: false,
                    header: None,
                    radius: f64::from(rx),
                    fill: fill_rgba,
                    border: border_rgba,
                    thickness: 1.,
                },
            });
            let mut pill = format!(
                r#"<g class="mmdc-label-pill"><rect x="{left}" y="{top}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{border}" stroke-width="1"/>"#
            );
            let cx = (left + w / 2.).round();
            for (i, text) in lines.into_iter().enumerate().filter(|(_, t)| !t.is_empty()) {
                let baseline = top + styled.font_size.map_or(if short { 14. } else { 15. }, |size| size + 3.5) + i as f64 * pill_line_height;
                let text_width = measure(&text, size, weight >= 600);
                let svg_weight = styled.font_weight.unwrap_or(if weight >= 600 { 700. } else { 400. });
                write!(pill,r#"<text{font_style} xml:space="preserve" x="{cx}" y="{baseline}" fill="{color}" font-family="{font}" font-size="{}" font-weight="{svg_weight}" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="middle">{}</text>"#,nonnegative_number(size),esc(&text)).unwrap();
                pill_paint.push(Paint::Text {
                    mono: false,
                    italic: styled.font_style.is_some_and(|value| value != "normal"),
                    start: cx - measure(&text, size, weight >= 600) / 2.,
                    baseline,
                    size,
                    weight,
                    color: text_rgba,
                    text,
                });
            }
            pill.push_str("</g>");
            pills.push(pill);
        }
        el.push_str("</g>");
        elements.push(el);
    }
    if let Some(error) = intersection {
        return Err(error);
    }
    for n in nodes {
        let (x, y, w, h) = (n.x, n.y, n.w, n.h);
        let cx = x + w / 2;
        let cy = y + h / 2;
        if matches!(n.shape, Shape::StateStart | Shape::StateEnd) {
            let start = n.shape == Shape::StateStart;
            let (fill, fill_rgba) = theme.color(if start { "accent" } else { "surface" });
            let (border, border_rgba) = theme.color("accentBorder");
            if let Err(e) = config::charge_attributes(
                &mut styles.budget,
                &[(fill, 1), (border, if start { 1 } else { 2 })],
            ) {
                return Err(e);
            }
            let mut circle = |r: i32, fill, thickness| {
                paint.push(Paint::Box {
                    bounds: [
                        (cx - r).into(),
                        (cy - r).into(),
                        (2 * r).into(),
                        (2 * r).into(),
                    ],
                    shape: Shape::Rounded,
                    shadow: None,
                    style: BoxStyle {
                        dash: None,
                        dashed: false,
                        header: None,
                        radius: r.into(),
                        fill,
                        border: border_rgba,
                        thickness,
                    },
                })
            };
            let r = if start { 12 } else { 13 };
            circle(r, fill_rgba, 1.5);
            let outer = format!(
                r#"<circle cx="{cx}" cy="{cy}" r="{r}" fill="{fill}" stroke="{border}" stroke-width="1.5"/>"#
            );
            elements.push(if start {
                outer
            } else {
                circle(8, border_rgba, 1.);
                format!(r#"<g>{outer}<circle cx="{cx}" cy="{cy}" r="8" fill="{border}"/></g>"#)
            });
            continue;
        }
        let accented = n.accent
            || !matches!(
                n.shape,
                Shape::Rect | Shape::Rounded | Shape::Subroutine | Shape::Entity | Shape::Class
            );
        let styled = styles.node(&n.id);
        let font_style = styled.font_style.map_or(String::new(), |value| format!(r#" font-style="{value}""#));
        let line_height = styled.font_size.map_or(line_height, |size| size * line_height / font_size);
        let font_size = styled.font_size.unwrap_or(font_size);
        let (fill, mut fill_rgba) = styled
            .fill
            .unwrap_or_else(|| theme.color(if accented { "surfaceAccent" } else { "surface" }));
        if let Some(opacity) = styled.fill_opacity {
            fill_rgba[3] = (f64::from(fill_rgba[3]) * opacity).round() as u8;
        }
        let (border, border_rgba) = styled
            .stroke
            .unwrap_or_else(|| theme.color(if accented { "accentBorder" } else { "border" }));
        let (color, text_rgba) = styled
            .color
            .unwrap_or_else(|| {
                let text = theme.color(if accented { "accentText" } else { "text" });
                if styled.fill.is_some() {
                    let fill = if matches!(n.shape, Shape::Entity | Shape::Class) { theme.color("groupHeaderSurface").1 } else { fill_rgba };
                    styles::readable_text(text, fill, theme.color("canvas").1)
                } else { text }
            });
        let count = n.lines.iter().filter(|s| !s.is_empty()).count();
        let divider = if matches!(n.shape, Shape::Subroutine) {
            2
        } else {
            0
        };
        config::charge_attributes(
            &mut styles.budget,
            &[
                (fill, 1),
                (border, 1 + usize::from(matches!(n.shape, Shape::Cylinder))),
                (font, count),
                (color, count),
                (theme.color("accentBorder").0, divider),
            ],
        )?;
        config::charge_attributes(&mut styles.budget, &[(styled.dash.unwrap_or(""), 16)])?;
        let authored_dash = styled.dash.map(styles::dash_array).transpose()?;
        let dash = styled.dash.map(|value| format!(r#" stroke-dasharray="{}""#, esc(value))).unwrap_or_default();
        let stroke_opacity = styled.stroke_opacity.map_or_else(String::new, |value| format!(r#" stroke-opacity="{value}""#));
        let mut border_rgba = border_rgba;
        border_rgba[3] = (f64::from(border_rgba[3]) * styled.stroke_opacity.unwrap_or(1.)).round() as u8;
        let thickness = styled.width.unwrap_or(stroke_width);
        let radius = n.radius;
        let header = (matches!(n.shape, Shape::Entity | Shape::Class)).then(|| {
            (
                card::header_height(&n, n.lines.len() as f64 * line_height),
                theme.color("groupHeaderSurface"),
            )
        });
        if let Some((_, (color, _))) = header
            && let Err(e) = config::charge_attributes(&mut styles.budget, &[(color, 1)])
        {
            return Err(e);
        }
        paint.push(Paint::Box {
            bounds: [x.into(), y.into(), w.into(), h.into()],
            shape: n.shape,
            shadow: Some(shadow),
            style: BoxStyle {
                dash: authored_dash,
                dashed: false,
                header: header.map(|(h, (_, rgba))| (h, rgba)),
                radius,
                fill: fill_rgba,
                border: border_rgba,
                thickness,
            },
        });
        let join = if matches!(n.shape, Shape::Cylinder | Shape::Hexagon) {
            r#" stroke-linejoin="round""#
        } else {
            ""
        };
        let thickness = nonnegative_number(thickness);
        let fill_opacity = styled.fill_opacity.map(|value| format!(r#" fill-opacity="{value}""#)).unwrap_or_default();
        let style = format!(
            r#"fill="{fill}"{fill_opacity} stroke="{border}" stroke-width="{thickness}"{stroke_opacity}{dash}{join} filter="url(#{prefix}mmdc-shadow)""#
        );
        let opacity = styled.opacity.map_or_else(String::new, |value| format!(r#" opacity="{value}""#));
        let mut el = format!(r#"<g class="mmdc-node" data-id="{}"{opacity}>"#, esc(&n.id));
        match n.shape {
            Shape::Entity | Shape::Class => {
                let (hh, (color, _)) = header.expect("class and entity cards have headers");
                let clip = format!("{prefix}mmdc-node-clip-{}", n.order);
                write!(el,r##"<defs><clipPath id="{clip}"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8"/></clipPath></defs><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill}" filter="url(#{prefix}mmdc-shadow)"/><rect x="{x}" y="{y}" width="{w}" height="{hh}" fill="{color}" clip-path="url(#{clip})"/><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="none" stroke="{border}" stroke-width="{thickness}"{stroke_opacity}{dash}/>"##).unwrap();
            }
            Shape::Cylinder => {
                let rx = w / 2;
                let ry = ((f64::from(w) * 0.075).round() as i32).clamp(9, 11);
                let top = y + ry;
                let bottom = y + h - ry;
                let right = x + w;
                let lid = if fill.eq_ignore_ascii_case("#172554") {
                    "#1e3a8a"
                } else {
                    "#dbeafe"
                };
                write!(el,r#"<path d="M {x} {top} A {rx} {ry} 0 0 1 {right} {top} L {right} {bottom} A {rx} {ry} 0 0 1 {x} {bottom} Z" {style}/><ellipse cx="{cx}" cy="{top}" rx="{rx}" ry="{ry}" fill="{lid}"{fill_opacity} stroke="{border}" stroke-width="{thickness}"{stroke_opacity}{dash}/>"#).unwrap();
            }
            Shape::Hexagon => {
                let left = x + 12;
                let right = x + w;
                let inset = right - 12;
                let bottom = y + h;
                write!(el,r#"<polygon points="{left},{y} {inset},{y} {right},{cy} {inset},{bottom} {left},{bottom} {x},{cy}" {style}/>"#).unwrap();
            }
            Shape::Circle => write!(
                el,
                r#"<circle cx="{cx}" cy="{cy}" r="{}" {style}/>"#,
                w.min(h) / 2
            )
            .unwrap(),
            Shape::Diamond => {
                let path = diamond_path(x.into(), y.into(), w.into(), h.into());
                write!(el, r#"<path d="{path}" {style}/>"#).unwrap();
            }
            _ => {
                let rx = nonnegative_number(radius);
                write!(
                    el,
                    r#"<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" {style}/>"#
                )
                .unwrap();
            }
        }
        if n.shape == Shape::Subroutine {
            let (divider, divider_rgba) = theme.color("accentBorder");
            for pos in [x + 11, x + w - 11] {
                paint.push(Paint::Path {
                    points: vec![(pos.into(), y.into()), (pos.into(), (y + h).into())],
                    fill: None,
                    stroke: divider_rgba,
                    width: 1.5,
                    dashed: false,
                });
                write!(el,r#"<line x1="{pos}" y1="{y}" x2="{pos}" y2="{}" stroke="{}" stroke-width="1"/>"#,y+h,divider).unwrap();
            }
        }
        let rows = if let Some((hh, _)) = header
            && (!n.attributes.is_empty() || !n.methods.is_empty())
        {
            match card::paint_members(
                &n,
                hh,
                theme,
                secondary,
                &mut el,
                &mut paint,
                &mut styles.budget,
            ) {
                Ok(rows) => Some(rows),
                Err(e) => return Err(e),
            }
        } else {
            None
        };
        if !n.stereotype.is_empty() {
            let (color, rgba) = theme.color("mutedText");
            let baseline = y + 15;
            config::charge_attributes(&mut styles.budget, &[(font, 1), (color, 1)])?;
            let text_width = measure(&n.stereotype, secondary, false);
            write!(el,r#"<text xml:space="preserve" x="{cx}" y="{baseline}" fill="{color}" font-family="{font}" font-size="{}" font-weight="400" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="middle">{}</text>"#,nonnegative_number(secondary),esc(&n.stereotype)).unwrap();
            paint.push(Paint::Text {
                mono: false,
                italic: false,
                start: f64::from(cx) - measure(&n.stereotype, secondary, false) / 2.,
                baseline: baseline.into(),
                size: secondary,
                weight: 500,
                color: rgba,
                text: n.stereotype.clone(),
            });
        }
        let bold = styled.font_weight.map_or(header.is_some(), |w| w >= 600.);
        let weight = if styled.font_weight.is_some() { if bold { 700 } else { 400 } } else if bold { 600 } else { 500 };
        let first_y = f64::from(y)
            + (header.map_or(f64::from(h), |(hh, _)| hh) - n.lines.len() as f64 * line_height) / 2.
            + font_size
            + 1.
            + if n.shape == Shape::Cylinder {
                8.
            } else if !n.stereotype.is_empty() {
                11.
            } else {
                0.
            };
        for (i, line) in n
            .lines
            .iter()
            .enumerate()
            .filter(|(_, line)| !line.is_empty())
        {
            let baseline = (first_y + i as f64 * line_height + 0.5).floor();
            paint.push(Paint::Text {
                mono: false,
                italic: styled.font_style.is_some_and(|value| value != "normal"),
                start: f64::from(cx) - measure(line, font_size, bold) / 2.,
                baseline,
                size: font_size,
                weight,
                color: text_rgba,
                text: line.clone(),
            });
            let text_width = measure(line, font_size, bold);
            let svg_weight = styled.font_weight.unwrap_or(if weight >= 600 { 700. } else { 400. });
            write!(el,r#"<text{font_style} xml:space="preserve" x="{cx}" y="{baseline}" fill="{color}" font-family="{font}" font-size="{}" font-weight="{svg_weight}" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="middle">{}</text>"#,nonnegative_number(font_size),esc(line)).unwrap();
        }
        if let Some((text, ops)) = rows {
            el.push_str(&text);
            paint.extend(ops);
        }
        el.push_str("</g>");
        if let Some(href) = hrefs.get(n.id.as_str()) {
            el = format!(r#"<a href="{}">{el}</a>"#, esc(href));
        }
        elements.push(el);
    }
    let mut scene = Scene {
        width,
        height,
        paint,
        elements,
    };
    if let Some(t) = title {
        scene.add_title(t, padding, theme);
    }
    scene.elements.extend(pills);
    scene.paint.extend(edge_paint);
    scene.paint.extend(pill_paint);
    for (i, n) in notes.into_iter().enumerate() {
        n.paint(
            i + 1,
            (dx, dy),
            prefix,
            theme,
            &mut styles.budget,
            &mut scene,
        )?;
    }
    Ok(scene)
}

fn diamond_path(x: f64, y: f64, w: f64, h: f64) -> String {
    let mut path = String::new();
    let (wx, hy) = (w / 2., h / 2.);
    let (cx, cy) = (x + wx, y + hy);
    let len = wx.hypot(hy);
    let r = 4.0_f64.min(len * 0.25);
    let (ox, oy) = (wx / len * r, hy / len * r);
    let p = |px: f64, py: f64, dx: f64, dy: f64| {
        format!(
            "{} {}",
            ((px + dx) * 100.).round() / 100.,
            ((py + dy) * 100.).round() / 100.
        )
    };
    let start = p(cx, y, ox, oy);
    write!(path, "M {start}").unwrap();
    for (px, py, ax, ay, bx, by) in [
        (x + w, cy, -ox, -oy, -ox, oy),
        (cx, y + h, ox, -oy, -ox, -oy),
        (x, cy, ox, oy, ox, -oy),
        (cx, y, -ox, oy, ox, oy),
    ] {
        write!(
            path,
            " L {} Q {px} {py} {}",
            p(px, py, ax, ay),
            p(px, py, bx, by)
        )
        .unwrap();
    }
    path.push_str(" Z");
    path
}

impl Scene {
    fn add_title(&mut self, t: &str, padding: f64, theme: &config::Theme) {
        use self::raster::Paint;
        let height = self.height;
        let text_width = measure_with(t, 16., true, if theme.gallery_ink { gallery_advance } else { advance });
        let width = self.width.max(text_width + 2. * padding);
        let (color, text_rgba) = theme.color("text");
        let font = &theme.font;
        self.paint.push(Paint::Text {
            mono: false,
            italic: false,
            start: (width - text_width) / 2.,
            baseline: height + 18.,
            size: 16.,
            weight: 600,
            color: text_rgba,
            text: t.into(),
        });
        self.elements.push(format!(r#"<g class="mmdc-node" data-id="mmdc_title"><text xml:space="preserve" x="{}" y="{}" fill="{color}" font-family="{font}" font-size="16" font-weight="700" textLength="{text_width}" lengthAdjust="spacingAndGlyphs" text-anchor="middle">{}</text></g>"#, width/2.,height+18.,esc(t)));
        self.width = width;
        self.height += 24. + padding;
    }
}

impl Scene {
    /// Serialize the semantic SVG used by the native mmdc command.
    pub fn to_svg(
        self,
        theme: &config::Theme,
        bg_color: &str,
        width: f64,
        height: f64,
        title: Option<&str>,
        description: Option<&str>,
        id_attr: &str,
        id_prefix: &str,
    ) -> String {
        let (vw, vh) = (self.width, self.height);
        let mut parts = vec![format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg"{id_attr} width="{width}" height="{height}" viewBox="0 0 {vw} {vh}" role="img">"#
        )];
        if let Some(ref t) = title {
            parts.push(format!("<title>{}</title>", esc(t)));
        }
        if let Some(ref d) = description {
            parts.push(format!("<desc>{}</desc>", esc(d)));
        }
        let (edge_col, _) = theme.color("edge");
        let (_, [r, g, b, a]) = theme.color("shadowColor");
        use std::fmt::Write;
        let mut shadows = String::new();
        for (i, alpha) in [0.08, 0.12, 0.18].into_iter().enumerate() {
            let offset = 3 - i;
            let opacity = (f64::from(a) * alpha).round() / 255.;
            write!(shadows, r#"<feOffset in="SourceAlpha" dy="{offset}" result="offset{i}"/><feFlood flood-color="rgb({r},{g},{b})" flood-opacity="{opacity}"/><feComposite in2="offset{i}" operator="in" result="shade{i}"/>"#).unwrap();
        }
        parts.push(format!(
            "<defs><filter id=\"{id_prefix}mmdc-shadow\" x=\"-12%\" y=\"-12%\" width=\"124%\" height=\"132%\">{shadows}<feMerge><feMergeNode in=\"shade0\"/><feMergeNode in=\"shade1\"/><feMergeNode in=\"shade2\"/><feMergeNode in=\"SourceGraphic\"/></feMerge></filter><marker id=\"{id_prefix}mmdc-dart\" viewBox=\"0 0 9 7\" refX=\"9\" refY=\"3.5\" markerWidth=\"9\" markerHeight=\"7\" orient=\"auto-start-reverse\"><path d=\"M 0 0 L 9 3.5 L 0 7 L 2.2 3.5 Z\" fill=\"{edge_col}\" stroke-linejoin=\"round\"/></marker></defs>"
        ));
        if !bg_color.eq_ignore_ascii_case("transparent") {
            parts.push(format!(
                "<rect width=\"{vw}\" height=\"{vh}\" fill=\"{}\"/>",
                esc(bg_color)
            ));
        }
        parts.extend(self.elements);
        parts.push("</svg>".into());
        parts.join("\n")
    }
}
