# Contributing to ClickVideo (`click-video`)

ClickVideo (`v1.0.0`) keeps zero runtime npm dependencies at the repository root while organizing specialized capabilities into isolated workspaces (`packages/engine`, `packages/studio-app`, `mcp`, `apps/extension`, `apps/desktop`).

## Setup

```bash
git clone https://github.com/youbilin/click-video.git
cd click-video

npm ci --prefix mcp
npm ci --prefix packages/engine
npm ci --prefix packages/studio-app

npm run check
node scripts/test.mjs --test-concurrency=1
```

To test the Chrome MV3 extension locally:

1. Build unpacked assets: `node scripts/build-ext.mjs`
2. Open `chrome://extensions/` -> enable **Developer mode** -> **Load unpacked** -> select `dist/ext/`.

## Ground Rules

1. **Zero Root Dependencies**: Root `package.json` must remain `dependencies: {}`, `devDependencies: {}`.
2. **Pure Core Modules**: `packages/core/` and `packages/studio/` (except `adapter.js`) must contain zero `chrome.*` references and run cleanly under Node.js.
3. **Minimal Extension Permissions**: `apps/extension/manifest.json` stays limited to `activeTab`, `storage`, `scripting`, `unlimitedStorage` with zero `host_permissions` or `<all_urls>`.
4. **Destructive Redaction**: Pixel redaction in `packages/core/pii-redactor.js` must physically rewrite image buffers before encoding; never swap it for CSS blur overlays.
5. **12-Tool MCP v3 & 5-Skill Parity**: Keep `V3_TOOLS` in `mcp/v3-tools.mjs` aligned 1:1 with `docs/MCP.md`, and keep `packages/visual-skills/skills/` synced via `npm run install:skills`.

## Building & Verification

```bash
npm run check
node scripts/test.mjs --test-concurrency=1
npm --prefix packages/studio-app run check
npm --prefix packages/studio-app run build
node scripts/build-desktop-web.mjs
node scripts/package.mjs
node scripts/desktop.mjs test --locked
```

## Commit Style

Use imperative conventional commits: `feat(scope): summary`, `fix(scope): summary`, `docs(scope): summary`, `chore(scope): summary`.
