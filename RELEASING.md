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

## Test on a separate Mac

Use the [manual macOS VM workflow](docs/macos-e2e.md) for desktop tests and packaging. Select the reviewed branch and the appropriate scope. The `package` job runs the release command and stores the five distribution files for one day. Match the job revision and archived `GIT_REVISION` to the intended commit and verify `SHA256SUMS.txt` before publishing.

The commands below that open app windows or run headed UI tests require an explicit opt-in on macOS. The VM sets it for its own job. Only on a dedicated test Mac, prefix each such command with `JSHOW_ALLOW_DESKTOP_TESTS=1`. Do not set it in your shell profile.

## Create a release on a dedicated Mac

From the clean Git commit to distribute, install the prerequisites above and run `npm run release:mac`. The command creates a temporary detached clone of that commit under `/private/tmp` and runs `npm ci --ignore-scripts --no-audit --no-fund` there. Dependencies, old bundles and ignored files from the caller's working directory stay out of the app. The build requires access to the npm registry and the verified upstream downloads on first use.

The command builds the native tools and renderer, checks types and translations, runs the desktop smoke test and asks electron-builder to sign the bundle and nested executables with the ad hoc identity `-`. It disables identity discovery, notarization and publishing. This does not establish a verified publisher identity. Use a separate process for [Developer ID signing and Apple notarization](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

The build produces a single `release/<version>/` directory. Move an existing output directory aside before rebuilding the same version. The script verifies both the staged app and a fresh extraction of the ZIP with `codesign --verify --deep --strict`, checks the version, CPU architecture, helper list, license inventory, source revision and local paths, then launches the extracted app to export a clip on both render paths. The same extracted executable exports a caption using Courier New, the bundled TikTok Sans, the preset default, and an unregistered family through both encoders. The check decodes all 60 frames of each MP4, compares letter shapes, and verifies 48 frames with text followed by 12 frames without it. These eight exports use a new profile and require no Google Fonts download. The separate `captions` suite covers a real online font, editing and restart. The release script also compiles and tests the renderer from the source archive with an empty offline Cargo home. The ZIP preserves executable modes and symbolic links. It omits AppleDouble sidecars and UID/GID metadata.

For a remote build, dispatch the [macOS VM workflow](docs/macos-e2e.md) with `suite=package` at the reviewed main commit. Verify the run’s repository, head SHA, event and successful conclusion before downloading `jshow-mac-<full commit SHA>`. The artifact expires after one day. Compare its checksums, the source archive’s `GIT_REVISION` and the app’s license manifest against the reviewed commit. Check the release assets again after upload. Run `suite=full` at the same commit to exercise desktop, recording, caption and rendering behavior. Run the independent speech suite after any speech changes.

For 3.0.1, publish all five files together on the [release page](https://github.com/Stephan1226/jshow/releases/tag/v3.0.1).

| File | Contents |
| --- | --- |
| `jshow-3.0.1-arm64.zip` | Signed `jshow.app` for Apple Silicon |
| `jshow-3.0.1-source.tar.gz` | Git tree at `GIT_REVISION`, Rust crates, offline Cargo configuration and uiohook-napi sources |
| `jshow-3.0.1-ffmpeg-sources.tar.gz` | Sources, licenses and build records copied from the verified app |
| `whisper.cpp-1.8.4.tar.gz` | Original verified CLI source archive |
| `SHA256SUMS.txt` | SHA-256 checksums of the four archives |

### Paths in prebuilt speech libraries

The hosted Mac shares a home directory name with the builders of three speech binaries. For `sherpa-onnx-darwin-arm64` 2.0.1 the release scan recognizes the exact package locations, project prefixes, occurrence counts, and Mach-O content digests in [the release script](scripts/release-mac.mjs). The digests exclude the signing metadata so that ad hoc signing can run. The scan checks path occurrences across the entire signed file and verifies the bundle signature separately.

When updating the dependency, verify the npm archive against the lockfile integrity field before reviewing its paths and regenerating the digests with [machoContentHash](scripts/macho-content-hash.mjs). Recheck the extracted signed ZIP and the source bundle.

## Compare export queue settings

`npm run benchmark:export-queues` starts each run with a fresh profile. Directory creation is outside the measured interval. The default synthetic input runs at 60 fps and the export runs at 30 fps. Set `JSHOW_BENCH_EXPORT_FPS` to change the input and `JSHOW_BENCH_EXPORT_OUTPUT_FPS` to select a 24, 30 or 60 fps export. The older `JSHOW_SMOKE_EXPORT_FPS` variable works when no benchmark output rate is specified.

## Check the build before publishing

The sRGB render benchmark requires macOS 15 or newer for the Metal path. The app itself supports macOS 14.

Run from the checkout with the prepared npm dependencies and the matching Apple Silicon tools. The online transcription test uses the macOS Yuna voice to synthesize a Korean sentence. The app and `npm run smoke:transcription` default to Whisper Base. The VM speech suite defaults to Small. Run `npm run smoke:transcription -- --whisper-small` on a dedicated test Mac to match it. Each run downloads the selected model into an isolated, temporary profile. Compare synthesized WAV hashes in the logs before assuming that samples from different runners are identical. The optional `--yuna-140` flag selects the slower speech fixture. See the [speech model comparison](docs/macos-e2e.md#음성-인식-검사-해석).

Run `JSHOW_TEST_MIC_TRACK=1 npm run smoke:transcription` for a video-only recording with a separate synthetic microphone file. The recording test exercises the production sample processing and writer using synthetic frames. It never grants recording permissions or captures the user's screen. Test real ScreenCaptureKit and microphone permissions separately on the target system.

The English timing test uses the macOS Daniel voice twice across two 30-second window boundaries. It checks the text, word timings and intervening silence in the saved project. By default it downloads Parakeet v3 (670 MB) to a temporary profile. To repeat the test offline, set `JSHOW_PARAKEET_SMOKE_MODEL` to the absolute path of a trusted, verified `parakeet-tdt-0.6b-v3-int8` directory from jshow. Five files, including the installation marker, are copied to an isolated profile. The original directory stays untouched.

`npm run smoke:caption-quit` includes the English timing test, then clicks Regenerate Captions. The test changes a caption, waits for a native decode to start, requests termination of the test process and checks that its callback returns before exit. It also verifies scratch cleanup and reopens the edited project from Home in a fresh process with the same profile. Use `npm run smoke:parakeet` to run only the timing checks.

For the standalone PCM test, set `JSHOW_PARAKEET_SMOKE_MODEL` as above. It is skipped unless both the directory and a mono PCM16 WAV at 16 kHz with speech across the three-second mark and a duration under nine seconds are supplied. Use Daniel to generate the same phrase as the editor check.

```sh
(
  set -e
  sample=$(mktemp -d)
  trap 'rm -f "$sample/english.wav" && rmdir "$sample"' EXIT
  say -v Daniel -r 155 --file-format=WAVE --data-format=LEI16@16000 \
    -o "$sample/english.wav" "Welcome to the screen recording. We can edit the video and add subtitles."
  JSHOW_PARAKEET_SMOKE_MODEL="${JSHOW_PARAKEET_SMOKE_MODEL:?set the verified model directory}" \
    JSHOW_PARAKEET_SMOKE_WAV="$sample/english.wav" npm test -- parakeet.integration --maxWorkers=1
)
```

Run the general checks and test the extracted app with the following commands.

```sh
npm test -- --maxWorkers=3 --testTimeout=30000
npm run smoke:recording
node scripts/smoke-recording.mjs --quit-before-ready
npm run smoke:reopen
npm run smoke:captions
npm run smoke:fonts
npm run smoke:caption-fonts
npm run smoke:metal-app
npm run smoke:metal-pointer
npm run smoke:metal-idle
npm run smoke:metal-captions
out=release/3.0.1
(cd "$out" && shasum -a 256 -c SHA256SUMS.txt)
scratch=$(mktemp -d)
ditto -x -k "$out/jshow-3.0.1-arm64.zip" "$scratch"
codesign --verify --deep --strict "$scratch/jshow.app"
app="$scratch/jshow.app/Contents/MacOS/jshow"
JSHOW_RELEASE_DIR="$scratch" npm run smoke:packaged-binaries
JSHOW_TEST_APP="$app" npm run smoke:transcription
JSHOW_TEST_APP="$app" npm run smoke:caption-quit
JSHOW_TEST_APP="$app" npm run smoke:metal-captions
JSHOW_BENCH_APP="$app" JSHOW_BENCH_CAPTIONS=1 npm run benchmark:render
JSHOW_BENCH_APP="$app" JSHOW_BENCH_MOTION=1 npm run benchmark:render
```

Tag the verified commit only. Verify each uploaded archive against the checksums, update `Casks/jshow.rb` in [homebrew-tap](https://github.com/Stephan1226/homebrew-tap) with the published ZIP's SHA-256 and test a fresh cask installation. Keep the matching source and license files publicly accessible alongside the app. App update checks use the latest stable GitHub release in `Stephan1226/jshow`.

### Homebrew verification

Use the [tap’s manual macOS check](https://github.com/Stephan1226/homebrew-tap/actions/workflows/jshow-install.yml) on the proposed cask commit and on the merged tap commit. It installs the published ZIP into a temporary directory, checks the archive and signature, compares its manifest with the release tag, assesses Gatekeeper and uninstalls the app. Record the Gatekeeper result separately. Installation can succeed even if first launch is blocked. The following procedure covers verification on a dedicated Mac.

Start on a Mac where Homebrew can use the active developer tools. A shell-scoped `DEVELOPER_DIR` used to compile jshow may be filtered by the Homebrew launcher. If needed, add the jshow tap with `brew tap stephan1226/tap`. Check its remote, commit, ZIP checksum and cask declaration before running this installation test. This example is for Homebrew 7 with [explicit cask trust](https://docs.brew.sh/Manpage#trust-options-target-). It uses temporary configuration and an isolated app directory. The Homebrew installation record is still shared. Use a test Mac with no existing jshow installation. Do not uninstall a user's copy.

```sh
(
  set -eu
  export HOMEBREW_NO_AUTO_UPDATE=1
  name=stephan1226/tap/jshow
  room=$(brew --caskroom)
  test -n "$room"
  for existing in "$room/jshow" /Applications/jshow.app "$HOME/Applications/jshow.app"; do
    test ! -e "$existing" && test ! -L "$existing" || exit 1
  done
  scratch=$(mktemp -d)
  scratch=$(cd "$scratch" && pwd -P)
  export XDG_CONFIG_HOME="$scratch/config"
  app="$scratch/Applications/jshow.app"
  started=false
  cleanup() {
    result=$?
    trap - EXIT
    if [ "$started" = true ] && [ -e "$room/jshow" ]; then
      brew info --cask --json=v2 "$name" > "$scratch/receipt.json" || exit 1
      node -e '
        const [file, target] = process.argv.slice(1);
        const { casks } = JSON.parse(require("node:fs").readFileSync(file));
        const [c] = casks;
        if (casks.length !== 1 || c.token !== "jshow" || c.tap !== "stephan1226/tap" ||
            !c.installed || c.artifacts.length !== 1 || c.artifacts[0].target !== target) {
          throw Error("Unexpected receipt, refusing to uninstall");
        }
      ' "$scratch/receipt.json" "$app" || exit 1
      brew uninstall --cask "$name" || exit 1
      test ! -e "$room/jshow"
    fi
    test ! -e "$app" || exit 1
    rm -rf -- "$scratch"
    exit "$result"
  }
  trap cleanup EXIT
  mkdir -p "$scratch/Applications" "$XDG_CONFIG_HOME"
  brew trust --cask "$name"
  brew info --cask "$name"
  started=true
  brew install --cask --appdir="$scratch/Applications" "$name"
  test -d "$app"
  brew list --cask --versions jshow
  codesign --verify --deep --strict "$app"
  xattr -p com.apple.quarantine "$app"
  spctl --assess --type execute --verbose=3 "$app" || echo "Gatekeeper did not approve this app"
)
```

The online font check uses a fresh, temporary profile and requests Fjalla One from Google Fonts. Test packaged helpers in the local release build before upload. Gatekeeper can also block helper processes in the quarantined app. Record the assessment separately from installation and file verification.

### First launch and trust

The automated check above removes the temporary app on exit and does not ask for permission to open it. For a separate first-launch check on a test Mac, install the cask again into its default application directory. Retain quarantine and run `codesign --verify --deep --strict /Applications/jshow.app` and `spctl --assess --type execute --verbose=3 /Applications/jshow.app` before opening it in Finder. Gatekeeper can reject this ad hoc build even though its signature is internally consistent. A successful command-line launch does not demonstrate first-launch approval. After inspecting the source and verifying the archive, a person who trusts the app can follow [Apple’s per-app procedure](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac). Keep the system security policy unchanged.

## Rebuild from a source archive

Extract `jshow-3.0.1-source.tar.gz`, then follow the development steps above from its root. Cargo resolves bundled dependencies without the registry. Node packages and Electron still require their usual downloads. To reuse the published native inputs, place the verified Whisper archive at `.tmp/whisper-runtime/v1.8.4.tar.gz`. The FFmpeg builder checks `~/Library/Caches/jshow/ffmpeg-source/<MAC_BUILD_ID>/<sha256>-<name>` before downloading each archive. Use the names and SHA-256 values in [the builder](scripts/build-redistributable-ffmpeg.mjs). Build the editor with `npx --no-install vite build`, normalize it with `npm run normalize:electron-main-cjs` and run the app with `npx --no-install electron .`.

The publication command requires Git metadata. To regenerate a release directory, check out the exact public Git commit in `GIT_REVISION` and use the local release procedure.

For the native input module, `vendor/uiohook-napi` in the source archive contains `binding.gyp`, the addon sources and its linked `libuiohook` sources and licenses. To rebuild a modified version, copy that directory's contents into `node_modules/uiohook-napi/` after installing dependencies, then run `npm run rebuild:native` and `npm run dev`. The active addon is `build/Release/uiohook_napi.node` under that package. To include changes in a distributable build, commit the modified dependency or a public fork and its matching lock entry first. The isolated release rebuilds the native module before signing.

## Background asset check

The prebuilt wallpaper set lives in `public/wallpapers`. To reproduce it after the development setup, install the Playwright Chromium build with `npx --no-install playwright install chromium`. Run `npm run build:wallpapers -- .tmp/wallpapers` and `npm run smoke:wallpapers -- .tmp/wallpapers`. Omit the directory argument only when deliberately regenerating the committed assets. Generation uses the bundled FFmpeg module and the canvas renderer in Chromium. The release checks every filename and SHA-256 against the [reviewed wallpaper manifest](branding/wallpapers.json), including eight paths used by older projects. Different encoders or rasterizers can produce different bytes, which will fail this check. Review new artwork and corresponding manifest changes together. The release reads and decodes each wallpaper from the extracted app, checks for duplicates, and compares the final transition of the motion loop with adjacent frames.
