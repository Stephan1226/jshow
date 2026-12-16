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

## Create the local release

From a fresh, clean Git checkout at the version to distribute, run the following commands. Install the prerequisites above first.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run release:mac
```

The command builds the native tools and renderer, checks types and translations, runs the desktop smoke test and asks electron-builder to sign the bundle and nested executables with the ad hoc identity `-`. It disables identity discovery, notarization and publishing. This does not establish a verified publisher identity. Use a separate process for [Developer ID signing and Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

The build produces a single `release/<version>/` directory. Move an existing output directory aside before rebuilding the same version. The script verifies both the staged app and a fresh extraction of the ZIP with `codesign --verify --deep --strict`, checks the version, CPU architecture, helper list, license inventory, source revision and local paths, then compiles and tests the renderer from the source archive with an empty offline Cargo home.

For 3.0.0, publish all five files together on the [release page](https://github.com/Stephan1226/jshow/releases/tag/v3.0.0).

| File | Contents |
| --- | --- |
| `jshow-3.0.0-arm64.zip` | Signed `jshow.app` for Apple Silicon |
| `jshow-3.0.0-source.tar.gz` | Git tree at the revision in `GIT_REVISION`, Rust crates and offline Cargo configuration |
| `jshow-3.0.0-ffmpeg-sources.tar.gz` | Sources, licenses and build records copied from the verified app |
| `whisper.cpp-1.8.4.tar.gz` | Original verified CLI source archive |
| `SHA256SUMS.txt` | SHA-256 checksums of the four archives |

## Check the build before publishing

Run from the checkout with the prepared npm dependencies and the matching Apple Silicon tools. The online transcription test uses the installed macOS Yuna voice, synthesizes a Korean sentence and downloads Whisper Base into an isolated, temporary profile. The recording test exercises the production sample processing and writer using synthetic frames. It never grants recording permissions or captures the user's screen. Test real ScreenCaptureKit and microphone permissions separately on the target system.

```sh
npm test -- --maxWorkers=3 --testTimeout=30000
npm run smoke:recording
npm run smoke:captions
npm run smoke:metal-app
npm run smoke:metal-pointer
out=release/3.0.0
(cd "$out" && shasum -a 256 -c SHA256SUMS.txt)
scratch=$(mktemp -d)
ditto -x -k "$out/jshow-3.0.0-arm64.zip" "$scratch"
codesign --verify --deep --strict "$scratch/jshow.app"
app="$scratch/jshow.app/Contents/MacOS/jshow"
JSHOW_RELEASE_DIR="$scratch" npm run smoke:packaged-binaries
JSHOW_TEST_APP="$app" npm run smoke:transcription
JSHOW_BENCH_APP="$app" JSHOW_BENCH_MOTION=1 npm run benchmark:render
```

Tag the verified commit only. Verify each uploaded archive against the checksums, update `Casks/jshow.rb` in [homebrew-tap](https://github.com/Stephan1226/homebrew-tap) with the published ZIP's SHA-256 and test a fresh cask installation. Keep the matching source and license files publicly accessible alongside the app. App update checks use the latest stable GitHub release in `Stephan1226/jshow`.

## Rebuild from a source archive

Extract `jshow-3.0.0-source.tar.gz`, then follow the development steps above from its root. Cargo resolves bundled dependencies without the registry. Node packages and Electron still require their usual downloads. To reuse the published native inputs, place the verified Whisper archive at `.tmp/whisper-runtime/v1.8.4.tar.gz`. The FFmpeg builder checks `~/Library/Caches/jshow/ffmpeg-source/<MAC_BUILD_ID>/<sha256>-<name>` before downloading each archive. Use the names and SHA-256 values in [the builder](scripts/build-redistributable-ffmpeg.mjs). Build the editor with `npx --no-install vite build`, normalize it with `npm run normalize:electron-main-cjs` and run the app with `npx --no-install electron .`.

The publication command requires Git metadata. To regenerate a release directory, check out the exact public Git commit in `GIT_REVISION` and use the local release procedure.
