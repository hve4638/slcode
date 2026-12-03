# flow

flow 는 세션 안의 에이전트가 따르는 절차다. 노드와 선으로 된 `FLOW.yaml` 하나로 적는다. 메인 노드의 선은 두 가지다. next 는 다음 노드로 가서 flow 를 이어 간다. tool 은 스크립트 노드들을 돌리고 부른 노드로 돌아온다. 스크립트 노드는 slcode 가 실행하고 종료 코드로 판정한다.

```
slcode flow enter <flow | 경로> [--var <이름>=<값>]  # 들어간다. 맨 위 flow 가 메인 노드에서 기다리면 그 위에 쌓인다
slcode flow next <flow>:<이름> ['<인자 JSON>']      # 맨 위 flow 의 지금 노드에서 next 를 고른다. 결과는 메시지로 온다
slcode flow tool <flow>:<이름> ['<인자 JSON>']      # 맨 위 flow 의 지금 노드에서 tool 을 쓴다. 결과는 곧 출력으로 온다
slcode flow status                                  # 지금 위치, flow 가 없으면 쓸 수 있는 목록
slcode flow leave                                   # 맨 위 flow 에서 나간다
slcode flow var <식>                                # flow 변수를 넣거나 읽고 값을 출력한다
slcode flow inspect [<flow>]                        # flow 변수의 이름·타입·값
```

Claude·Antigravity 세션에는 같은 일을 하는 MCP 도구 FlowEnter·FlowNext·FlowTool·FlowLeave·FlowStatus 가 있다. 에이전트는 도구를 먼저 쓴다. 승인은 묻지 않는다. 거절은 종료 코드 2(도구는 isError)이고, 글에 칠 수 있는 명령이 들어 있다.

## next·tool 의 인자

인자는 매핑 하나로 넘긴다. 한 줄 JSON 을 낱말 하나로 주거나, 낱말 없이 stdin 에 YAML 을 준다. JSON 도 YAML 로 읽으므로 stdin 에 JSON 을 줘도 된다. 긴 글은 heredoc 의 `키: |` 아래에 들여 쓰면 셸 따옴표와 이스케이프를 신경 쓰지 않아도 된다.

```
slcode flow next release:commit '{"message": "fix: 로그인"}'
slcode flow tool orchestrator:worker <<'EOF'
name: fix-login
wt: squash
instructions: |
  로그인 버그를 고친다.
  "따옴표"와 'apostrophe' 도 그대로 쓴다.
EOF
```

값은 글·수·true/false 만 받고 글로 바꾼다. next·tool 이 받는 인자는 노드 글의 목록에 `{name, dir?, wt?: squash|rebase}` 처럼 보인다. `?` 가 붙은 키는 빼도 되고, 빼면 스크립트의 `ARG_<이름>` 은 빈 글이다. 값 목록이 붙은 키는 그 가운데 하나만 받는다. 모르는 키, 빠진 키, 목록 밖의 값은 거절한다.

`slcode team new --flow <flow | 경로>` 로 띄운 팀원은 뜨자마자 그 flow 에 들어간다. 이름은 팀원 폴더(`--worktree` 면 그 worktree)에서 찾는다. 에이전트 정의의 frontmatter `flow:` 가 기본값이고, 그 경로는 정의 파일 폴더 기준이다. 시작하지 못하면 팀원은 뜨지 않고 `team new` 가 같은 거절 글로 종료 코드 2 를 낸다. `--wait` 와는 쓰지 않는다. `--var <이름>=<값>` 은 그 flow 의 변수 처음 값이다.

## tool

tool 은 메인 노드에서 쓰는 도구다. 가리키는 스크립트 노드에서 시작해 스크립트 노드들을 돌리고, 끝나면 늘 부른 노드로 돌아온다. 한 단계, 여러 단계 연결, 분기, 반복을 모두 스크립트 노드로 짠다.

