[Rasto](../README.md) › [Docs](../README.md#docs)

# Platform notes

| | macOS | Windows | Linux |
|---|---|---|---|
| Download | the `.dmg` (Apple silicon only) | the installer `.exe` | the `.AppImage` |
| First launch | blocked once: right-click Rasto → **Open** → **Open** (or System Settings → Privacy & Security → **Open Anyway**) | SmartScreen may warn: **More info** → **Run anyway** | `chmod +x` the file, then run it |
| Permission | **Screen Recording**, asked at the first recording (step ② links to the setting); allow it, then quit and reopen Rasto | none | none |
| HUD kept out of the video | yes | yes | no: record a window, not the whole screen |
| Window recording | yes | yes | under Wayland a window can give no picture; Rasto says so within a few seconds, and a [browser tab](browser.md#tab-and-headless-recording) works instead |
| Saved credentials | Keychain | the system's encrypted storage | needs a secret service (GNOME Keyring, KWallet) |
| User-data folder | `~/Library/Application Support/Rasto` | `%APPDATA%\Rasto` | `~/.config/Rasto` |

The builds are not signed with a paid developer certificate, which is why macOS and Windows warn once. There is no
Intel Mac build; on an Intel Mac, [run from source](development.md#run-from-source).

The hotkeys are global, so they work while your browser has focus (see [Hotkeys](using-rasto.md#hotkeys)). Headless
recording on a Linux server still needs a display server for Rasto itself: run it under `xvfb-run`.
