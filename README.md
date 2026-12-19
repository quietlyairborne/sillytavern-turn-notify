# SillyTavern Turn Notify

A lightweight, zero-backend **SillyTavern UI extension** that sends a browser notification (`Model finished a turn`) when the model completes a reply while you are away from the SillyTavern page.

## Features

- **Pure UI extension** — zero server plugins or `config.yaml` edits required.
- **Smart turn filtering** — notifies on completed assistant replies (normal, swipe, continue, group chat turns) while ignoring quiet background prompts, dry runs, impersonate drafts, greetings, slash commands, API errors, and manually stopped generations.
- **Away-only alerts** — defaults to **Tab is hidden only** (`document.hidden`), with an option for **Tab is hidden or window is unfocused** (`document.hidden || !document.hasFocus()`).
- **Privacy modes** — defaults to **Discreet** (`SillyTavern — Model finished a turn`), with options for **Character name only** or **Character name + sanitized message preview** (automatically strips `<think>`/`<reasoning>` blocks, HTML, and Markdown).
- **Desktop & Android Chrome ready** — registers a scoped Service Worker (`sw.js`) for Android `showNotification()` compatibility and click-to-focus tab switching, with automatic fallback to the Window `Notification` API.
- **Auto-dismiss on return** — clears unread turn notifications automatically when you switch back to SillyTavern.

## Installation

### Option 1: SillyTavern Extension Installer (Git URL)
1. Push this `sillytavern-turn-notify/` directory to a Git repository.
2. In SillyTavern, open **Extensions** → **Install extension**.
3. Paste your repository URL and install.

### Option 2: Manual Local Install
Copy the `sillytavern-turn-notify/` folder into your SillyTavern extensions directory:
- All users: `<SillyTavern>/public/scripts/extensions/third-party/sillytavern-turn-notify/`
- Single user: `<SillyTavern>/data/<user>/extensions/sillytavern-turn-notify/`

Reload SillyTavern, open **Extensions → Turn Notify**, and click **Enable Browser Notifications**.

## Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| **Enable browser notifications** | `On` | Master toggle (automatically requests permission if not yet granted). |
| **Privacy level** | `Discreet` | `Discreet`, `Character name only`, or `Character name + message preview`. |
| **Notification prompt text** | `Model finished a turn` | Body text used in Discreet and Character modes (and fallback for empty previews). |
| **Notify when** | `Tab is hidden only` | `Tab is hidden only` or `Tab is hidden or window is unfocused`. |
| **Auto-dismiss on return** | `On` | Closes active alerts when the SillyTavern tab is visible and focused. Uncovering its window alone keeps alerts available. |
| **Silent notification** | `Off` | Passes `silent: true` to suppress OS notification sound. |

> **Deliberate exclusion:** Impersonate generations (`type === 'impersonate'`) are intentionally excluded so notifications only fire for assistant chat replies.

## Missing banners during fullscreen video

Choose **Test in 10s**, switch to YouTube and enter fullscreen. The test checks **Notify when** at the end of the delay and omits character names and chat text. The instant **Send Test Notification** button skips the away check.

- **Test skipped** means Turn Notify didn't send the alert. With separate windows or monitors, SillyTavern can remain visible while you watch a video. Choose **Tab is hidden or window is unfocused** in that case.
- **Test sent to the browser** means the browser accepted the request. The operating system decides whether to show a banner. On Windows 11, press **Win + N** before returning to SillyTavern to check Notification Center while the alert is still there.

For banners over fullscreen video on Windows 11, open **Settings → System → Notifications → Turn on do not disturb automatically**. Uncheck **When using an app in full-screen mode**. This affects all apps. Under your browser's notification settings, also check **Show notification banners**. The [fullscreen rule can hide even priority banners](https://learn.microsoft.com/en-us/windows/configuration/windows-backup/catalog), so adding the browser to the priority list alone may have no effect.

If you prefer to keep [Windows Do Not Disturb](https://support.microsoft.com/en-us/windows/experience/notifications-and-do-not-disturb-in-windows) enabled, SillyTavern's **Message Sound** and **Background Sound Only** can play a separate audio cue from the tab.

## Browser Support & Requirements

Browsers restrict the Notifications API and Service Workers to **secure contexts** (`https://`, `http://localhost`, or `http://127.0.0.1`).

| Environment | Support | Notes |
| :--- | :--- | :--- |
| Desktop Chrome / Edge / Brave (`localhost` or HTTPS) | Full | Scoped SW + click-to-focus + auto-dismiss. |
| Desktop Firefox (`localhost` or HTTPS) | Full | Scoped SW (automatic Window API fallback in Private Browsing). |
| Desktop Safari (macOS 16+, `localhost` or HTTPS) | Full | Grant permission via the settings button. |
| Android Chrome / Edge / Firefox (HTTPS) | Supported | Uses scoped SW `showNotification()` while the background tab stays alive. |
| Plain HTTP LAN IP (e.g. `http://192.168.x.x:8000`) | Blocked by browser | Enable HTTPS (e.g., Tailscale HTTPS, reverse proxy, or SillyTavern `--ssl`). |
| iOS / iPadOS Safari | Unsupported | Apple requires a Home Screen PWA plus server-side VAPID Web Push. |

## Running Unit Tests

Requires Node.js 18+ (no `npm install` needed):

```bash
node --test tests/turn-notify.test.mjs
```
