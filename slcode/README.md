# slcode

에이전트 세션 하나를 쥐는 프로세스. `slcode` 를 치면 그 프로세스가 곧 세션이고, 세션 소켓과 웹 서버를 같이 연다. 세션 사이의 메시지는 받는 세션의 소켓으로 바로 간다. 벤더는 Claude(Agent SDK)와 Codex(사용자 PATH 의 `codex app-server`) 둘이고, 새 세션은 기본 Claude, `new --vendor codex` 면 Codex 다.

```
pnpm install && pnpm build
slcode [--vendor --title --mode …]      # 동사 없으면 slcode new . (옵션만, 폴더는 new <folder>)
cd /path/to/project && slcode new       # 이 프로세스가 이 폴더의 세션 하나 + 웹 서버 하나, URL 이 찍힌다. Ctrl-C 로 닫는다
slcode resume [<s>] | continue [folder] # 닫은 세션을 이어간다. <s> 가 없으면 이 폴더의 꺼진 세션 목록, continue 는 그 폴더에서 최근에 꺼진 세션
slcode import --from claude <벤더 세션 id> # Claude Code·Codex 세션을 복제해 이어받는다 (원본은 그대로, 이전 대화도 보인다). export 뒤 벤더에서 이어 간 세션이면 늘어난 턴을 붙인다
slcode export <s>                       # 그 세션을 벤더에서 이어 갈 명령을 찍는다 (cd <폴더> && claude --resume <id> | codex resume <id>)
slcode export <s> <파일>                # 다른 머신·다른 폴더로 옮길 세션 파일 (대화 전체가 들어간다)
slcode import <파일> [폴더]             # 그 파일을 이 폴더의 새 세션으로 들여와 이어 간다
slcode new --host 0.0.0.0 --port 8798   # 밖으로 열면 URL 에 토큰이 붙는다 (기본 127.0.0.1·남는 포트·토큰 없음). --no-web 은 소켓만 (--host·--port 와 같이 못 쓴다)
slcode list [--all] [--json] | rename <s> <title> | close <s> [--force] | delete <s>
slcode prompt <s> <text> | interrupt <s>
slcode status <s> | pending <s> | last <s> [--turn N] | log <s> [--since N] [--tail N]   # 조회: 평문 기본, --json
slcode respond <s> <req> allow|deny [--remember] | respond <s> <req> --answer <text> | respond <s> <req> --json '<updatedInput>'
slcode mail <to> <text> [--from X] [--re <id>]                            # 켜진 세션에만 (꺼진 세션은 no session)
slcode mail claude:<name> <text> [--from <s>]                             # Claude Code 세션에 (slcode 세션은 그쪽 목록에 slcode-<제목> 으로 보인다)
slcode check | ask <to> <text> [--timeout S] | reply <메시지 id> <text>      # 세션 안에서(SLCODE_SESSION_ID)
pnpm test                               # 잠금·로그·세션 프로세스·교체·CLI 동사 테스트
```

new·resume·continue 는 superlite 터미널 안이면 그 터미널의 deck 끝에 카드로 연다. 새 카드로 넘어가는 것은 사람이 친 new 이고 그 터미널을 보고 있을 때뿐이다(에이전트가 친 명령·스크립트는 조용히 붙인다). superlite 밖이거나 `--web` 이면 그 프로세스가 세션이 되어 웹을 연다. 이미 살아 있는 세션이면 그 카드로 가거나 웹 주소를 출력한다. superlite 안에서 `--host`·`--port` 는 `--web` 과 함께 쓴다.

`<s>`·`<to>` 는 세션 id 또는 유일한 제목이다. 세션이 되는 동사(new·resume·continue·import)를 빼면 동사는 한 번 부르고 끝난다 — 다른 에이전트·스크립트·superlite 카드가 세션을 조종하는 표면이다. 승인·질문은 `pending` 으로 요청 id 를 보고 `respond` 로 답한다. 열려 있지 않은 id 면 오류와 함께 지금 대기 중인 id 를 보여 준다 (미리 보관하지 않는다). `status`·`last`·`log` 는 꺼진 세션도 로그 파일에서 답한다.


