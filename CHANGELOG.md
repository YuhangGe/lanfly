# Changelog

## 0.3.5 — 2026-12-04

- The local desktop WebUI now opens the system file picker and supports selecting multiple files. The local service streams files from disk to another computer or phone, skipping the upload from the browser to the local service. Phones can download while the invitation is valid, even after the sender closes the page.
- Completed file messages show “Saved” and include buttons to open the file or reveal it in its folder. Received images appear as thumbnails. Click a thumbnail to view the full-size image, or use the copy button to copy it to the clipboard.
- Rename your own device from the top bar or a peer from its device details. The renamed device saves its name in its own `data.json` and shares the change with peers in the room. Passing `--name` at startup overrides the saved name. Otherwise, the device uses its saved name, falling back to the system hostname on first use.
- Remote desktop now uses an icon-based zoom menu in both windowed and fullscreen modes. Move the pointer to the upper-right corner in fullscreen to reveal the toolbar. The zoom menu floats beside the controls. A pulsing dot indicates an active session on the controller, and the controlled device retains its end-session button.
- The server migrated from RPC to Fastify HTTP routes. SSE and WebSocket still deliver real-time updates, and both computer-to-computer and computer-to-phone file transfers stream end to end. Native WebRTC dependencies were updated to 0.21.2.
- Set a password for the cross-machine development tool on first use with `pnpm remote-test serve <password>`. Later starts reuse it. The controller passes the password as a command-line argument, can connect from a changing IP address, and can stop the receiver with `pnpm remote-test stop <password>`.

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
