use std::env;
use std::fs;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=../.api_key");
    println!("cargo:rerun-if-env-changed=PENSIEVE_BUNDLED_API_KEY");

    let mut bundled = env::var("PENSIEVE_BUNDLED_API_KEY")
        .ok()
        .map(|s| s.lines().next().unwrap_or("").trim().to_string())
        .unwrap_or_default();

    if bundled.is_empty() {
        let key_path = Path::new("../.api_key");
        if key_path.exists() {
            if let Ok(contents) = fs::read_to_string(key_path) {
                bundled = contents
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .unwrap_or("")
                    .to_string();
            }
        }
    }

    println!("cargo:rustc-env=PENSIEVE_BUNDLED_API_KEY={}", bundled);

    tauri_build::build();
}
