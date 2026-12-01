# flow

flow 는 세션 안의 에이전트가 따르는 절차다. 노드와 선으로 된 `FLOW.yaml` 하나로 적는다. 에이전트가 노드에서 일한 뒤 선을 고르면, 그 길의 스크립트 노드는 slcode 가 실행하고 종료 코드로 판정한다.

```
slcode flow start <flow | 경로>                # 시작한다. 맨 위 flow 가 메인 노드에서 기다리면 그 위에 쌓인다
slcode flow select <flow>:<선> [--<인자> <값>]  # 맨 위 flow 의 지금 노드에서 선을 고른다. 결과는 메시지로 온다
slcode flow status                             # 지금 위치, flow 가 없으면 쓸 수 있는 목록
slcode flow stop                               # 맨 위 flow 를 끝낸다
```

Claude 세션에는 `slcode flow select` 와 같은 일을 하는 FlowSelect 도구가 있다. 거절은 종료 코드 2 이고, 글에 칠 수 있는 명령이 들어 있다.

`slcode team new --flow <flow | 경로>` 로 띄운 팀원은 뜨자마자 그 flow 를 시작한다. 이름은 팀원 폴더(`--worktree` 면 그 worktree)에서 찾는다. 에이전트 정의의 frontmatter `flow:` 가 기본값이고, 그 경로는 정의 파일 폴더 기준이다. 시작하지 못하면 팀원은 뜨지 않고 `team new` 가 같은 거절 글로 종료 코드 2 를 낸다. `--wait` 와는 쓰지 않는다.

## 지금 위치 다시 보기

노드의 안내는 닿을 때 한 번 온다. 대화가 길어지거나 compact 되면 에이전트가 그 글을 잃는다. `slcode flow status` 는 언제든 지금 위치를 다시 보인다. 세션 지시도 자리를 잊으면 이 명령을 치라고 알린다.

```
You are in flow release at [work].
[work] main · visit 2/10
<slcode-guide-message>
변경을 만든다. 커밋은 commit 선으로 한다.
</slcode-guide-message>
Exits (the flow goes on only when you take one):
  slcode flow select release:commit --message <text>   → lint: lint 뒤 커밋
  slcode flow select release:finish                    → done
When release ends or is stopped, flow orchestrator resumes at [orchestrate].
```

첫 줄은 flow 이름과 지금 노드다. 그 아래는 노드에 닿을 때 받는 글과 같고, 노드의 `guide` 만 `<slcode-guide-message>` 로 감싸 보인다.

팀원 노드를 맡은 팀원이 치면 리더 flow 의 그 노드를 본다. 스크립트가 도는 중이거나 팀원을 기다리는 중이면 첫 줄 아래에 그 상태가 나온다. 끝났거나 멈춘 flow 는 위치 대신 한 줄과 쓸 수 있는 flow 목록을 보인다.

## 찾는 곳

flow 하나는 폴더 하나다. 폴더 이름이 flow 이름이고 그 안에 `FLOW.yaml` 이 있다. `slcode flow start <이름>` 은 아래 순서로 찾고, 같은 이름이면 앞의 것이 이긴다.

1. 세션 폴더에서 루트까지 올라가며 각 폴더의 `.slcode/flows/<이름>/`
2. 상태 폴더(`$SLCODE_DIR`, 기본 `~/.local/state/slcode`)의 `flows/<이름>/`
3. 세션에 실린 에이전트 플러그인의 `flows/<이름>/` (설치 순서)

인자에 `/` 가 있거나 `.yaml`·`.yml` 로 끝나면 경로로 본다. `slcode flow start ./flow-123` 은 그 폴더의 `FLOW.yaml` 을, `slcode flow start ./x.yaml` 은 그 파일을 시작한다. 이름은 각각 폴더 이름과 확장자를 뺀 파일 이름이다. 이름은 영숫자로 시작하고 영숫자·`.`·`_`·`-` 로 64자까지다.

플러그인은 part 안에 `flows/<이름>/FLOW.yaml` 을 둔다. part 가 꺼진 세션에서는 그 flow 도 보이지 않는다. 플러그인 flow 에는 앞머리가 없다. repo 가 같은 이름의 flow 를 두면 그 repo 에서는 repo 의 것이 쓰인다. 가려진 플러그인 flow 는 경로로 시작한다. `slcode flow status` 목록은 플러그인 flow 의 줄 끝에 파일 경로 대신 `plugin <이름>` 을 보인다. 애드온의 flow 는 베이스 이름으로 보인다.

