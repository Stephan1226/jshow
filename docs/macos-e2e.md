# 작업 중인 Mac과 E2E 분리하기

[macOS E2E](https://github.com/Stephan1226/jshow/actions/workflows/macos-e2e.yml)에서 **Run workflow**를 선택한다. 검토한 브랜치와 그 커밋의 40자리 SHA, 아래 범위를 지정한다. 최초 등록 때는 GitHub의 수동 실행 규칙에 따라 워크플로가 기본 브랜치에 먼저 있어야 한다. 매 실행마다 [GitHub가 제공하는 별도 Apple Silicon VM](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)을 사용한다. `macos`의 기본값은 `macos-15`이고 필요하면 `macos-26`을 선택한다. 체크아웃 전에 커밋, 호스팅 환경, CPU 아키텍처와 실제 OS 주 버전이 일치하는지 확인한다. GitHub CLI에서도 같은 작업을 요청할 수 있다.

```sh
gh workflow run macos-e2e.yml -R Stephan1226/jshow --ref "$(git branch --show-current)" -f expected_sha="$(git rev-parse HEAD)" -f suite=desktop
gh run list -R Stephan1226/jshow --workflow macos-e2e.yml --limit 5
```

## 검사 범위

`ui`는 타입과 번역을 확인한 뒤 Vite와 Chromium으로 화면 동작을 검사한다. 데스크톱 API는 테스트 코드가 대신한다. Electron, Rust, Swift 빌드와 GPU 진단을 생략한다. GIF 최적화 검사는 FFmpeg와 FFprobe를 소스에서 빌드한다. 네이티브 동작을 변경했을 때는 해당 Electron 범위도 실행한다.

| 범위 | 확인하는 동작 |
| --- | --- |
| `desktop` | 앱 시작, 설정, 종료와 프로젝트 다시 열기 |
| `recording` | 합성 프레임의 표시 시각과 오디오 종료 시점, 녹화 시작 전 종료, 합성 영상 녹화, 일시 정지·재개, 원본 찾기, 자막 합성 및 분리, 커서 이미지 복구 |
| `captions` | 자막 편집·내보내기, 대용량 자막, 온라인 글꼴과 미리보기 |
| `render` | Rust 단위 검사, Metal 내보내기와 커서·자막 픽셀 검사 |
| `full` | 위 네 범위 |
| `ui` | `ui_spec`에 `tests/ui`의 검사 파일 이름 하나를 지정한다. 예를 들어 `-f suite=ui -f ui_spec=reveal-original`로 원본 찾기 화면을 확인한다. |
| `speech` | Yuna(속도 160)와 Daniel(속도 155) 음성으로 Whisper(`small` 또는 `base`)와 Parakeet v3 다운로드, 음성 인식, 편집과 종료 검사 |
| `package` | 서명한 ZIP을 풀어 두 렌더러로 내보내기, 자막 글꼴과 표시 프레임, 소스 묶음에서 오프라인 Rust 빌드 확인 |

- 인코더 검사가 필요한 경우 실행 요약의 Apple7 지원 여부와 하드웨어 H.264 세션 상태를 확인한다. 실제 Apple7 계열에서는 영상 크기와 일치하는 스레드 수를 쓴다. Apple7을 표시하지 않는 Apple Silicon 가상 GPU에서는 같은 커널에 고정 크기의 작업 그룹을 보내고 영상 범위를 벗어난 스레드는 제외한다. 장치 탐지만으로 Rust 경로의 성공을 판단할 수 없다. 실제 내보내기 검사가 통과했는지 로그를 확인한다.
- `recording`과 `full`은 해당 커밋에서 앱용으로 빌드한 FFprobe를 사용한다. 설치 중 이미 실행한 FFprobe를 녹화 검사에서 다시 호출해 버전과 소요 시간을 기록한다. 버전 확인과 파일별 검사에는 별도의 시간 제한이 있다. 각 제한은 해당 명령의 시작과 실행 전체에 적용된다. 이 도구가 필요 없는 PCM 검사에는 버전 확인 결과가 영향을 주지 않는다. 로컬 단위 검사는 FFmpeg 빌드 없이도 동작하도록 기본적으로 `ffprobe-static`을 사용한다.
- 같은 두 범위에서 Swift 녹화기에 합성 영상과 오디오를 함께 넣는다. 전체 화면과 창 영역 양쪽에서 촘촘히 들어온 프레임의 표시 순서, 정지 화면과 끝 프레임, 녹화 시작과 종료 시점의 오디오 차이를 실제 MP4에서 확인한다. 이어서 실행하는 Electron 녹화 검사는 오디오를 끈 합성 화면을 사용한다.
- `recording`과 `full`은 일반 녹화 검사가 끝나면 별도 테스트 프로필로 한 번 더 녹화한다. 두 번째 검사에서만 편집기의 기본 화살표 이미지를 처음 읽을 때 오류를 발생시킨다. 내보내기 전까지 한 번, 자막 합성·분리 MP4 두 개를 만든 후까지 합계 두 번만 읽어야 한다. 두 영상의 Rust·Metal 사용 여부와 커서가 보이다가 사라질 때의 픽셀 차이도 확인한다. `ui`의 `cursor-recovery`는 별도로 일시 오류, 시간 초과, 지속 오류를 검사한다.
- 실행 요약의 커밋이 PR의 최종 커밋인지 확인한다. PR에 링크, 검사 범위, 실패나 미검증 항목을 남긴다. 수동 실행만 가능하며 푸시·PR·예약 실행 트리거는 없다.
- 실행 권한이 있는 사람이 코드를 검토한 브랜치에서 실행한다. 작업 권한은 저장소 읽기로 제한하고 체크아웃에 인증 정보를 남기지 않는다. 개인 녹화나 실제 장치가 필요 없다. 합성 프레임으로 검증할 수 없는 실제 화면·마이크·카메라 권한은 별도 장치에서 확인한다.
- 일반 검사는 테스트 자료와 브라우저 추적 파일을 업로드하지 않는다. 공개 저장소의 실행 로그는 공개된다. `package`만 검증된 공개 배포용 파일 다섯 개를 하루 동안 보관한다. 릴리스 생성이나 탭 갱신은 하지 않는다.
- 개발용 Mac에서는 `npm test`, `npm run typecheck`, `npm run i18n:check` 등 창이 뜨지 않는 검사를 사용한다. macOS의 Electron 스모크 테스트, 앱 벤치마크, 창을 여는 Playwright 옵션과 `release:mac`은 명시적으로 허용하기 전에는 실행되지 않는다. 수동 재현이 꼭 필요하면 전용 테스트 Mac에서만 해당 명령 앞에 `JSHOW_ALLOW_DESKTOP_TESTS=1`을 붙인다. 이를 셸 프로필에 저장하지 않는다. 창을 열지 않는 Playwright 기본 모드와 목록 조회는 이 설정이 필요 없다.
- `scripts/test-macos-capture-recovery.py`는 테스트 창을 실제로 녹화한다. 화면 기록 권한이 있는 전용 테스트 Mac에서만 별도로 허용하여 실행한다. VM의 합성 녹화 검사는 이 테스트를 실행하지 않는다.

## VM 배정 전 종료된 경우

실행한 단계가 전혀 없고 `The job was not acquired by Runner`가 표시되면 **Re-run jobs**에서 같은 커밋과 OS로 다시 요청한다. 명령줄에서는 `gh run rerun <실행 번호> -R Stephan1226/jshow`를 쓴다. 두 이미지 모두 배정이 늦어질 수 있다.

**같은 커밋으로 OS를 바꾸려면** 원래 커밋의 워크플로에 이미 `macos` 입력이 있어야 한다. 이 옵션을 추가하기 전의 커밋은 원래 OS로 다시 요청할 수 있다. 다른 버전에서 확인해야 한다면 옵션을 포함한 커밋을 새로 검토하고 해당 SHA와 결과를 별도로 기록한다.

OS 선택을 지원하는 커밋은 원래 실행의 브랜치와 커밋을 지정하고 다른 OS로 새 실행을 요청한다. 다음은 macOS 15에서 배정을 받지 못한 `desktop` 검사를 macOS 26에서 실행하는 예다. 다른 범위는 `suite`와 사용한 추가 입력도 원래 실행과 일치시킨다.

```sh
repo=Stephan1226/jshow
printf '기존 실행 번호를 입력하세요\n'
read -r run_id
branch=$(gh run view "$run_id" -R "$repo" --json headBranch --jq .headBranch) &&
revision=$(gh run view "$run_id" -R "$repo" --json headSha --jq .headSha) &&
gh workflow run macos-e2e.yml -R "$repo" --ref "$branch" -f expected_sha="$revision" -f suite=desktop -f macos=macos-26
```

브랜치가 다른 커밋을 가리키면 체크아웃 전에 중단한다. 실행 이름에서 선택한 이미지를, 실행 요약에서 실제 macOS 버전을 확인한다. 실제 검사 단계에서 실패하면 해당 환경의 실패로 남기고 원인을 조사한다. 다른 OS에서 통과한 결과는 따로 기록한다. VM이 배정되지 않아도 작업용 Mac에서 앱을 열지 않는다.

## 음성 인식 검사 해석

첫 [macOS 15 검사](https://github.com/Stephan1226/jshow/actions/runs/49947429222)에서 Whisper Base는 Yuna 속도 160의 ‘화면 녹화’를 ‘화면 로카’로 인식했다. 같은 합성 음성 이름도 macOS와 모델에 따라 결과가 달라질 수 있다. [속도 140으로 반복](https://github.com/Stephan1226/jshow/actions/runs/49950361875)해도 같은 단어를 틀렸다. 영어 Parakeet 검사는 통과했다. 원래 속도 160으로 돌아가 `whisper_model`에서 `base` 또는 `small`을 선택할 수 있도록 했다. 두 모델 모두 ‘화면 녹화’와 ‘자막’이 인식되는지 검사한다. ‘화면’과 ‘자막’ 두 단어의 시간 순서와 자막 편집·저장도 확인한다. 앱의 음성 인식 설정과 성공 기준은 유지한다. 전용 테스트 Mac에서 `JSHOW_ALLOW_DESKTOP_TESTS=1 npm run smoke:transcription`을 실행하면 같은 음성과 속도 160을 요청한다. 실제 합성된 음성은 환경마다 다를 수 있다.

한국어 검사 결과와 관계없이 앱 빌드 성공 후 영어 검사를 별도로 시도한다. 두 결과 중 하나라도 실패하면 실행 전체가 실패한 것으로 표시된다.

[Small과 영어를 실행한 VM](https://github.com/Stephan1226/jshow/actions/runs/49952528734)에서는 한국어 자막 3개·단어 11개와 영어 자막 4개·단어 26개를 만들었다. 편집과 저장, 영어 인식 중 종료 후 다시 열기까지 통과했다. 이 결과에 따라 VM 음성 검사의 기본 선택은 Small로 두고 앱의 한국어 기본 선택은 Base로 유지한다. `-f suite=speech -f whisper_model=base`로 Base 검사를 따로 요청할 수 있다. 이 합성 문장의 결과를 일반적인 정확도로 해석하면 안 된다.