세션은 세션마다 따로 뜨는 core 프로세스가 쥔다. `slcode` 명령 프로세스(serve)는 core 를 띄운 뒤 웹·stdio 연결을 그 세션 소켓에 중계한다. core 는 serve 의 프로세스 그룹 밖(detached)에서 돌고, 세션의 수명은 세션을 띄운 serve(소유자)가 정한다. 소유자를 Ctrl-C·SIGTERM 으로 내리면 세션도 닫히고 로그는 남는다. 소유자가 kill 되면 core 는 `SLCODE_OWNER_GRACE_SECS`(기본 10)초 기다린 뒤 닫는다. 패키지를 갱신하면 화면 헤더의 [업데이트] 가 serve 를 새 코드로 바꾸고, core 는 다음 idle 에 새 코드의 core 로 바뀐다 (0.1.x 로 띄운 세션은 다시 열어야 한다). slcode 는 tmux 를 모른다 — 터미널을 닫아도 살려 두고 싶으면 바깥에서 tmux 에 띄운다 (superlite 카드가 그렇게 한다).

- 계약은 `src/protocol.ts` 하나. 프레임은 superlite 와이어 꼴 JSON 한 줄, 이벤트 15종 벤더 중립, `raw` 에 벤더 원문(옵션). 세션 소켓과 웹이 같은 메서드를 낸다. 버전이 달라도 깨지지 않게 늘리기만 한다.
- 파일은 `$SLCODE_DIR`(기본 `~/.local/state/slcode`): `sessions/<cwd 슬러그>/<id>/{meta.json,events.jsonl,sock,inspect.db}`(소켓 경로가 유닉스 상한을 넘는 긴 폴더는 `sock/<id>`), `core.log`(core 들의 stderr), `settings-web.json`·`settings-superlite.json`(화면 설정), `slcode.token`. 옛 평탄 구조 `sessions/<id>/` 는 처음 뜰 때 옮긴다. 기본 폴더를 쓰면 개명 전 폴더 `~/.local/state/agent-core` 의 세션도 그 자리에서 함께 보인다(1.0.0 까지).
- 인증: UDS 는 소켓 권한(0600)이 전부. 웹은 루프백 바인드면 없음, 루프백 밖이면 `slcode.token`(URL 의 `?token=`, WS 첫 프레임 `core.auth` — serve 가 넘기고 core 가 검사한다).
- 메시지: 보내는 쪽은 켜진 세션 중 id·제목으로 받는 이를 찾아 그 세션 소켓에 `session.deliver` 한다. 받는 core 는 메모리에 두었다가 다음 idle 에 한 턴(origin `mail`, 여러 통은 한 본문)으로 넣는다. 꺼진 세션에는 보내지 않고 보관하지도 않는다.
- 메시징(세션 사이): 벤더 자식 프로세스에 `SLCODE_SESSION_ID=<세션 id>` 가 들어가 세션 안의 에이전트가 `slcode mail/check/ask/reply` 로 자기 이름을 안다. 받은 메시지는 `<slcode-message id from name kind at [via] [re]>` 머리표로 감싸고, 그 뜻과 답장 방법은 고정 지시(`src/prompt.ts`)에 있다. `ask` 는 kind=ask 로 보내고 kind=reply(re=<그 id>)가 올 때까지 기다린다(기본 무기한, `--timeout`) — 답장은 턴이 아니라 ask 의 출력으로 온다. `check` 는 진행 중 턴 안에서 밀린 메시지를 지금 꺼낸다(꺼낸 것은 턴으로 다시 오지 않는다). superlite 등록부와의 연결은 없다(스탠드얼론, 사용자 2026-10-02).
- 비용: Codex 는 턴 비용을 알려 주지 않아서 토큰 수와 `src/codex.ts` 의 가격표로 추정한다. 가격표에 없는 모델만 쓴 세션은 `status` 와 웹 사이드바의 비용이 `-` 로 보인다.
- 웹과 카드에서 직접 고른 벤더·모델·effort와 권한은 메인과 사이드챗이 각각 기억한다. 전체 액세스도 다음 새 세션에 적용된다. 같은 상태 폴더를 쓰면 작업 폴더를 옮겨도 유지된다. 시작 옵션은 그 세션에만 적용된다.
- 웹 프런트 `web/` 는 빌드 없는 ES 모듈. 페이지는 서버에 `server.info` 로 세션 id 를 물어 그 세션에 붙는다. 세션 목록 화면은 없다. 이미지·PDF·텍스트 파일은 붙여넣기·끌어놓기·`+` 로 첨부한다 (`session.send.attachments`, 로그엔 이름만). 모델과 effort 는 작성창의 모델 메뉴에서 바꾼다 (`session.setModel`·`session.setEffort`, 다음 턴부터, `--resume` 뒤에도 유지). 게이지에서 공식 Claude·Codex 모델의 자동 압축 시점을 고른다. 저장은 현재 모델에 적용하고 옆 화살표로 계열이나 전역 기본값을 정한다. 다음 요청부터 모델별 설정, 계열, 전역, 기본 450k 순으로 적용하며 모델 한도를 지킨다. 턴 사이에 벤더를 바꾸면 다음 질문에 이전 대화를 붙인다. 돌아갈 때는 기존 세션을 재개하고 그동안 추가된 대화만 보낸다. 공간이 부족하면 첫 요청과 최근 대화를 발췌한다. 말풍선에 마우스를 올리면 복사·돌아가기 버튼이 나온다. 돌아가기는 claude 의 Esc-Esc 로, 답변만·코드만·둘 다 중 고른다 (`session.rewind`).
- 답 글 속 `<slcode-visual:mermaid|svg|html|vega-lite>…</slcode-visual>` 는 웹이 그 자리에 그림 카드로 그린다(`web/visual.js`). 라이브러리는 `web/vendor/` 의 mermaid 12.4.0(MIT)·vega 6.4.0·vega-lite 6.5.0·vega-embed 7.4.0(BSD-3)이고, 라이선스 파일이 같은 폴더에 있다. 그림이 처음 나올 때 `web.vendor` 로 받는다.
- 에이전트 플러그인(`slcode plugin …`, 세션에 싣기, export 훅)은 `slcode-plugin/` 패키지다. slcode 는 같은 판을 zip 에 넣고, superlite-for-agents 도 커밋한 `slcode-plugin/dist` 를 넣어 간다. 바꾼 뒤 `pnpm build` 결과를 같이 커밋한다(테스트·release workflow 가 대조한다).
- 설계 근거·결정은 ws `docs/report/agent-core-spike.md`, `docs/report/agent-core-standalone.md`, `docs/report/agent-core-split.md`, `docs/report/slcode-core-serve-split.md`.

