use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn run(script: &str) -> String {
    let result = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
    .exec(&format!("LC_ALL=C {script}"))
    .unwrap();
    assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{script}");
    assert!(!result.used_typescript_bridge, "{script}");
    result.stdout
}

// Recorded BSD ncal 12.1.8 output, including its fixed-width padding.
const ITALY: &str = concat!(
    "    October 1582      \n",
    "Su    17 24 31      \n",
    "Mo  1 18 25         \n",
    "Tu  2 19 26         \n",
    "We  3 20 27         \n",
    "Th  4 21 28         \n",
    "Fr 15 22 29         \n",
    "Sa 16 23 30         \n",
);
const BRITAIN: &str = concat!(
    "    September 1752    \n",
    "Su    17 24         \n",
    "Mo    18 25         \n",
    "Tu  1 19 26         \n",
    "We  2 20 27         \n",
    "Th 14 21 28         \n",
    "Fr 15 22 29         \n",
    "Sa 16 23 30         \n",
);

#[test]
fn ncal_selects_country_reform() {
    assert_eq!(run("ncal -s IT 10 1582"), ITALY);
    assert_eq!(run("ncal -s GB 9 1752"), BRITAIN);
}

#[test]
fn ncal_country_arguments_can_be_attached_or_grouped() {
    for flags in ["-sIT", "-hsIT", "-hs IT", "-s GB -s IT"] {
        assert_eq!(run(&format!("ncal {flags} 10 1582")), ITALY);
    }
}

#[test]
fn default_reform_and_cal_sunday_option_stay_distinct() {
    assert_eq!(run("ncal 9 1752"), BRITAIN);
    assert_eq!(run("ncal -s US 9 1752"), BRITAIN);
    assert_eq!(run("cal -s 9 1752"), run("cal 9 1752"));
    assert_eq!(run("cal -Ms 9 1752"), run("cal 9 1752"));
    assert_eq!(run("ncal -s GB 2 2024"), run("ncal 2 2024"));
    assert_ne!(run("ncal -s GB 10 1582"), ITALY);
    assert_ne!(run("ncal -s IT 9 1752"), BRITAIN);
}

#[test]
fn country_reform_also_applies_to_horizontal_and_ordinal_layouts() {
    let horizontal = run("ncal -b -s IT 10 1582");
    assert!(
        horizontal
            .lines()
            .any(|line| line.trim() == "1  2  3  4 15 16"),
        "{horizontal}"
    );
    let ordinal = run("ncal -j -s IT 10 1582");
    assert!(
        ordinal
            .lines()
            .any(|line| line.starts_with("Fr 278 285 292")),
        "{ordinal}"
    );
    assert_eq!(
        run("ncal -s IT 2 1700")
            .split_whitespace()
            .filter(|v| *v == "29")
            .count(),
        0
    );
    assert_eq!(
        run("ncal -s GB 2 1700")
            .split_whitespace()
            .filter(|v| *v == "29")
            .count(),
        1
    );
}

#[test]
fn ncal_rejects_missing_or_unknown_country() {
    for script in ["ncal -s", "ncal -s ZZ 10 1582", "ncal -s it 10 1582"] {
        let result = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        )
        .exec(script)
        .unwrap();
        assert_ne!(result.exit_code, 0, "{script}");
        assert_eq!(result.stdout, "", "{script}");
        assert!(
            result.stderr.contains("country"),
            "{script}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn reforms_can_skip_the_start_of_a_month_or_end_of_a_year() {
    for (script, expected) in [
        (
            "ncal -s FR 12 1582",
            (1..=9).chain(20..=31).collect::<Vec<_>>(),
        ),
        ("ncal -s RU 2 1918", (14..=28).collect()),
        ("ncal -s CN 12 1911", (1..=18).collect()),
        ("ncal -s CN 1 1912", (1..=31).collect()),
    ] {
        let output = run(script);
        let mut days: Vec<u32> = output
            .lines()
            .skip(1)
            .flat_map(|line| line.split_whitespace().skip(1))
            .map(|day| day.parse().unwrap())
            .collect();
        days.sort_unstable();
        assert_eq!(days, expected, "{script}");
    }
    assert!(
        run("ncal -s RU 2 1918")
            .lines()
            .any(|line| line.starts_with("Th 14 21 28"))
    );
    assert!(
        run("ncal -js CN 1 1912")
            .lines()
            .any(|line| line.starts_with("Mo   1   8  15"))
    );
}

#[test]
fn explicit_days_are_validated_against_the_selected_reform() {
    for (country, day, month, year, valid) in [
        ("IT", 10, 10, 1582, false),
        ("GB", 10, 10, 1582, true),
        ("IT", 10, 9, 1752, true),
        ("GB", 10, 9, 1752, false),
        ("IT", 29, 2, 1700, false),
        ("GB", 29, 2, 1700, true),
    ] {
        let script = format!("ncal -s {country} {day} {month} {year}");
        let result = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        )
        .exec(&script)
        .unwrap();
        assert_eq!(result.exit_code == 0, valid, "{script}: {}", result.stderr);
        assert!(!result.used_typescript_bridge);
    }
}
