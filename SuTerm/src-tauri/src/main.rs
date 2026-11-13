#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Some(code) = suterm_lib::tool_askpass_mode() {
        std::process::exit(code);
    }
    suterm_lib::run();
}
