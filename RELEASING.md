# jshow distribution

jshow is an independent AGPLv3 build. The original project's release profiles, signing credentials, update feeds and publishing workflows do not apply.

For local macOS development use Node 24, npm 11.21.3, Xcode Command Line Tools, pkg-config, CMake and Rust with its standard library notices. Start from a fresh checkout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
npm run rebuild:native
npm run install:ffmpeg
npm run build:platform-native-helpers
npm run build:render
npm run dev
```

The first build may take several minutes. Run `npm run typecheck` and `npm test` before packaging. Use `npx --yes npm@11.21.3 install --package-lock-only --ignore-scripts` when regenerating the lockfile. npm 11.6.2 can install the committed lock but removes two bundled WASI entries when rewriting it. Check the result with `npm ci --dry-run --ignore-scripts`.

Only publish a clean, tested revision. Include the corresponding source, build and install instructions, [license](LICENSE.md), [notices](THIRD_PARTY_NOTICES.md), and [FFmpeg source archives](docs/ffmpeg-distribution.md) with the release. Include the exact source revision in the package. Never point a jshow release at an upstream installer or checkout.
