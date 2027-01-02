use super::{E, Result, Value};
use std::rc::Rc;

const CUBEHELIX: [f64; 5] = [-0.14861, 1.78277, -0.29227, -0.90649, 1.97294];
#[derive(Clone, Debug)]
pub struct Color {
    pub(crate) space: &'static str,
    pub(crate) channels: [f64; 3],
    pub(crate) opacity: f64,
}
impl Color {
    pub fn properties(&self) -> Vec<(Vec<u16>, E)> {
        let names = match self.space {
            "hsl" | "cubehelix" => ["h", "s", "l"],
            "lab" => ["l", "a", "b"],
            "hcl" => ["h", "c", "l"],
            _ => ["r", "g", "b"],
        };
        names
            .into_iter()
            .zip(self.channels)
            .chain([("opacity", self.opacity)])
            .map(|(k, v)| (k.encode_utf16().collect(), E::Number(v)))
            .collect()
    }
    pub fn value(&self) -> Value {
        Value::Object(
            self.properties()
                .into_iter()
                .map(|(k, v)| (k, Value::Number(v.number())))
                .collect(),
        )
    }
    pub fn css(&self) -> String {
        let rgb = self.rgb();
        let v = rgb.map(|v| {
            if v.is_nan() {
                0
            } else {
                (v + 0.5).floor().clamp(0., 255.) as i64
            }
        });
        let alpha = if self.opacity.is_nan() {
            1.
        } else if self.opacity <= 0. {
            0.
        } else {
            self.opacity.min(1.)
        };
        if alpha == 1. {
            format!("rgb({}, {}, {})", v[0], v[1], v[2])
        } else {
            format!("rgba({}, {}, {}, {})", v[0], v[1], v[2], alpha)
        }
    }
    fn rgb(&self) -> [f64; 3] {
        match self.space {
            "cubehelix" => {
                let [h, s, l] = self.channels;
                let angle = if h.is_nan() {
                    0.
                } else {
                    (h + 120.).to_radians()
                };
                let amplitude = if s.is_nan() { 0. } else { s * l * (1. - l) };
                let [a, b, c, d, e] = CUBEHELIX;
                let (sin, cos) = angle.sin_cos();
                [a * cos + b * sin, c * cos + d * sin, e * cos].map(|v| 255. * (l + amplitude * v))
            }
            "hsl" => {
                let [h, s, l] = self.channels;
                let h = h % 360. + if h < 0. { 360. } else { 0. };
                let s = if h.is_nan() || s.is_nan() { 0. } else { s };
                let m2 = l + if l < 0.5 { l } else { 1. - l } * s;
                let m1 = 2. * l - m2;
                [
                    if h >= 240. { h - 240. } else { h + 120. },
                    h,
                    if h < 120. { h + 240. } else { h - 120. },
                ]
                .map(|h| {
                    255. * if h < 60. {
                        m1 + (m2 - m1) * h / 60.
                    } else if h < 180. {
                        m2
                    } else if h < 240. {
                        m1 + (m2 - m1) * (240. - h) / 60.
                    } else {
                        m1
                    }
                })
            }
            "lab" | "hcl" => {
                let [l, a, b] = if self.space == "hcl" {
                    let [h, c, l] = self.channels;
                    let h = if h.is_nan() { 0. } else { h.to_radians() };
                    [l, c * h.cos(), c * h.sin()]
                } else {
                    self.channels
                };
                let y = (l + 16.) / 116.;
                let x = y + a / 500.;
                let z = y - b / 200.;
                let inv = |v: f64| {
                    if v > 6. / 29. {
                        v.powi(3)
                    } else {
                        3. * (6f64 / 29.).powi(2) * (v - 4. / 29.)
                    }
                };
                let [x, y, z] = [inv(x) * 0.96422, inv(y), inv(z) * 0.82521];
                let rgb = [
                    3.1338561 * x - 1.6168667 * y - 0.4906146 * z,
                    -0.9787684 * x + 1.9161415 * y + 0.0334540 * z,
                    0.0719453 * x - 0.2289914 * y + 1.4052427 * z,
                ];
                rgb.map(|v| {
                    255. * if v <= 0.0031308 {
                        12.92 * v
                    } else {
                        1.055 * v.powf(1. / 2.4) - 0.055
                    }
                })
            }
            _ => self.channels,
        }
    }
    pub(crate) fn converted(&self, space: &'static str) -> Self {
        if self.space == space {
            return self.clone();
        }
        let [r, g, b] = self.rgb();
        let channels = match space {
            "cubehelix" => {
                let [r, g, b] = [r / 255., g / 255., b / 255.];
                let [a, b1, c, d, e] = CUBEHELIX;
                let determinant = b1 * c - d * a;
                let l = (determinant * b + e * d * r - e * b1 * g) / (determinant + e * d - e * b1);
                let blue = b - l;
                let perpendicular = (e * (g - l) - c * blue) / d;
                let s = (perpendicular * perpendicular + blue * blue).sqrt() / (e * l * (1. - l));
                let h = if s == 0. || s.is_nan() {
                    f64::NAN
                } else {
                    perpendicular.atan2(blue).to_degrees() - 120.
                };
                [if h < 0. { h + 360. } else { h }, s, l]
            }
            "hsl" => {
                let [r, g, b] = [r / 255., g / 255., b / 255.];
                let max = r.max(g).max(b);
                let min = r.min(g).min(b);
                let delta = max - min;
                let l = (max + min) / 2.;
                let h = if delta == 0. {
                    f64::NAN
                } else if max == r {
                    60. * ((g - b) / delta).rem_euclid(6.)
                } else if max == g {
                    60. * ((b - r) / delta + 2.)
                } else {
                    60. * ((r - g) / delta + 4.)
                };
                let s = if delta == 0. {
                    if l > 0. && l < 1. { 0. } else { f64::NAN }
                } else {
                    delta / (1. - (2. * l - 1.).abs())
                };
                [h, s, l]
            }
            "lab" | "hcl" => {
                let linear = |v: f64| {
                    let v = v / 255.;
                    if v <= 0.04045 {
                        v / 12.92
                    } else {
                        ((v + 0.055) / 1.055).powf(2.4)
                    }
                };
                let (r, g, b) = (linear(r), linear(g), linear(b));
                let [x, y, z] = [
                    (0.4360747 * r + 0.3850649 * g + 0.1430804 * b) / 0.96422,
                    0.2225045 * r + 0.7168786 * g + 0.0606169 * b,
                    (0.0139322 * r + 0.0971045 * g + 0.7141733 * b) / 0.82521,
                ];
                let lift = |v: f64| {
                    if v > (6f64 / 29.).powi(3) {
                        v.cbrt()
                    } else {
                        v / (3. * (6f64 / 29.).powi(2)) + 4. / 29.
                    }
                };
                let (x, y, z) = (lift(x), lift(y), lift(z));
                let lab = [116. * y - 16., 500. * (x - y), 200. * (y - z)];
                if space == "hcl" {
                    [
                        lab[2].atan2(lab[1]).to_degrees().rem_euclid(360.),
                        lab[1].hypot(lab[2]),
                        lab[0],
                    ]
                } else {
                    lab
                }
            }
            _ => [r, g, b],
        };
        Self {
            space,
            channels,
            opacity: self.opacity,
        }
    }
}
pub(crate) fn parse(source: &str) -> Option<Color> {
    let source = source.trim().to_ascii_lowercase();
    let source = named(&source).unwrap_or(&source);
    if source == "transparent" {
        return Some(Color {
            space: "rgb",
            channels: [f64::NAN; 3],
            opacity: 0.,
        });
    }
    if let Some(hex) = source.strip_prefix('#') {
        if !hex.bytes().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let n = u32::from_str_radix(hex, 16).ok()?;
        let (r, g, b, a) = match hex.len() {
            3 => (
                ((n >> 8) & 15) * 17,
                ((n >> 4) & 15) * 17,
                (n & 15) * 17,
                255,
            ),
            4 => (
                ((n >> 12) & 15) * 17,
                ((n >> 8) & 15) * 17,
                ((n >> 4) & 15) * 17,
                (n & 15) * 17,
            ),
            6 => (n >> 16, (n >> 8) & 255, n & 255, 255),
            8 => (n >> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255),
            _ => return None,
        };
        return Some(Color {
            space: "rgb",
            channels: if a == 0 {
                [f64::NAN; 3]
            } else {
                [r as f64, g as f64, b as f64]
            },
            opacity: a as f64 / 255.,
        });
    }
    let (name, body) = source.split_once('(')?;
    let body = body.strip_suffix(')')?;
    let values = body.split(',').map(str::trim).collect::<Vec<_>>();
    if values.len() != 3 && values.len() != 4 {
        return None;
    }
    let space = match name {
        "rgb" | "rgba" => "rgb",
        "hsl" | "hsla" => "hsl",
        _ => return None,
    };
    let mut channels = [0.; 3];
    for (i, s) in values.iter().take(3).enumerate() {
        channels[i] = if let Some(s) = s.strip_suffix('%') {
            s.parse::<f64>().ok()? * if space == "rgb" { 2.55 } else { 0.01 }
        } else {
            s.parse().ok()?
        }
    }
    let opacity = if values.len() == 4 {
        values[3].parse().ok()?
    } else {
        1.
    };
    Some(Color {
        space,
        channels: if opacity <= 0. {
            [f64::NAN; 3]
        } else {
            channels
        },
        opacity,
    })
}
fn color(value: &E) -> Result<Color> {
    match value {
        E::Color(c) => Ok(c.borrow().clone()),
        E::String(s) => Ok(parse(&String::from_utf16_lossy(s)).unwrap_or(Color {
            space: "rgb",
            channels: [f64::NAN; 3],
            opacity: f64::NAN,
        })),
        E::Null | E::Undefined => Ok(Color {
            space: "rgb",
            channels: [f64::NAN; 3],
            opacity: f64::NAN,
        }),
        _ => Err("Color argument must be a string or color object".into()),
    }
}
fn luminance(value: &E) -> Result<f64> {
    let values = color(value)?.rgb().map(|v| {
        let v = v / 255.;
        if v <= 0.03928 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    });
    Ok(values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722)
}
pub(super) fn call(name: &str, args: &[E]) -> Result<E> {
    let a = args.first().unwrap_or(&E::Undefined);
    if name == "luminance" {
        return Ok(E::Number(luminance(a)?));
    }
    if name == "contrast" {
        let b = args.get(1).unwrap_or(&E::Undefined);
        let x = luminance(a)?;
        let y = luminance(b)?;
        return Ok(E::Number((x.max(y) + 0.05) / (x.min(y) + 0.05)));
    }
    let space = match name {
        "hsl" => "hsl",
        "lab" => "lab",
        "hcl" => "hcl",
        _ => "rgb",
    };
    let c = if args.len() <= 1 {
        color(a)?.converted(space)
    } else {
        if args
            .iter()
            .any(|v| !matches!(v, E::Null | E::Undefined | E::Number(_) | E::String(_)))
        {
            return Err("Color channel argument must be a number or string".into());
        }
        Color {
            space,
            channels: [
                a.number(),
                args.get(1).unwrap_or(&E::Undefined).number(),
                args.get(2).unwrap_or(&E::Undefined).number(),
            ],
            opacity: args.get(3).map_or(1., E::number),
        }
    };
    Ok(E::Color(Rc::new(std::cell::RefCell::new(c))))
}
fn named(source: &str) -> Option<&'static str> {
    Some(match source {
        "aliceblue" => "#f0f8ff",
        "antiquewhite" => "#faebd7",
        "aqua" => "#00ffff",
        "aquamarine" => "#7fffd4",
        "azure" => "#f0ffff",
        "beige" => "#f5f5dc",
        "bisque" => "#ffe4c4",
        "black" => "#000000",
        "blanchedalmond" => "#ffebcd",
        "blue" => "#0000ff",
        "blueviolet" => "#8a2be2",
        "brown" => "#a52a2a",
        "burlywood" => "#deb887",
        "cadetblue" => "#5f9ea0",
        "chartreuse" => "#7fff00",
        "chocolate" => "#d2691e",
        "coral" => "#ff7f50",
        "cornflowerblue" => "#6495ed",
        "cornsilk" => "#fff8dc",
        "crimson" => "#dc143c",
        "cyan" => "#00ffff",
        "darkblue" => "#00008b",
        "darkcyan" => "#008b8b",
        "darkgoldenrod" => "#b8860b",
        "darkgray" => "#a9a9a9",
        "darkgreen" => "#006400",
        "darkgrey" => "#a9a9a9",
        "darkkhaki" => "#bdb76b",
        "darkmagenta" => "#8b008b",
        "darkolivegreen" => "#556b2f",
        "darkorange" => "#ff8c00",
        "darkorchid" => "#9932cc",
        "darkred" => "#8b0000",
        "darksalmon" => "#e9967a",
        "darkseagreen" => "#8fbc8f",
        "darkslateblue" => "#483d8b",
        "darkslategray" => "#2f4f4f",
        "darkslategrey" => "#2f4f4f",
        "darkturquoise" => "#00ced1",
        "darkviolet" => "#9400d3",
        "deeppink" => "#ff1493",
        "deepskyblue" => "#00bfff",
        "dimgray" => "#696969",
        "dimgrey" => "#696969",
        "dodgerblue" => "#1e90ff",
        "firebrick" => "#b22222",
        "floralwhite" => "#fffaf0",
        "forestgreen" => "#228b22",
        "fuchsia" => "#ff00ff",
        "gainsboro" => "#dcdcdc",
        "ghostwhite" => "#f8f8ff",
        "gold" => "#ffd700",
        "goldenrod" => "#daa520",
        "gray" => "#808080",
        "green" => "#008000",
        "greenyellow" => "#adff2f",
        "grey" => "#808080",
        "honeydew" => "#f0fff0",
        "hotpink" => "#ff69b4",
        "indianred" => "#cd5c5c",
        "indigo" => "#4b0082",
        "ivory" => "#fffff0",
        "khaki" => "#f0e68c",
        "lavender" => "#e6e6fa",
        "lavenderblush" => "#fff0f5",
        "lawngreen" => "#7cfc00",
        "lemonchiffon" => "#fffacd",
        "lightblue" => "#add8e6",
        "lightcoral" => "#f08080",
        "lightcyan" => "#e0ffff",
        "lightgoldenrodyellow" => "#fafad2",
        "lightgray" => "#d3d3d3",
        "lightgreen" => "#90ee90",
        "lightgrey" => "#d3d3d3",
        "lightpink" => "#ffb6c1",
        "lightsalmon" => "#ffa07a",
        "lightseagreen" => "#20b2aa",
        "lightskyblue" => "#87cefa",
        "lightslategray" => "#778899",
        "lightslategrey" => "#778899",
        "lightsteelblue" => "#b0c4de",
        "lightyellow" => "#ffffe0",
        "lime" => "#00ff00",
        "limegreen" => "#32cd32",
        "linen" => "#faf0e6",
        "magenta" => "#ff00ff",
        "maroon" => "#800000",
        "mediumaquamarine" => "#66cdaa",
        "mediumblue" => "#0000cd",
        "mediumorchid" => "#ba55d3",
        "mediumpurple" => "#9370db",
        "mediumseagreen" => "#3cb371",
        "mediumslateblue" => "#7b68ee",
        "mediumspringgreen" => "#00fa9a",
        "mediumturquoise" => "#48d1cc",
        "mediumvioletred" => "#c71585",
        "midnightblue" => "#191970",
        "mintcream" => "#f5fffa",
        "mistyrose" => "#ffe4e1",
        "moccasin" => "#ffe4b5",
        "navajowhite" => "#ffdead",
        "navy" => "#000080",
        "oldlace" => "#fdf5e6",
        "olive" => "#808000",
        "olivedrab" => "#6b8e23",
        "orange" => "#ffa500",
        "orangered" => "#ff4500",
        "orchid" => "#da70d6",
        "palegoldenrod" => "#eee8aa",
        "palegreen" => "#98fb98",
        "paleturquoise" => "#afeeee",
        "palevioletred" => "#db7093",
        "papayawhip" => "#ffefd5",
        "peachpuff" => "#ffdab9",
        "peru" => "#cd853f",
        "pink" => "#ffc0cb",
        "plum" => "#dda0dd",
        "powderblue" => "#b0e0e6",
        "purple" => "#800080",
        "rebeccapurple" => "#663399",
        "red" => "#ff0000",
        "rosybrown" => "#bc8f8f",
        "royalblue" => "#4169e1",
        "saddlebrown" => "#8b4513",
        "salmon" => "#fa8072",
        "sandybrown" => "#f4a460",
        "seagreen" => "#2e8b57",
        "seashell" => "#fff5ee",
        "sienna" => "#a0522d",
        "silver" => "#c0c0c0",
        "skyblue" => "#87ceeb",
        "slateblue" => "#6a5acd",
        "slategray" => "#708090",
        "slategrey" => "#708090",
        "snow" => "#fffafa",
        "springgreen" => "#00ff7f",
        "steelblue" => "#4682b4",
        "tan" => "#d2b48c",
        "teal" => "#008080",
        "thistle" => "#d8bfd8",
        "tomato" => "#ff6347",
        "turquoise" => "#40e0d0",
        "violet" => "#ee82ee",
        "wheat" => "#f5deb3",
        "white" => "#ffffff",
        "whitesmoke" => "#f5f5f5",
        "yellow" => "#ffff00",
        "yellowgreen" => "#9acd32",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn css_opacity_matches_recorded_zero_and_nonfinite_boundaries() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/color-alpha-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let space = crate::value::text(case.get("space").unwrap());
            let space = match space.as_str() {
                "rgb" => "rgb",
                "hsl" => "hsl",
                "lab" => "lab",
                "hcl" => "hcl",
                "cubehelix" => "cubehelix",
                _ => panic!(),
            };
            let Value::Array(channels) = case.get("channels").unwrap() else {
                panic!()
            };
            let color = Color {
                space,
                channels: std::array::from_fn(|i| crate::value::number(&channels[i])),
                opacity: crate::value::number(case.get("opacity").unwrap()),
            };
            let actual = color.css();
            let expected = crate::value::text(case.get("css").unwrap());
            if actual != expected {
                failures.push(format!(
                    "{}: {actual:?} != {expected:?}",
                    crate::value::text(case.get("id").unwrap())
                ));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn hsl_conversion_matches_recorded_finite_and_nonfinite_channels() {
        let fixture = mcp_protocol_rust::json::parse(
            include_bytes!("../test/hsl-conversion-reference.json"),
            Default::default(),
        )
        .unwrap();
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let number = |v: &Value| match v {
            Value::Number(n) => *n,
            Value::String(s) => match String::from_utf16_lossy(s).as_str() {
                "NaN" => f64::NAN,
                "Infinity" => f64::INFINITY,
                "-Infinity" => f64::NEG_INFINITY,
                "-0" => -0.,
                _ => panic!(),
            },
            _ => panic!(),
        };
        let mut failures = Vec::new();
        for case in cases {
            let Value::Array(input) = case.get("input").unwrap() else {
                panic!()
            };
            let Value::Array(expected) = case.get("rgb").unwrap() else {
                panic!()
            };
            let color = Color {
                space: "hsl",
                channels: [number(&input[0]), number(&input[1]), number(&input[2])],
                opacity: number(&input[3]),
            };
            let actual = color.rgb();
            let rgb_exact = actual.iter().zip(expected).all(|(a, b)| {
                let b = number(b);
                (a.is_nan() && b.is_nan()) || a.to_bits() == b.to_bits()
            });
            let Value::String(css) = case.get("css").unwrap() else {
                panic!()
            };
            let css_exact = color.css() == String::from_utf16_lossy(css);
            if !rgb_exact || !css_exact {
                failures.push(format!(
                    "{:?}: rgb {actual:?}, expected {expected:?}; css {:?}, expected {:?}",
                    case.get("id").unwrap(),
                    color.css(),
                    String::from_utf16_lossy(css)
                ));
            }
        }
        assert!(
            failures.is_empty(),
            "{} mismatches:\n{}",
            failures.len(),
            failures.join("\n")
        );
    }
}
