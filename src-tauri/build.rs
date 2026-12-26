fn main() {
    // Windows Server has no wlanapi.dll until its Wi-Fi feature is installed: load it when the Wi-Fi tool
    // asks for it, or the whole app would not start there.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bins=/DELAYLOAD:wlanapi.dll");
        println!("cargo:rustc-link-arg-bins=delayimp.lib");
    }
    tauri_build::build()
}
