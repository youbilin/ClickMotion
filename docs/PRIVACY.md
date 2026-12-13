# ClickVideo Privacy & Security Specification (`v1.0.0`)

ClickVideo is designed so recordings, credentials, AI renders, and published artifacts remain strictly under local control.

---

## 1. Zero-Leakage Capture & Redaction Pipeline

### Two-Layer Destructive Redaction
Unlike CSS overlay tools (`backdrop-filter`) whose hidden pixels remain intact inside exported files, ClickVideo rewrites source bytes before encoding:
1. **Text & Metadata Redaction (`packages/core/privacy-metadata.js`)**: Automatically sanitizes URLs (stripping query strings, fragments, and embedded credentials), visible DOM snippets, step labels, desktop window/control titles, keystrokes, and `reviewNotes` before saving public artifacts or snapshots.
2. **Pixel Redaction (`packages/core/pii-redactor.js`)**: Rewrites RGBA pixel buffers (`blur`, `pixelate`, or `solid` fill) **prior to** WebP/MP4/HTML encoding so original private pixels do not exist inside exported bytes.

### Automatic PII Pattern Coverage
- Email addresses, bearer tokens, JWTs, API key shapes (`sk-...`, `ghp_...`, `AKIA...`), payment card digit patterns, phone numbers, SSN shapes, IPv4 addresses (redacted carefully without breaking `sceneFingerprint` determinism), and full bounding boxes of password/email/tel/credit-card form fields.
- Manual Studio canvas overlay lets creators drag, resize, or Shift+draw pixel redaction boxes directly over non-DOM content (`<canvas>`, cross-origin `<iframe>`, avatars).

### `public-site` vs `authenticated` Web Capture
- `public-site`: ideal for open websites and documentation; preserves public repo/site context cleanly while redacting secret-shaped strings.
- `authenticated`: isolates browser auth profiles locally (`auth-store.mjs`) and applies stricter metadata and PII scrubbing.

---

## 2. Chrome Extension (MV3) Security Model

- **Minimal Permission Budget**: Only `activeTab`, `storage`, `scripting`, and `unlimitedStorage` in `apps/extension/manifest.json`.
- **No `<all_urls>` or `host_permissions`**: Verified automatically by `scripts/check.mjs` and `tests/core.test.js`.
- **Zero Remote Code / Analytics**: No external CDNs, remote fonts, or telemetry beacons. Recording state lives in `chrome.storage.session`; WebP frames and sessions reside locally in IndexedDB `clickdemo_db`.

---

## 3. Credential Isolation & Loopback Bridge

- **OS Credential Vault (`packages/engine/config/index.mjs`)**: API keys (DashScope/Bailian, OpenAI-compatible TTS/ASR/Image) are stored in the OS vault (Windows DPAPI / platform keystore) and referenced internally by `secretRef`. Plain secret keys in `app-config.json` are rejected by `rejectPlainSecrets()`, and `secretRef` is stripped from public MCP, Studio, and Doctor payloads.
- **Authenticated Loopback Bridge (`packages/engine/bridge/index.mjs`)**: Binds strictly to `127.0.0.1` with random `cv_loc_*` bearer tokens, strict origin checking (`tauri://`, loopback port, paired extension origins), one-use WebSocket tickets, per-session capability URLs for stage preview (`asset-host.mjs`), and restrictive `Content-Security-Policy` headers.
- **Windows Desktop (`apps/desktop/src-tauri/`)**: Runs Windows Graphics Capture (WGC), local Windows OCR, and hidden-from-capture teleprompter overlays with hardened Tauri v2 capabilities and updater signatures bound strictly to the announced app version (`v1.0.0`).