## 바이너리 배포

플러그인(repo 루트의 `plugin.json`·`main.js`)이 처음 켜질 때 받는 zip 이다. GitHub release `v<버전>` 에 `slcode-<버전>-linux-x64.zip`, `slcode-<버전>-linux-arm64.zip`, `slcode-<버전>-win-x64.zip` 세 자산을 올린다. 플러그인은 이 이름 규칙과 zip 안의 `bin/` 진입만 안다.

```
scripts/release.sh            # release/ 에 세 zip (Linux 한 머신에서 세 플랫폼)
scripts/release.sh win-x64    # 한 플랫폼만
scripts/release.sh --upload   # gh release create v<버전> (없으면, 태그는 HEAD) + gh release upload --clobber
```

올리는 일은 GitHub Actions(`.github/workflows/release.yml`)가 한다. `plugin.json`·`package.json` 의 version 을 올린 커밋을 main 에 push 하고, 그 커밋에 태그 `v<버전>` 을 달아 push 하면 workflow 가 돈다. 태그와 두 version 이 다르거나 `binary.version` 조건이 그 버전을 만족하지 않으면 멈춘다. 맞으면 빌드·테스트, `scripts/release.sh` 를 거친 뒤 `scripts/smoke.sh` 로 linux-x64 zip 을 x64 러너에서, linux-arm64 zip 을 arm 러너(ubuntu-24.04-arm)에서 연기 검사한다. 둘 다 통과해야 세 zip 과 `SHA256SUMS.txt` 를 release `slcode v<버전>` 으로 공개하고, 하나라도 실패하면 release 가 생기지 않는다. 그 태그에 release 가 이미 있으면 자산만 덮어쓴다. 진행은 repo 의 Actions 탭에서 본다.

