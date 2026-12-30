# Buckit Mini (Windows)

An always-on-top window showing the web app's `/mini/` page. Playback and lyrics
live in the web app; this folder only owns the window.

The window opens with the native title bar; the page removes it once its own is
drawn (`capabilities/mini.json` grants those window controls to the site).

When the Spotify app on this PC changes track or play state, `src/media.rs` hears it
from Windows and tells the page, which then asks Spotify at once. Spotify on a phone
is not visible to Windows; the page's own regular check covers that.

Needs Rust (MSVC) and the Visual Studio C++ build tools. WebView2 ships with Windows 11.

```powershell
cargo build --release
```

The program is `target/release/buckit-mini.exe`. To show a local dev server instead
of production, set `BUCKIT_MINI_URL` before starting it:

```powershell
$env:BUCKIT_MINI_URL = 'http://localhost:4321/mini/'
```
