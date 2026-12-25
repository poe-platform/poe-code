use super::{
    Scene, config, measure,
    raster::Paint,
    scanner::{self, Statement},
};
use std::collections::BTreeMap;

pub struct Radar {
    pub title: Option<String>,
    axes: Vec<(String, String)>,
    curves: Vec<(String, Vec<f64>)>,
    min: f64,
    max: Option<f64>,
    ticks: f64,
    legend: bool,
    polygon: bool,
}

fn syntax() -> String {
    "mmdc: E_SYNTAX: Invalid radar statement\n".into()
}
fn limit_error() -> String {
    "mmdc: E_LIMIT: Radar resource limit exceeded\n".into()
}

struct Tokens<'a> {
    values: Vec<&'a str>,
    at: usize,
}
impl<'a> Tokens<'a> {
    fn new(source: &'a str, limit: usize) -> Result<Self, String> {
        let mut values = Vec::new();
        let mut i = 0;
        let bytes = source.as_bytes();
        while i < bytes.len() {
            let start = i;
            let ch = bytes[i];
            i += 1;
            if matches!(ch, b' ' | b'\t' | b'\r') {
                continue;
            }
            if matches!(ch, b'"' | b'\'') {
                while i < bytes.len() && bytes[i] != ch {
                    if bytes[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
                if bytes.get(i) != Some(&ch) {
                    return Err(syntax());
                }
                i += 1;
            } else if !b"\n,[]{}:".contains(&ch) {
                while i < bytes.len() && !b" \t\r\n,[]{}:".contains(&bytes[i]) {
                    i += 1;
                }
            }
            if values.len() >= (limit / 16).min(65536) {
                return Err(limit_error());
            }
            values.push(&source[start..i]);
        }
        Ok(Self { values, at: 0 })
    }
    fn peek(&self) -> &str {
        self.values.get(self.at).copied().unwrap_or("")
    }
    fn take(&mut self) -> Result<&'a str, String> {
        let value = self.values.get(self.at).copied().ok_or_else(syntax)?;
        self.at += 1;
        Ok(value)
    }
    fn expect(&mut self, value: &str) -> Result<(), String> {
        if self.take()? == value {
            Ok(())
        } else {
            Err(syntax())
        }
    }
    fn newlines(&mut self) {
        while self.peek() == "\n" {
            self.at += 1;
        }
    }
    fn name(&mut self) -> Result<String, String> {
        let value = self.take()?;
        if !value
            .as_bytes()
            .first()
            .is_some_and(|c| c.is_ascii_alphabetic() || *c == b'_')
            || value.ends_with('-')
            || !value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            || ["true", "false", "circle", "polygon", "title"]
                .iter()
                .any(|s| value.starts_with(s))
        {
            return Err(syntax());
        }
        Ok(value.into())
    }
    fn number(&mut self) -> Result<f64, String> {
        let raw = self.take()?;
        let parts: Vec<_> = raw.split('.').collect();
        if parts.len() > 2
            || parts
                .iter()
                .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()))
            || (parts[0].len() > 1 && parts[0].starts_with('0'))
        {
            return Err(syntax());
        }
        raw.parse::<f64>()
            .ok()
            .filter(|v| v.is_finite())
            .ok_or_else(syntax)
    }
    fn label(&mut self, default: String, stmt: &Statement) -> Result<String, String> {
        if self.peek() != "[" {
            return Ok(default);
        }
        self.at += 1;
        let raw = self.take()?;
        if !raw.starts_with(['\'', '"']) {
            return Err(syntax());
        }
        let text = scanner::label(raw, stmt, &stmt.text)?;
        self.expect("]")?;
        Ok(text)
    }
}