```
orch/                     # part
  flows/
    submit/
      FLOW.yaml
      sync.sh             # 스크립트 노드가 $SLCODE_FLOW_DIR/sync.sh 로 부른다
      agents/
        reviewer.md       # 팀원 노드 as: reviewer 의 정의
```

flow 폴더는 어디에 놓여도 똑같이 돈다. 플러그인 안이든 `.slcode/flows/` 든 경로든 같다.

- 스크립트 노드는 세션 폴더에서 `bash -c` 로 돈다. env `SLCODE_FLOW_DIR` 는 그 flow 폴더다. 플러그인 flow 면 세션의 플러그인 링크 아래 경로이고, 세션이 사는 동안 지워지지 않는다.
- 팀원 노드의 `as` 는 `<flow 폴더>/agents/<as>.md` 를 먼저 보고, 없으면 `.slcode/agents/` (세션 폴더에서 위로)와 상태 폴더의 `agents/` 를 본다. 꼴은 `slcode team new --agent` 의 정의와 같다.
- `${CLAUDE_PLUGIN_ROOT}` 는 쓰지 않는다. Codex 빌드만 이 글자를 바꾸므로 세션 벤더에 따라 다르게 돈다.

## FLOW.yaml

```yaml
description: 커밋·머지·끝내기       # status 목록과 에이전트가 보는 flow 목록에 보인다
start: work
max-visits: 10                      # 노드마다 들어가는 횟수의 상한. 생략하면 10
nodes:
  work:
    agent: main
    guide: 변경을 만든다. 커밋·머지·끝내기는 아래 선으로 한다.
    max-visits: 50
    exits:
      commit: { to: lint, args: [message], guide: lint 뒤 커밋 }
      merge:  { to: sync, guide: 'sync, test 뒤 squash merge' }
      finish: done                  # 선 이름: 가는 노드 (짧은 꼴)
  lint:      { run: pnpm lint, on: { ok: commit-do, fail: work } }
  commit-do: { run: 'git commit -am "$ARG_message"', on: { ok: work, fail: work } }
  sync:      { run: 'bash "$SLCODE_FLOW_DIR/sync.sh"', on: { ok: review, fail: work } }
  review:
    agent: team
    as: reviewer
    model: haiku
    guide: 변경을 점검한다.
    exits:
      ok: merge-do
      redo: { to: work, args: [reason] }
  merge-do:  { run: wtree merge --squash, on: { ok: done, fail: work } }
  done:      { end: true }
```

| 자리 | 칸 | 값 |
| --- | --- | --- |
| 맨 위 | `description` | 글, 생략 가능 |
| 맨 위 | `hidden: true` | 에이전트가 보는 flow 목록에서 뺀다. 생략하면 보인다 |
| 맨 위 | `start` | 시작 노드, 필수 |
| 맨 위 | `max-visits` | 양의 정수, 생략하면 10 |
| 맨 위 | `nodes` | 노드 이름 → 노드. 이름은 `[a-z0-9]` 로 시작하는 `[a-z0-9-]` |
| 메인 노드 | `agent: main` | 세션의 에이전트가 맡는다 |
| 팀원 노드 | `agent: team` | 닿을 때마다 팀원 세션을 새로 띄우고, 팀원이 선을 고르면 그 턴 뒤 닫는다 |
| 팀원 노드 | `as` | 팀원 정의 이름, 생략 가능 |
| 팀원 노드 | `model` | `slcode team new -m` 과 같은 규칙, 정의의 model 보다 앞선다 |
| 메인·팀원 노드 | `guide` | 노드에 닿을 때 에이전트가 보는 글, 생략 가능 |
| 메인·팀원 노드 | `exits` | 선 이름 → 가는 노드, 또는 `{ to, args, guide }`. 하나 이상 |
| 선 | `to` | 가는 노드 |
| 선 | `args` | 인자 이름 목록. 모두 필수이고 `--<이름> <값>` 으로 받는다. 이름은 `[a-z]` 로 시작하는 `[a-z0-9_]` |
| 선 | `guide` | 선 옆에 보이는 글 |
| 스크립트 노드 | `run` | bash 명령. env 에 `ARG_<이름>` 과 `SLCODE_FLOW_DIR` |
| 스크립트 노드 | `on.ok`, `on.fail` | 종료 코드 0 이면 ok, 아니면 fail. 둘 다 필수 |
| 스크립트 노드 | `sync: true` | 동기 노드. 생략하면 비동기 |
| 메인·팀원·스크립트 노드 | `max-visits` | 맨 위 값을 덮는다 |
| 끝 노드 | `end: true` | 닿으면 flow 가 끝난다. `max-visits` 는 받지 않는다 |