```yaml
nodes:
  work:
    agent: main
    next:
      land: { to: land, args: [summary] }
    tool:
      sync: { to: sync, guide: bring your parent's branch into yours }
      merge: { to: merge, args: [message?] }
      ci: check-ci
  sync:     { run: slcode team sync-worktree --self }             # on 이 없다 — 끝나면 돌아간다
  merge:    { run: './merge.sh "$ARG_message"', on: { ok: tell } }  # 여러 단계
  tell:     { run: 'slcode mail "$VAR_parent" merged' }
  check-ci: { run: gh run view --exit-status, on: { fail: wait } } # 반복 — ok 면 돌아간다
  wait:     { run: sleep 30, on: { ok: check-ci } }
```

- tool 이 가리키는 노드와 거기서 `on` 으로 닿는 노드가 그 tool 의 노드다. 스크립트 노드만 된다.
- tool 의 노드에서는 `on` 의 갈 곳을 빼도 된다. 갈 곳이 없는 결과에서 tool 이 끝난다. 그 마지막 단계가 ok·yes·no 면 성공, 실패면 tool 도 실패다. `fail: wait` 처럼 갈 곳을 적은 실패는 tool 의 실패가 아니다.
- tool 의 노드 사이에는 고리가 있어도 된다. 호출 한 번에 스크립트를 500번 넘게 돌리면 그 호출이 실패로 끝나고 부른 노드로 돌아온다.
- tool 은 방문 수를 세지 않는다. 지나온 길(next 의 메시지)에도 들어가지 않는다. 끝난 단계는 flow 알약의 지난 실행에 남는다.
- tool 의 노드는 next 의 길에 들어갈 수 없고 `sync`·`max-visits` 를 받지 않는다. tool 끼리는 노드를 같이 써도 된다.
- 한 노드의 next 와 tool 은 이름이 겹치지 않는다. 동사를 잘못 고르면 거절 글이 맞는 명령을 알려 준다.
- 팀원 노드에는 tool 이 없다.

tool 은 끝날 때까지 기다렸다가 결과를 출력한다. 단계마다 한 줄, 마지막 단계의 출력 끝 40줄, 끝 줄이다. 노드의 안내는 다시 보이지 않는다. 실패하면 `slcode flow tool` 은 종료 코드 1 이다.

```
flow worker: [work] used tool merge {"message":"fix: 로그인"}
[merge] ./merge.sh "$ARG_message" → exit 0 in 2s (output: …/flow/0004-merge.log)
[tell] slcode mail "$VAR_parent" merged → exit 0 in 0s (output: …/flow/0005-tell.log)
  sent
tool merge passed in 2 steps.
```

5분이 지나도 끝나지 않거나 명령이 끊기면 먼저 돌아온다. 결과는 같은 글로 메시지(kind=flow) 한 장에 온다. 도는 동안 next·tool·enter 는 거절하고, leave 는 도는 스크립트를 끈다.

## 지금 위치 다시 보기

노드의 안내는 닿을 때 한 번 온다. 대화가 길어지거나 compact 되면 에이전트가 그 글을 잃는다. `slcode flow status` 는 언제든 지금 위치를 다시 보인다. 세션 지시도 자리를 잊으면 이 명령을 치라고 알린다.

```
You are in flow release at [work].
[work] main · visit 2/10
<slcode-guide-message>
변경을 만든다. 커밋은 commit 선으로 한다.
</slcode-guide-message>
Next (the flow moves on only when you take one):
  slcode flow next release:commit {message}   → lint: lint 뒤 커밋
  slcode flow next release:finish             → done
Tools (each runs now and comes back to [work]):
  slcode flow tool release:test               run the tests
When release ends or is left, flow orchestrator resumes at [orchestrate].
```

첫 줄은 flow 이름과 지금 노드다. 그 아래는 노드에 닿을 때 받는 글과 같다. next 와 tool 은 묶음으로 나뉘고, 없는 묶음은 보이지 않는다. 그리고, 노드의 `guide` 만 `<slcode-guide-message>` 로 감싸 보인다.

팀원 노드를 맡은 팀원이 치면 리더 flow 의 그 노드를 본다. 스크립트가 도는 중이거나 팀원을 기다리는 중이면 첫 줄 아래에 그 상태가 나온다. 끝났거나 멈춘 flow 는 위치 대신 한 줄과 쓸 수 있는 flow 목록을 보인다.

## 변수

