#![windows_subsystem = "windows"]
mod cli;
mod diagnostics;
mod dispatcher;
mod runtime;
mod setup;
#[cfg(test)]
#[path = "../../../tests/native/service.rs"]
mod tests;
mod worker;

fn main() {
    let args: Option<Vec<_>> = std::env::args_os()
        .skip(1)
        .map(|s| s.into_string().ok())
        .collect();
    let result = match args.as_deref().and_then(cli::parse) {
        None => std::process::exit(87),
        Some(cli::Command::Service) => dispatcher::run(),
        Some(cli::Command::Setup { id, action }) => setup::run(id, action),
    };
    std::process::exit(result.as_ref().err().map_or(0, diagnostics::exit_code));
}
