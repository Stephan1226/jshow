# jshow distribution

jshow is an independent AGPLv3 build. The original project's release profiles, signing credentials, update feeds and publishing workflows do not apply.

For local macOS development use Node 24, npm, Xcode Command Line Tools, pkg-config, CMake and Rust. Run `npm ci`, then `npm run dev`. The first install builds the recording helpers and FFmpeg and may take several minutes. Run `npm run typecheck` and `npm test` before packaging.

Only publish a clean, tested revision. Include the corresponding source, build and install instructions, [license](LICENSE.md), [notices](THIRD_PARTY_NOTICES.md), and [FFmpeg source archives](docs/ffmpeg-distribution.md) with the release. Include the exact source revision in the package. Never point a jshow release at an upstream installer or checkout.