flow 는 맨 위 칸 `vars` 에 변수를 적는다. 타입은 `string` 과 `number` 둘이고, 처음 값은 `""` 와 `0` 이다. 값은 돌고 있는 flow 의 상태에 저장되고, flow 가 끝나거나 멈추면 함께 사라진다. `slcode flow status` 에는 나오지 않는다.

```yaml
vars:
  parent: string
  count: number
```

`slcode flow var` 는 식 하나를 받아 값만 한 줄 출력한다. 스크립트는 `$(slcode flow var …)` 로 받는다.

```
slcode flow var 'leader:parent="claude:orchestrator"'   # 넣는다 → claude:orchestrator
slcode flow var leader:parent                           # 읽는다 → claude:orchestrator
slcode flow var leader:count=leader:count+1             # 1 올린다 → 1
slcode flow var leader:count+1                          # count 는 그대로 → 2
slcode flow var \"api-\"+leader:parent                   # → api-claude:orchestrator
```

- 변수는 `<flow>:<이름>` 이다. 진행 중인 flow 를 이름으로 찾으므로 쌓인 아래 flow 의 변수도 쓸 수 있다.
- 수는 따옴표 없이 쓴다. 글은 큰따옴표로 감싸고, 안의 `\"` 와 `\\` 만 벗긴다. 셸이 따옴표를 먼저 벗기므로 `'…"글"…'` 이나 `\"글\"` 으로 넘긴다.
- `+` 는 수를 더하고 글을 잇는다. `-` 는 수에만 쓴다. 수와 글은 섞지 않는다.
- `<flow>:<이름>=<식>` 은 왼쪽 변수만 바꾸고 그 값을 출력한다. 타입이 선언과 다르면 거절한다.
- 따옴표 없는 글은 변수로 읽힌다. `leader:parent=claude:x` 는 `claude` flow 의 변수를 찾다가 거절된다.
- flow 이름에 `-` 가 들 수 있어 `1-leader:count` 는 `1-leader` flow 의 변수다. 수 바로 뒤의 `-` 는 띄어 쓴다.

`slcode flow inspect [<flow>]` 는 그 flow(빼면 맨 위)의 변수를 `<flow>:<이름>: <타입> = <값>` 으로 한 줄씩 보인다. 처음 값은 `flow enter --var` 나 `team new --flow <flow> --var` 로 넣는다. 값은 글 그대로이고, 수 변수면 수여야 한다. 스크립트 노드는 env `VAR_<이름>` 으로 읽는다.

노드에 처음 들어올 때만 알릴 일은 노드로 짠다. 스크립트 노드에서 시작해 변수를 보고 갈라지면 된다. 내장 leader flow 는 `parent` 가 비었으면 사용자에게 묻는 노드를 거쳐 lead 로 간다.

```yaml
start: valid
nodes:
  valid: { run: '[ -n "$VAR_parent" ]', sync: true, on: { yes: lead, no: wait } }
  wait:
    agent: main
    guide: Nobody gets your land report. Ask the user who should.
    next:
      fix: { to: fix, args: [parent] }
  fix: { run: 'slcode flow var "leader:parent=\"$ARG_parent\""', sync: true, on: { ok: lead, fail: wait } }
```

## 찾는 곳

flow 하나는 폴더 하나다. 폴더 이름이 flow 이름이고 그 안에 `FLOW.yaml` 이 있다. `slcode flow enter <이름>` 은 아래 순서로 찾고, 같은 이름이면 앞의 것이 이긴다.

1. 세션 폴더에서 루트까지 올라가며 각 폴더의 `.slcode/flows/<이름>/`
2. 상태 폴더(`$SLCODE_DIR`, 기본 `~/.local/state/slcode`)의 `flows/<이름>/`
3. 세션에 실린 에이전트 플러그인의 `flows/<이름>/` (설치 순서)

인자에 `/` 가 있거나 `.yaml`·`.yml` 로 끝나면 경로로 본다. `slcode flow enter ./flow-123` 은 그 폴더의 `FLOW.yaml` 에, `slcode flow enter ./x.yaml` 은 그 파일에 들어간다. 이름은 각각 폴더 이름과 확장자를 뺀 파일 이름이다. 이름은 영숫자로 시작하고 영숫자·`.`·`_`·`-` 로 64자까지다.

