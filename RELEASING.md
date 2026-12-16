# jshow distribution

jshow is an independent AGPLv3 build. The original project's release profiles, signing credentials, update feeds and publishing workflows do not apply.

## Apple Silicon builds

The target is macOS 14 or later on Apple Silicon. Local development and release builds use native arm64 Node 24 and npm 11.21.3. A translated x64 Node process can cause the Electron installer and native module installers to choose different CPU architectures. Use a fresh checkout in a native terminal.

- Install the Apple Command Line Tools with the macOS 15 SDK or newer. The app checks availability before using the macOS 15 sRGB API.
- Install CMake and pkg-config. The FFmpeg build uses a fixed PATH including `/opt/homebrew/bin` and `/usr/local/bin`. The standard Apple Silicon installation from `brew install cmake pkgconf` works there.
- The renderer needs Rust 1.85 or newer. For packaging, use a toolchain with `share/doc/rust/COPYRIGHT-library.html` and the accompanying licenses. The tested version is Rust 1.100.0 with `rustup component add rust-docs`.

Before installing, check `node -p process.arch` for `arm64`, `npm --version` and `xcrun --sdk macosx --show-sdk-version`. To select the standalone tools for this shell, use `export DEVELOPER_DIR=/Library/Developer/CommandLineTools` if installed.

```sh
export JSHOW_ARCH=arm64 WHISPER_RUNTIME_ARCHS=arm64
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
