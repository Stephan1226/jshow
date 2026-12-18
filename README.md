<p align="center"><img src="./public/app-icons/jshow-256.png" width="126" alt="jshow"></p>

# jshow · just showing

녹화한 화면을 내 컴퓨터에서 편집해 설명 영상으로 만드는 데스크톱 앱입니다. 마우스 움직임에 맞춰 화면을 확대하고, 배경과 주석을 넣고, 자막을 편집할 수 있습니다.

**3.0.1** · Apple Silicon · macOS 14 Sonoma 이상 · [첫 영상 만들기](docs/start-ko.md) · [릴리스와 소스](https://github.com/Stephan1226/jshow/releases/tag/v3.0.1)

![jshow에서 한국어 자막과 확대 구간을 편집하는 화면](docs/images/editor-ko.png)

## 설치

Homebrew는 아래 명령을 실행할 때 jshow 항목을 자동으로 신뢰할 수 있습니다. 먼저 [설치 스크립트](https://github.com/Stephan1226/homebrew-tap/blob/main/Casks/jshow.rb)를 확인하고 신뢰하는 경우에만 실행하세요.

```sh
brew install --cask stephan1226/tap/jshow
```

`untrusted tap` 오류가 나면 이 앱에만 신뢰를 허용한 뒤 다시 설치하세요.

```sh
brew trust --cask stephan1226/tap/jshow
brew install --cask stephan1226/tap/jshow
```

Homebrew로 이미 jshow를 설치했다면 다음 명령으로 업데이트합니다.

```sh
brew upgrade --cask stephan1226/tap/jshow
```

**첫 실행 주의** · [Homebrew 탭](https://github.com/Stephan1226/homebrew-tap)에서 제공하는 앱은 빌드할 때 자동으로 임시 서명(ad hoc)합니다. Apple Developer ID 서명과 공증은 받지 않았습니다. [가상 Mac에 설치한 3.0.1](https://github.com/Stephan1226/homebrew-tap/actions/runs/50195730316/attempts/2)은 Gatekeeper의 실행 허용 평가를 통과하지 못했습니다. 처음 열 때 macOS가 앱이나 내장 도구를 차단할 수 있습니다. [배포 파일과 체크섬](https://github.com/Stephan1226/jshow/releases/tag/v3.0.1)을 확인하고 출처를 신뢰하는 경우에만 [Apple의 앱별 열기 안내](https://support.apple.com/ko-kr/guide/mac-help/mh40616/mac)를 참고하세요.

## 녹화에서 내보내기까지

- 편집기 상단 **원본 보기**로 Finder에서 녹화 파일을 선택할 수 있습니다. 홈의 **녹화 폴더**는 저장 위치를 엽니다.
- **자막**에서 Whisper로 한국어 음성을 인식하거나 SRT·VTT를 가져옵니다. 오타를 한꺼번에 바꾸고 자막 전체의 시간을 조절할 수 있습니다.
- **자막 → 고급 설정 → 글꼴**에서 내장 글꼴, 시스템 글꼴 또는 직접 등록한 Google Fonts를 선택합니다. [글꼴 선택 방법](docs/start-ko.md#자막-글꼴-고르기)을 확인하세요.
- **다른 앱에서도 자막을 수정하려면** 편집 후 남은 구간의 자막 표시를 켜고 MP4에서 **영상에 자막 합성**을 끄세요. 영상과 함께 SRT와 VTT를 저장합니다. 영상에 합성한 글자는 내보낸 파일에서 따로 끄거나 고칠 수 없습니다.
- Apple Silicon에서 지원되는 MP4는 Rust와 Metal로 합성합니다. 효과와 영상 형식에 따라 기존 경로를 자동으로 사용합니다. [측정 조건과 적용 범위](docs/start-ko.md#렌더링)를 확인하세요.

녹화·편집·내보내기와 음성 인식은 이 컴퓨터에서 실행합니다. 가입하거나 서버를 운영할 필요가 없습니다. GitHub의 업데이트 확인, Google Fonts, Hugging Face의 자막 모델 다운로드에는 인터넷을 사용합니다.

[개발 및 배포](RELEASING.md) · [macOS VM에서 E2E 실행](docs/macos-e2e.md) · [작업 및 검증 기록](docs/2026-12-16-jshow.md) · [로고 원본과 제작 기록](branding/README.md)

## 출처와 라이선스

jshow는 [Recordly](https://github.com/webadderallorg/Recordly)의 독립 포크입니다. 원본 Recordly의 제작자는 Young Yu Chen입니다. 원 개발사의 공식 배포판과 별도로 유지됩니다. 원본은 [OpenScreen](https://github.com/siddharthvaddem/openscreen)에서 시작했습니다.

Modified by the jshow contributors from 2026-12-16 through 2026-12-18. Copyright remains with the respective authors, including the Recordly and OpenScreen contributors. You may use, modify and redistribute jshow under the [GNU Affero General Public License version 3](LICENSE.md). This software comes without warranty. See the [upstream trademark policy](TRADEMARKS.md) and [third-party notices](THIRD_PARTY_NOTICES.md). The [release](https://github.com/Stephan1226/jshow/releases/tag/v3.0.1) includes corresponding source archives and build instructions.