플러그인은 part 안에 `flows/<이름>/FLOW.yaml` 을 둔다. part 가 꺼진 세션에서는 그 flow 도 보이지 않는다. 플러그인 flow 에는 앞머리가 없다. repo 가 같은 이름의 flow 를 두면 그 repo 에서는 repo 의 것이 쓰인다. 가려진 플러그인 flow 는 경로로 들어간다. `slcode flow status` 목록은 플러그인 flow 의 줄 끝에 파일 경로 대신 `plugin <이름>` 을 보인다. 애드온의 flow 는 베이스 이름으로 보인다.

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
    next:
      commit: { to: lint, args: [message], guide: lint 뒤 커밋 }
      merge:  { to: sync, guide: 'sync, test 뒤 squash merge' }
      finish: done                  # 이름: 가는 노드 (짧은 꼴)
    tool:
      test: test-do                 # 돌고 work 로 돌아온다
  lint:      { run: pnpm lint, on: { ok: commit-do, fail: work } }
  commit-do: { run: 'git commit -am "$ARG_message"', on: { ok: work, fail: work } }
  sync:      { run: 'bash "$SLCODE_FLOW_DIR/sync.sh"', on: { ok: review, fail: work } }
  review:
    agent: team
    as: reviewer
    model: haiku
    guide: 변경을 점검한다.
    next:
      ok: merge-do
      redo: { to: work, args: [reason] }
  merge-do:  { run: wtree merge --squash, on: { ok: done, fail: work } }
  test-do:   { run: pnpm test }
  done:      { end: true }
