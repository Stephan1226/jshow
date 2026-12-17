# 작업 중인 Mac과 E2E 분리하기

[macOS E2E](https://github.com/Stephan1226/jshow/actions/workflows/macos-e2e.yml)에서 **Run workflow**를 선택한다. 검토한 브랜치와 아래 범위를 지정한다. 한 번 실행할 때마다 GitHub가 준비한 Apple Silicon macOS 15 VM 안에서 앱을 빌드한다. GitHub CLI에서도 같은 작업을 요청할 수 있다.

```sh
gh workflow run macos-e2e.yml -R Stephan1226/jshow --ref main -f suite=desktop
gh run list -R Stephan1226/jshow --workflow macos-e2e.yml --limit 5
```

| 범위 | 확인하는 동작 |
| --- | --- |
| `desktop` | 앱 시작, 설정, 종료와 프로젝트 다시 열기 |
| `recording` | 녹화 시작 전 종료, 합성 영상 녹화, 일시 정지·재개, 원본 찾기, 자막 합성 및 분리 |
| `captions` | 자막 편집·내보내기, 대용량 자막, 온라인 글꼴과 미리보기 |
| `render` | Rust 단위 검사, Metal 내보내기와 커서·자막 픽셀 검사 |
| `full` | 위 네 범위 |
| `package` | 깨끗한 커밋에서 서명한 앱을 패키징하고 ZIP에서 다시 실행해 내보내기 검사 |

- 실행 요약의 커밋이 PR의 최종 커밋인지 확인한다. PR에 링크, 검사 범위, 실패나 미검증 항목을 남긴다. 수동 실행만 가능하며 푸시·PR·예약 실행 트리거는 없다.
- 실행 권한이 있는 사람이 코드를 검토한 브랜치에서 실행한다. 작업 권한은 저장소 읽기로 제한하고 체크아웃에 인증 정보를 남기지 않는다. 개인 녹화나 실제 장치가 필요 없다. 합성 프레임으로 검증할 수 없는 실제 화면·마이크·카메라 권한은 별도 장치에서 확인한다.
- 일반 검사는 테스트 자료와 브라우저 추적 파일을 업로드하지 않는다. 공개 저장소의 실행 로그는 공개된다. `package`만 검증된 공개 배포용 파일 다섯 개를 하루 동안 보관한다. 릴리스 생성이나 탭 갱신은 하지 않는다.
- 개발용 Mac에서는 `npm test`, `npm run typecheck`, `npm run i18n:check` 등 창이 뜨지 않는 검사를 사용한다. macOS의 Electron 스모크 테스트, 앱 벤치마크, Playwright UI 검사와 `release:mac`은 명시적으로 허용하기 전에는 실행되지 않는다. 수동 재현이 꼭 필요하면 전용 테스트 Mac에서만 해당 명령 앞에 `JSHOW_ALLOW_DESKTOP_TESTS=1`을 붙인다. 이를 셸 프로필에 저장하지 않는다.
