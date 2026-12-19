//! LAN Chat commands for the UI; the chat itself is in `chat`.

use crate::chat::{BlockedPerson, ChatEvent, Me, Room};
use base64::Engine;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

#[derive(Default)]
pub struct Chat {
    room: Mutex<Option<Arc<Room>>>,
    /// Files this session saved: the only ones `chat_reveal` shows.
    saved: Arc<Mutex<HashSet<String>>>,
}

impl Chat {
    fn room(&self) -> Result<Arc<Room>, String> {
        self.room.lock().unwrap().clone().ok_or_else(|| "You are not in the chat".into())
    }
    pub fn leave(&self) {
        if let Some(r) = self.room.lock().unwrap().take() {
            r.leave();
        }
    }
}

/// Where files go. On iOS: the app's folder in the Files app.
pub fn download_dirs(app: &AppHandle) -> Vec<PathBuf> {
    #[cfg(target_os = "ios")]
    return app.path().document_dir().into_iter().collect();
    #[cfg(not(target_os = "ios"))]
    desktop_or_android_dirs(app)
}

#[cfg(not(target_os = "ios"))]
fn desktop_or_android_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = vec![];
    // The folder people see in the phone's Files app; Android 11+ lets an app add files there.
    #[cfg(target_os = "android")]
    dirs.push(PathBuf::from("/storage/emulated/0/Download"));
    dirs.extend(app.path().download_dir());
    dirs
}

#[tauri::command]
pub async fn chat_join(app: AppHandle, chat: State<'_, Chat>, name: String, password: String, device: String, blocked: Vec<BlockedPerson>, on_event: Channel<ChatEvent>) -> Result<(), String> {
    chat.leave();
    let outbox = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("chat");
    // Left behind by a crash.
    for e in std::fs::read_dir(&outbox).into_iter().flatten().flatten() {
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
        if old.is_some_and(|d| d.as_secs() > 86_400) {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
    let saved = chat.saved.clone();
    let room = Room::join(Me { name, device, blocked }, &password, download_dirs(&app), &outbox, move |e| {
        if let ChatEvent::Saved { path, .. } = &e {
            saved.lock().unwrap().insert(path.clone());
        }
        let _ = on_event.send(e);
    })
    .await?;
    if let Some(old) = chat.room.lock().unwrap().replace(room) {
        old.leave();
    }
    Ok(())
}

#[tauri::command]
pub fn chat_leave(chat: State<'_, Chat>) {
    chat.leave();
}

#[tauri::command]
pub fn chat_wake(chat: State<'_, Chat>) {
    if let Ok(r) = chat.room() {
        r.wake();
    }
}

#[tauri::command]
pub async fn chat_block(chat: State<'_, Chat>, id: String) -> Result<BlockedPerson, String> {
    chat.room()?.block(&id).await
}

#[tauri::command]
pub fn chat_set_blocked(chat: State<'_, Chat>, list: Vec<BlockedPerson>) {
    if let Ok(r) = chat.room() {
        r.set_blocked(list);
    }
}

#[tauri::command]
pub async fn chat_send(chat: State<'_, Chat>, text: String) -> Result<usize, String> {
    chat.room()?.say(&text).await
}

#[tauri::command]
pub async fn chat_file_begin(chat: State<'_, Chat>, name: String, size: u64) -> Result<String, String> {
    chat.room()?.file_begin(&name, size)
}

#[tauri::command]
pub async fn chat_file_chunk(chat: State<'_, Chat>, file: String, data: String) -> Result<(), String> {
    let data = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    chat.room()?.file_chunk(&file, &data)
}

#[tauri::command]
pub async fn chat_file_offer(chat: State<'_, Chat>, file: String) -> Result<usize, String> {
    chat.room()?.file_offer(&file).await
}

#[tauri::command]
pub async fn chat_file_accept(chat: State<'_, Chat>, file: String) -> Result<(), String> {
    chat.room()?.file_accept(&file).await
}

#[tauri::command]
pub async fn chat_file_cancel(chat: State<'_, Chat>, file: String) -> Result<(), String> {
    chat.room()?.file_cancel(&file).await;
    Ok(())
}

/// Show a received file in Finder / Explorer.
#[tauri::command]
pub async fn chat_reveal(chat: State<'_, Chat>, path: String) -> Result<(), String> {
    if !chat.saved.lock().unwrap().contains(&path) {
        return Err("Unknown file".into());
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    return tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|e| e.to_string());
    #[cfg(any(target_os = "ios", target_os = "android"))]
    Ok(())
}