노드는 `agent`·`run`·`end` 중 정확히 하나를 가진다. 모르는 칸, 없는 노드를 가리키는 선, 에이전트 노드를 거치지 않고 스크립트 노드끼리 도는 고리는 start 가 거절한다. 인자는 다음 에이전트 노드에서 멈출 때까지 이어지는 스크립트 노드에 모두 전해진다.

짧은 꼴 `{ … }` 안에서 쉼표는 칸을 나눈다. 쉼표나 `:` 가 든 글은 따옴표로 감싼다. `{ guide: sync, test 뒤 }` 는 `test 뒤` 를 모르는 칸으로 읽어 거절된다.

## 돌아가는 방식

- flow 에 들어가면 첫 노드의 안내를 `<slcode-flow-enter:<flow>>` 와 `</slcode-flow-enter:<flow>>` 사이에 준다. `slcode flow start` 의 출력이 이 꼴이고, `team new --flow` 팀원의 첫 메시지는 이 꼴 뒤에 빈 줄과 지시가 붙는다(지시가 없으면 이 꼴만).
- 세션의 시스템 프롬프트에는 쓸 수 있는 flow 의 이름과 `description` 이 실린다. 에이전트는 사용자의 요청이 그 가운데 하나와 맞으면 스스로 start 한다. 팀원으로 띄울 때만 쓰는 flow 는 `hidden: true` 로 목록에서 뺀다. 뺀 flow 도 이름이나 경로로 start 할 수 있고 `slcode flow status` 목록에도 나온다. 목록은 세션이 뜰 때 만든다.
- 선을 고르면 곧 돌아온다. 스크립트 노드를 차례로 실행해 다음 메인 노드나 끝, 멈춤에 닿으면 지나온 길과 다음 노드의 안내가 메시지 한 장(kind=flow)으로 온다. 팀원 노드에 닿을 때는 메인을 깨우지 않는다.
- 고른 선 바로 뒤에 동기 노드(`sync: true`)가 이어지면 선 고르기가 기다린다. 동기 노드만 지나 다음 메인 노드나 끝, 멈춤에 닿으면 같은 내용을 메시지 대신 선 고르기의 결과로 돌려준다. 동기가 아닌 스크립트 노드나 팀원 노드에 들어갈 때, 30초가 지날 때, 선 고르기가 중단될 때 그 자리에서 곧 돌아오고 결과는 메시지로 온다. 그래서 `메인 → 비동기 → 동기` 의 뒤쪽 `sync` 는 뜻이 없다. 처음 노드가 동기 노드인 start 도 같다.
- 노드에 들어갈 때 방문 수를 센다. 상한에 닿으면 들어가지 않고 멈춘다(blocked). 그 뒤에는 `slcode flow stop` 만 받는다.
- 정의는 start 때 통째로 읽어 둔다. 도중에 `FLOW.yaml` 을 고쳐도 진행 중인 flow 는 바뀌지 않는다.
- 스크립트가 도는 동안 slcode 가 죽으면, 다시 뜬 뒤 그 노드를 다시 돌리지 않고 선을 고른 노드로 돌아가 알린다.
- 맨 위 flow 가 메인 노드에서 기다릴 때 다른 flow 를 start 하면 위에 쌓인다. 위의 flow 가 끝나거나 멈추면 아래 flow 가 그 노드에서 이어진다. 같은 이름은 두 번 쌓지 않는다.
- 상태는 세션 폴더의 `flow/state.json`, 스크립트 출력은 `flow/<번호>-<노드>.log` 다.
