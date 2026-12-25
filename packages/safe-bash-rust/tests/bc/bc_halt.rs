use safe_bash_rust::{ExecOptions, Shell};
use std::collections::BTreeMap;

#[test]
fn bc_quit_terminates_during_parsing() {
    // Recorded GNU bc output; these tests use only the in-memory Rust shell.
    for (program, expected) in [
        ("if(0)quit\n9\n", ""),
        ("1\nif(0)quit\n9\n", "1\n"),
        ("1;quit\n9\n", ""),
        ("1\n2; if(0)quit\n9\n", "1\n"),
        ("1\n{2;quit;}\n9\n", "1\n"),
        ("1\nif(0){\n2\nquit\n}\n9\n", "1\n"),
        ("1\n2 # comment\nif(0)quit\n9\n", "1\n2\n"),
        ("1\ndefine f(){quit;}\n9\n", "1\n"),
        ("1\nwhile(0)quit\n9\n", "1\n"),
        ("1\nfor(i=0;0;i++)quit\n9\n", "1\n"),
        ("1\nquit\n@\n", "1\n"),
        ("if(0)halt\n9\n", "9\n"),
        ("1;halt;9\n", "1\n"),
        ("\"quit\"; /* quit */ 9 # quit\n", "quit9\n"),
        ("quite=3; quit_1=4; aquit=5; quite+quit_1+aquit\n", "12\n"),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell.exec(&format!("printf %s '{program}' | bc")).unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{program}");
        assert_eq!(result.stdout, expected, "{program}");
    }
}

#[test]
fn bc_halt_in_function_terminates_the_program() {
    for caller in [
        "r=stop();99",
        "stop();99",
        "1+stop();99",
        "1/stop();99",
        "stop()+1/0;99",
        "print 7,stop(),99",
        "if (stop()) 88 else 99",
        "while (stop()) 88;99",
        "while (1) { r=stop();99; }",
        "for (r=stop();1;r++) 99",
        "for (;stop();) 88;99",
        "for (i=0;i<2;r=stop()) { i++; };99",
        "define outer(){return(stop());1/0;}\nouter();99",
        "define take(x){return(1/0);}\ntake(stop());99",
        "define broken(){halt;1/0;}\nbroken();99",
        "sqrt(stop()-1);99",
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let program = format!("define stop(){{halt;}}\n{caller}\n");
        let result = shell
            .exec_with_options(
                &format!("printf %s '{program}' | bc"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: BTreeMap::from([
                        ("LC_ALL".into(), "C".into()),
                        ("TZ".into(), "UTC".into()),
                    ]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{caller}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{caller}");
        let expected = match caller {
            "print 7,stop(),99" => "7",
            "for (i=0;i<2;r=stop()) { i++; };99" => "0\n",
            _ => "",
        };
        assert_eq!(result.stdout, expected, "{caller}");
    }
}
