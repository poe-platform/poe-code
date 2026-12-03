use safe_bash_rust::{
    MemoryVfs, SafeBashFs,
    commands::{archive::try_run_archive_command, codecs::inflate_raw},
};
const PDF: &[u8] = include_bytes!("../../safe-bash-command-pdftoppm/src/testing/axial-shading.pdf");

#[test]
fn axial_gradient() {
    for command in ["pdftoppm", "pdftocairo"] {
        let fs = MemoryVfs::new();
        fs.write_file("/input.pdf", PDF).unwrap();
        let args = ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
        let result =
            try_run_archive_command(command, &args, "", "/", &Default::default(), &fs).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let png = fs.read_file("/page.png").unwrap();
        let mut compressed = Vec::new();
        let mut at = 8;
        while at < png.len() {
            let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
            if &png[at + 4..at + 8] == b"IDAT" {
                compressed.extend_from_slice(&png[at + 8..at + 8 + len]);
            }
            at += len + 12;
        }
        let (raw, _) = inflate_raw(&compressed[2..]).unwrap();
        let channels = if png[25] == 6 { 4 } else { 3 };

        for x in [10usize, 50, 90] {
            let i = 50 * (100 * channels + 1) + 1 + x * channels;
            let expected = [255 - (x * 255 / 100) as u8, 0, (x * 255 / 100) as u8];
            for k in 0..3 {
                assert!(
                    raw[i + k].abs_diff(expected[k]) <= 2,
                    "{command} x={x}: {:?}",
                    &raw[i..i + 3]
                );
            }
        }
    }
}

const EXPONENTIAL: &str = "<< /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >>";

fn pdf(content: &str, settings: &str, function: &str) -> String {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Shading << /Blend 5 0 R >> /XObject << /Fm 7 0 R >> >> >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        format!("<< /ShadingType 2 /ColorSpace /DeviceRGB /Function 6 0 R {settings} >>"),
        function.to_owned(),
        "<< /Type /XObject /Subtype /Form /BBox [20 20 80 80] /Matrix [0.5 0 0 0.5 25 25] /Resources << /Shading << /Blend 5 0 R >> >> /Length 9 >>\nstream\n/Blend sh\nendstream".to_owned(),
    ];
    let mut bytes = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = bytes.len();
    bytes.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
    for offset in &offsets[1..] {
        bytes.push_str(&format!("{offset:010} 00000 n \n"));
    }
    bytes.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        offsets.len()
    ));
    bytes
}

#[test]
fn axial_transforms_extend_and_clipping() {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;
    for line in
        include_str!("../../safe-bash-command-pdftoppm/src/testing/axial-shading.txt").lines()
    {
        let parts: Vec<_> = line.split('|').collect();
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            fs.write_file(
                "/input.pdf",
                pdf(parts[1], parts[2], EXPONENTIAL).as_bytes(),
            )
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.clone()),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&format!("{command} -png -r 72 -singlefile /input.pdf /page && convert /page.png /page.ppm")).unwrap();
            assert_eq!(result.exit_code, 0, "{}: {}", parts[0], result.stderr);
            let ppm = fs.read_file("/page.ppm").unwrap();
            let pixels = &ppm[ppm.len() - 100 * 100 * 3..];
            for probe in parts[3].split_whitespace() {
                let p: Vec<usize> = probe.split(',').map(|v| v.parse().unwrap()).collect();
                let i = (p[1] * 100 + p[0]) * 3;
                for k in 0..3 {
                    assert!(
                        pixels[i + k].abs_diff(p[2 + k] as u8) <= 3,
                        "{} {command} at {probe}: {:?}",
                        parts[0],
                        &pixels[i..i + 3]
                    );
                }
            }
        }
    }
}

#[test]
fn malformed_and_unsupported_shading_preserve_output() {
    for settings in [
        "/Coords [0 0 100 0] /Extend [bad true]",
        "/Coords [0 0 0 0]",
        "/ShadingType 3 /Coords [0 0 100 0]",
        "/Coords [0 0 100 0] /Function << /FunctionType 4 >>",
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            fs.write_file(
                "/input.pdf",
                pdf("/Blend sh", settings, EXPONENTIAL).as_bytes(),
            )
            .unwrap();
            fs.write_file("/page.png", b"existing").unwrap();
            let args =
                ["-png", "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
            let result =
                try_run_archive_command(command, &args, "", "/", &Default::default(), &fs).unwrap();
            assert_ne!(result.exit_code, 0, "{command}: {settings}");
            assert_eq!(fs.read_file("/page.png").unwrap(), b"existing");
        }
    }
}

#[test]
fn shading_work_budget_preserves_output() {
    use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};
    use std::sync::Arc;
    let fs = MemoryVfs::new();
    fs.write_file(
        "/input.pdf",
        pdf(&"/Blend sh ".repeat(20), "/Coords [0 0 100 0]", EXPONENTIAL).as_bytes(),
    )
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.clone()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 100_000,
        ..Default::default()
    });
    for command in ["pdftoppm", "pdftocairo"] {
        fs.write_file("/page.png", b"existing").unwrap();
        let result = shell
            .exec(&format!(
                "{command} -png -r 72 -singlefile /input.pdf /page"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_file("/page.png").unwrap(), b"existing");
    }
}