태그를 달기 전에 `scripts/release-check.mjs <옛 판> <새 판>` 을 돌린다. 판이 아직 옛 판이면 두 version 과 `binary.version`(`^<새 판>`)을 올리고, slcode-plugin 변경, 판 비교, 빌드·dist 대조, zip 목록·연기 검사, 테스트를 항목마다 PASS/FAIL 로 보인다. 커밋과 태그는 하지 않는다.

시험판은 태그 `v<x.y.z>-<채널>.<번호>` 로 낸다. 채널은 안정한 순서로 `beta`, `unstable`, `experimental` 이고 꼬리가 없는 태그가 stable 이다. 그 밖의 꼬리는 workflow 가 멈춘다 (`scripts/release-channel.sh`). 시험판 release 는 pre-release 로 표시되어 저장소의 Latest 가 되지 않는다. `unstable`·`experimental` 은 테스트와 arm 연기 검사를 건너뛰고 linux-x64 zip 하나만 올린다. 시험판 커밋의 `plugin.json` `binary.version` 은 범위가 아닌 판 그대로(`0.6.0-beta.1`) 적는다. `^`·`~` 범위는 시험판을 고르지 않는다. 플러그인은 채널을 모른다. 어느 채널의 플러그인 소스를 설치할지는 superlite 와 marketplace 가 고르고, 바이너리는 그 소스의 `binary.version` 을 따른다.

workflow 가 실패하면 로컬에서 `scripts/release.sh` 로 만든 zip 을 웹으로 올린다. Releases 의 "Draft a new release" 에서 태그 `v<버전>` 을 고르고, 세 zip 을 이름 그대로 첨부해 Publish 한다. draft 로 두거나 태그의 `v` 를 빼면 플러그인이 찾지 못한다. 시험판 태그만 pre-release 로 표시한다. 올린 뒤 `curl -s https://api.github.com/repos/hve4638/slcode/releases` 로 태그와 자산 이름을 대조한다.

플러그인은 받은 zip 을 플러그인 폴더의 `bin/<platform>/` 에 풀고, 그 안의 `manifest.json` 으로 설치 여부를 판단한다 (plugin.json `binary.version` 조건과 platform 대조). 원격 세션에서는 superlite 가 그 폴더를 원격에 올린 사본의 `bin/slcode` 를 쓴다.

zip 최상위에는 `manifest.json {version, platform, node}`, `bin/slcode`(sh)·`bin/slcode.cmd`, `runtime/node`(또는 `node.exe`), `dist/`·`web/`·`node_modules/`(slcode-plugin 포함)·`package.json` 이 있다. esbuild 는 넣지 않는다 — js/ts 훅 플러그인을 처음 빌드할 때 그 플랫폼 것을 받는다. `bin/` 의 두 런처가 동봉 node 로 `dist/cli.js` 를 띄우므로 사용자 머신에 Node 가 없어도 된다. 의존성은 lockfile 그대로 대상 플랫폼 패키지만 받는다 (pnpm `supportedArchitectures`, hoisted). Node 는 `NODE_VERSION`(기본 현재 LTS)의 공식 배포에서 실행 파일과 LICENSE 만 꺼내고, 받은 파일은 SHASUMS256.txt 로 대조한다. Codex 는 넣지 않는다. Codex 세션은 사용자 PATH 의 `codex` 를 쓴다.

라이선스 조건 (Anthropic 의 Claude Code 법률 안내가 허용하는 동봉 배포):

- Claude Agent SDK 와 그 플랫폼 바이너리는 수정하지 않고 동봉한다. 내장 인증 수단을 빼거나 막지 않는다.
- 사용자가 자기 인증을 쓴다. 사용자 머신의 claude 로그인 상태 또는 자기 API 키다. 대신 결제하거나 중개하지 않는다.
- slcode 는 로그인 화면을 만들지 않고 Claude 토큰을 저장하지 않는다.
- 제품 이름과 로고에 Claude·Anthropic 의 이름이나 로고를 쓰지 않는다.
