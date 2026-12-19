//! Saving a network map as a file where people find it: Downloads, or the app's folder in the
//! Files app on iPhone and iPad. Opening goes through the system's file picker in the UI.

use std::collections::HashSet;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, State};

const MAX_SIZE: usize = 8 * 1024 * 1024;

/// Files saved in this session: the only ones `map_reveal` shows.
#[derive(Default)]
pub struct Saved(Mutex<HashSet<String>>);

fn save_in(dirs: &[PathBuf], name: &str, text: &str) -> Result<PathBuf, String> {
    if text.len() > MAX_SIZE {
        return Err("The map is too large".into());
    }
    let name = crate::chat::clean_file_name(name);
    let mut err = "No folder to save to".to_string();
    for dir in dirs {
        let _ = std::fs::create_dir_all(dir);
        let path = match crate::chat::create_unique(dir, &name) {
            Ok(p) => p,
            Err(e) => {
                err = e.to_string();
                continue;
            }
        };
        match std::fs::OpenOptions::new().write(true).open(&path).and_then(|mut f| f.write_all(text.as_bytes())) {
            Ok(()) => return Ok(path),
            Err(e) => {
                // Ours and incomplete.
                let _ = std::fs::remove_file(&path);
                err = e.to_string();
            }
        }
    }
    Err(err)
}

#[tauri::command]
pub async fn map_save(app: AppHandle, saved: State<'_, Saved>, name: String, text: String) -> Result<String, String> {
    #[cfg(target_os = "ios")]
    let dirs: Vec<PathBuf> = tauri::Manager::path(&app).document_dir().into_iter().collect();
    #[cfg(not(target_os = "ios"))]
    let dirs = crate::chatcmd::download_dirs(&app);
    let path = save_in(&dirs, &name, &text)?.to_string_lossy().into_owned();
    saved.0.lock().unwrap().insert(path.clone());
    Ok(path)
}

/// Show a saved map in Finder / Explorer, or open it: only web pages this session wrote.
#[tauri::command]
pub async fn map_reveal(saved: State<'_, Saved>, path: String, open: bool) -> Result<(), String> {
    if !saved.0.lock().unwrap().contains(&path) {
        return Err("Unknown file".into());
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    return if open && path.ends_with(".html") {
        tauri_plugin_opener::open_path(&path, None::<&str>)
    } else {
        tauri_plugin_opener::reveal_item_in_dir(&path)
    }
    .map_err(|e| e.to_string());
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = open;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_without_overwriting() {
        let dir = std::env::temp_dir().join(format!("exomap-{}", std::process::id()));
        let bad = PathBuf::from("/dev/null/nowhere");
        let a = save_in(&[bad.clone(), dir.clone()], "../map.json", "one").unwrap();
        let b = save_in(&[dir.clone()], "map.json", "two").unwrap();
        assert_eq!((a.file_name().unwrap(), b.file_name().unwrap()), ("map.json".as_ref(), "map (2).json".as_ref()));
        assert_eq!((std::fs::read_to_string(&a).unwrap(), std::fs::read_to_string(&b).unwrap()), ("one".into(), "two".into()));
        assert!(save_in(&[bad], "map.json", "x").is_err());
        assert!(save_in(&[dir.clone()], "map.json", &"x".repeat(MAX_SIZE + 1)).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
