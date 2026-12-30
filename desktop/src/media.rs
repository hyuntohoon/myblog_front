//! Tells the page when Spotify on this PC changes track or play state.
//!
//! Windows' media controls report that at once, but know no Spotify track id. So the
//! page gets a signal without a payload and asks Spotify itself; the title read here
//! only tells a real change from a repeat and never leaves this file.

use std::sync::mpsc::{channel, Sender};
use tauri::WebviewWindow;
use windows::core::Result;
use windows::Foundation::TypedEventHandler;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
};

/// The page listens for this event name (`PLAYBACK_SIGNAL_EVENT` in session.ts).
const SIGNAL: &str = "window.dispatchEvent(new Event('buckit:media-changed'))";

enum Wake {
    /// A media app opened or closed: look for Spotify again.
    Sessions,
    Media,
}

/// Title, artist and play state.
type Playing = (String, String, i32);

/// Without the media controls the page keeps its own regular check.
pub fn watch(window: WebviewWindow) {
    std::thread::spawn(move || {
        let _ = run(&window);
    });
}

fn run(window: &WebviewWindow) -> Result<()> {
    let (wake, woken) = channel();
    let manager = Manager::RequestAsync()?.join()?;
    let sessions = wake.clone();
    manager.SessionsChanged(&TypedEventHandler::new(move |_, _| {
        let _ = sessions.send(Wake::Sessions);
        Ok(())
    }))?;

    let mut spotify = subscribe(&manager, &wake);
    let mut last = spotify.as_ref().and_then(playing);
    // Never ends: `wake` lives as long as this loop does.
    while let Ok(reason) = woken.recv() {
        if matches!(reason, Wake::Sessions) {
            spotify = subscribe(&manager, &wake);
        }
        let now = match &spotify {
            // Between two tracks the title is briefly unreadable; the next event has it.
            Some(session) => match playing(session) {
                Some(now) => Some(now),
                None => continue,
            },
            None => None,
        };
        if now != last {
            last = now;
            let _ = window.eval(SIGNAL);
        }
    }
    Ok(())
}

/// Spotify's session, if it is open. Dropping the previous one ends its events.
fn subscribe(manager: &Manager, wake: &Sender<Wake>) -> Option<Session> {
    let session = manager.GetSessions().ok()?.into_iter().find(is_spotify)?;
    let media = wake.clone();
    let state = wake.clone();
    session
        .MediaPropertiesChanged(&TypedEventHandler::new(move |_, _| {
            let _ = media.send(Wake::Media);
            Ok(())
        }))
        .ok()?;
    session
        .PlaybackInfoChanged(&TypedEventHandler::new(move |_, _| {
            let _ = state.send(Wake::Media);
            Ok(())
        }))
        .ok()?;
    Some(session)
}

/// "Spotify.exe", or "SpotifyAB.SpotifyMusic_…!Spotify" from the Microsoft Store.
fn is_spotify(session: &Session) -> bool {
    session
        .SourceAppUserModelId()
        .is_ok_and(|id| id.to_string().to_lowercase().contains("spotify"))
}

fn playing(session: &Session) -> Option<Playing> {
    let media = session.TryGetMediaPropertiesAsync().ok()?.join().ok()?;
    let title = media.Title().ok()?.to_string();
    if title.is_empty() {
        return None;
    }
    let state = session.GetPlaybackInfo().ok()?.PlaybackStatus().ok()?.0;
    Some((title, media.Artist().ok()?.to_string(), state))
}
