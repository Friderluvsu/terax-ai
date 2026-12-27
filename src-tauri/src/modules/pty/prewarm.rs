//! Shells started before the page exists.
//!
//! The webview needs a few hundred milliseconds before it can ask for its first
//! terminal, and the shell's own startup only began after that. While it runs, the
//! page tells us which shells the next launch will ask for first (`pty_remember`);
//! that launch starts them from `setup`, and the page's `pty_open` takes over the one
//! that is exactly what it asks for. A prediction that does not match costs one unused
//! shell, which is closed after `UNCLAIMED_AFTER`; the terminal then starts as usual.

// Only Unix starts shells early; elsewhere the starting half is unused.
#![cfg_attr(not(unix), allow(dead_code))]

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::sync::oneshot;

use super::terminal_colors::TerminalColors;
use super::OpenedShell;

const FILE: &str = "startup-shells.json";
/// The panes of one tab; more would compete with the page for the CPU.
const MAX_SHELLS: usize = 8;
const MAX_FILE_BYTES: u64 = 64 * 1024;
/// A first launch after an update can take several seconds to reach the page.
const UNCLAIMED_AFTER: Duration = Duration::from_secs(30);

/// A local shell as `pty_open` asks for it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellRequest {
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<String>,
    pub blocks: bool,
    pub shell: Option<String>,
    pub pane_id: u32,
    pub colors: Option<TerminalColors>,
}

impl ShellRequest {
    /// Size and colours can change on a running shell; the rest is fixed at its start.
    fn starts_same_shell(&self, other: &Self) -> bool {
        self.pane_id == other.pane_id
            && self.cwd == other.cwd
            && self.blocks == other.blocks
            && self.shell == other.shell
    }
}

struct Slot<T> {
    request: ShellRequest,
    ready: oneshot::Receiver<T>,
}

pub struct Prewarmed<T = OpenedShell> {
    slots: Mutex<Vec<Slot<T>>>,
}

impl<T> Default for Prewarmed<T> {
    fn default() -> Self {
        Self {
            slots: Mutex::new(Vec::new()),
        }
    }
}

impl<T> Prewarmed<T> {
    fn expect(&self, request: ShellRequest) -> oneshot::Sender<T> {
        let (tx, ready) = oneshot::channel();
        self.slots.lock().unwrap().push(Slot { request, ready });
        tx
    }

    /// The shell started for `request` and the request it was started with. Waits for one
    /// that is still starting; `None` when there is none or it failed.
    pub async fn claim(&self, request: &ShellRequest) -> Option<(T, ShellRequest)> {
        let slot = {
            let mut slots = self.slots.lock().unwrap();
            let index = slots
                .iter()
                .position(|slot| slot.request.starts_same_shell(request))?;
            slots.swap_remove(index)
        };
        let shell = slot.ready.await.ok()?;
        Some((shell, slot.request))
    }

    fn take_unclaimed(&self) -> Vec<T> {
        let slots = std::mem::take(&mut *self.slots.lock().unwrap());
        slots
            .into_iter()
            .filter_map(|mut slot| slot.ready.try_recv().ok())
            .collect()
    }
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(FILE))
}

fn read(path: &Path) -> Vec<ShellRequest> {
    let small = std::fs::symlink_metadata(path)
        .is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_FILE_BYTES);
    if !small {
        return Vec::new();
    }
    let mut requests: Vec<ShellRequest> = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    requests.truncate(MAX_SHELLS);
    requests
}

fn write(path: &Path, requests: &[ShellRequest]) -> Result<(), String> {
    use std::io::Write;
    let dir = path.parent().ok_or("no data directory")?;
    let bytes = serde_json::to_vec(requests).map_err(|e| e.to_string())?;
    let mut staged = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    staged.write_all(&bytes).map_err(|e| e.to_string())?;
    staged.persist(path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Records the shells the next launch opens first; an empty list starts none.
#[tauri::command]
pub async fn pty_remember(app: AppHandle, shells: Vec<ShellRequest>) -> Result<(), String> {
    if shells.len() > MAX_SHELLS {
        return write_blocking(app, Vec::new()).await;
    }
    write_blocking(app, shells).await
}

async fn write_blocking(app: AppHandle, shells: Vec<ShellRequest>) -> Result<(), String> {
    crate::modules::fs::blocking(move || write(&file(&app)?, &shells)).await
}

/// Starts the remembered shells. ConPTY serializes every open behind one lock, so
/// Windows keeps starting them on request.
#[cfg(unix)]
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(path) = file(&app) else { return };
        let state = app.state::<super::PtyState>();
        let requests = read(&path);
        if requests.is_empty() {
            return;
        }
        let started: Vec<_> = requests
            .into_iter()
            .map(|request| (state.prewarmed.expect(request.clone()), request))
            .collect();
        for (ready, request) in started {
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                match super::open_local_shell(&app, &request) {
                    Ok(shell) => {
                        if let Err(shell) = ready.send(shell) {
                            shell.discard();
                        }
                    }
                    Err(error) => log::warn!("could not start a shell early: {error}"),
                }
            });
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(UNCLAIMED_AFTER).await;
            for shell in app.state::<super::PtyState>().prewarmed.take_unclaimed() {
                shell.discard();
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(pane_id: u32, cwd: &str) -> ShellRequest {
        ShellRequest {
            cols: 80,
            rows: 24,
            cwd: Some(cwd.into()),
            blocks: false,
            shell: None,
            pane_id,
            colors: None,
        }
    }

    #[tokio::test]
    async fn a_shell_is_claimed_once_and_only_by_the_request_it_was_started_for() {
        let prewarmed = Prewarmed::<u32>::default();
        assert!(prewarmed.expect(request(4, "/a")).send(1).is_ok());
        for other in [
            request(5, "/a"),
            request(4, "/b"),
            ShellRequest {
                blocks: true,
                ..request(4, "/a")
            },
            ShellRequest {
                shell: Some("/bin/bash".into()),
                ..request(4, "/a")
            },
        ] {
            assert!(prewarmed.claim(&other).await.is_none());
        }
        let resized = ShellRequest {
            cols: 120,
            ..request(4, "/a")
        };
        let (shell, started_with) = prewarmed.claim(&resized).await.unwrap();
        assert_eq!((shell, started_with.cols), (1, 80));
        assert!(prewarmed.claim(&resized).await.is_none());
    }

    #[tokio::test]
    async fn a_failed_start_falls_back_and_leftovers_are_returned() {
        let prewarmed = Prewarmed::<u32>::default();
        drop(prewarmed.expect(request(4, "/a")));
        assert!(prewarmed.claim(&request(4, "/a")).await.is_none());
        assert!(prewarmed.expect(request(5, "/a")).send(2).is_ok());
        assert_eq!(prewarmed.take_unclaimed(), vec![2]);
        assert!(prewarmed.claim(&request(5, "/a")).await.is_none());
    }

    #[test]
    fn the_file_round_trips_and_damage_reads_as_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        assert!(read(&path).is_empty());
        let shells = vec![request(4, "/a"), request(5, "/b")];
        write(&path, &shells).unwrap();
        assert_eq!(read(&path), shells);
        std::fs::write(&path, b"{not json").unwrap();
        assert!(read(&path).is_empty());
        write(&path, &vec![request(1, "/a"); MAX_SHELLS + 3]).unwrap();
        assert_eq!(read(&path).len(), MAX_SHELLS);
    }
}
