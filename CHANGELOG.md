# Changelog

## 0.3.7 — 2026-12-04

- The English and Chinese READMEs now show side-by-side demos of chat and file transfer, and of controlling a remote Mac.

## 0.3.6 — 2026-12-04

- List devices with `lanfly devices` and send a file with `lanfly send <file> --to <peerId>`. Both commands support `--json`.
- Local agents can use MCP to list devices in the room, send messages and files, and check file transfer progress.

## 0.3.5 — 2026-12-04

- Send multiple files at once with the desktop file picker. When sending to a phone, you can close the sender’s page and the phone can still download until the invitation expires.
- Open a received file or its folder directly from the chat. Click a received image to view it full size, or copy it with one click.
- Rename your device or another device in the room. Everyone in the room sees the new name, and it persists after restart.
- In fullscreen remote desktop, move the pointer to the upper-right corner to show the toolbar. Opening the zoom menu keeps the other controls in place.

## 0.3.4 — 2026-11-24

- The fullscreen toolbar now sits vertically in the upper-right corner. It expands when the pointer approaches the right edge and leaves a floating arrow when collapsed.
- Drag-to-pan mode pins the fullscreen toolbar. When zoomed in, scroll horizontally or vertically over the pan button to move the view, even with drag-to-pan mode off.
- The pan button tooltip reflects the current zoom and pan settings.

## 0.3.3 — 2026-11-24

- Reduced remote desktop latency by tuning capture, encoding, transmission, and playback buffering.
- Added a choice of 30 or 60 FPS, with 30 FPS as the default.
- Before connecting, remote desktop checks keyboard and mouse permissions on the controller, plus screen recording and input control permissions on the controlled device. Missing permissions block the connection and trigger a prompt. Screen-sharing-only sessions are unsupported.
- When connecting by IP, chat and file transfer remain available. The remote desktop and keyboard/mouse sharing controls are hidden and disabled.
- Combined the remote desktop title, status, and toolbar. The desktop fills the window by default, with shorter prompts and better alignment for dropdown arrows and icons.
- The red close button ends the session and closes the remote desktop window. The controlled device can end the session from its main interface without opening a separate window.
- On the controller, Esc exits fullscreen and keeps the session running. In windowed mode, Esc is forwarded to the remote device.

## 0.3.0 - 2026-11-11

- Added remote desktop support.

## 0.2.0 — 2026-11-10

- Added keyboard and mouse sharing between two single-display Macs. Pair the devices and configure their screen positions in the WebUI.

## 0.1.1 — 2026-11-09

- Added automatic LAN device discovery, chat, and image and file transfers in the browser.