```

| 자리 | 칸 | 값 |
| --- | --- | --- |
| 맨 위 | `description` | 글, 생략 가능 |
| 맨 위 | `hidden: true` | 에이전트가 보는 flow 목록에서 뺀다. 생략하면 보인다 |
| 맨 위 | `vars` | 변수 이름 → `string` 또는 `number`. 이름은 인자 이름과 같은 규칙 |
| 맨 위 | `start` | 시작 노드, 필수 |
| 맨 위 | `max-visits` | 양의 정수, 생략하면 10 |
| 맨 위 | `nodes` | 노드 이름 → 노드. 이름은 `[a-z0-9]` 로 시작하는 `[a-z0-9-]` |
| 메인 노드 | `agent: main` | 세션의 에이전트가 맡는다 |
| 팀원 노드 | `agent: team` | 닿을 때마다 팀원 세션을 새로 띄우고, 팀원이 선을 고르면 그 턴 뒤 닫는다 |
| 팀원 노드 | `as` | 팀원 정의 이름, 생략 가능 |
| 팀원 노드 | `model` | `slcode team new -m` 과 같은 규칙, 정의의 model 보다 앞선다 |
| 메인·팀원 노드 | `guide` | 노드에 닿을 때 에이전트가 보는 글, 생략 가능 |
| 메인·팀원 노드 | `next` | 이름 → 가는 노드, 또는 `{ to, args, guide }`. 팀원 노드는 하나 이상 |
| 메인 노드 | `tool` | 이름 → 시작 스크립트 노드, 또는 `{ to, args, guide }`. 꼴은 `next` 와 같다. 메인 노드는 `next`·`tool` 가운데 하나 이상 |
| next·tool | `to` | 가는 노드 |
| next·tool | `args` | 인자 목록. `이름`(필수), `이름?`(빼도 된다), `{ 이름: [값, ...] }`(그 값 가운데 하나), `{ 이름?: [값, ...] }`. 이름은 `[a-z]` 로 시작하는 `[a-z0-9_]` |
| next·tool | `guide` | 목록에서 옆에 보이는 글 |
| 스크립트 노드 | `run` | bash 명령. env 에 `ARG_<이름>`, `VAR_<이름>`, `SLCODE_FLOW_DIR` |
| 스크립트 노드 | `on.ok`, `on.fail` | 종료 코드 0 이면 ok, 아니면 fail. 둘 다 필수. tool 의 노드는 빼도 된다(그 결과에서 tool 이 끝난다), `on` 전체도 |
| 스크립트 노드 | `on.yes`, `on.no` | 조건 노드. `ok`·`fail` 대신 쓴다. 종료 코드 0 이면 yes, 아니면 no. 아니오는 실패가 아니라서 화면에 회색 예·아니오로 보이고 지나온 길에는 `→ yes`·`→ no` 로 적힌다. 둘 다 필수(tool 의 노드는 빼도 된다) |
| 스크립트 노드 | `sync: true` | 동기 노드. 생략하면 비동기. tool 의 노드는 받지 않는다 |
| 메인·팀원·스크립트 노드 | `max-visits` | 맨 위 값을 덮는다. tool 의 노드는 받지 않는다 |
| 끝 노드 | `end: true` | 닿으면 flow 가 끝난다. `max-visits` 는 받지 않는다 |

노드는 `agent`·`run`·`end` 중 정확히 하나를 가진다. 모르는 칸, 없는 노드를 가리키는 선, 에이전트 노드를 거치지 않고 스크립트 노드끼리 도는 고리(tool 의 노드는 된다)는 enter 가 거절한다. 인자는 다음 에이전트 노드에서 멈출 때까지 이어지는 스크립트 노드에 모두 전해진다.

짧은 꼴 `{ … }` 안에서 쉼표는 칸을 나눈다. 쉼표나 `:` 가 든 글은 따옴표로 감싼다. `{ guide: sync, test 뒤 }` 는 `test 뒤` 를 모르는 칸으로 읽어 거절된다.

## 돌아가는 방식

- flow 에 들어가면 첫 노드의 안내를 `<slcode-flow-enter:<flow>>` 와 `</slcode-flow-enter:<flow>>` 사이에 준다. `slcode flow enter` 의 출력이 이 꼴이고, `team new --flow` 팀원의 첫 메시지는 이 꼴 뒤에 빈 줄과 지시가 붙는다(지시가 없으면 이 꼴만).
- 세션의 시스템 프롬프트에는 쓸 수 있는 flow 의 이름과 `description` 이 실린다. 에이전트는 사용자의 요청이 그 가운데 하나와 맞으면 스스로 들어간다. 팀원으로 띄울 때만 쓰는 flow 는 `hidden: true` 로 목록에서 뺀다. 뺀 flow 도 이름이나 경로로 들어갈 수 있고 `slcode flow status` 목록에도 나온다. 목록은 세션이 뜰 때 만든다.
- next 를 고르면 곧 돌아온다. 스크립트 노드를 차례로 실행해 다음 메인 노드나 끝, 멈춤에 닿으면 지나온 길과 다음 노드의 안내가 메시지 한 장(kind=flow)으로 온다. 팀원 노드에 닿을 때는 메인을 깨우지 않는다.
- 고른 next 바로 뒤에 동기 노드(`sync: true`)가 이어지면 next 가 기다린다. 동기 노드만 지나 다음 메인 노드나 끝, 멈춤에 닿으면 같은 내용을 메시지 대신 next 의 결과로 돌려준다. 동기가 아닌 스크립트 노드나 팀원 노드에 들어갈 때, 30초가 지날 때, next 가 중단될 때 그 자리에서 곧 돌아오고 결과는 메시지로 온다. 그래서 `메인 → 비동기 → 동기` 의 뒤쪽 `sync` 는 뜻이 없다. 처음 노드가 동기 노드인 enter 도 같다.
- 노드에 들어갈 때 방문 수를 센다. 상한에 닿으면 들어가지 않고 멈춘다(blocked). 그 뒤에는 `slcode flow leave` 만 받는다. tool 은 방문 수를 세지 않는다.
- 정의는 enter 때 통째로 읽어 둔다. 도중에 `FLOW.yaml` 을 고쳐도 진행 중인 flow 는 바뀌지 않는다.
- 스크립트가 도는 동안 slcode 가 죽으면, 다시 뜬 뒤 그 노드를 다시 돌리지 않고 선을 고른 노드로 돌아가 알린다. tool 도 같다.
- 맨 위 flow 가 메인 노드에서 기다릴 때 다른 flow 에 들어가면 위에 쌓인다. 위의 flow 가 끝나거나 그 flow 에서 나가면 아래 flow 가 그 노드에서 이어진다. 같은 이름은 두 번 쌓지 않는다.
- 상태는 세션 폴더의 `flow/state.json`, 스크립트 출력은 `flow/<번호>-<노드>.log` 다.
