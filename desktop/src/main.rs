#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod media;

use tauri::{webview::PageLoadEvent, Manager, PhysicalSize, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_window_state::StateFlags;

const DEFAULT_URL: &str = "https://www.ratemymusic.blog/mini/";

// An always-on-top window around the web app's /mini/ page. The site gets the
// window controls in capabilities/mini.json and nothing else.
// The size is remembered as the OUTER size: removing the title bar keeps it, while
// the inner size grows by the bar and would creep up on every run.
fn size_file(window: &WebviewWindow) -> Option<std::path::PathBuf> {
    Some(window.app_handle().path().app_config_dir().ok()?.join("outer-size"))
}

fn save_size(window: &WebviewWindow) {
    if window.is_maximized().unwrap_or(true) || window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Some(file), Ok(size)) = (size_file(window), window.outer_size()) else {
        return;
    };
    let _ = file.parent().map(std::fs::create_dir_all);
    let _ = std::fs::write(file, format!("{} {}", size.width, size.height));
}

fn restore_size(window: &WebviewWindow) -> Option<()> {
    let saved = std::fs::read_to_string(size_file(window)?).ok()?;
    let (width, height) = saved.split_once(' ')?;
    let (width, height): (u32, u32) = (width.parse().ok()?, height.parse().ok()?);
    // set_size takes the inner size; the window still has its title bar here.
    let outer = window.outer_size().ok()?;
    let inner = window.inner_size().ok()?;
    let size = PhysicalSize::new(
        width.saturating_sub(outer.width - inner.width),
        height.saturating_sub(outer.height - inner.height),
    );
    window.set_size(size).ok()
}

fn main() {
    // BUCKIT_MINI_URL points the window at a local dev server.
    let url = std::env::var("BUCKIT_MINI_URL").unwrap_or_else(|_| DEFAULT_URL.into());
    let url = url.parse().expect("BUCKIT_MINI_URL is not a URL");

    tauri::Builder::default()
        // Remembers the position between runs (the size is handled above).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // A remembered "no title bar" must not apply before the page draws its own.
                .with_state_flags(StateFlags::all() & !StateFlags::DECORATIONS & !StateFlags::SIZE)
                .build(),
        )
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Buckit")
                .inner_size(360.0, 640.0)
                .min_inner_size(260.0, 90.0)
                .always_on_top(true)
                // Every navigation starts with the native title bar; the page
                // removes it once its own is on screen.
                .on_page_load(|window, payload| {
                    if payload.event() == PageLoadEvent::Started {
                        let _ = window.set_decorations(true);
                    }
                })
                .build()?;
            restore_size(&window);
            media::watch(window.clone());
            let closing = window.clone();
            window.on_window_event(move |event| {
                if matches!(event, WindowEvent::CloseRequested { .. }) {
                    save_size(&closing);
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run");
}
