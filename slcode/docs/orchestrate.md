# orchestrate

slcode 에 들어 있는 에이전트 플러그인이다. flow 셋(orchestrator·leader·worker)으로 세션이 팀원에게 일을 맡긴다. Claude·Codex 채팅에서 `/roleas orchestrator` 로 시작한다. flow 의 형식은 [flow.md](flow.md)에 있다.

기본은 2단계다. orchestrator 가 worker 를 띄우고, 큰 일은 leader 에게 맡긴다. leader 는 worker 로 일을 나누고 끝나면 land 한다. 설정 없이 돈다.

## 팀원이 일하는 곳

leader·worker tool 의 인자로 정한다.

| 인자 | 일하는 곳 |
| --- | --- |
| 없음 | 띄운 세션과 같은 폴더 |
| `dir` | 그 폴더. 없으면 만든다. 다른 repo 의 checkout 을 줘도 된다 |
| `wt: "true"` | 띄운 세션의 checkout 에서 가른 새 git worktree. 브랜치 이름은 `name` 이다 |

worktree 팀원의 `name` 은 브랜치 이름처럼 짓는다. `feat/login` 이면 브랜치는 `feat/login`, 폴더는 `<repo>.worktrees/feat-login` 이다.

worktree 팀원만 sync·merge 가 일한다. merge 는 부모 브랜치에 합치고 부모 세션에 결과 한 줄을 보낸다. `report` 인자를 주면 그 글이 결과 줄 아래에 붙어 간다.

```
merged feat/login into main as 1a2b3c4d (squash): fix: 로그인

changed: 세션 만료 처리
left: 다국어 문구
```

## 팀원 목록

`team` tool 은 이 세션 아래의 팀원을 보인다. CLI 는 `slcode team list [--json]` 이다. 팀원이 띄운 팀원은 들여 쓴다. 꺼진 팀원도 나온다.

```
dev/harness  a7b8c9d0  idle     leader:lead  dev/harness -> main (not merged)       /ws/superlite.harness/dev-harness
  fix/login  4d5e6f70  working  worker:work  fix/login -> dev/harness (no commits)  /ws/superlite.harness/fix-login
feat/list    9c1e2a3b  closed   -            feat/list -> main (merged)             /ws/slcode.worktrees/feat-list
```

칸은 이름, 세션 id, 상태, flow 위치, worktree, 폴더다. worktree 칸의 괄호는 `no commits`, `not merged`, `merged`, `removed` 가운데 하나이고, 커밋하지 않은 변경이 있으면 `uncommitted changes` 가 붙는다.

## 3단계 규칙: tiered.yaml

orchestrator 아래에 오래 사는 층 leader 를 두고 그 아래에 worker 를 두려면 `.slcode/orchestrate/tiered.yaml` 을 쓴다. 고급 기능이다. 이 파일이 없거나 그 repo 의 항목이 없으면 위의 2단계 그대로 돈다.

```yaml
# ws/.slcode/orchestrate/tiered.yaml
repos:
  app:                          # 본 checkout 폴더. 이 파일이 든 .slcode 의 부모 폴더(ws) 기준
    leader:
      branch: dev/{lane}        # 층 leader 의 브랜치 이름 꼴
      folder: app.{lane}        # 그 leader 의 worktree 와 그 leader 의 worker 들이 놓이는 폴더
    worker:
      names: [feat/*, fix/*]    # worker 브랜치 이름 꼴
    merge-in:                   # 받는 브랜치 → 받는 방식 (squash | no-ff)
      main: squash
      dev/*: squash
    include:                    # 팀원의 지시문에 붙일 파일
      - COMMON.md
      - app.{lane}/CLAUDE.md
```

이 규칙으로 orchestrator 가 `name: dev/harness, wt: "true"` 로 leader 를 띄우고 그 leader 가 `name: feat/x, wt: "true"` 로 worker 를 띄우면 이렇게 놓인다.

```
ws/
  app/                 orchestrator (main)
  app.harness/
    dev-harness/       leader (브랜치 dev/harness)
    feat-x/            그 leader 의 worker (브랜치 feat/x, dev/harness 로 합친다)
  app.worktrees/
    fix-y/             orchestrator 가 바로 띄운 worker (main 으로 합친다)
```

| 칸 | 하는 일 |
| --- | --- |
| `repos.<폴더>` | 규칙을 적용할 repo 의 본 checkout. worktree 안의 세션도 자기 repo 의 항목을 쓴다 |
| `leader.branch` | 새 leader worktree 의 이름이 이 꼴에 맞아야 한다. 맞지 않으면 띄우지 않고 허용 꼴을 보인다 |
| `leader.folder` | leader 의 worktree 를 두는 폴더. 그 leader 의 checkout 에서 띄운 worker 의 worktree 도 여기에 둔다 |
| `worker.names` | 새 worker worktree 의 이름이 이 가운데 하나에 맞아야 한다. 칸이 없으면 제약이 없다 |
| `merge-in` | 부모 브랜치가 맞는 첫 꼴의 방식으로 합친다. 맞는 꼴이 없으면 worker 는 squash, leader 는 no-ff |
| `include` | 띄울 때의 파일 내용을 팀원의 지시문 끝에 붙인다 |

- 꼴에서 `*` 는 한 글자 이상이다. `{이름}` 은 `/` 가 없는 한 글자 이상을 잡고, `folder`·`include` 의 `{이름}` 을 그 값으로 채운다.
- 대괄호 목록 안에서는 `{이름}` 이 든 값을 따옴표로 감싼다(`['app.{lane}/CLAUDE.md']`). 위처럼 줄마다 `-` 로 적으면 따옴표가 필요 없다.
- `{이름}` 이 든 `include` 는 그 파일이 있는 층의 팀원에게만 붙는다. 층 밖(main 에서 띄운 worker)과 파일이 없는 층은 건너뛴다. `{이름}` 이 없는 항목의 파일이 없으면 팀원을 띄우지 않는다.
- 층 leader 는 land 하지 않고 계속 일을 나눈다. 부모 브랜치로 합치는 일은 사용자가 시킬 때만 한다. `dir` 로 층 checkout(`dev/harness` 가 꺼내진 폴더)에 띄운 leader 도 층 leader 다.
- squash 는 브랜치를 커밋 하나로 고쳐 쓴다. 그 브랜치에서 갈라진 브랜치가 남아 있으면 거절한다.
- 파일은 그 repo 의 본 checkout 폴더에서 위로 올라가며 처음 만난 것 하나를 쓴다.

이 파일을 읽는 것은 flow 의 tool 이 부르는 두 명령뿐이다. `slcode team new` 와 `slcode team merge-worktree` 는 이 파일을 보지 않는다.

`folder` 와 `include` 가 하는 일은 `slcode team new` 의 두 옵션으로도 할 수 있다. `--worktree-root <폴더>` 는 새 worktree 를 둘 폴더이고, `--instructions-file <파일>`(여러 번)은 파일 글을 `Contents of <절대 경로>:` 머리와 함께 팀원 지침에 싣는다. `include` 도 이 길로 실린다. 이 규칙 파일을 쓰지 않는 도구(agent-toolkit 의 flow 등)는 두 옵션을 쓴다.

```
slcode orchestrate new leader|worker -t -n <이름> [--cwd <폴더> | --worktree] -- <지시>
slcode orchestrate merge leader|worker -- <메시지>
```
