Native runtime notice provenance

sherpa-onnx-node and its platform packages are installed at version 2.0.1.
The npm registry metadata records gitHead af2d8d81dbfa61c4cea4c568da78f3982edca005
for sherpa-onnx-node and sherpa-onnx-darwin-arm64. The Apache-2.0 license here is
copied verbatim from:
https://raw.githubusercontent.com/csukuangfj/sherpa-onnx/af2d8d81dbfa61c4cea4c568da78f3982edca005/LICENSE

The pinned sherpa-onnx source's cmake/onnxruntime-{osx-arm64,osx-x86_64,win-x64,
linux-x86_64}.cmake files select ONNX Runtime 1.28.2. Its MIT license and upstream
third-party notices are copied verbatim from:
https://raw.githubusercontent.com/microsoft/onnxruntime/v1.28.2/LICENSE
https://raw.githubusercontent.com/microsoft/onnxruntime/v1.28.2/ThirdPartyNotices.txt

These files supplement the legal files present in installed npm packages; they
do not claim every optional native feature or alternative runtime build is
covered. Review and update this provenance when changing sherpa-onnx versions
or using a custom build. Caption model weights are downloaded separately; their
attribution and license links are in the project's THIRD_PARTY_NOTICES.md.

The Apple Silicon whisper-cli is built from whisper.cpp v1.8.4. The MIT
license in whisper.cpp/LICENSE is copied verbatim from the source archive.
https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.8.4.tar.gz
SHA-256 b26f30e52c095ccb75da40b168437736605eb280de57381887bf9e2b65f31e66

For the Apple Silicon renderer, mac-arm64.json lists the Rust compiler, the
locked crates, the code hashes and the notice files under rust/. The standard
library notices are from the same toolchain used to compile jshow-render.

The Whisper build pins the upstream revision to
9386f239401074690479731c1e41683fbbeac557. Its CPU and Metal backends include
a YaRN adaptation. LICENSE-YaRN is the original MIT license from
https://github.com/jquesnelle/yarn/blob/995db5b575e75230b3384d658f8b944c9662f775/LICENSE
The audio decoder notices are the MIT terms from examples/stb_vorbis.c
(alternative A) and the MIT No Attribution terms from examples/miniaudio.h
(alternative 2) in the verified archive. The four notice digests are pinned
in scripts/whisper-source.mjs, including for reuse of cached binaries.
