//! Argument parsing for the native single-GET/stdout profile.

pub struct WgetArguments<'a> {
    pub url: &'a str,
    pub quiet: bool,
    pub no_proxy: bool,
}

impl<'a> WgetArguments<'a> {
    pub fn parse(args: &'a [String]) -> Result<Self, &'static str> {
        let mut quiet = false;
        let mut no_proxy = false;
        let mut output = None;
        let mut url = None;
        let mut positional = false;
        let mut args = args.iter();
        while let Some(arg) = args.next() {
            if !positional {
                match arg.as_str() {
                    "--" => {
                        positional = true;
                        continue;
                    }
                    "-q" | "--quiet" => {
                        quiet = true;
                        continue;
                    }
                    "--no-proxy" => {
                        no_proxy = true;
                        continue;
                    }
                    "-O" | "--output-document" => {
                        output = args.next().map(String::as_str);
                        if output.is_none() {
                            return Err("output document requires an argument");
                        }
                        continue;
                    }
                    _ => {}
                }
                if let Some(value) = arg
                    .strip_prefix("--output-document=")
                    .or_else(|| arg.strip_prefix("-O"))
                {
                    output = Some(value);
                    continue;
                }
                if arg.starts_with('-') {
                    return Err("supported profile: wget [-q] [--no-proxy] -O - URL");
                }
            }
            if url.replace(arg).is_some() {
                return Err("exactly one URL is supported");
            }
        }
        if output != Some("-") {
            return Err("this profile requires -O - (stdout)");
        }
        let url = url.ok_or("missing URL")?.as_str();
        Ok(Self {
            url,
            quiet,
            no_proxy,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::WgetArguments;

    #[test]
    fn accepts_no_proxy_with_stdout_get_options() {
        let args = ["-q", "--no-proxy", "-O", "-", "http://example.test/data"].map(String::from);
        let input = WgetArguments::parse(&args).unwrap();
        assert_eq!(input.url, "http://example.test/data");
        assert!(input.quiet);
        assert!(input.no_proxy);
    }

    #[test]
    fn plain_get_does_not_require_direct_routing() {
        let args = ["-O-", "--", "http://example.test/data"].map(String::from);
        assert!(!WgetArguments::parse(&args).unwrap().no_proxy);
    }

    #[test]
    fn no_proxy_takes_no_value_and_respects_end_of_options() {
        let args = ["--no-proxy=true", "-O-", "http://example.test/data"].map(String::from);
        assert!(WgetArguments::parse(&args).is_err());
        let args = ["-O-", "--", "--no-proxy"].map(String::from);
        let input = WgetArguments::parse(&args).unwrap();
        assert_eq!(input.url, "--no-proxy");
        assert!(!input.no_proxy);
    }
}
