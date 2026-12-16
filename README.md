# ClickMotion + CVCap

ClickMotion runs as an ES module CLI and an MCP server. It can compose and render without a desktop recorder. The SDK in [packages/cvcap](packages/cvcap) owns the shared format, browser worker and Rust codecs.

Use Node 20.19+ and Rust with the wasm32-unknown-unknown target. Put FFmpeg and FFprobe on PATH. Install a compatible Chromium browser for rendering.

~~~sh
npm ci --prefix packages/cvcap
npm ci --prefix apps/motion-engine
node apps/motion-engine/node_modules/playwright/cli.js install chromium
npm run build
npm run motion:doctor
npm test
npm run test:rust:cvcap
~~~

For an offline build, populate the npm, Cargo and browser caches ahead of time. Use npm ci --offline and CARGO_NET_OFFLINE=true. The build checks source files and the pinned SDK, then runs the JS application directly from source. No desktop application build is required.

Run **node apps/motion-engine/src/cli.mjs tools** to list the current tools. Start the stdio server with **npm run --silent mcp**. See [Motion workflows](skills/clickmotion-v3/SKILL.md), [MP4 editing](skills/clickmotion-v3/references/media.md) and [optional shot list handoff](skills/clickcapture-shotlist/SKILL.md).

The historical [format description](docs/v2/CVCAP_PROTOCOL.md) covers the original encoding. Check [schemas](packages/cvcap/schemas), [fixtures](packages/cvcap/fixtures) and [codec tests](tests/v3-cvcap-codecs.test.mjs) for current capabilities. Existing zooms, lock flags, suppression ranges and focus points travel with the recipe. Rust plan_smart_zooms keeps its signature and now uses basic clustering while excluding password targets. Authors can set their own zooms before finalization. Regenerating a recipe can produce a different camera path from a previous release.

Use cvcap.lock.json to compare reviewed SDK inputs byte for byte. [License scope](LICENSING.md) covers Motion (MPL-2.0), CVCap (Apache-2.0), [historical MIT code](licenses/MIT-legacy.txt) and [audio credits](apps/motion-engine/assets/audio/README.md).

## Moving from ClickVideo

This repository now maintains ClickMotion and CVCap. The last combined tree is [1b803df](https://github.com/youbilin/ClickMotion/tree/1b803df1fab913695eb9d82f640931176a371300). The archive/v1 branch is preserved. Keep existing projects and local changes backed up before switching. Use a separate checkout if you still need the previous desktop build.

~~~sh
git remote set-url origin https://github.com/youbilin/ClickMotion.git
~~~

Install from source using the commands above. Existing MP4 footage can be edited without a recorder. Package publication remains disabled.
