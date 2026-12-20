fn main() {
    // Google desktop OAuth client, injected by CI from repository secrets.
    println!("cargo:rerun-if-env-changed=HIKASOUND_GOOGLE_CLIENT_ID");
    println!("cargo:rerun-if-env-changed=HIKASOUND_GOOGLE_CLIENT_SECRET");
    tauri_build::build()
}