impl Radar {
    pub fn parse(stmts: &[Statement], limit: usize) -> Result<Self, String> {
        if ![
            "radar",
            "radar:",
            "radar :",
            "radar-beta",
            "radar-beta:",
            "radar-beta :",
        ]
        .contains(&stmts[0].text.as_str())
        {
            return Err(syntax());
        }
        let source = stmts[1..]
            .iter()
            .map(|s| s.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let mut t = Tokens::new(&source, limit)?;
        let mut radar = Self {
            title: None,
            axes: Vec::new(),
            curves: Vec::new(),
            min: 0.,
            max: None,
            ticks: 5.,
            legend: true,
            polygon: false,
        };
        let mut items = 0;
        let mut charge = || {
            items += 1;
            if items > (limit / 256).min(4096) {
                Err(limit_error())
            } else {
                Ok(())
            }
        };
        loop {
            t.newlines();
            if t.peek().is_empty() {
                break;
            }
            let command = t.take()?;
            if ["title", "accTitle", "accDescr"].contains(&command) {
                if t.peek() == ":" {
                    t.at += 1;
                }
                let mut words = Vec::new();
                while !matches!(t.peek(), "" | "\n") {
                    words.push(t.take()?);
                }
                let value = scanner::label(&words.join(" "), &stmts[0], &stmts[0].text)?;
                if command != "accDescr" {
                    radar.title = Some(value);
                }
            } else {
                let mut option = command;
                loop {
                    match command {
                        "axis" => {
                            charge()?;
                            let name = t.name()?;
                            let label = t.label(name.clone(), &stmts[0])?;
                            radar.axes.push((name, label));
                        }
                        "curve" => {
                            charge()?;
                            let name = t.name()?;
                            let label = t.label(name, &stmts[0])?;
                            t.expect("{")?;
                            t.newlines();
                            let references =
                                !t.peek().as_bytes().first().is_some_and(u8::is_ascii_digit);
                            let mut values = Vec::new();
                            let mut named = BTreeMap::new();
                            loop {
                                charge()?;
                                if references {
                                    let axis = t.name()?;
                                    if t.peek() == ":" {
                                        t.at += 1;
                                    }
                                    named.entry(axis).or_insert(t.number()?);
                                } else {
                                    values.push(t.number()?);
                                }
                                if t.peek() != "," {
                                    break;
                                }
                                t.at += 1;
                                t.newlines();
                            }
                            t.newlines();
                            t.expect("}")?;
                            if references {
                                if radar.axes.is_empty() {
                                    return Err(syntax());
                                }
                                for (axis, _) in &radar.axes {
                                    charge()?;
                                    values.push(*named.get(axis).ok_or_else(syntax)?);
                                }
                            }
                            radar.curves.push((label, values));
                        }
                        _ => match option {
                            "showLegend" => {
                                radar.legend = match t.take()? {
                                    "true" => true,
                                    "false" => false,
                                    _ => return Err(syntax()),
                                }
                            }
                            "graticule" => {
                                radar.polygon = match t.take()? {
                                    "polygon" => true,
                                    "circle" => false,
                                    _ => return Err(syntax()),
                                }
                            }
                            "min" => radar.min = t.number()?,
                            "max" => radar.max = Some(t.number()?),
                            "ticks" => radar.ticks = t.number()?.min(32.),
                            _ => return Err(syntax()),
                        },
                    }
                    if t.peek() != "," {
                        break;
                    }
                    t.at += 1;
                    if command != "axis" && command != "curve" {
                        option = t.take()?;
                    }
                }
            }
            if !matches!(t.peek(), "" | "\n") {
                return Err(syntax());
            }
        }
        Ok(radar)
    }

    pub fn layout(
        &self,
        theme: &config::Theme,
        padding: f64,
        limit: usize,
    ) -> Result<Scene, String> {
        let radius = 200.;
        let rings = self.ticks.ceil() as usize;
        let extent = if rings == 0 {
            radius
        } else {
            radius * rings as f64 / self.ticks
        };
        if !extent.is_finite() || extent > 1e6 {
            return Err(limit_error());
        }
        let widest = self
            .axes
            .iter()
            .map(|(_, l)| measure(l, 13., false))
            .fold(0., f64::max);
        let legend_width = self
            .curves
            .iter()
            .map(|(l, _)| measure(l, 13., false))
            .fold(0., f64::max);
        let maximum = self.max.unwrap_or_else(|| {
            self.curves
                .iter()
                .flat_map(|(_, v)| v)
                .copied()
                .fold(0., f64::max)
        });
        let center = (padding + widest + extent + 24., padding + extent + 24.);
        let plot_width = 2. * center.0;
        let mut scene = Scene {
            width: plot_width
                + if self.legend {
                    legend_width + 56. + padding
                } else {
                    0.
                },
            height: (2. * center.1).max(if self.legend {
                2. * padding + self.curves.len() as f64 * 26.
            } else {
                0.
            }),
            elements: Vec::new(),
            paint: Vec::new(),
        };
        let position = |i: usize, length: f64, count: usize| {
            let angle =
                std::f64::consts::TAU * i as f64 / count as f64 - std::f64::consts::FRAC_PI_2;
            (
                center.0 + length * angle.cos(),
                center.1 + length * angle.sin(),
            )
        };
        let mut remaining = limit;
        for ring in 1..=rings {
            let count = if self.polygon { self.axes.len() } else { 64 };
            if count == 0 {
                continue;
            }
            let mut points: Vec<_> = (0..count)
                .map(|i| position(i, radius * ring as f64 / self.ticks, count))
                .collect();
            points.push(points[0]);
            path(&mut scene, points, theme.color("border").1, &mut remaining)?;
        }
        for (i, (_, label)) in self.axes.iter().enumerate() {
            path(
                &mut scene,
                vec![center, position(i, radius, self.axes.len())],
                theme.color("borderStrong").1,
                &mut remaining,
            )?;
            let (mut x, y) = position(i, radius + 18., self.axes.len());
            let dx = x - center.0;
            if dx.abs() >= 1. {
                x += dx.signum() * measure(label, 13., false) / 2.;
            }
            text(&mut scene, label, x, y + 4., theme);
        }
        for (i, (label, values)) in self.curves.iter().enumerate() {
            let color = theme.color(["accent", "edge", "accentText"][i % 3]).1;
            if !self.axes.is_empty() && values.len() == self.axes.len() {
                let mut points: Vec<_> = values
                    .iter()
                    .enumerate()
                    .map(|(j, value)| {
                        let fraction = if maximum == self.min {
                            0.
                        } else {
                            ((value - self.min) / (maximum - self.min)).clamp(0., 1.)
                        };
                        position(j, radius * fraction, self.axes.len())
                    })
                    .collect();
                points.push(points[0]);
                path(&mut scene, points, color, &mut remaining)?;
            }
            if self.legend {
                let y = padding + 20. + i as f64 * 26.;
                path(
                    &mut scene,
                    vec![(plot_width, y - 4.), (plot_width + 24., y - 4.)],
                    color,
                    &mut remaining,
                )?;
                text(
                    &mut scene,
                    label,
                    plot_width + 40. + legend_width / 2.,
                    y,
                    theme,
                );
            }
        }
        if let Some(title) = &self.title {
            scene.width = scene.width.max(measure(title, 13., false) + 2. * padding);
            let (x, y) = (scene.width / 2., scene.height + 18.);
            text(&mut scene, title, x, y, theme);
            scene.height += 24. + padding;
        }
        Ok(scene)
    }
}

fn path(
    scene: &mut Scene,
    points: Vec<(f64, f64)>,
    stroke: [u8; 4],
    remaining: &mut usize,
) -> Result<(), String> {
    *remaining = remaining
        .checked_sub(points.len() * 64)
        .ok_or_else(limit_error)?;
    use std::fmt::Write;
    let mut d = String::new();
    for (i, (x, y)) in points.iter().enumerate() {
        write!(d, "{} {x} {y} ", if i == 0 { 'M' } else { 'L' }).unwrap();
    }
    let [r, g, b, a] = stroke;
    scene.elements.push(format!(r#"<path class="mmdc-radar-path" d="{d}" fill="none" stroke="rgb({r},{g},{b})" stroke-opacity="{}" stroke-width="2"/>"#, f64::from(a) / 255.));
    scene.paint.push(Paint::Path {
        points,
        fill: None,
        stroke,
        width: 2.,
        dashed: false,
    });
    Ok(())
}
fn text(scene: &mut Scene, value: &str, x: f64, y: f64, theme: &config::Theme) {
    let start = x - measure(value, 13., false) / 2.;
    let (color, _) = theme.color("text");
    scene.elements.push(format!(
        r#"<text x="{start}" y="{y}" font-family="{}" font-size="13" fill="{color}">{}</text>"#,
        theme.font,
        super::esc(value)
    ));
    scene.paint.push(Paint::Text {
        mono: false,
        italic: false,
        start: x - measure(value, 13., false) / 2.,
        baseline: y,
        size: 13.,
        weight: 400,
        color: theme.color("text").1,
        text: value.into(),
    });
}