fn raster(command: &str, input: &str) -> Vec<u8> {
    use safe_bash_rust::{BackendMode, Shell, ShellOptions};
    use std::sync::Arc;
    let fs = MemoryVfs::new();
    fs.write_file("/input.pdf", input.as_bytes()).unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.clone()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec(&format!(
            "{command} -png -r 72 -singlefile /input.pdf /page && convert /page.png /page.ppm"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let ppm = fs.read_file("/page.ppm").unwrap();
    ppm[ppm.len() - 100 * 100 * 3..].to_vec()
}

fn stitched_functions() -> Vec<(&'static str, String)> {
    let first = "<< /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 1 0] /N 1 >>";
    let second = "<< /FunctionType 2 /Domain [0 1] /C0 [0 1 0] /C1 [0 0 1] /N 1 >>";
    let stitch = format!(
        "<< /FunctionType 3 /Domain [0 1] /Functions [{first} {second}] /Bounds [0.3] /Encode [0 1 0 1] >>"
    );
    vec![
        ("three colors", stitch.clone()),
        (
            "reversed child",
            stitch.replace("/Encode [0 1 0 1]", "/Encode [1 0 0 1]"),
        ),
        (
            "clipped child",
            stitch.replace("/Encode [0 1 0 1]", "/Encode [-1 2 0 1]"),
        ),
        (
            "parent range",
            stitch.replace("/Bounds", "/Range [0.1 0.7 0.2 0.8 0 1] /Bounds"),
        ),
        (
            "nested",
            format!(
                "<< /FunctionType 3 /Domain [0 1] /Functions [{stitch} {second}] /Bounds [0.7] /Encode [0 1 1 0] >>"
            ),
        ),
        (
            "negative domain",
            format!(
                "<< /FunctionType 3 /Domain [-1 2] /Functions [{first} {second}] /Bounds [0.4] /Encode [0 1 0 1] >>"
            ),
        ),
        (
            "constant encode",
            stitch.replace("/Encode [0 1 0 1]", "/Encode [0.5 0.5 0 1]"),
        ),
        ("nonlinear", stitch.replace("/N 1", "/N 3.5")),
        ("component functions", format!("[{}]", (0..3).map(|i| {
            let first = format!("<< /FunctionType 2 /Domain [0 1] /C0 [{}] /C1 [{}] /N 1 >>", usize::from(i==0), usize::from(i==1));
            let second = format!("<< /FunctionType 2 /Domain [0 1] /C0 [{}] /C1 [{}] /N 1 >>", usize::from(i==1), usize::from(i==2));
            format!("<< /FunctionType 3 /Domain [0 1] /Functions [{first} {second}] /Bounds [0.3] /Encode [0 1 0 1] >>")
        }).collect::<Vec<_>>().join(" "))),
    ]
}

#[test]
fn stitched_multi_stop_and_nested_functions() {
    for command in ["pdftoppm", "pdftocairo"] {
        for (name, function) in stitched_functions() {
            let pixels = raster(command, &pdf("/Blend sh", "/Coords [0 0 100 0]", &function));
            assert!(
                pixels.chunks_exact(3).any(|p| p != [255, 255, 255]),
                "{name}"
            );
            if name == "three colors" {
                for (x, expected) in [
                    (0, [251u8, 4, 0]),
                    (29, [4, 251, 0]),
                    (30, [0, 253, 2]),
                    (99, [0, 2, 253]),
                ] {
                    let at = (50 * 100 + x) * 3;
                    assert!(
                        (0..3).all(|k| pixels[at + k].abs_diff(expected[k]) <= 1),
                        "{name} x={x}: {:?}",
                        &pixels[at..at + 3]
                    );
                }
            }
        }
    }
}

#[test]
fn invalid_stitching_functions_preserve_destinations() {
    let (_, good) = stitched_functions().remove(0);
    let mut invalid = vec![
        good.replace("/Bounds [0.3]", "/Bounds []"),
        good.replace("/Bounds [0.3]", "/Bounds [0]"),
        good.replace("/Bounds [0.3]", "/Bounds [1]"),
        good.replace("/Encode [0 1 0 1]", "/Encode [0 1]"),
        good.replace("/C0 [0 1 0]", "/C0 [0]"),
        good.replace("/Bounds [0.3]", "/Range [1 0 0 1 0 1] /Bounds [0.3]"),
        "<< /FunctionType 3 /Domain [0 1] /Functions [] /Bounds [] /Encode [] >>".into(),
        "<< /FunctionType 3 /Domain [0 1] /Functions [6 0 R] /Bounds [] /Encode [0 1] >>".into(),
    ];
    let mut nested = EXPONENTIAL.to_string();
    for _ in 0..40 {
        nested = format!(
            "<< /FunctionType 3 /Domain [0 1] /Functions [{nested}] /Bounds [] /Encode [0 1] >>"
        );
    }
    invalid.push(nested);
    let shared = "<< /FunctionType 3 /Domain [0 1] /Functions [6 0 R 6 0 R] /Bounds [0.5] /Encode [0 1 0 1] >>";
    invalid.push(shared.into());
    invalid.push(format!(
        "<< /FunctionType 3 /Domain [0 1] /Functions [{}] /Bounds [{}] /Encode [{}] >>",
        std::iter::repeat_n(EXPONENTIAL, 1024)
            .collect::<Vec<_>>()
            .join(" "),
        (1..1024)
            .map(|i| (f64::from(i) / 1024.).to_string())
            .collect::<Vec<_>>()
            .join(" "),
        "0 1 ".repeat(1024)
    ));
    for function in invalid {
        for (command, format, destination) in [
            ("pdftoppm", "-png", "/page.png"),
            ("pdftocairo", "-png", "/page.png"),
            ("pdftocairo", "-svg", "/page.svg"),
        ] {
            let fs = MemoryVfs::new();
            fs.write_file(
                "/input.pdf",
                pdf("/Blend sh", "/Coords [0 0 100 0]", &function).as_bytes(),
            )
            .unwrap();
            fs.write_file(destination, b"existing").unwrap();
            let args =
                [format, "-r", "72", "-singlefile", "/input.pdf", "/page"].map(str::to_owned);
            let result =
                try_run_archive_command(command, &args, "", "/", &Default::default(), &fs).unwrap();
            assert_ne!(result.exit_code, 0, "{command} {format}: {function}");
            assert_eq!(fs.read_file(destination).unwrap(), b"existing");
        }
    }
}

#[test]
#[ignore = "requires independent pypdfium2"]
fn independent_pdfium_matches_stitched_functions() {
    use std::{
        io::Write,
        process::{Command, Stdio},
    };
    for (name, function) in stitched_functions() {
        let input = pdf("/Blend sh", "/Coords [0 0 100 0]", &function);
        let actual = raster("pdftoppm", &input);
        let mut child = Command::new("python3")
            .args([
                "-c",
                r#"
import sys,pypdfium2 as pdfium
length=int(sys.stdin.buffer.readline());p=pdfium.PdfDocument(sys.stdin.buffer.read(length))
im=p[0].render(scale=4).to_pil().convert('RGB')
e=bytes(c for y in range(100) for x in range(100) for c in im.getpixel((4*x+2,4*y+2)));a=sys.stdin.buffer.read()
assert len(a)==len(e)
d=[abs(x-y) for x,y in zip(a,e)]
assert sum(d)/len(d)<2.5,(sum(d)/len(d),max(d),[(x,list(a[(5000+x)*3:(5000+x)*3+3]),list(e[(5000+x)*3:(5000+x)*3+3])) for x in [0,1,10,28,29,30,31,50,99]])
# PDFium quantizes shading into 256 entries; steep segments can differ by one entry.
assert max(d)<=16,max(d)
"#,
            ])
            .stdin(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        writeln!(stdin, "{}", input.len()).unwrap();
        stdin.write_all(input.as_bytes()).unwrap();
        stdin.write_all(&actual).unwrap();
        drop(stdin);
        let result = child.wait_with_output().unwrap();
        assert!(
            result.status.success(),
            "{name}: {}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn svg_retains_subpixel_stops_and_discontinuities() {
    let red = "<< /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >>";
    let blue = "<< /FunctionType 2 /Domain [0 1] /C0 [0 0 1] /C1 [0 0 1] /N 1 >>";
    let function = format!(
        "<< /FunctionType 3 /Domain [0 1] /Functions [{blue} {red} {blue}] /Bounds [0.5001 0.5002] /Encode [0 1 0 1 0 1] >>"
    );
    for (function, offsets) in [
        (function.clone(), ["0.5001", "0.5002"]),
        (
            format!(
                "<< /FunctionType 3 /Domain [0 1] /Functions [{function}] /Bounds [] /Encode [1 0] >>"
            ),
            ["0.4998", "0.4999"],
        ),
    ] {
        let fs = MemoryVfs::new();
        fs.write_file(
            "/input.pdf",
            pdf("/Blend sh", "/Coords [0 0 100 0]", &function).as_bytes(),
        )
        .unwrap();
        let args = ["-svg", "/input.pdf", "/page.svg"].map(str::to_owned);
        let result =
            try_run_archive_command("pdftocairo", &args, "", "/", &Default::default(), &fs)
                .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let svg = String::from_utf8(fs.read_file("/page.svg").unwrap()).unwrap();
        assert!(svg.contains("<linearGradient"));
        for (offset, color) in [
            (offsets[0], "rgb(0,0,255)"),
            (offsets[0], "rgb(255,0,0)"),
            (offsets[1], "rgb(255,0,0)"),
            (offsets[1], "rgb(0,0,255)"),
        ] {
            assert!(
                svg.contains(&format!(
                    "<stop offset=\"{offset}\" stop-color=\"{color}\"/>"
                )),
                "missing {offset} {color}"
            );
        }
        assert!(!svg.contains("<image"));
    }
}
