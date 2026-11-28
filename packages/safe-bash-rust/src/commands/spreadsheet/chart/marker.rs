// go-marker.c, Copyright (C) 2003-2007 Emmanuel Pacaud. GPL-2.0-or-later.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MarkerCommand {
    Move([f64; 2]),
    Line([f64; 2]),
    /// Two control points and the endpoint.
    Cubic([[f64; 2]; 3]),
    Close,
}
use MarkerCommand::{Close as Z, Cubic as C, Line as L, Move as M};

const SQUARE: &[MarkerCommand] = &[M([-1., -1.]), L([-1., 1.]), L([1., 1.]), L([1., -1.]), Z];
const SHAPES: &[(&str, &[MarkerCommand])] = &[
    ("none", &[]),
    ("square", SQUARE),
    (
        "diamond",
        &[M([0., -1.]), L([1., 0.]), L([0., 1.]), L([-1., 0.]), Z],
    ),
    (
        "triangle-down",
        &[M([-1., -1.]), L([1., -1.]), L([0., 1.]), Z],
    ),
    ("triangle-up", &[M([0., -1.]), L([1., 1.]), L([-1., 1.]), Z]),
    (
        "triangle-right",
        &[M([-1., -1.]), L([1., 0.]), L([-1., 1.]), Z],
    ),
    (
        "triangle-left",
        &[M([1., -1.]), L([-1., 0.]), L([1., 1.]), Z],
    ),
    (
        "circle",
        &[
            M([1., 0.]),
            C([[1., 0.56], [0.56, 1.], [0., 1.]]),
            C([[-0.56, 1.], [-1., 0.56], [-1., 0.]]),
            C([[-1., -0.56], [-0.56, -1.], [0., -1.]]),
            C([[0.56, -1.], [1., -0.56], [1., 0.]]),
            L([1., 0.]),
            Z,
        ],
    ),
    (
        "x",
        &[M([1., 1.]), L([-1., -1.]), M([1., -1.]), L([-1., 1.])],
    ),
    (
        "cross",
        &[M([1., 0.]), L([-1., 0.]), M([0., 1.]), L([0., -1.])],
    ),
    (
        "asterisk",
        &[
            M([0.7, 0.7]),
            L([-0.7, -0.7]),
            M([0.7, -0.7]),
            L([-0.7, 0.7]),
            M([1., 0.]),
            L([-1., 0.]),
            M([0., 1.]),
            L([0., -1.]),
        ],
    ),
    (
        "bar",
        &[
            M([-1., -0.2]),
            L([1., -0.2]),
            L([1., 0.2]),
            L([-1., 0.2]),
            Z,
        ],
    ),
    (
        "half-bar",
        &[M([0., -0.2]), L([1., -0.2]), L([1., 0.2]), L([0., 0.2]), Z],
    ),
    (
        "butterfly",
        &[
            M([-1., -1.]),
            L([-1., 1.]),
            L([0., 0.]),
            L([1., 1.]),
            L([1., -1.]),
            L([0., 0.]),
            Z,
        ],
    ),
    (
        "hourglass",
        &[
            M([-1., -1.]),
            L([1., -1.]),
            L([0., 0.]),
            L([1., 1.]),
            L([-1., 1.]),
            L([0., 0.]),
            Z,
        ],
    ),
    (
        "lefthalf-bar",
        &[
            M([0., -0.2]),
            L([-1., -0.2]),
            L([-1., 0.2]),
            L([0., 0.2]),
            Z,
        ],
    ),
];

pub struct MarkerGeometry {
    pub shape: &'static str,
    pub closed: bool,
    pub outline: Vec<MarkerCommand>,
    /// Crossed shapes have a separate square fill.
    pub fill: Vec<MarkerCommand>,
    /// Paint with square line caps and miter joins.
    pub stroke_width: f64,
}

/// Normalized native paths with resolved integer size. Unknown names select
/// "none". ASCII case comparison is bounded by the finite shape inventory.
pub fn marker_geometry(name: &str, size: u32, center: [f64; 2], scale: f64) -> MarkerGeometry {
    let &(shape, path) = SHAPES
        .iter()
        .find(|(candidate, _)| candidate.eq_ignore_ascii_case(name))
        .unwrap_or(&SHAPES[0]);
    let half_size = 0.5 * scale * f64::from(size);
    let closed = !matches!(shape, "x" | "cross" | "asterisk");
    let point = |[x, y]: [f64; 2]| [center[0] + x * half_size, center[1] + y * half_size];
    let transform = |commands: &[MarkerCommand]| {
        commands
            .iter()
            .map(|&command| match command {
                M(p) => M(point(p)),
                L(p) => L(point(p)),
                C(points) => C(points.map(point)),
                Z => Z,
            })
            .collect()
    };
    MarkerGeometry {
        shape,
        closed,
        outline: transform(path),
        fill: transform(if closed { path } else { SQUARE }),
        stroke_width: half_size.abs() * (2. * 0.1),
    }
}
