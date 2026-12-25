#!/usr/bin/env node
// 단독 실행 진입점 — 동사 하나를 받아 한 번 부르고 끝난다. 인자 없는 slcode 는 도움말만 (ticket slcode-verbs, 사용자 확정 2026-10-02).
//   세션 수명  new [folder] | resume [<s>] | continue [folder] | import <파일> [folder] | import --from claude|codex <벤더 세션 id> | export <s> [<파일>] | list [--all] [--json] | rename <s> <title> | close <s> | delete <s>
//   대화       prompt <s> <text> | interrupt <s>
//   조회       status <s> | pending <s> | last <s> [--turn N] | log <s> [--since N] [--tail N]      — 평문 기본, --json 이면 같은 내용을 JSON 으로
//   응답       respond <s> <req> allow|deny [--remember] | respond <s> <req> --answer <text> | respond <s> <req> --json '<updatedInput>'
//   메시지     mail <to> <text> [--from X] [--re <id>] | (세션 안) check | ask <to> <text> [--timeout S] | reply <id> <text>
// <s>·<to> 는 모든 동사에서 세션 id 또는 유일한 제목. 옛 동사(send·approve·shutdown·post·폴더 위치 인자)는 폐기, 폴백 별칭 없음.
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { BUILTIN_DIR, connectSession, diskBuild, type RpcClient } from './client.js';
import { sendMail, sessionMeta } from './mail.js';
import { CLAUDE_PREFIX } from './claudePeer.js';
import { EventLog } from './eventLog.js';
import { corePaths, readOrCreateToken } from './paths.js';
import { readSettings } from './settings.js';
import type { EntryHandle } from './entry.js';
import { reachable, closedSessions, closedTime, discardSession, isLoopback, lastExit, pairOf, sockAlive } from './live.js';
// 무거운 모듈(SDK·serve 를 끌어오는 것)은 쓰는 동사에서 import 한다 — 시작 화면 카드는 요청마다 `slcode start-call` 을 띄워, 정적 import 면 요청 하나에 0.25초가 들었다 (ticket slcode-provider-panel-slow)
import type { PromptMethod } from './promptMethods.js';
import { CLAUDE_EFFORTS, sessionEnv, sessionParams } from './base.js';
import { randomUUID } from 'node:crypto';
import { loadSpec, type Profile } from './profiles.js';
import type { ProfileMethod } from './profileMethods.js';
import { providerMethod, PROVIDER_METHODS, type ProviderMethod } from './providerMethods.js';
import { findAgent, listAgents, modelVendor, type AgentDef } from './teamAgents.js';
import { createWorktree, mergeWorktree, nameFrom, openChildren, parentBranch, removeWorktree, syncWorktree, worktreeLoss, worktreeStatus, type Loss } from './worktree.js';
import { mergeMode, planTeammate, type Role, type TierPlan } from './tiered.js';
import { summarize } from './activity.js';
import { enterText, flowText, parseExitArgs, whereText } from './flow.js';
import { valueText } from './flowExpr.js';
import { isFlowPath } from './flowDef.js';
import type { Worktree } from './worktree.js';
import { CoreError, ERR, FILES, PERMISSION_MODES, TEAM_PRESETS, type ApprovalRequest, type BgTask, type LoggedEvent, type Methods, type SessionInfo, type Vendor } from './protocol.js';

type Flags = { port?: string; host?: string; stdio?: boolean; vendor?: string; mode?: string; title?: string; model?: string; effort?: string; profile?: string; env?: string[]; param?: string[]; since?: string; tail?: string; turn?: string; dir?: string; raw?: boolean; 'no-inspect'?: boolean; all?: boolean; force?: boolean; json?: boolean; remember?: boolean; from?: string; unset?: string[]; re?: string; timeout?: string; answer?: string; 'no-web'?: boolean; web?: boolean; takeover?: boolean; version?: boolean; help?: boolean; 'from-start'?: boolean; to?: string[]; remove?: boolean; name?: string; options?: string; subagent?: boolean; teammate?: boolean; detached?: boolean; lazy?: boolean; wait?: boolean; agent?: string; cwd?: string; worktree?: string; 'worktree-root'?: string; 'instructions-file'?: string[]; flow?: string; var?: string[]; self?: boolean; key?: string; squash?: boolean; 'no-ff'?: boolean };

const HELP = `usage: slcode [옵션] | slcode <동사> ...   (<s>·<to> 는 세션 id 또는 유일한 제목. * 는 세션 안(SLCODE_SESSION_ID)에서만)

  slcode                         시작 화면 — 지금 폴더에서 새 세션(프로필을 골라)·이어서 하기(꺼진 세션)·새 프로필 만들기.
                                 superlite 안이면 카드로, 밖이면 루프백 웹으로 연다 (--web·--host·--port·--dir 만 받는다)

세션 수명
  new·resume·continue 는 superlite 터미널 안이면 그 터미널의 deck 에 카드로 연다. superlite 밖이거나 --web 이면 세션(core)을
  띄우고 이 프로세스가 웹을 연다 (Ctrl-C 로 닫는다). 이미 살아 있는 세션이면 그 카드로 가거나 웹 주소를 출력한다.
  --host H·--port N 은 웹으로 열 때 쓴다. --no-web 과는 함께 쓸 수 없고, superlite 안에서는 --web 과 함께 쓴다
  new [folder] [--web] [--host H] [--port N] [--no-web] [--raw] [--no-inspect] [--mode M] [--title T] [--vendor claude|codex|antigravity] [--model M] [--effort E] [--profile P] [--env NAME=VALUE ...] [--param|-P NAME=VALUE ...] [--stdio] [-- <첫 프롬프트>]
                                 새 세션 — 폴더는 꼭 적는다 (지금 폴더는 slcode new .). 바로 대화 화면으로 간다
                                 --profile: 시작 프로필 (생략 시 default, slcode profile list). 세션은 그 이름을 기억해 resume 때도 따른다.
                                 첫 메시지 전에는 대화 화면 가운데에서 바꿀 수 있다
                                 --model·--effort: 새 세션의 모델·effort (생략 시 화면에서 마지막으로 고른 값). Claude effort 는 low|medium|high|xhigh|max.
                                 --model anthropic:<모델>·openai:<모델>·antigravity:<모델> 은 벤더도 고른다 (claude·codex·antigravity, --vendor 생략 가능)
                                 --mode: 권한 모드 default|auto|bypassPermissions (화면의 승인 요청·자동 승인·전체 액세스), 생략 시 마지막으로 고른 값(처음은 auto)
                                 모델에 없는 effort 는 세션에 경고를 남기고 벤더 기본으로 돈다
                                 -- 뒤의 단어들은 첫 프롬프트 — 세션이 뜨자마자 첫 턴으로 들어간다 (예: slcode new -- "$(cat plan.md)")
                                 --env NAME=VALUE: 세션의 Claude·Codex 프로세스 env (여러 번). 세션이 기억해 resume·벤더 재기동 때도 넣는다.
                                 SLCODE_* 는 줄 수 없고, 플러그인 env 와 이름이 겹치면 플러그인 값이 이긴다
                                 --param NAME=VALUE (-P): 세션 인자 (여러 번). 플러그인의 part 조건(when param)이 보고, js/ts 훅은
                                 hook.session.params, 에이전트 프로세스는 env SLCODE_PARAM_<NAME> 으로 읽는다. 물려받은 SLCODE_PARAM_* 는 지운다
                                 --model·--effort·--profile·--env·--param·첫 프롬프트는 새 세션에만 — resume·import·꺼진 세션을 찾은 continue 에 주면 오류
                                 --no-inspect: 설정 창의 '새 세션 inspect' 가 켜져 있어도 끈 채로 시작한다 (resume 이면 켜져 있던 것을 끈다).
                                 inspect 는 벤더(Claude·Codex)의 API 요청·응답 원본을 세션 폴더 inspect/ 에 남긴다 — 떠 있는 세션은 화면 헤더의 inspect 스위치로 켜고 끈다
                                 --stdio: stdin/stdout 을 프레임 연결로 (첫 줄 {"url","id","sock"}, 그 전에 오류로 끝나면 {"fatal"}; superlite 서비스용). resume·continue 도 받는다
                                 resume <s> --stdio --takeover: 살아 있는 세션의 소유권을 빼앗아 붙는다 (카드 핸드오프)
  resume [<s>]                   저장된 세션을 다시 띄운다. <s> 가 없으면 현재 폴더의 꺼진 세션 목록 (superlite 안이면 카드에서 고른다)
  continue [folder]              그 폴더에서 가장 최근에 꺼진 세션을 resume (없으면 새 세션)
  import <file> [folder] [--title T]
                                 export <s> <file> 로 쓴 세션 파일을 그 폴더(없으면 지금 폴더)의 새 세션으로 들여와 resume.
                                 지난 대화와 모델 기억이 이어진다. 늘 새 세션 id — 같은 파일을 두 번 들여오면 세션이 둘
  import --from claude|codex <벤더 세션 id> [--title T]
                                 Claude Code·Codex 세션을 복제해 slcode 세션으로 만들고 resume (원본은 그대로, 폴더는 벤더 기록에서).
                                 이전 대화도 옮겨 보인다 (Claude 는 마지막 compact 뒤부터). 같은 원본을 다시 import 하면 또 새 복제본.
                                 slcode 세션이 이어 쓰는 벤더 세션 id(export 뒤 벤더에서 이어 간 것)면 늘어난 턴을 그 세션에 붙인다
  fork [<s>] [--title T]         세션을 같은 폴더·같은 설정(모델·effort·권한 모드·프로필·env·세션 인자)의 새 세션으로 복제하고 resume (원본은 그대로).
                                 마지막으로 끝난 턴까지 복제한다 (진행 중인 턴은 넣지 않는다). 세션 안에서 <s> 를 빼면 지금 세션.
                                 제목은 생략 시 "<원본 이름> (forked)" (둘째부터 "(forked N)"). 세션 안이고 superlite 밖이면 id 만 출력한다 (slcode resume <id> 로 연다)
  export <s>                     그 세션을 벤더 하네스에서 이어 갈 명령을 출력 (cd <폴더> && claude --resume <id> | codex resume <id>)
  export <s> <file>              그 세션을 파일 하나로 (다른 머신·다른 폴더로 옮길 때, slcode import <file> 로 들여온다).
                                 도구 출력까지 대화 전체가 들어간다 — 비밀처럼 다룬다
  list [--all] [--json]          살아 있는 세션 — 줄마다 id·벤더·상태·제목·폴더, 팀원은 leader <id>, 세션 안이면 자기 줄 끝에 <- you
                                 (--all 은 꺼진 세션까지, --json 이면 JSON)
  rename <s> <title> | close <s> [--force] | delete <s>
                                 --force 는 3초 안에 닫히지 않으면 세션 프로세스를 kill 한다. 자기 세션은 selfEnd 팀원만 닫는다
대화
  prompt <s> <text>              턴을 넣는다
  interrupt <s>
조회 (평문 기본, --json 이면 JSON)
  status <s>                     상태·모델·권한 모드·비용·대기 요청 수
  pending <s>                    대기 중인 승인·질문 (요청 id·종류·도구 또는 질문·입력 요약·선택지)
  last <s> [--turn N]            마지막 답 (N 턴 전의 답)
  log <s> [--since N] [--tail N] 이벤트를 한 번 출력 (꺼진 세션은 로그 파일에서)
응답 (요청 id 는 pending 에서)
  respond <s> <req> allow|deny [--remember]
  respond <s> <req> --answer <text>         질문에 답 (선택지 번호·라벨·자유 텍스트)
  respond <s> <req> --json '<updatedInput>'  입력 수정·여러 질문 등 복잡한 답
메시지 (<to> 는 켜진 세션의 id 또는 제목 — 꺼진 세션에는 보내지 않는다)
  mail <to> <text> [--from X] [--re <id>] [--lazy]
                                 보낸 이는 --from, 없으면 지금 세션, 세션 밖이면 unknown. --re 는 그 메시지의 답장으로.
                                 받는 세션이 일하는 중이어도 바로 넣는다 (Claude 는 다음 도구 호출 사이에). --lazy 면 받는 세션이 일을 마친 뒤에.
                                 팀원 세션 안에서 <to> 가 leader 면 리더 세션 (SLCODE_PARENT_ID). 같은 이름이 여럿이면 자기 팀(리더·팀원)의 것
                                 세션 안에서 <to>·<s> 가 pair 면 side chat 의 짝 (mail·ask·last·log 등)
  mail claude:<name> <text> [--from <s>]
                                 Claude Code 세션에 보낸다 (<name> 은 Claude Code 의 세션 이름). 세션 안에서, 또는 --from 으로 보내는 slcode 세션을 정해서.
                                 slcode 세션은 Claude Code 의 세션 목록에 slcode-<제목> 으로 보이고 SendMessage 로 받는다
* check                          밀린 메시지를 지금 읽는다
* ask <to> <text> [--timeout S]  묻고 답장을 기다린다
* reply <id> <text>              받은 메시지에 답장
팀원 (세션 안의 에이전트가 친다 — 사람이 새 세션을 열 때는 new)
* team new [--cwd <folder> | --worktree [name] [--worktree-root <folder>]] [--instructions-file <file>]... [--subagent|-s | --teammate|-t | --detached|-d] [--wait] [--agent A] [--flow F [--var <이름>=<값>]...] [-n name] [-m model] [-e effort] [--mode M] [--profile P] [-o '<JSON>'] [-- <지시>]
                                 이 세션(리더)이 팀원 세션을 띄우고 id 를 출력한다. 작업 폴더는 --cwd, 생략하면 지금 폴더. 지시는 -- 뒤나 stdin(heredoc).
                                 --worktree: 지금 폴더가 속한 git checkout 의 HEAD 에서 새 브랜치 <name>(feat/x 도 된다)을 만들어 <repo>.worktrees/<name 의 / 를 -> 에서 띄운다.
                                 name 을 빼면 -n 이름에서 짓는다. 가른 브랜치는 git config branch.<name>.slcodeparent 에 적는다.
                                 추적하지 않는 파일은 .worktreeinclude 에 적은 것만 복사한다. --cwd 와 함께 쓰지 않는다.
                                 이름을 주었는데 그 브랜치나 폴더가 이미 있으면 거절한다 (-n 에서 지은 이름만 -2 를 붙인다).
                                 --worktree-root: 새 worktree 를 <repo>.worktrees 대신 이 폴더 아래에 만든다. 없으면 만들고 .gitignore(*)를 넣는다. --worktree 와 함께만.
                                 --instructions-file: 그 파일의 글을 'Contents of <절대 경로>:' 머리와 함께 팀원의 지침에 싣는다(여러 번, 준 순서로, --agent 본문 뒤).
                                 첫 지시와 달리 대화가 압축돼도 남는다. 없는 파일이면 띄우지 않는다. 두 옵션의 상대 경로는 이 셸의 폴더 기준.
                                 --subagent(기본): 리더가 입력을 쥐고 답을 받는다, 답하면 닫히고 다시 시키면 다시 뜬다, 리더가 닫히면 같이 닫힌다, 질문 도구·팀원 만들기는 못 한다.
                                 --wait: 첫 지시의 답을 기다려 id 대신 그 답을 출력한다 (답을 받는 팀원만).
                                 --teammate: 첫 지시 뒤에는 메시지로만 주고받고 리더가 닫혀도 산다. --detached: 리더와 상관없는 세션.
                                 -s·-t·-d 는 관계 프리셋, -o 는 그 위에 얹는 옵션 (true|false): link inputControl outputToLeader askToLeader endWithLeader endWithAnswer noTeam cleanWithLeader notifyEnd selfEnd.
                                 notifyEnd: 리더가 닫지 않았는데 팀원이 끝나면 리더에게 kind=closed 메시지 (--subagent 기본 켜짐).
                                 cleanWithLeader: 리더가 닫힐 때 worktree 를 잃을 작업이 없으면 지운다 (endWithLeader 가 있어야, --subagent 기본 켜짐).
                                 -m 은 모델 이름 또는 anthropic:<모델>·openai:<모델>. 주지 않은 모델·effort·권한 모드는 리더를 따른다.
                                 --profile 을 주지 않으면 리더 프로필의 '하위 세션' 정책을 따른다 (기본은 리더 프로필).
                                 --agent 는 .slcode/agents/<A>.md(리더 폴더에서 위로)·<상태 폴더>/agents/<A>.md 의 에이전트 정의 — 본문은 팀원의 지시문, frontmatter 의 model·effort·mode·relation·profile·flow 는 주지 않은 옵션의 기본값.
                                 --flow: 팀원이 뜨자마자 그 flow 를 시작한다(이름은 팀원 폴더에서 flow enter 처럼 찾고, 정의의 flow: 경로는 정의 파일 폴더 기준).
                                 첫 메시지는 <slcode-flow-enter:<flow>> 로 감싼 첫 노드 안내와 지시. 시작하지 못하면 팀원을 띄우지 않고 종료 코드 2. --wait 와는 쓰지 않는다.
                                 --var: 그 flow 의 변수 처음 값(여러 번, 값은 글 그대로 — 수 변수면 수여야 한다).
                                 팀원에게 지시는 prompt·interrupt·respond·close <팀원> 이 리더 core 를 거쳐 간다. prompt <팀원> --wait 는 답을 기다려 출력한다
  team clean-worktree <팀원> [--key K] [--json] | team clean-worktree --self [--key K] [--json]
                                 team new --worktree 로 띄운 팀원의 worktree 와 브랜치를 지운다. 켜져 있으면 먼저 닫는다. 세션 기록은 남는다.
                                 --self 는 팀원 세션 안에서 자기 것을 지운다 (자기 세션은 닫지 않는다).
                                 커밋하지 않은 변경이 있거나 브랜치가 부모 브랜치(slcodeparent)에 반영되지 않았으면 거절하고 확인 키를 보인다.
                                 그 작업을 버리려면 --key <키> 로 다시 친다 — 그사이 무엇이든 바뀌면 키도 바뀐다.
                                 그 브랜치에서 갈라진 브랜치가 남아 있으면 --key 로도 지우지 않는다.
  team merge-worktree --self --squash|--no-ff -- <메시지>
                                 이 세션의 worktree 브랜치를 부모 브랜치(slcodeparent)에 합친다. 세션과 worktree 는 그대로 둔다.
                                 충돌할 것이면 아무것도 바꾸지 않고 거절한다. 커밋하지 않은 변경은 stash 했다가 되돌린다. 합칠 것이 없으면 그렇다고만 알린다.
                                 --squash 는 이 브랜치를 커밋 하나로 고쳐 쓰므로, 이 브랜치에서 갈라진 브랜치가 남아 있으면 거절한다.
  team sync-worktree --self      부모 브랜치를 이 세션의 worktree 브랜치에 merge 한다. 충돌할 것이면 아무것도 바꾸지 않고 거절한다.
                                 --json 이면 결과를 JSON 으로: {removed, path, branch} · 이미 지웠으면 already · 거절이면 {removed: false, reasons, key}
  team list [--json]             이 세션 아래의 팀원을 나무로 보인다 (이 세션이 띄운 팀원과 그 팀원이 띄운 팀원, 꺼진 팀원 포함).
                                 줄마다 이름·id·상태·flow 위치·worktree 브랜치와 부모 브랜치(no commits | not merged | merged | removed)·폴더.
내장 orchestrate (orchestrator·leader·worker flow 의 tool 이 부른다 — docs/orchestrate.md)
  orchestrate new leader|worker -n <name> [--cwd <folder> | --worktree] -- <지시>
                                 그 역할의 flow 로 팀원을 띄운다 (team new --flow <역할> --var parent=<이 세션> 과 같다, worktree 면 wt=true). 관계 옵션도 team new 와 같아 flow 의 tool 은 -t 를 준다.
                                 .slcode/orchestrate/tiered.yaml 에 이 repo 의 규칙이 있으면 worktree 폴더·브랜치 이름 꼴·붙일 지침 파일을 그 규칙으로 정한다.
  orchestrate merge leader|worker -- <메시지>
                                 이 세션의 worktree 브랜치를 부모 브랜치에 합친다. 방식은 tiered.yaml 의 merge-in, 없으면 worker squash·leader no-ff.
background 실행 (세션 안의 에이전트가 친다 — Claude 세션은 같은 일을 하는 BackgroundRun·BackgroundStop 도구도 있다)
* bg run [-n <설명>] [--cwd <folder>] -- <명령>
                                 명령을 시간 제한 없이 띄우고 작업 id 와 출력 파일(stdout·stderr)을 두 줄로 출력한다. 폴더를 빼면 지금 폴더.
                                 -- 뒤 낱말이 하나면 그대로 셸 명령('python3 -m http.server 8080'), 여럿이면 셸이 나눈 낱말 그대로.
                                 Esc(중지)에는 살고 세션을 닫으면 꺼진다. 스스로 끝나면 이 세션이 <slcode-message from="bg:<id>" kind="exited"> 를 받는다
* bg stop <id>                   프로세스 그룹에 SIGTERM, 5초 안에 끝나지 않으면 SIGKILL. 끝난 꼴을 출력한다 (메시지는 오지 않는다)
* bg list                        이 세션의 작업 — id·상태·시작 시각·설명·명령·출력 파일
flow 절차 (세션 안의 에이전트가 친다 — Claude·Antigravity 세션은 같은 일을 하는 FlowEnter·FlowNext·FlowTool·FlowLeave·FlowStatus 도구도 있다)
* flow enter <flow | 경로> [--var <이름>=<값>]...
                                 절차 .slcode/flows/<flow>/FLOW.yaml(폴더에서 위로, 그다음 상태 폴더의 flows/, 실린 플러그인의 flows/) 또는 그 경로의 FLOW.yaml·.yaml 을 시작한다.
                                 진행 중인 flow 가 메인 노드에서 기다리면 그 위에 쌓이고, 끝나거나 멈추면 아래 flow 가 그 노드에서 이어진다
* flow next <flow>:<선> ['<인자 JSON>']
                                 맨 위 flow 의 지금 에이전트 노드에서 next 를 고른다. 인자는 매핑 하나 — 한 줄 JSON 낱말, 또는 낱말 없이 stdin 의 YAML
                                 (heredoc: flow next release:commit <<'EOF' … EOF — 긴 글은 키: | 아래에 들여 쓴다). 키 뒤 ? 는 빼도 되는 인자. 곧 돌아오고, 그 길의 스크립트 노드를 core 가 실행해
                                 다음 에이전트 노드나 끝에서 멈추면 결과가 메시지로 온다. 거절(맨 위가 아닌 flow, 선·인자 틀림)은 종료 코드 2
* flow tool <flow>:<이름> ['<인자 JSON>']
                                 맨 위 flow 의 지금 메인 노드에서 tool 을 쓴다. 그 tool 의 스크립트 노드들을 돌리고 같은 노드로 돌아와
                                 단계마다 한 줄과 마지막 출력 끝을 보인다. 방문 수는 세지 않고, 한 번에 500단계까지. 실패하면 종료 코드 1.
                                 5분을 넘기면 먼저 돌아오고 결과는 메시지로 온다. 인자는 next 와 같다
* flow status                    지금 위치 — flow 와 노드, 그 노드의 방문 수·안내·나가는 선 (flow 가 없으면 쓸 수 있는 flow 목록)
* flow leave                     맨 위 flow 에서 나간다 (도는 스크립트는 끈다)
* flow var <식>                  flow 변수(FLOW.yaml 의 vars)를 넣거나 읽고 값만 출력한다. 변수는 <flow>:<이름>, 수, "글"(큰따옴표)을 + 로 잇는다(수는 - 도).
                                 <flow>:<이름>=<식> 은 넣고 그 값을 출력한다. 예: flow var leader:count=leader:count+1 · flow var 'leader:parent="claude:이름"'
* flow inspect [<flow>]          진행 중인 그 flow(빼면 맨 위)의 변수 — 이름·타입·값
플러그인 (Claude·Codex 세션에 싣는다. 바꾼 설정은 새 세션부터, 떠 있는 세션은 사이드바의 다시 싣기로 — Codex 는 skill 만. 결과는 글로, --json 이면 JSON)
  plugin new <folder>            빈 플러그인(slcode-plugin.json 과 part main)을 만들고 설치한다. 이름은 폴더 이름
  plugin add <folder|github url> [--strict]
                                 slcode-plugin.json(애드온은 slcode-addon.json)이 있는 원본 폴더를 설치한다. 같은 내용이면 아무것도 하지 않는다
                                 https://github.com/<owner>/<repo>[/tree/<브랜치·태그>[/<하위 폴더>]] 는 git 으로 받아 설치한다
                                 고장 난 부분(깨진 훅 등)은 빼고 설치한다. --strict 면 inspect 에 오류가 있을 때 설치하지 않는다
  plugin update <name> [--strict]
                                 설치할 때 준 폴더나 주소에서 다시 가져온다. 같은 내용이면 아무것도 하지 않는다
  plugin remove <name> [--cascade]
                                 설치와 설정, export 를 지운다 (없어도 성공). 의존하는 애드온이 있으면 --cascade 로 함께 지운다
  plugin set <name> <part>=on|off <option>=<value> ...
                                 플러그인 기본 설정을 바꾼다 (필수 part 는 끌 수 없다)
  plugin list [--json]           설치한 플러그인, 호환 등급(full|partial)과 빠지는 것, part·옵션 값, 마지막 빌드 보고, export
  plugin inspect <name|folder> [--json]
                                 part 별로 든 것(skill·지시문·훅·명령·MCP·flow·서브에이전트·bin)과 오류·경고, 하네스별 빠지는 것.
                                 / 가 들어가거나 . 으로 시작하면 설치하지 않은 폴더. --json 에는 파일 내용도 든다
  plugin export <name> --to claude|codex ... [--remove] [--json]
                                 터미널에서 직접 띄우는 claude·codex 에 플러그인 기본 설정의 빌드를 등록한다(마켓플레이스 slcode).
                                 바꾼 설정·새 판은 다시 export 하지 않아도 반영된다 — 열린 claude 는 /reload-plugins, codex 는 새 세션부터.
                                 codex 는 restricted: bin/ PATH·env·raw/ 가 빠지고, 지시문·훅은 codex 의 훅 검토(Trust all)를 거쳐야 돈다 — 리빌드할 때마다
  hook <claude|codex> <plugin folder> <event>
                                 export 한 플러그인의 js/ts 훅을 한 번 돌린다 (훅 입력 JSON 은 stdin, 출력은 하네스 훅 JSON) — hooks.json 이 부르는 것
세션 시작 프로필 (new --profile 로 고른다. 바꾼 프로필은 그 프로필로 띄우는 다음 기동부터. Codex 세션은 따르지 않는다. 결과는 글로, --json 이면 JSON)
  기본 제공: default (slcode 추천 — 전부 싣고 slcode 와 겹치는 Claude 도구 Agent·Workflow·ListAgents·SendMessage·EnterWorktree·ExitWorktree 를 뺀다), bare (slcode 요소 없음 — 플러그인·slcode 지시문·도구·프롬프트 고정을 빼고 Claude 는 설정 그대로).
                                 기본 제공도 profile set 으로 고친다 — 고친 값만 남고 --unset·profile reset 으로 기본 제공 값에 돌아간다. 이름 바꾸기·지우기는 못 한다
  profile add <name> [--from P] [<key>=<value> ...]
                                 새 프로필 — P(생략 시 default)의 값으로 시작하고 profile set 과 같은 값을 얹는다
  profile remove <name>          지운다 (그 프로필의 세션은 다음 기동부터 default)
  profile set <name> [--unset <key> ...] <key>=<value> ...
                                 <plugin>=on|off · <plugin>.<part>=on|off · <plugin>.<option>=<value> · other-plugins=on|off (나열하지 않은 플러그인)
                                 claude.user=on|off (~/.claude 의 CLAUDE.md·skill·플러그인·MCP·훅·권한, claude.ai 계정 커넥터) · claude.project=on|off (프로젝트의 것, .mcp.json 포함)
                                 claude.user-md=on|off (~/.claude/CLAUDE.md — 사용자 설정을 끄면 slcode 가 싣는다) · claude.builtin-skills=on|off
                                 claude.context-files=claude-first|agents-first|both|off (프로젝트 CLAUDE.md·AGENTS.md 를 slcode 가 싣는 규칙, --unset 이면 Claude Code 에 맡긴다)
                                 (off 면 Claude 내장 skill 을 숨긴다 — ~/.claude 에 설치한 Claude 플러그인의 skill 도 함께 숨겨진다)
                                 slcode.auto-context-files=on|off (홈과 Git 루트의 .slcode/AGENTS.md 자동 읽기, 기본 on, bare는 off)
                                 --unset <plugin> · <plugin>.<part|option>: 정한 값을 지워 other-plugins·플러그인 설정을 따르게 한다 (여러 번). 기본 제공 프로필은 그 키를 기본 제공 값으로
  profile reset <name>           기본 제공 프로필에서 고친 값을 모두 지워 기본 제공 값으로 되돌린다
  profile rename <old> <new>     이름을 바꾼다 — 옛 이름(그 이름의 세션·--profile)은 새 이름으로 이어진다
  profile list [--json]
  start-page [folder] [--json]   superlite 카드의 시작 화면 html, --json 이면 그 목록 (플러그인이 쓴다)
  start-call <method> [<json>]   superlite 카드 시작 화면의 요청 (plugins.list|inspect|set|add|update|new|copy|itemSave|itemAdd|itemRemove|manifest, prompt.list|create|remove|get|fetch|save [--cwd F], profile.list|add|set|remove|rename, provider.list|save|remove|models|keySave|keyRemove, 플러그인이 쓴다)
  discard <s>                    시작 화면에서 연 빈 세션(첫 메시지 전)을 닫고 지운다 — 카드의 '시작 화면으로' (플러그인이 쓴다, new --from-start 로 연 세션)
공통: --dir D (SLCODE_DIR 대체), --help, --version [--json] (--json 이면 {"version","build"} — build 는 dist/cli.js 의 mtime)
env SLCODE_ISOLATE=1: superlite 터미널 안이어도 밖처럼 — 카드를 열지 않는다 (new·resume·continue·import·slcode·team new), --stdio 는 물려받은 서비스 웹 소켓(SUPERLITE_SERVICE_WEB)을 열지 않는다. 시험·데모용, 하위 프로세스에도 넘어간다`;

/** 카드 서비스(--stdio)의 stderr 는 tmux pane 으로만 가 카드에 닿지 않는다 — hello 전에 오류로 끝나면 마지막 오류를 stdout 프레임 {"fatal"} 로도 낸다 (ticket slcode-sidebar-new-stuck) */
let lastError = '', helloSent = false;
if (process.argv.includes('--stdio')) process.on('exit', (code) => { if (code && !helloSent && lastError) fs.writeSync(1, `${JSON.stringify({ fatal: lastError })}\n`); });
function usage(msg?: string): never {
  if (msg) { lastError = msg; console.error(`[slcode] ${msg}\n(slcode --help)`); } else console.error(HELP);
  process.exit(2);
}
// 값이 선택인 --worktree (ticket slcode-team-worktree, Claude 의 --worktree [name] 과 같다) — parseArgs 에는 그런 옵션이 없어 뒤가 없거나 옵션이면 빈 값으로 바꿔 읽는다
// flow 의 인자 이름은 flow 마다 달라 parseArgs 에 넣지 않는다 (ticket slcode-flow-core) — 전역 파싱은 --dir·--help 만 보고 나머지는 flow.parseNextArgs 가 읽는다
const FLOW_ARGV: string[] = [];
const ARGS = process.argv.slice(2);
if (ARGS[0] === 'flow') {
  const keep = ['flow'];
  for (let i = 1; i < ARGS.length; i++) {
    if (ARGS[i] === '--help' || ARGS[i] === '-h') keep.push(ARGS[i]);
    else if (ARGS[i] === '--dir' && i + 1 < ARGS.length) keep.push(ARGS[i], ARGS[++i]);
    else if (ARGS[i].startsWith('--dir=')) keep.push(ARGS[i]);
    else FLOW_ARGV.push(ARGS[i]);
  }
  ARGS.splice(0, ARGS.length, ...keep);
}
for (let i = 0, end = ARGS.includes('--') ? ARGS.indexOf('--') : ARGS.length; i < end; i++) if (ARGS[i] === '--worktree' && (i + 1 >= end || ARGS[i + 1].startsWith('-'))) ARGS[i] = '--worktree=';
let parsed: ReturnType<typeof parseArgs>;
try {
  parsed = parseArgs({
    args: ARGS, allowPositionals: true, tokens: true,
    options: {
      port: { type: 'string' }, host: { type: 'string' }, stdio: { type: 'boolean' }, vendor: { type: 'string' }, mode: { type: 'string' }, title: { type: 'string' }, model: { type: 'string', short: 'm' }, effort: { type: 'string', short: 'e' }, profile: { type: 'string' }, env: { type: 'string', multiple: true }, param: { type: 'string', multiple: true, short: 'P' },
      since: { type: 'string' }, tail: { type: 'string' }, turn: { type: 'string' }, raw: { type: 'boolean' }, 'no-inspect': { type: 'boolean' }, all: { type: 'boolean' }, force: { type: 'boolean' }, json: { type: 'boolean' },
      remember: { type: 'boolean' }, from: { type: 'string' }, unset: { type: 'string', multiple: true }, re: { type: 'string' }, timeout: { type: 'string' }, answer: { type: 'string' },
      'no-web': { type: 'boolean' }, web: { type: 'boolean' }, takeover: { type: 'boolean' }, 'from-start': { type: 'boolean' }, version: { type: 'boolean' }, dir: { type: 'string' }, help: { type: 'boolean', short: 'h' }, to: { type: 'string', multiple: true }, remove: { type: 'boolean' }, cascade: { type: 'boolean' }, strict: { type: 'boolean' },
      // team new (ticket slcode-team-agent) 와 mail --lazy
      name: { type: 'string', short: 'n' }, options: { type: 'string', short: 'o' }, subagent: { type: 'boolean', short: 's' }, teammate: { type: 'boolean', short: 't' }, detached: { type: 'boolean', short: 'd' }, lazy: { type: 'boolean' }, wait: { type: 'boolean' }, agent: { type: 'string' },
      // team new 의 작업 폴더·worktree (ticket slcode-team-worktree)
      cwd: { type: 'string' }, worktree: { type: 'string' },
      // team new 의 worktree 상위 폴더·지침 파일 (ticket team-new-tier-options, 사용자 2026-12-14)
      'worktree-root': { type: 'string' }, 'instructions-file': { type: 'string', multiple: true },
      // team new --flow (ticket slcode-team-new-flow), --var 그 flow 의 변수 처음 값 (ticket slcode-orchestrate-role-switch)
      flow: { type: 'string' }, var: { type: 'string', multiple: true },
      // team clean-worktree --self·--key (ticket slcode-team-worktree-self)
      self: { type: 'boolean' }, key: { type: 'string' },
      // team merge-worktree 의 방식 (ticket slcode-orchestrate-role-switch)
      squash: { type: 'boolean' }, 'no-ff': { type: 'boolean' },
    },
  });
} catch (e) { usage((e as Error).message); }
const { values: flags, positionals: words, tokens } = parsed as { values: Flags; positionals: string[]; tokens: NonNullable<ReturnType<typeof parseArgs>['tokens']> };
// 플러그인의 [업데이트] 가 받아 둔 slcode 에 묻는다 — 디스크의 이 설치 (ticket slcode-core-serve-split 2단계)
if (flags.version) { const b = diskBuild(); console.log(flags.json ? JSON.stringify(b) : `slcode ${b.version}`); process.exit(0); }
// 동사 없는 호출 = 시작 화면 (ticket slcode-session-profile, 사용자 2026-10-30 — 2026-10-07 의 "new ." 를 바꿈) — 인자가 없거나 첫 토큰이 옵션이면.
// 위치 인자는 받지 않는다 (폴더·세션 id 를 동사로 잘못 읽지 않게, 새 세션은 new <folder>)
const argv0 = process.argv[2];
const bare = !flags.help && (argv0 === undefined || argv0.startsWith('-'));
// 세션 수명 동사의 `--` 뒤는 새 세션의 첫 프롬프트 (ticket slcode-new-effort-prompt, 사용자 결정 2026-10-23) — 앞쪽 위치 인자(폴더·세션 id)와 나눈다.
// 그 밖의 동사는 `--` 뒤도 지금처럼 위치 인자
const dash = tokens.findIndex((t) => t.kind === 'option-terminator');
const nBefore = dash < 0 ? words.length : tokens.slice(0, dash).filter((t) => t.kind === 'positional').length;
const LIFE = new Set(['new', 'continue', 'resume', 'import', 'team', 'orchestrate']); // team new·orchestrate new 의 `--` 뒤는 팀원의 첫 지시 (ticket slcode-team-agent), orchestrate merge 는 커밋 메시지
const life = bare || LIFE.has(words[0]);
const positionals = life ? words.slice(0, nBefore) : words;
const firstPrompt = life ? words.slice(nBefore).join(' ').trim() || undefined : undefined;
// team new --agent — 에이전트 정의 파일(리더 세션 폴더에서 찾는다)의 값을 주지 않은 옵션의 기본값으로. 모델 앞머리 해석보다 먼저 (ticket slcode-team-agent, 사용자 2026-11-09)
let def: AgentDef | null = null;
if (words[0] === 'team' && flags.agent !== undefined) {
  const dir = corePaths(flags.dir).dir, me = process.env.SLCODE_SESSION_ID;
  const at = (me && sessionMeta(corePaths(flags.dir).sessionsDir, me)?.cwd) || process.cwd();
  def = findAgent(at, dir, flags.agent);
  if (!def) { const all = listAgents(at, dir).map((a) => a.name); usage(`no agent '${flags.agent}' (${all.length ? all.join('|') : `none — add .slcode/agents/${flags.agent}.md`})`); }
  if (def.relation !== undefined && !Object.hasOwn(TEAM_PRESETS, def.relation)) usage(`agent ${def.name}: relation must be subagent|teammate|detached (${def.file})`);
  if (def.relation && !flags.subagent && !flags.teammate && !flags.detached) flags[def.relation as 'subagent' | 'teammate' | 'detached'] = true;
  flags.model ??= def.model; flags.effort ??= def.effort; flags.mode ??= def.mode; flags.profile ??= def.profile;
}
// team new --flow, 없으면 정의의 flow (ticket slcode-team-new-flow, 사용자 2026-11-30) — 경로는 --flow 면 이 셸의 폴더, 정의면 그 파일 폴더 기준. 이름은 팀원 core 가 팀원 폴더에서 찾는다
const teamFlow = words[0] !== 'team' ? undefined
  : flags.flow !== undefined ? (isFlowPath(flags.flow) ? path.resolve(flags.flow) : flags.flow)
  : def?.flow !== undefined ? (isFlowPath(def.flow) ? path.resolve(path.dirname(def.file), def.flow) : def.flow) : undefined;
// --model <공급자>:<모델> 이면 공급자로 벤더를 고른다 (정식 형식, 사용자 2026-10-24 — slcode 에 모델 목록이 없어 모델 이름만으로는 벤더를 모른다).
// 다른 앞머리·앞머리 없음은 이름 전체가 모델 (Bedrock id 의 ':0' 등). 플러그인 main.js 의 PROVIDERS 와 같다
const PROVIDERS: Record<string, Vendor> = { anthropic: 'claude', openai: 'codex', antigravity: 'antigravity' };
const colon = flags.model?.indexOf(':') ?? -1;
const provider = colon > 0 && Object.hasOwn(PROVIDERS, flags.model!.slice(0, colon)) ? PROVIDERS[flags.model!.slice(0, colon)] : undefined;
if (provider) {
  if (flags.vendor !== undefined && flags.vendor !== provider) usage(`--model ${flags.model} is a ${provider} model but --vendor is ${flags.vendor}`);
  flags.vendor = provider; flags.model = flags.model!.slice(colon + 1);
  if (!flags.model) usage('--model <provider>:<model> needs a model name');
} else if (words[0] === 'team' && flags.model && flags.vendor === undefined) {
  // team new 는 앞머리 없는 모델 이름으로도 벤더를 고른다 (사용자 2026-11-08: 모호하지 않으면 모델만). 모르는 이름은 리더의 벤더 (core)
  flags.vendor = modelVendor(flags.model).vendor;
}
// 권한 모드는 셋만 — 메뉴에서 뺀 acceptEdits·plan 도 거절한다 (ticket slcode-permission-modes-three, 사용자 결정 2026-10-23)
if (flags.mode !== undefined && !(PERMISSION_MODES as readonly string[]).includes(flags.mode)) usage(`unknown mode '${flags.mode}' (${PERMISSION_MODES.join('|')})`);
if (bare && positionals.length) usage(`동사 없는 slcode 는 옵션만 받는다: ${positionals.join(' ')} — 새 세션은 slcode new <folder>`);
const [cmd, ...rest] = bare ? ['start'] : positionals;
// 파이프로 받으면 stdout 쓰기가 비동기라 바로 exit 하면 앞 8KB 만 나간다 — 다 쓴 뒤 끝낸다. | head 처럼 먼저 닫히면(EPIPE) 조용히 끝낸다
if (!cmd || flags.help) { process.stdout.on('error', () => process.exit(0)); await new Promise((r) => process.stdout.write(HELP + '\n', r)); process.exit(0); }
const print = (o: unknown) => console.log(JSON.stringify(o, null, 2));

const err = (msg: string) => { if (!msg.startsWith('warning:')) lastError = msg; console.error(`[slcode] ${msg}`); };
const P = corePaths(flags.dir);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const num = (v: string | undefined, name: string) => { if (v === undefined) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 0) usage(`--${name} must be a non-negative integer`); return n; };

/** <s>·<to>: 세션 id 그대로, 아니면 유일한 제목. 여럿이면 후보를 나열하고 실패. 모르는 값은 그대로 (메시지의 받는 이는 mail.findLive 가 켜진 세션에서 찾는다) */
function resolve(s: string | undefined): string {
  if (!s) usage(`${cmd}: session required`);
  s = pairAlias(s);
  const all = EventLog.list(P.sessionsDir);
  if (all.some((m) => m.id === s)) return s;
  const hits = all.filter((m) => m.title === s);
  if (hits.length === 1) return hits[0].id;
  if (hits.length > 1) { err(`ambiguous title "${s}": ${hits.map((m) => `${m.id} (${m.cwd})`).join(', ')}`); process.exit(2); }
  return s;
}
/** side chat 의 짝 주소 (ticket slcode-dual-chat) — 세션 안에서 'pair' 는 그 세션의 짝(짝 쪽이면 메인). 짝이 없거나 세션 밖이면 그대로 */
function pairAlias(s: string): string {
  const me = process.env.SLCODE_SESSION_ID;
  return s === 'pair' && me ? pairOf(EventLog.list(P.sessionsDir), me) ?? s : s;
}
/** check·ask·reply 는 세션 안에서만 — 벤더 자식 env 의 SLCODE_SESSION_ID */
function inSession(): string {
  const sid = process.env.SLCODE_SESSION_ID;
  if (!sid) { err(`${cmd} works only inside a slcode session (SLCODE_SESSION_ID)`); process.exit(2); }
  return sid;
}
function openLog(s: string | undefined) {
  const id = resolve(s);
  const log = EventLog.open(P.sessionsDir, id);
  if (!log) { err(`no session ${id}`); process.exit(1); }
  return log;
}
/** 살아 있는 세션의 소켓에 붙는다 — 저장만 된 세션이면 안내 */
async function liveClient(s: string | undefined) {
  const log = openLog(s);
  try { return { client: await connectSession(log.sockPath), id: log.meta.id, log }; }
  catch { err(`session ${log.meta.id} is not live — slcode resume ${log.meta.id}`); process.exit(1); }
}
/** team new 의 stdin 지시 — 파이프·파일일 때만 (heredoc, `cat plan.md |`). 열린 채 0.5초 안에 아무것도 오지 않는 파이프는 지시 없음으로 (닫히지 않는 파이프를 주는 도구에서 멈추지 않게) */
async function stdinPrompt(): Promise<string | undefined> {
  const st = fs.fstatSync(0);
  if (st.isFile()) return fs.readFileSync(0, 'utf8').trim() || undefined;
  if (!st.isFIFO()) return undefined;
  return new Promise((resolve) => {
    let buf = '';
    const idle = setTimeout(() => { process.stdin.destroy(); resolve(undefined); }, 500);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => { clearTimeout(idle); buf += d; });
    process.stdin.on('end', () => { clearTimeout(idle); resolve(buf.trim() || undefined); });
  });
}
/** `slcode bg run|stop|list` (ticket slcode-background-run-tool, 사용자 결정 2026-11-23) — 자기 세션 core 가 프로세스를 맡는다.
 *  run 의 명령은 `--` 뒤 낱말이 하나면 그대로 셸 명령, 여럿이면 셸이 나눈 낱말을 따옴표로 감싸 잇는다. 설명이 -d 가 아니라 -n 인 것은 -d 가 --detached 라서 */
async function bg(rest: string[]) {
  const sid = inSession();
  const [sub, ...args] = rest;
  const how = (t: BgTask) => t.endedAt === undefined ? 'running' : t.code != null ? `exited ${t.code}` : t.signal ? `killed ${t.signal}` : 'ended (code unknown)';
  const { client } = await liveClient(sid);
  try {
    if (sub === 'run') {
      if (!args.length) usage('bg run [-n <description>] [--cwd <folder>] -- <command>');
      const q = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;
      const command = args.length === 1 ? args[0] : args.map(q).join(' ');
      const t = await client.request('session.bgRun', { id: sid, command, description: flags.name ?? '', cwd: path.resolve(flags.cwd ?? '.') });
      console.log(`${t.id}\n${t.output}`);
    } else if (sub === 'stop') {
      if (args.length !== 1) usage('bg stop <id>');
      const t = await client.request('session.bgStop', { id: sid, task: args[0] });
      console.log(`background task ${t.id} ${t.stoppedBy ? 'stopped, ' : ''}${how(t)}. Output: ${t.output}`);
    } else if (sub === 'list') {
      const { tasks } = await client.request('session.bgList', { id: sid });
      console.log(tasks.length ? tasks.map((t) => `${t.id}  ${how(t)}  ${new Date(t.startedAt).toISOString()}  ${t.description || '-'}  ${t.command}  ${t.output}`).join('\n') : '(no background tasks)');
    } else usage('bg run|stop|list');
  } finally { client.close(); }
}
/** `slcode flow enter|next|tool|status|leave` (옛 start|select|stop — ticket slcode-flow-next-tool 사용자 결정 2026-12-04) (ticket slcode-flow-core, 사용자 결정 2026-11-28; select·경로는 ticket slcode-flow-stack 2026-11-29) — 자기 세션 core 의 session.flow*. 거절(flow_refused)·틀린 인자는 종료 코드 2.
 *  글에는 자기 세션 id 를 준다 — 팀원 노드를 맡은 팀원은 그 노드의 guide·선을 본다 (ticket slcode-flow-team-node).
 *  status 는 진행 중인 flow 면 지금 위치(flow.whereText)를 찍는다 — 에이전트가 자리와 안내를 다시 본다 (ticket slcode-flow-self-locate, 사용자 결정 2026-12-02) */
async function flowCmd(argv: string[]) {
  const sid = inSession();
  const [sub, ...args] = argv;
  // enter 의 --var <이름>=<값> (ticket slcode-orchestrate-role-switch) — 값은 글 그대로, 식이 아니다
  let enter: string | undefined, vars: Record<string, string> = {};
  if (sub === 'enter') {
    const pairs: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--var') { if (args[i + 1] === undefined) usage('flow enter: --var needs <name>=<value>'); pairs.push(args[++i]); }
      else if (a.startsWith('--var=')) pairs.push(a.slice(6));
      else if (a.startsWith('-') || enter !== undefined) usage('flow enter <flow | path> [--var <name>=<value>]...');
      else enter = a;
    }
    if (enter === undefined) usage('flow enter <flow | path> [--var <name>=<value>]...');
    vars = varPairs(pairs, 'flow enter');
  }
  if ((sub === 'status' || sub === 'leave') && args.length) usage(`flow ${sub} takes no arguments`);
  if (sub === 'var' && !args.length) usage(`flow var <expression> — for example: flow var leader:count=leader:count+1, or flow var 'leader:parent="claude:name"'`);
  if (sub === 'inspect' && args.length > 1) usage('flow inspect [<flow>]');
  let sel: ReturnType<typeof parseExitArgs> | null = null;
  // 인자 매핑 — 둘째 낱말이 없으면 stdin(heredoc 의 YAML, team new 의 지시와 같은 규칙) (사용자 결정 2026-12-03)
  if (sub === 'next' || sub === 'tool') { const input = args.length < 2 ? await stdinPrompt() : undefined; try { sel = parseExitArgs(sub, args, input); } catch (e) { usage(`flow ${sub}: ${(e as Error).message}`); } }
  if (!['enter', 'next', 'tool', 'status', 'leave', 'var', 'inspect'].includes(sub)) usage(`flow enter <flow | path> [--var <name>=<value>]... | next <flow>:<name> ['<JSON arguments>' | <<'EOF' YAML arguments] | tool <flow>:<name> [arguments] | status | leave | var <expression> | inspect [<flow>]`);
  const { client } = await liveClient(sid);
  try {
    // 경로는 이 셸의 폴더 기준 — core 의 폴더(세션 폴더)와 다를 수 있다
    if (sub === 'enter') { const r = await client.request('session.flowEnter', { id: sid, flow: isFlowPath(enter!) ? path.resolve(enter!) : enter!, ...(Object.keys(vars).length ? { vars } : {}) }); console.log(enterText(r.view.flow, flowText(r, sid))); }
    // 값만 한 줄 — 스크립트가 $(slcode flow var …) 로 받는다. 셸이 나눈 낱말은 공백 하나로 잇는다
    else if (sub === 'var') console.log(valueText((await client.request('session.flowVar', { id: sid, expr: args.join(' ') })).value));
    else if (sub === 'inspect') {
      const r = await client.request('session.flowInspect', { id: sid, ...(args[0] !== undefined ? { flow: args[0] } : {}) });
      console.log(r.vars.length ? r.vars.map((v) => `${r.flow}:${v.name}: ${v.type} = ${typeof v.value === 'string' ? JSON.stringify(v.value) : v.value}`).join('\n') : `flow ${r.flow} has no vars.`);
    }
    else if (sub === 'next') console.log(flowText(await client.request('session.flowNext', { id: sid, ...sel! }), sid));
    else if (sub === 'tool') {
      // tool 이 실패하면 종료 코드 1 — 에이전트의 셸 도구에서 실패로 보인다 (ticket slcode-flow-next-tool)
      const r = await client.request('session.flowTool', { id: sid, flow: sel!.flow, tool: sel!.exit, args: sel!.args });
      console.log(flowText(r, sid));
      if (r.call && !r.call.ok) process.exitCode = 1;
    }
    else if (sub === 'leave') console.log(flowText(await client.request('session.flowLeave', { id: sid })) || 'no flow is running.');
    else {
      const { view, flows } = await client.request('session.flowStatus', { id: sid });
      const going = view && (view.state === 'waiting' || view.state === 'running' || view.state === 'blocked');
      const list = flows.length ? flows.map((f) => `  ${f.name}  ${f.error ? `(error: ${f.error})` : f.description || '-'}  ${f.plugin ? `plugin ${f.plugin}` : f.file}`).join('\n') : '  (none — add .slcode/flows/<name>/FLOW.yaml)';
      console.log(going ? whereText(view, sid) : `${view ? flowText({ view }, sid) : 'no flow is running.'}\nFlows (slcode flow enter <name>):\n${list}`);
    }
  } catch (e) {
    if (!(e instanceof CoreError) || e.code !== ERR.flowRefused) throw e;
    console.error(e.message);
    process.exitCode = 2;
  } finally { client.close(); }
}
/** --var <이름>=<값> 낱말들 — = 앞이 이름, 뒤가 값(글 그대로). 같은 이름 두 번은 usage 오류 (ticket slcode-orchestrate-role-switch) */
function varPairs(pairs: string[], cmd: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const eq = p.indexOf('=');
    if (eq <= 0) usage(`${cmd}: --var takes <name>=<value>, got '${p}'`);
    const k = p.slice(0, eq);
    if (Object.hasOwn(out, k)) usage(`${cmd}: --var ${k} is given twice`);
    out[k] = p.slice(eq + 1);
  }
  return out;
}
/** `slcode team new` (ticket slcode-team-agent, 사용자 결정 2026-11-07~08) — 세션 안의 모델이 Bash 로 친다. 그 세션(리더)의 core 에 팀원을 청하고 id 를 출력하고 바로 끝난다.
 *  관계 프리셋(--subagent·--teammate·--detached, 생략하면 subagent — Subagent 도구와 같게, ticket team-new-default-subagent)이 관여 옵션의 기본값을 채우고 -o 의 JSON 이 그 위에 얹힌다. 주지 않은 값은 리더를 따른다(core).
 *  지시는 `--` 뒤, 없으면 stdin 이 파이프·파일일 때만 (heredoc) — Claude Code Bash 도구의 stdin 은 닫히지 않는 소켓이라 그대로 읽으면 멈춘다.
 *  superlite 안이면 그 터미널의 deck 끝에 팀원 카드를 조용히 연다(보기만 하는 카드 — 못 열어도 팀원은 돈다) */
async function teamNew(args: string[], role?: Role): Promise<void> {
  const me = process.env.SLCODE_SESSION_ID;
  if (!me) { err('team works only inside a slcode session (SLCODE_SESSION_ID) — the agent of a session runs it; to open a session yourself use slcode new <folder>'); process.exit(2); }
  if (role && (!flags.name || flags.flow !== undefined || flags.var?.length || flags.agent !== undefined || flags.wait)) usage('orchestrate new leader|worker -n <name> [--cwd <folder> | --worktree] -- <instructions> (the flow and its variables are set for you)');
  if (args.length) usage(`team new takes no folder argument: ${args.join(' ')} — use --cwd <folder> (put instructions after --)`);
  if (flags.cwd !== undefined && flags.worktree !== undefined) usage('team new takes --cwd or --worktree, not both (a worktree teammate works at the top of its worktree)');
  if (flags['worktree-root'] !== undefined && flags.worktree === undefined) usage('team new --worktree-root needs --worktree (it is the folder the new worktree goes under)');
  const tpl = (['subagent', 'teammate', 'detached'] as const).filter((k) => flags[k]);
  if (tpl.length > 1) usage(`pick one of --subagent, --teammate, --detached (got ${tpl.map((k) => `--${k}`).join(' ')})`);
  let given: Record<string, unknown> = {};
  if (flags.options !== undefined) {
    try { given = JSON.parse(flags.options); if (!given || typeof given !== 'object' || Array.isArray(given)) throw 0; } catch { usage(`--options needs a JSON object, e.g. -o '{"endWithLeader":true}'`); }
  }
  const team = { ...TEAM_PRESETS[tpl[0] ?? 'subagent'], ...given };
  // 리더 닫힘 정리는 수명 연동이 있어야 한다 — 프리셋의 값이면 -o 로 수명 연동만 꺼도 같이 끈다 (따로 켰으면 core 가 거절한다)
  if (given.cleanWithLeader === undefined && !team.endWithLeader) team.cleanWithLeader = false;
  let cwd = folderArg(flags.cwd);
  const prompt = firstPrompt ?? (await stdinPrompt());
  // --wait — 첫 지시의 답을 기다려 출력한다. 리더 core 가 그 답을 메시지 대신 이 명령에 넘긴다 (사용자 2026-11-08, MCP 도구 Subagent 가 이 길을 쓴다)
  if (flags.wait && !prompt) usage('team new --wait needs instructions (after -- or on stdin)');
  if (flags.wait && !team.outputToLeader) usage('team new --wait needs a teammate that reports its answers (outputToLeader) — use --subagent');
  if (flags.var?.length && teamFlow === undefined) usage('team new --var sets variables of the flow the teammate starts — give --flow (or an agent with flow:)');
  const teamVars = flags.var?.length ? varPairs(flags.var, 'team new') : undefined;
  if (flags.wait && teamFlow !== undefined) usage(`team new --wait does not take a flow (${flags.flow !== undefined ? '--flow' : `flow: of agent ${def!.name}`}) — a flow teammate reports with messages; drop --wait`);
  const pm = sessionMeta(P.sessionsDir, me);
  if (!pm) { err(`no session ${me} (SLCODE_SESSION_ID)`); process.exit(1); }
  let client: RpcClient<Methods>;
  try { client = await connectSession(new EventLog(P.sessionsDir, pm).sockPath); } catch { err(`session ${me} is not live`); process.exit(1); }
  // --worktree — 지금 폴더가 속한 checkout 의 HEAD 에서 (ticket slcode-team-worktree). 띄우지 못하면 만든 것을 지운다
  // --worktree-root·--instructions-file (ticket team-new-tier-options, 사용자 2026-12-14) — 상대 경로는 이 셸의 폴더 기준. 지침 파일은 worktree 를 만들기 전에 읽는다
  // role — `slcode orchestrate new` (ticket slcode-orchestrate-rules): 팀원은 그 역할의 flow 로 뜨고, .slcode/orchestrate/tiered.yaml 이 있으면 그 규칙이 worktree 폴더·브랜치 이름·붙일 지침 파일을 정한다 (두 옵션과 같은 길)
  let wt: Worktree | undefined, plan: TierPlan | null = null, texts: string[] = [];
  try {
    if (role) plan = planTeammate(role, cwd, flags.worktree !== undefined ? flags.worktree || nameFrom(flags.name) : undefined);
    texts = [...(plan?.include ?? []), ...(flags['instructions-file'] ?? [])].map(instructionsText);
    const root = flags['worktree-root'] !== undefined ? path.resolve(flags['worktree-root']) : plan?.root;
    if (flags.worktree !== undefined) { wt = createWorktree(cwd, flags.worktree || undefined, flags.name, root); cwd = wt.path; }
  } catch (e) { client.close(); err((e as Error).message); process.exit(1); }
  const flow = role ?? teamFlow;
  const vars = role ? { parent: me, ...(wt ? { wt: 'true' } : {}), ...(plan?.standing ? { standing: 'true' } : {}) } : teamVars;
  // 지시문은 정의 본문 뒤에 지침 파일 글을 준 순서로. 정의 없이 파일만이면 이름은 instructions
  const agent = def || texts.length ? { name: def?.name ?? 'instructions', instructions: [def?.instructions, ...texts].filter(Boolean).join('\n\n') } : undefined;
  let id: string;
  try {
    ({ id } = await client.request('session.spawnChild', {
      id: me, cwd, title: flags.name, vendor: flags.vendor as Vendor | undefined, model: flags.model, effort: flags.effort, mode: flags.mode, profile: flags.profile,
      env: newEnv(), params: newParams(), prompt: flags.wait ? undefined : prompt, team: team as never, ...(agent ? { agent } : {}),
      ...(wt ? { worktree: wt } : {}), ...(flow !== undefined ? { flow } : {}), ...(vars ? { vars } : {}),
    }));
  } catch (e) {
    client.close(); if (wt) try { removeWorktree(wt, true); } catch {}
    // flow 를 시작하지 못했다 — 팀원은 뜨지 않았다. flow enter 와 같은 거절 (사용자 2026-11-30)
    if (e instanceof CoreError && e.code === ERR.flowRefused) { console.error(e.message); process.exit(2); }
    err((e as Error).message); process.exit(1);
  }
  const where = `${cwd}${wt ? ` on branch ${wt.branch}` : ''}${flow !== undefined ? ` with flow ${role ?? flags.flow ?? def!.flow}` : ''}`;
  // 카드는 리더 카드 아래에 묶인다 (--parent, ticket slcode-builtin-orchestrate 사용자 2026-12-01)
  // 카드를 열지 못해도 팀원은 돈다 — 조용히 넘기면 사람은 카드가 없는 줄 모른다. 사유를 리더에게 (ticket teammate-card-group-after-restart, 사용자 2026-12-11:
  // superlite 업데이트 전부터 산 세션은 SUPERLITE_SOCK 이 사라진 소켓을 가리켜 늘 실패했다)
  if (inSuperlite()) {
    const r = spawnSync('superlite', ['slcode.resume', '--id', id, '--parent', me], { encoding: 'utf8' });
    if (r.error || r.status !== 0) err(`warning: teammate ${id} is running but its card did not open: ${r.error?.message ?? (r.stderr.trim() || `superlite exit ${r.status}`)}`);
  }
  if (flags.wait) {
    // id 는 기다리기 전에 stderr 로 — MCP 도구가 멈출 때(Esc) 팀원의 턴도 멈추려고 읽는다
    err(`teammate ${id} started in ${where} — waiting for its answer`);
    try { console.log(((await client.request('session.childCall', { id: me, child: id, method: 'session.send', params: { text: prompt! }, wait: true })) as { answer: string }).answer); }
    catch (e) { err((e as Error).message); process.exit(1); }
    finally { client.close(); }
    return;
  }
  client.close();
  console.log(id);
  const how = team.outputToLeader ? 'its answers come back to this session as messages' : team.link ? `it messages you when it has something (slcode mail ${flags.name ?? id} <text> to reach it)` : 'it is an independent session';
  err(`teammate ${id} started in ${where} — ${how} (slcode close ${id} to stop it)`);
}
/** 팀원 지침에 실을 파일 하나의 글 — 'Contents of <절대 경로>:' 머리줄 (ticket team-new-tier-options, tiered include 와 --instructions-file 이 같이 쓴다). 상대 경로는 이 셸의 폴더 기준 */
function instructionsText(file: string): string {
  const abs = path.resolve(file);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`--instructions-file ${file}: no such file (${abs})`);
  return `Contents of ${abs}:\n\n${fs.readFileSync(abs, 'utf8').trim()}`;
}
/** `slcode team clean-worktree <팀원> | --self [--key K]` (ticket slcode-team-worktree·-self, 사용자 2026-11-11) — team new --worktree 로 띄운 팀원의 worktree 와 브랜치를 지운다.
 *  <팀원> 은 세션 밖에서도 된다(리더가 죽은 뒤 사람이 정리), 켜진 팀원은 먼저 닫는다. --self 는 이 세션(SLCODE_SESSION_ID)의 것을 닫지 않고 지운다.
 *  잃을 작업이 있으면 그 확인 키를 --key 로 받을 때만 버리고 지운다(wtree destroy --key 와 같다, --force 로는 넘지 못한다). 키는 닫기 전에 먼저 본다 — 거절할 것이면 팀원을 닫지 않는다.
 *  세션 기록은 남기고 meta 에 지운 시각을 적는다. --json 이면 결과(지움·이미 지움·거절)를 stdout 에 JSON 으로 — 플러그인 main.js 의 cleanWorktree 가 읽는다 (ticket slcode-plugin-clean-worktree-export) */
async function teamCleanWorktree(args: string[]): Promise<void> {
  const how = 'team clean-worktree <teammate> [--key K] | team clean-worktree --self [--key K]';
  if (flags.force) usage(`team clean-worktree takes no --force — when it refuses, it prints a --key that discards the work it found (${how})`);
  if (flags.self ? args.length !== 0 : args.length !== 1) usage(how);
  const me = process.env.SLCODE_SESSION_ID;
  if (flags.self && !me) { err('--self works only inside a slcode session (SLCODE_SESSION_ID)'); process.exit(2); }
  const log = openLog(flags.self ? me : args[0]);
  const { id, worktree: wt } = log.meta;
  if (!wt) { err(`session ${id} has no worktree made by slcode team new --worktree`); process.exit(1); }
  if (!flags.self && id === me) usage(`${id} is this session — to remove its own worktree without closing it, use --self`);
  if (wt.removedAt) { if (flags.json) print({ removed: true, already: true, path: wt.path, branch: wt.branch }); else err(`the worktree of ${id} was already removed (${wt.path})`); return; }
  // 이 브랜치에서 갈라진 브랜치가 남아 있으면 키로도 넘지 못한다 — 지우면 자식들이 부모 브랜치를 잃는다 (wtree 와 같다, ticket slcode-orchestrate-role-switch 사용자 2026-12-03)
  const kids = openChildren(wt);
  if (kids.length) { const why = `branches started from ${wt.branch} are still open (${kids.join(', ')}) — land or abandon them first`; if (flags.json) print({ removed: false, reasons: [why] }); else err(`kept the worktree of ${id}: ${why}`); process.exit(1); }
  const again = `slcode team clean-worktree ${flags.self ? '--self' : id}`;
  const refuse = (l: Loss) => { if (flags.json) print({ removed: false, reasons: l.reasons, key: l.key }); else err(`kept the worktree of ${id}: ${l.reasons.join('; ')}\n  to discard that work: ${again} --key ${l.key}`); process.exit(1); };
  const first = worktreeLoss(wt);
  if (first && flags.key !== first.key) refuse(first);
  if (!flags.self && (await sockAlive(log.sockPath))) {
    try {
      if (!(await viaParent(id, 'session.close'))) { const c = await connectSession(log.sockPath); await c.request('session.close', { id }); c.close(); }
    } catch (e) { err(`could not close ${id}: ${(e as Error).message}`); process.exit(1); }
    for (const t0 = Date.now(); await sockAlive(log.sockPath); await sleep(100)) if (Date.now() - t0 > 10000) { err(`session ${id} did not close — slcode close ${id} --force, then run this again`); process.exit(1); }
  }
  // 닫는 사이 팀원이 남긴 것 — 키가 달라졌으면 확인한 작업이 아니다
  const loss = worktreeLoss(wt);
  if (loss && flags.key !== loss.key) refuse(loss);
  try { removeWorktree(wt, !!loss); } catch (e) { err((e as Error).message); process.exit(1); }
  EventLog.open(P.sessionsDir, id)?.updateMeta({ worktree: { ...wt, removedAt: Date.now() } });
  if (flags.json) print({ removed: true, path: wt.path, branch: wt.branch }); else console.log(`removed worktree ${wt.path} and branch ${wt.branch}`);
}
/** `slcode team list [--json]` (ticket slcode-orchestrate-rules, 2026-12-04) — 이 세션 아래의 팀원을 나무로: 이 세션이 띄운 팀원과 그 팀원이 띄운 팀원. 꺼진 팀원도 보인다
 *  (slcode list 는 메시지 상대를 고르는 목록이라 켜진 것만). 줄마다 이름·id·상태·flow 위치·worktree(브랜치, 부모 브랜치, 합쳤는지)·폴더 */
async function teamList(): Promise<void> {
  const me = process.env.SLCODE_SESSION_ID;
  if (!me) { err('team works only inside a slcode session (SLCODE_SESSION_ID)'); process.exit(2); }
  const all = EventLog.list(P.sessionsDir);
  const rows: { id: string; title: string | null; depth: number; leader: string; cwd: string; live: boolean; state: string | null; flow?: string; worktree?: { branch: string; parent: string | null; path: string; status: string } }[] = [];
  const under = async (leader: string, depth: number): Promise<void> => {
    for (const m of all.filter((s) => s.parent?.kind === 'child' && s.parent.id === leader).sort((a, b) => a.createdAt - b.createdAt)) {
      const log = new EventLog(P.sessionsDir, m), live = await sockAlive(log.sockPath);
      // flow 위치 — 그 세션의 맨 위 flow (끝났거나 나간 것은 뺀다)
      let flow: string | undefined;
      try { const top = (JSON.parse(fs.readFileSync(path.join(log.dir, 'flow', 'state.json'), 'utf8')) as { stack: { flow: string; node: string; state: string }[] }).stack.at(-1); if (top && top.state !== 'ended' && top.state !== 'stopped') flow = `${top.flow}:${top.node}`; } catch { /* flow 가 없다 */ }
      const wt = m.worktree;
      rows.push({ id: m.id, title: m.title ?? null, depth, leader, cwd: m.cwd, live, state: live ? summarize(log.dir)?.state ?? null : null, ...(flow ? { flow } : {}),
        ...(wt ? { worktree: { branch: wt.branch, parent: wt.removedAt ? null : parentBranch(wt), path: wt.path, status: worktreeStatus(wt) } } : {}) });
      await under(m.id, depth + 1);
    }
  };
  await under(me, 0);
  if (flags.json) { print(rows); return; }
  if (!rows.length) { console.log('(no teammates)'); return; }
  const cells = rows.map((r) => ['  '.repeat(r.depth) + (r.title || r.id), r.id, r.live ? (r.state ?? '-') : 'closed', r.flow ?? '-',
    r.worktree ? `${r.worktree.branch}${r.worktree.parent ? ` -> ${r.worktree.parent}` : ''} (${r.worktree.status})` : '-', r.cwd]);
  const width = cells[0].map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  console.log(cells.map((c) => c.map((v, i) => v.padEnd(width[i])).join('  ').trimEnd()).join('\n'));
}
/** `slcode team merge-worktree --self --squash|--no-ff -- <메시지>` · `slcode team sync-worktree --self` (ticket slcode-orchestrate-role-switch, 사용자 결정 2026-12-03) — 내장 orchestrate 의
 *  merge·land·sync 선이 부른다. 이 세션이 team new --worktree 로 받은 worktree 의 브랜치를 부모 브랜치에 합치거나(worktree.mergeWorktree) 부모를 따라잡는다(syncWorktree).
 *  세션을 닫거나 worktree 를 지우지 않는다. 메시지는 team new 의 지시처럼 -- 뒤 (-m 은 --model 이다) */
function teamOwnWorktree(verb: 'merge-worktree' | 'sync-worktree', args: string[], role?: Role): void {
  const merge = verb === 'merge-worktree';
  const how = role ? 'orchestrate merge leader|worker -- <message>' : merge ? 'team merge-worktree --self --squash|--no-ff -- <message>' : 'team sync-worktree --self';
  if (!role && !flags.self || args.length) usage(`${how} (${role ? 'it' : 'only --self: it'} works on this session's own worktree)`);
  const modes = (['squash', 'no-ff'] as const).filter((m) => flags[m]);
  // role — `slcode orchestrate merge` (ticket slcode-orchestrate-rules): 방식은 tiered 규칙의 merge-in, 없으면 역할 기본
  if (role ? modes.length : merge ? modes.length !== 1 : modes.length) usage(how);
  if (!merge && firstPrompt !== undefined) usage(how);
  const me = process.env.SLCODE_SESSION_ID;
  if (!me) { err('--self works only inside a slcode session (SLCODE_SESSION_ID)'); process.exit(2); }
  const { worktree: wt } = openLog(me).meta;
  if (!wt) { err(`session ${me} has no worktree made by slcode team new --worktree`); process.exit(1); }
  if (wt.removedAt) { err(`the worktree of ${me} was removed (${wt.path})`); process.exit(1); }
  try { console.log(merge ? mergeWorktree(wt, role ? mergeMode(role, wt) : modes[0], firstPrompt ?? '') : syncWorktree(wt)); }
  catch (e) { err((e as Error).message); process.exit(1); }
}
/** 이 세션(SLCODE_SESSION_ID)의 link 팀원이면 리더 core 를 거쳐 지시한다 — 입력 제어 중인 팀원은 리더의 소유 연결로 온 지시만 받는다. 팀원이 아니면 null */
async function viaParent(s: string | undefined, method: 'session.send' | 'session.interrupt' | 'session.approve' | 'session.close', params: Record<string, unknown> = {}, wait = false): Promise<{ result: unknown } | null> {
  const me = process.env.SLCODE_SESSION_ID;
  if (!me) return null;
  const child = resolve(s);
  const m = sessionMeta(P.sessionsDir, child);
  const pm = sessionMeta(P.sessionsDir, me);
  if (m?.parent?.kind !== 'child' || m.parent.id !== me || !pm) return null;
  let client: RpcClient<Methods>;
  try { client = await connectSession(new EventLog(P.sessionsDir, pm).sockPath); } catch { return null; }
  try { return { result: await client.request('session.childCall', { id: me, child, method, params, ...(wait ? { wait: true } : {}) }) }; }
  catch (e) { err((e as Error).message); process.exit(1); }
  finally { client.close(); }
}
/** close --force (사이드바 강제 종료, 사용자 2026-10-11) — session.close 를 보내고 3초 안에 소켓이 닫히지 않으면(멈춘 세션) core 가 meta 에 남긴 pid 를 SIGKILL.
 *  kill 은 serve 의 close 를 거치지 않으니 closedAt 을 여기서 남긴다 */
async function forceClose(log: EventLog): Promise<{ ok: true; killed: boolean }> {
  const id = log.meta.id;
  if (!(await sockAlive(log.sockPath))) { err(`session ${id} is not live`); process.exit(1); }
  const pid = log.meta.pid ?? 0;
  try { const client = await connectSession(log.sockPath); client.request('session.close', { id }).catch(() => {}); } catch {}
  for (const t0 = Date.now(); Date.now() - t0 < 3000; await sleep(100)) if (!(await sockAlive(log.sockPath))) return { ok: true, killed: false };
  if (!pid) { err(`session ${id} did not close and its pid is unknown`); process.exit(1); }
  try { process.kill(pid, 'SIGKILL'); } catch {}
  EventLog.open(P.sessionsDir, id)?.updateMeta({ closedAt: Date.now() });
  return { ok: true, killed: true };
}
/** 조회용 스냅샷 — 살아 있으면 소켓(session.attach), 꺼져 있으면 로그 파일에서. 둘 다 같은 꼴 */
type Snapshot = { id: string; live: boolean; info: SessionInfo; history: LoggedEvent[]; pending: ApprovalRequest[]; client: RpcClient<Methods> | null };
async function snapshot(s: string | undefined, since = 0): Promise<Snapshot> {
  const log = openLog(s);
  const id = log.meta.id;
  try {
    const client = await connectSession(log.sockPath);
    const r = await client.request('session.attach', { id, since });
    return { id, live: true, info: r.info, history: r.history, pending: r.pending, client };
  } catch { return { id, live: false, info: log.storedInfo(), history: log.since(since), pending: [], client: null }; }
}

// ---- 렌더 (log·last 공용)
function render(e: LoggedEvent) {
  const ev = e.ev;
  switch (ev.kind) {
    case 'text.delta': process.stdout.write(ev.text); break;
    case 'thinking.delta': case 'hook': case 'session.state': case 'session.opened': break; // 상태 변화는 본문이 아니다 — --json 에는 그대로 있다
    case 'session.ready': console.log(`\n● ready ${ev.vendor} ${ev.model} mode=${ev.permissionMode}${ev.version ? ` v${ev.version}` : ''}`); break;
    case 'turn.start': console.log(`\n› ${ev.text}`); break;
    case 'tool.start': console.log(`\n⚙ ${ev.name} ${JSON.stringify(ev.input).slice(0, 200)}`); break;
    case 'tool.end': console.log(`  ${ev.ok ? '✓' : '✗'} ${ev.summary.split('\n')[0].slice(0, 120)}`); break;
    case 'approval.requested': console.log(`\n? ${ev.name === 'AskUserQuestion' ? 'question' : 'approval'} ${ev.requestId} ${ev.name} ${JSON.stringify(ev.input).slice(0, 200)}${whyLine(ev)}\n  → respond ${ev.requestId} ${ev.name === 'AskUserQuestion' ? '--answer <text>' : 'allow|deny'}`); break;
    case 'approval.resolved': console.log(`  ↳ ${ev.requestId} ${ev.decision}`); break;
    case 'review': console.log(`  ⚖ auto review ${ev.decision}${ev.risk ? ` (risk ${ev.risk})` : ''}: ${ev.action}${ev.rationale ? ` — ${ev.rationale}` : ''}`); break;
    case 'session.imported': console.log(`\n● imported from ${ev.vendor} session ${ev.vendorSessionId}`); break;
    case 'turn.end': console.log(`\n■ turn ${ev.ok ? 'ok' : ev.interrupted ? 'interrupted' : `error: ${ev.error}`}${ev.costUsd != null ? ` $${ev.costUsd.toFixed(4)}` : ''}`); break;
    default: console.log(`\n[${e.seq}] ${JSON.stringify(ev)}`);
  }
}
type Question = { question: string; header?: string; multiSelect?: boolean; options?: { label: string; description?: string }[] };
/** 승인 사유 한 줄 — 갈래·사유 글·경로 (ticket approval-reason). 없으면 빈 글 */
const whyLine = (r: ApprovalRequest) => { const w = [r.reasonKind, r.reason, r.blockedPath].filter(Boolean).join(' · '); return w ? `\n  why: ${w}` : ''; };
const questionsOf = (r: ApprovalRequest): Question[] => r.name === 'AskUserQuestion' ? ((r.input as { questions?: Question[] })?.questions ?? []) : [];
function renderPending(r: ApprovalRequest) {
  const qs = questionsOf(r);
  if (!qs.length) { console.log(`${r.requestId}  approval  ${r.name}  ${JSON.stringify(r.input).slice(0, 300)}${whyLine(r)}\n  → respond ${r.requestId} allow|deny`); return; }
  console.log(`${r.requestId}  question  ${qs.length === 1 ? qs[0].question : `${qs.length} questions`}`);
  qs.forEach((q, qi) => {
    if (qs.length > 1) console.log(`  [${qi + 1}] ${q.question}`);
    (q.options ?? []).forEach((o, oi) => console.log(`    ${oi + 1}. ${o.label}${o.description ? ` — ${o.description}` : ''}`));
  });
  console.log(qs.length === 1 ? `  → respond ${r.requestId} --answer <번호|라벨|텍스트>` : `  → respond ${r.requestId} --json '{"answers":{"<질문문>":"<답>", ...}}'`);
}
/** 턴 경계 — turn.start 의 위치. --turn N 은 마지막에서 N 턴 전 */
function turnSlice(history: LoggedEvent[], back: number): LoggedEvent[] | null {
  const starts = history.flatMap((e, i) => (e.ev.kind === 'turn.start' ? [i] : []));
  const k = starts.length - 1 - back;
  if (k < 0) return null;
  return history.slice(starts[k], k + 1 < starts.length ? starts[k + 1] : undefined);
}

/** resume·continue·import — 꺼진 세션은 카드(superlite 안) 또는 core 를 띄우고 이 프로세스가 웹 서빙, 살아 있는 세션은 그 카드를
 *  활성화(superlite 안) 또는 웹 주소를 찍고 끝난다. --stdio 는 카드 서비스 자신 — 살아 있으면 소켓 중계(attach), 아니면 core 를 띄운 소유자 serve */
async function resumeLog(log: EventLog, skip: (keyof Flags)[] = ['title', 'mode', 'raw', 'no-inspect', 'no-web', 'dir']) {
  let live = false;
  try { (await connectSession(log.sockPath)).close(); live = true; } catch {}
  if (live && flags.stdio) return attachStdio(log); // 살아 있는 세션의 소켓을 stdin/stdout 으로 중계 — superlite 카드가 떠 있는 세션에 붙는 길
  if (toCard()) openCard(['slcode.resume', ...(byPerson() ? ['--focus'] : []), '--id', log.meta.id], skip);
  if (live) return printWeb(log);
  await serve({ cwd: log.meta.cwd, resume: log.meta.id });
}
/** 살아 있는 세션의 웹 주소를 찍고 끝난다 — 웹이 없는 세션(--no-web·카드 서비스)이면 한 줄 안내 */
async function printWeb(log: EventLog) {
  const client = await connectSession(log.sockPath);
  const url = webUrl(await client.request('server.info', {}));
  client.close();
  unused(['host', 'port', 'no-web', 'title', 'mode', 'raw', 'no-inspect'], 'session is already live');
  if (!url) { err(`session ${log.meta.id} is live but has no web address`); process.exit(1); }
  console.log(url);
  err(`session ${log.meta.id} is already live`);
}
/** core 를 띄우고 그 소유자가 되어 끝까지 산다 — new·resume·continue. 웹 모드(--stdio·--no-web 없음)는 진입 프로세스가 되어 serve 를 자식으로
 *  띄우고 교체한다 (entry.ts). 카드 서비스(--stdio)·--no-web 은 이 프로세스가 곧 serve 다 */
/** 세션의 inspect — --no-inspect 면 끔. 새 세션은 들어온 입구(--stdio 면 superlite 카드, 아니면 웹)의 설정을 따르되, Claude 는 이 SDK 에서 막혔으면 끔.
 *  이어받는 세션은 넘기지 않는다 (meta 를 따른다) */
async function inspectOf(resume: string | undefined): Promise<boolean | undefined> {
  if (flags['no-inspect']) return false;
  if (resume || !readSettings(P.dir, flags.stdio ? 'superlite' : 'web').inspect) return undefined;
  const { inspectBlocked } = await import('./inspect.js');
  if (flags.vendor === 'antigravity') return undefined; // inspect 는 Claude·Codex 만 (core 도 끈다)
  const blocked = flags.vendor === 'codex' ? null : inspectBlocked(path.join(P.dir, FILES.inspectBlocked));
  if (blocked) err(`warning: not recording with inspect — it is blocked for this Claude Code (Agent SDK ${blocked})`);
  return !blocked;
}
/** 새 세션이 팀원을 만들지 못하게 — 들어온 입구(--stdio 면 superlite 카드, 아니면 웹)의 설정 "새 세션 팀원" 이 꺼졌을 때 (ticket slcode-team-agent). 이어받는 세션은 meta 를 따른다 */
const noTeamOf = (resume: string | undefined) => (!resume && !readSettings(P.dir, flags.stdio ? 'superlite' : 'web').team ? true : undefined);
/** --env 를 이름→값으로 — 이름 오류는 checkNew 가 먼저 거절했다 */
const newEnv = () => (flags.env ? sessionEnv(flags.env) : undefined);
/** --param 을 이름→값으로 (ticket slcode-agent-plugin-part-when) — 이름 오류는 checkNew 가 먼저 거절했다 */
const newParams = () => (flags.param ? sessionParams(flags.param) : undefined);
async function serve(opts: { cwd: string; resume?: string }) {
  try {
    const entry = !flags.stdio && !flags['no-web'];
    const vendor = flags.vendor === 'codex' || flags.vendor === 'antigravity' ? flags.vendor : flags.vendor || flags.model ? 'claude' : undefined;
    const inspect = await inspectOf(opts.resume), noTeam = noTeamOf(opts.resume);
    const [{ runEntry }, { serveSession }] = await Promise.all([import('./entry.js'), import('./serve.js')]);
    const h = entry ? await runEntry({
      dir: flags.dir, ...opts, title: flags.title, raw: flags.raw, inspect, noTeam, permissionMode: flags.mode, model: flags.model, effort: flags.effort, profile: flags.profile, env: newEnv(), params: newParams(), prompt: firstPrompt, vendor,
      host: flags.host, port: flags.port ? Number(flags.port) : undefined, log: err,
    }) : await serveSession({
      dir: flags.dir, ...opts, title: flags.title, raw: flags.raw, inspect, noTeam, permissionMode: flags.mode, model: flags.model, effort: flags.effort, profile: flags.profile, env: newEnv(), params: newParams(), prompt: firstPrompt, vendor,
      fromStart: flags['from-start'], web: !flags['no-web'], host: flags.host, port: flags.port ? Number(flags.port) : undefined, stdio: flags.stdio, log: err,
      // superlite 서비스(serviceStart web)면 데몬이 정한 웹 소켓 주소 (ticket plugin-service-web)
      webSock: flags.stdio ? serviceWeb() : undefined,
    });
    const bye = () => { err(`session ${h.session.id} closed. To continue: slcode resume ${h.session.id}`); process.exit(0); };
    const stop = () => void h.close('signal').then(bye);
    // 첫 줄을 내기 전에 단다 — 그 줄을 보고 바로 온 Ctrl-C 가 처리기 없이 프로세스를 죽여 세션이 소유자 유예 뒤에야 닫혔다 (ticket slcode-tests-flaky-under-load)
    process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop);
    // --stdio 면 첫 줄이 hello(JSON) — 그 뒤 stdout 은 프레임만. 아니면 사람이 읽는 URL(또는 소켓 경로) 한 줄
    if (flags.stdio) { helloSent = true; console.log(JSON.stringify({ url: h.url ? reachable(h.url) : null, id: h.session.id, sock: h.sock })); }
    else if (h.url) console.log(reachable(h.url)); else console.log(h.sock);
    err(`session ${h.session.id} in ${opts.cwd} — Ctrl-C closes the session (later: slcode resume ${h.session.id})`);
    await h.done;
    bye();
  } catch (e) { err((e as Error).message); process.exit(1); }
}
/** 시작 화면(웹, 동사 없는 slcode — ticket slcode-session-profile, 사용자 2026-10-30) — 세션을 띄우기 전에 브라우저에서 새 세션이나 이어서 할 세션을 고르게 하고,
 *  고른 세션이 끝날 때까지 산다. 그 세션이 첫 메시지 전에 시작 화면으로 돌아가면(start.back — 빈 세션은 지웠다) 같은 포트에 시작 화면을 다시 연다 */
async function startWeb(cwd: string) {
  let port = flags.port ? Number(flags.port) : undefined, shown = false;
  let h: EntryHandle | null = null;
  const stop = () => {
    if (!h) process.exit(0); // 고르는 중 — 세션이 없다
    const id = h.session.id;
    void h.close('signal').then(() => { err(`session ${id} closed. To continue: slcode resume ${id}`); process.exit(0); });
  };
  process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop);
  const { runEntry } = await import('./entry.js');
  try {
    for (;;) {
      h = null;
      h = await runEntry({
        dir: flags.dir, cwd, inspect: await inspectOf(undefined), noTeam: noTeamOf(undefined), host: flags.host, port, log: err,
        choose: (url) => {
          port = Number(new URL(url).port); // 돌아오면 같은 주소 — 화면이 그 주소를 다시 읽는다
          if (shown) return;
          shown = true;
          console.log(reachable(url));
          err('start screen — start a new session or resume one in the browser (Ctrl-C to quit)');
        },
      });
      err(`session ${h.session.id} in ${h.session.cwd} — Ctrl-C closes the session (later: slcode resume ${h.session.id})`);
      await h.done;
      if (!h.back) break;
      err(`session ${h.session.id} discarded — back to the start screen`);
    }
    err(`session ${h.session.id} closed. To continue: slcode resume ${h.session.id}`);
    process.exit(0);
  } catch (e) { err((e as Error).message); process.exit(1); }
}
/** superlite 터미널 안인가 — SLCODE_ISOLATE=1 이면 밖으로 친다: 시험·데모가 사용자 superlite 에 카드를 열지 않게. 하위 프로세스(시험이 띄운 팀원)에도
 *  넘어가도록 플래그가 아닌 env (ticket slcode-isolated-no-card, 사용자 2026-12-04 — 세션 폴더로 자동 판단하는 안은 기각) */
const inSuperlite = () => !!process.env.SUPERLITE_SOCK && process.env.SLCODE_ISOLATE !== '1';
/** superlite 데몬이 정한 카드 서비스 웹 소켓 (ticket plugin-service-web) — SLCODE_ISOLATE=1 이면 읽지 않는다: slcode 세션 셸에서 띄운 시험·데모의
 *  --stdio 가 물려받은 그 세션의 주소를 unlink 하고 가로채 그 세션의 카드 웹이 끊겼다 (ticket slcode-isolate-service-web) */
const serviceWeb = () => (process.env.SLCODE_ISOLATE === '1' ? undefined : process.env.SUPERLITE_SERVICE_WEB || undefined);
/** new·resume·continue 공통 — 카드로 갈 자리인가: superlite 터미널 안(inSuperlite)이고 --web·--stdio(카드 서비스 자신 — 다시 카드를
 *  열면 돈다)가 없을 때 (ticket slcode-resume-like-new). --host·--port 는 웹일 때만이라 --no-web 과 함께면 오류, 카드로 갈 자리에서
 *  --web 없이 주면 카드인지 웹인지 모호해 아무것도 열지 않고 끝낸다 */
function toCard(): boolean {
  const listen = flags.host !== undefined || flags.port !== undefined;
  if (flags['no-web'] && (flags.web || listen)) usage('--no-web cannot be combined with --web, --host or --port');
  if (!inSuperlite() || flags.web || flags.stdio) return false;
  if (listen) {
    const given = (['host', 'port'] as const).filter((k) => flags[k] !== undefined).map((k) => `--${k}`);
    err(`warning: ${given.join(' and ')} ${given.length > 1 ? 'are' : 'is'} ambiguous inside superlite; add --web to serve over the web, or drop ${given.length > 1 ? 'them' : 'it'} to open a card`);
    process.exit(2);
  }
  return true;
}
function unused(keys: (keyof Flags)[], why: string) {
  const given = keys.filter((k) => flags[k] !== undefined);
  if (given.length) err(`warning: ignoring ${given.map((k) => `--${k}`).join(' ')} (${why})`);
}
/** 플러그인 동사(slcode.new·slcode.resume)로 요청자 터미널의 deck 에 카드를 연 뒤 끝낸다 (ticket slcode-bare-new). 카드 세션은 플러그인의
 *  card 서비스가 든다. 심 없음·연결 불가(exit 3)·동사 없음(플러그인 미설치·비활성·옛 플러그인)이면 돌아와 웹 서빙으로. 동사가 있는데
 *  실패하면 그 사유로 끝낸다 */
function openCard(verb: string[], skip: (keyof Flags)[]): void {
  let r = spawnSync('superlite', verb, { encoding: 'utf8' });
  // 옛 플러그인(0.4.0 이하)의 slcode.new 는 --focus 를 모른다 — 빼고 다시 (포커스 없이 연다)
  if (r.status !== 0 && verb[1] === '--focus' && /unknown option --focus/.test(r.stderr)) r = spawnSync('superlite', [verb[0], ...verb.slice(2)], { encoding: 'utf8' });
  if (r.error || r.status === 3 || (r.status !== 0 && /unknown verb/.test(r.stderr))) return;
  if (r.status !== 0) { process.stderr.write(r.stderr); process.exit(1); }
  unused(skip, 'opened as a card');
  process.stdout.write(r.stdout);
  process.exit(0);
}
/** 사람이 이 터미널에서 친 호출인가 — 그때만 slcode.new·slcode.resume 에 --focus 를 붙여 새 카드로 넘어간다 (ticket slcode-new-card-no-focus, 사용자 2026-10-25;
 *  resume 은 ticket slcode-card-replace-adopt, 사용자 2026-12-04).
 *  에이전트가 친 명령은 env 표식으로 거른다: slcode 세션 안(SLCODE_SESSION_ID), Claude Code(CLAUDECODE), Codex(CODEX_THREAD_ID — 0.159 실측, tty 를 켜고
 *  치기도 해서 TTY 만으로는 못 거른다). CLAUDE_* 접두어는 사람 셸에도 있어(.bashrc) 보지 않는다. 표식을 모르는 도구·$(slcode new) 는 stdin·stdout TTY 로 거른다 */
function byPerson(): boolean {
  const e = process.env;
  return !e.SLCODE_SESSION_ID && !e.CLAUDECODE && !e.CODEX_THREAD_ID && !!process.stdin.isTTY && !!process.stdout.isTTY;
}
/** 새 세션 카드 — 폴더·벤더·제목·모드·모델·effort·프로필·env·param·첫 프롬프트를 slcode.new 에 넘긴다. --focus 는 verb[1] 자리 (openCard 의 옛 플러그인 재시도) */
function newCard(cwd: string): void {
  const args = ['slcode.new', ...(byPerson() ? ['--focus'] : []), '--cwd', cwd];
  for (const k of ['vendor', 'title', 'mode', 'model', 'effort', 'profile'] as const) if (flags[k] !== undefined) args.push(`--${k}`, flags[k]!);
  // superlite 동사 인자는 같은 option 을 여러 번 주면 마지막 값만 남긴다 — --env 하나에 줄바꿈으로 합친다 (base.sessionEnv 가 다시 나눈다)
  if (flags.env?.length) args.push('--env', flags.env.join('\n'));
  if (flags.param?.length) args.push('--param', flags.param.join('\n'));
  if (firstPrompt) args.push('--prompt', firstPrompt);
  openCard(args, ['no-web', 'raw', 'no-inspect', 'dir']);
}
/** id 없는 resume — 현재 폴더의 꺼진 세션을 꺼진 순서(최근 먼저)로. superlite 안이면 카드 안에서 고르고(slcode.resume --cwd), 밖이면
 *  목록(id·시각·제목)을 찍고 끝난다 */
async function pickClosed(cwd: string) {
  const rows = await closedSessions(P.sessionsDir, cwd);
  if (!rows.length) { err(`no closed session in ${cwd}`); process.exit(1); }
  if (toCard()) openCard(['slcode.resume', ...(byPerson() ? ['--focus'] : []), '--cwd', cwd], ['title', 'mode', 'raw', 'no-inspect', 'no-web', 'dir']);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  for (const m of rows) console.log(`${m.id}  ${stamp(closedTime(m))}  ${m.title ?? '-'}`);
  err('resume one with: slcode resume <id>');
}
// Codex 의 effort 는 모델마다 열려 있어 이름을 보지 않는다 — 모델에 없는 값은 벤더가 뜬 뒤 core 가 알린다
/** 새 세션 옵션 검사 — 아무것도 열기 전에 (ticket slcode-new-effort-prompt, 사용자 결정 2026-10-23: 이름 오타는 거절) */
async function checkNew(): Promise<void> {
  const { getProfile, listProfiles } = await import('./profiles.js');
  if (flags.profile !== undefined && !getProfile(flags.profile, P.dir)) usage(`no profile '${flags.profile}' (${listProfiles(P.dir).map((r) => r.name).join('|')})`);
  try { newEnv(); newParams(); } catch (e) { usage((e as Error).message); }
  if (flags.effort === undefined) return;
  // Codex·Antigravity 는 effort 이름이 모델마다 열려 있다 — 모델에 없는 값은 벤더가 뜬 뒤 알리고 벤더 기본으로
  if (!flags.effort || (flags.vendor !== 'codex' && flags.vendor !== 'antigravity' && !CLAUDE_EFFORTS.includes(flags.effort))) {
    usage(`unknown effort '${flags.effort}' for ${flags.vendor === 'codex' ? 'codex' : 'claude'}${flags.vendor === 'codex' ? '' : ` (${CLAUDE_EFFORTS.join('|')})`}`);
  }
}
/** 이어받는 세션에 새 세션 옵션을 주면 거절 — 세션은 자기 설정을 따른다 (사용자 결정 2026-10-23) */
function onlyNew(): void {
  const given = (['model', 'effort', 'profile', 'env', 'param'] as const).filter((k) => flags[k] !== undefined).map((k) => `--${k}`);
  if (firstPrompt) given.push('-- <prompt>');
  if (given.length) usage(`${given.join(', ')} ${given.length > 1 ? 'are' : 'is'} only for a new session — a resumed session keeps its own settings (send a prompt with: slcode prompt <s> <text>)`);
}
/** 프로필 한 개를 사람이 읽는 세 줄로 */
function describeProfile(title: string, p: Profile): string {
  const named = Object.entries(p.plugins);
  const on = named.filter(([, v]) => v.on === true).map(([n]) => n), off = named.filter(([, v]) => v.on === false).map(([n]) => n);
  const which = p.rest ? `all${off.length ? ` except ${off.join(', ')}` : ''}` : on.length ? on.join(', ') : 'none';
  const vals = named.map(([n, v]) => [n, [...Object.entries(v.parts ?? {}).map(([k, x]) => `${k}=${x ? 'on' : 'off'}`), ...Object.entries(v.options ?? {}).map(([k, x]) => `${k}=${JSON.stringify(x)}`)]] as const)
    .filter(([, l]) => l.length).map(([n, l]) => `${n}: ${l.join(' ')}`);
  const c = loadSpec(p.units);
  const load = new Set(['claude.user', 'claude.project', 'claude.userMd', 'claude.builtinSkills', 'claude.contextFiles']);
  const items = Object.entries(p.units ?? {}).filter(([k]) => !load.has(k)).map(([k, v]) => `${k}=${typeof v === 'string' ? v : v ? 'on' : 'off'}`);
  const user = `user ${c.user ? 'on' : 'off'}${c.user === c.userMd ? '' : ` (CLAUDE.md ${c.userMd ? 'on' : 'off'})`}`;
  return [title, `  plugins  ${[which, ...vals].join(' · ')}`, `  claude   ${user} · project ${c.project ? 'on' : 'off'}${c.contextFiles ? ` · instruction files ${c.contextFiles}` : ''} · builtin skills ${c.builtinSkills ? 'shown' : 'hidden'}${p.prompt ? ` · system prompt ${p.prompt}` : ''}`,
    ...(items.length ? [`  items    ${items.join(' ')}`] : [])].join('\n');
}
function folderArg(a: string | undefined): string {
  const cwd = path.resolve(a ?? process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) { err(`not a folder: ${cwd}`); process.exit(2); }
  return cwd;
}
/** server.info 의 웹 주소 — 옛 빌드(url 없음)면 host·port·토큰으로 만든다 */
function webUrl(info: { host: string | null; port: number | null; url?: string | null }): string | null {
  return info.url ?? (info.port ? reachable(`http://${info.host}:${info.port}/${info.host && !['127.0.0.1', 'localhost', '::1'].includes(info.host) ? `?token=${readOrCreateToken(P)}` : ''}`) : null);
}
/** `resume --stdio` 가 살아 있는 세션을 만나면: hello 를 낸 뒤 stdio·서비스 웹을 그 세션 소켓에 중계한다. 소유자가 아니라 세션은 그대로
 *  (new --stdio 와 같은 모양을 카드에 준다, 2026-10-04). 중계는 serve 의 attach — core 를 띄우지 않는다. --takeover 면 소유권을 빼앗는다 (카드 핸드오프의 새 카드) */
async function attachStdio(log: EventLog) {
  const client = await connectSession(log.sockPath);
  const url = webUrl(await client.request('server.info', {}));
  client.close();
  const { serveSession } = await import('./serve.js');
  const h = await serveSession({
    dir: flags.dir, cwd: log.meta.cwd, web: false, stdio: true, attach: { id: log.meta.id, sock: log.sockPath, url, takeover: flags.takeover }, log: err,
    webSock: serviceWeb(),
  });
  // 빼앗은 소유자면 serve() 처럼 시그널에 세션을 닫는다 — 없으면 superlite 가 카드를 멈출 때 core 가 owner gone 유예 뒤에야 닫았다. hello 전에 단다 (serve() 와 같은 까닭)
  if (flags.takeover) {
    const stop = () => void h.close('signal').then(() => process.exit(0));
    process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGHUP', stop);
  }
  helloSent = true;
  console.log(JSON.stringify({ url, id: log.meta.id, sock: log.sockPath }));
  await h.done;
  process.exit(0);
}
try {
  switch (cmd) {
    // ---- 세션 수명
    case 'new': {
      // 폴더는 꼭 적는다 — 폴더 없이 새 세션을 고르는 곳은 시작 화면(slcode) (사용자 2026-10-30)
      if (rest[0] === undefined) usage('new needs a folder: slcode new <folder> (slcode alone opens the start screen)');
      const cwd = folderArg(rest[0]);
      await checkNew();
      if (toCard()) newCard(cwd);
      await serve({ cwd });
      break;
    }
    case 'start': { // 동사 없는 slcode — 지금 폴더의 시작 화면. 새 세션(프로필)·이어서 하기·새 프로필 (startPage.ts)
      if (!bare) usage(`unknown verb: ${cmd}`);
      const card = toCard(); // --host·--port·--no-web 의 조합 오류가 먼저
      const given = (['vendor', 'title', 'mode', 'model', 'effort', 'profile', 'env', 'param', 'raw', 'no-inspect', 'no-web', 'stdio'] as const).filter((k) => flags[k] !== undefined).map((k) => `--${k}`);
      if (firstPrompt) given.push('-- <prompt>');
      if (given.length) usage(`slcode alone opens the start screen and takes no session options (${given.join(', ')}) — for a new session: slcode new <folder> [options]`);
      const cwd = process.cwd();
      if (card) openCard(['slcode.start', '--cwd', cwd], ['dir']);
      if (!isLoopback(flags.host ?? '127.0.0.1')) usage('the start screen is only served on a loopback address — for a new session: slcode new <folder> --host H');
      await startWeb(cwd);
      break;
    }
    case 'continue': {
      // 그 폴더에서 가장 최근에 꺼진 세션 (살아 있는 세션은 뺀다) — 없으면 새 세션
      const cwd = folderArg(rest[0]);
      const last = (await closedSessions(P.sessionsDir, cwd))[0];
      if (last) { onlyNew(); await resumeLog(openLog(last.id)); break; }
      await checkNew();
      err(`no closed session in ${cwd}, starting a new one`);
      if (toCard()) newCard(cwd);
      await serve({ cwd });
      break;
    }
    case 'resume':
      onlyNew();
      if (rest[0] !== undefined) await resumeLog(openLog(rest[0]));
      else if (flags.stdio) usage('resume --stdio <s>');
      else await pickClosed(folderArg(undefined));
      break;
    case 'import': {
      // 벤더 하네스의 세션을 복제해 slcode 세션으로 (ticket vendor-import 2026-10-07 → slcode-import-history 사용자 결정 2026-10-15: 원본은 벤더에 그대로)
      onlyNew();
      if (flags.vendor !== undefined) usage('import --from claude|codex <vendor session id> — --vendor is gone');
      if (flags.from === undefined) {
        // 세션 파일 들여오기 (ticket slcode-session-bundle, bundle.ts) — 늘 새 세션 id·새 벤더 세션, 실행 위치는 받은 폴더(없으면 지금 폴더)
        const file = rest[0];
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) usage(`import <file> [folder] | import --from claude|codex <vendor session id>${file ? ` — no file ${file}` : ''}`);
        const cwd = folderArg(rest[1]);
        const { importBundle } = await import('./bundle.js');
        const log = await importBundle(file, P.sessionsDir, P.dir, cwd, { title: flags.title, mode: flags.mode }).catch((e: Error) => { err(e.message); process.exit(1); });
        err(`imported ${log.meta.movedFrom!.id} as ${log.meta.id} (${cwd})`);
        await resumeLog(log, ['raw', 'no-inspect', 'no-web', 'dir']); // --title·--mode 는 위 기록(meta)에 들어갔다
        break;
      }
      if (flags.from !== 'claude' && flags.from !== 'codex') usage('import --from claude|codex <vendor session id>');
      const vid = rest[0];
      if (!vid) usage('import --from claude|codex <vendor session id>');
      const [{ pullHistory }, { findVendorSession, forkClaude }] = await Promise.all([import('./history.js'), import('./vendor.js')]);
      // slcode 세션이 이어 쓰는 벤더 세션(export 뒤 벤더에서 이어 간 복제본, 옛 import 의 원본)이면 복제하지 않고 늘어난 턴을 그 세션에 붙인다
      const own = EventLog.list(P.sessionsDir).find((m) => m.vendorSessionId === vid);
      if (own) {
        const log = openLog(own.id);
        if (await sockAlive(log.sockPath)) err(`session ${own.id} is live — close it, then import again to pull new ${own.vendor} turns`);
        else {
          const r = await pullHistory(log, vid).catch((e: Error) => { err(`warning: could not read ${own.vendor} session ${vid}: ${e.message}`); return undefined; });
          log.close();
          if (r === null) err(`warning: cannot tell which ${own.vendor} turns session ${own.id} already has — nothing pulled`);
          else if (r) err(`pulled ${r.turns} turn${r.turns === 1 ? '' : 's'} from ${own.vendor} into ${own.id}${r.rewound ? ` (turns rewound in ${own.vendor} are dropped)` : ''}`);
        }
        await resumeLog(log);
        break;
      }
      const found = findVendorSession(vid, flags.from);
      if (!found) { err(`no ${flags.from} session ${vid}`); process.exit(1); }
      if (!fs.existsSync(found.cwd)) { err(`session folder is gone: ${found.cwd}`); process.exit(1); }
      const prior = EventLog.list(P.sessionsDir).filter((m) => m.forkFrom === found.id).map((m) => m.id);
      if (prior.length) err(`${found.id} was already imported as ${prior.join(', ')} — making another copy`);
      // 복제: Claude 는 지금 SDK forkSession 으로 갈라 그 id 로, Codex 는 세션 프로세스의 첫 기동이 thread/fork 로 가른다 (meta.forkFrom, turn id 는 그대로 남는다)
      const vsid = found.vendor === 'claude' ? await forkClaude(found.id, found.cwd) : null;
      const log = EventLog.create(P.sessionsDir, {
        id: randomUUID().slice(0, 8), vendor: found.vendor, cwd: found.cwd, title: flags.title ?? null,
        vendorSessionId: vsid, createdAt: Date.now(), permissionMode: flags.mode ?? 'auto', raw: flags.raw ?? false, forkFrom: found.id,
      });
      // 이전 대화를 옮겨 쓰고 그 뒤에 표지 — 읽지 못하면 반쯤 만든 세션을 남기지 않는다
      const r = await pullHistory(log, vsid ?? found.id, { vendorSessionId: found.id, fork: true }).catch((e: Error) => { log.close(); EventLog.remove(P.sessionsDir, log.meta.id); err(`could not read ${found.vendor} session ${found.id}: ${e.message}`); process.exit(1); });
      log.close();
      err(`imported ${found.vendor} session ${found.id} as ${log.meta.id} (${found.cwd}, ${r?.turns ?? 0} earlier turns) — a copy${vsid ? ` (${vsid})` : ''}, the original is untouched`);
      await resumeLog(log, ['raw', 'no-inspect', 'no-web', 'dir']); // --title·--mode 는 위 기록(meta)에 들어가 카드 세션에도 간다
      break;
    }
    case 'flow': { await flowCmd(FLOW_ARGV); break; } // flow (ticket slcode-flow-core) — 세션 안 전용
    case 'bg': { await bg(rest); break; } // background 실행 (ticket slcode-background-run-tool) — 세션 안 전용
    case 'orchestrate': { // 내장 orchestrate flow 의 tool 이 부른다 (ticket slcode-orchestrate-rules) — .slcode/orchestrate/tiered.yaml 을 읽는 것은 이 동사뿐
      const how = 'orchestrate new leader|worker -n <name> [--cwd <folder> | --worktree] -- <instructions> | orchestrate merge leader|worker -- <message>';
      if ((rest[0] !== 'new' && rest[0] !== 'merge') || (rest[1] !== 'leader' && rest[1] !== 'worker') || rest.length !== 2) usage(how);
      if (rest[0] === 'new') await teamNew([], rest[1]); else teamOwnWorktree('merge-worktree', [], rest[1]);
      break;
    }
    case 'team': { // 팀원 (ticket slcode-team-agent) — 세션 안 전용
      if (rest[0] === 'clean-worktree') { await teamCleanWorktree(rest.slice(1)); break; }
      if (rest[0] === 'merge-worktree' || rest[0] === 'sync-worktree') { teamOwnWorktree(rest[0], rest.slice(1)); break; }
      if (rest[0] === 'list' && rest.length === 1) { await teamList(); break; }
      if (rest[0] !== 'new') usage('team new [--cwd <folder> | --worktree [name] [--worktree-root <folder>]] [--instructions-file <file>]... [--subagent|--teammate|--detached] [--agent A] [--flow F] [-n name] [-m model] [-e effort] [--mode M] [-o JSON] [-- <instructions>] | team clean-worktree <teammate> | --self [--key K] | team merge-worktree --self --squash|--no-ff -- <message> | team sync-worktree --self | team list [--json]');
      await checkNew();
      await teamNew(rest.slice(1));
      break;
    }
    case 'fork': { // 세션 복제 (ticket slcode-session-fork, fork.ts) — 같은 폴더의 별도 세션
      onlyNew();
      const me = process.env.SLCODE_SESSION_ID;
      if (rest[0] === undefined && !me) usage('fork <s> — outside a slcode session the session is required');
      const { forkSession } = await import('./fork.js');
      const log = await forkSession(P.sessionsDir, rest[0] === undefined ? me! : resolve(rest[0]), { title: flags.title }).catch((e: Error) => { err(e.message); process.exit(1); });
      err(`forked ${log.meta.parent!.id} as ${log.meta.id} (${log.meta.title}) in ${log.meta.cwd} — the original is untouched`);
      // 세션 안에서 친 명령이 superlite 밖이면 웹을 서빙하며 그 셸을 붙잡지 않는다 — 열 길만 알린다
      if (me && !toCard()) { console.log(log.meta.id); err(`open it with: slcode resume ${log.meta.id}`); break; }
      await resumeLog(log, ['raw', 'no-inspect', 'no-web', 'dir']); // --title 은 위 기록(meta)에 들어갔다
      break;
    }
    case 'export': {
      const log = openLog(rest[0]);
      if (rest[1] !== undefined) {
        // 세션 파일 (ticket slcode-session-bundle, bundle.ts) — 다른 머신·다른 폴더로 옮길 때. 비밀 값은 거르지 않고 알린다 (사용자 2026-11-25)
        if (await sockAlive(log.sockPath)) err(`session ${log.meta.id} is live — the file has the conversation up to now`);
        const { exportBundle } = await import('./bundle.js');
        let r: { bytes: number };
        try { r = exportBundle(log, P.dir, rest[1]); }
        catch (e) { err((e as NodeJS.ErrnoException).code === 'EEXIST' ? `${rest[1]} already exists` : (e as Error).message); process.exit(1); }
        err(`exported ${log.meta.id} to ${rest[1]} (${Math.ceil(r.bytes / 1024)} KB) — import it with: slcode import ${rest[1]} [folder]`);
        err(`warning: the file holds the whole conversation, tool output included — treat it like a secret`);
        break;
      }
      if (!log.meta.vendorSessionId) { err(`session ${log.meta.id} has no ${log.meta.vendor} session yet (no turn)`); process.exit(1); }
      let live = false;
      try { (await connectSession(log.sockPath)).close(); live = true; } catch {}
      if (live) err(`session ${log.meta.id} is live — close it first (slcode close ${log.meta.id}); both at once fork the conversation`);
      const { vendorResumeCommand } = await import('./vendor.js');
      console.log(vendorResumeCommand(log.meta.vendor, log.meta.cwd, log.meta.vendorSessionId));
      break;
    }
    case 'list': {
      // 저장 세션은 폴더에서, 살아 있는지는 세션 소켓에 붙어 보아서 (pid 는 core 가 meta 에 남긴 것). 기본은 live 만 — 에이전트가 메시지 상대를 고르는 목록이라 꺼진 세션이 섞이면 안 된다 (사용자 2026-10-02); --all 은 resume 대상 고르기
      EventLog.migrate(P.sessionsDir);
      const stored = EventLog.list(P.sessionsDir);
      const alive = await Promise.all(stored.map((m) => sockAlive(new EventLog(P.sessionsDir, m).sockPath)));
      const live = new Map(stored.flatMap((m, i) => (alive[i] ? [[m.id, m.pid ?? null] as const] : [])));
      const me = process.env.SLCODE_SESSION_ID ?? null;
      // 살아 있는 세션은 활동 기록의 지금 상태(state·stateSince·seen)도 — superlite 사이드바의 상태 점 (ticket slcode-sidebar-orca). 기록이 없으면 null
      // 꺼진 세션은 마지막 종료 사유(exit)도 — superlite 카드가 일부러 닫은 세션을 스스로 다시 띄우지 않는다 (ticket slcode-flow-superlite-robustness)
      const now = (m: (typeof stored)[number]) => { const a = summarize(new EventLog(P.sessionsDir, m).dir); return { state: a?.state ?? null, stateSince: a?.stateSince ?? null, seen: a?.seen ?? true }; };
      const rows = stored.map((m) => ({ id: m.id, vendor: m.vendor, cwd: m.cwd, title: m.title, createdAt: m.createdAt, updatedAt: m.updatedAt ?? m.createdAt, closedAt: m.closedAt ?? null, parent: m.parent ?? null, ...(m.team ? { team: m.team } : {}), ...(m.worktree ? { worktree: m.worktree } : {}), ...(m.flowNode ? { flowNode: m.flowNode } : {}), live: live.has(m.id), pid: live.get(m.id) ?? null, ...(live.has(m.id) ? now(m) : {}), ...(live.has(m.id) ? {} : { exit: lastExit(new EventLog(P.sessionsDir, m).dir) }), ...(m.id === me ? { me: true } : {}) }))
        .sort((a, b) => a.updatedAt - b.updatedAt);
      const shown = flags.all ? rows : rows.filter((r) => r.live);
      if (flags.json) { print(shown); break; }
      // 평문 (ticket slcode-list-self-unclear, 사용자 결정 2026-11-23) — id·벤더·상태·제목·폴더, 팀원(parent child)은 leader <id>, 자기 줄 끝에 <- you. fork 는 따로 적지 않는다
      if (!shown.length) { console.log(flags.all ? '(no sessions)' : '(no live sessions)'); break; }
      const cells = shown.map((r) => [r.id, r.vendor, r.live ? (r.state ?? '-') : 'closed', r.title || '-', r.cwd, [r.parent?.kind === 'child' ? `leader ${r.parent.id}` : '', r.me ? '<- you' : ''].filter(Boolean).join('  ')]);
      const width = cells[0].map((_, i) => Math.max(...cells.map((c) => c[i].length)));
      console.log(cells.map((c) => c.map((v, i) => v.padEnd(width[i])).join('  ').trimEnd()).join('\n'));
      break;
    }
    case 'rename': {
      const log = openLog(rest[0]);
      const title = rest.slice(1).join(' ') || null;
      try { const client = await connectSession(log.sockPath); print(await client.request('session.rename', { id: log.meta.id, title })); client.close(); }
      catch { log.updateMeta({ title }); print({ ok: true, stored: true }); } // 꺼진 세션은 meta 만
      break;
    }
    case 'close': {
      // 자기 세션 닫기는 selfEnd 팀원만 (ticket slcode-builtin-orchestrate, 사용자 2026-12-01) — 사용자가 연 세션·detached 팀원이 뜻하지 않게 스스로 닫히지 않게
      const me = process.env.SLCODE_SESSION_ID;
      if (me && resolve(rest[0]) === me && !sessionMeta(P.sessionsDir, me)?.team?.selfEnd) {
        err(`session ${me} cannot close itself: only a teammate started with selfEnd (on for --subagent and --teammate) can. Tell the user instead; they close it`);
        process.exit(2);
      }
      if (flags.force) { print(await forceClose(openLog(rest[0]))); break; }
      const child = await viaParent(rest[0], 'session.close');
      if (child) { print(child.result); break; }
      const { client, id } = await liveClient(rest[0]); print(await client.request('session.close', { id })); client.close(); break;
    }
    case 'discard': { // 카드의 '시작 화면으로' — 시작 화면에서 연 빈 세션만 (live.discardSession)
      const log = openLog(rest[0]);
      await discardSession(P.sessionsDir, log.meta.id);
      print({ ok: true }); break;
    }
    case 'delete': {
      const log = openLog(rest[0]); const id = log.meta.id;
      try { const client = await connectSession(log.sockPath); await client.request('session.close', { id }); client.close(); } catch {}
      EventLog.remove(P.sessionsDir, id);
      print({ ok: true }); break;
    }
    // ---- 대화
    case 'prompt': {
      if (!rest[1]) usage('prompt <s> [--wait] <text>');
      // --wait — 이 세션의 subagent 팀원에게만: 답을 기다려 출력한다. 답하고 닫힌 팀원은 리더 core 가 다시 띄운다 (사용자 2026-11-08)
      const child = await viaParent(rest[0], 'session.send', { text: rest.slice(1).join(' ') }, !!flags.wait);
      if (child) { if (flags.wait) console.log((child.result as { answer: string }).answer); else print(child.result); break; }
      if (flags.wait) { err('prompt --wait works only inside a slcode session for its own subagent teammate'); process.exit(2); }
      const { client, id } = await liveClient(rest[0]); print(await client.request('session.send', { id, text: rest.slice(1).join(' ') })); client.close(); break;
    }
    case 'interrupt': { const child = await viaParent(rest[0], 'session.interrupt'); if (child) { print(child.result); break; } const { client, id } = await liveClient(rest[0]); print(await client.request('session.interrupt', { id })); client.close(); break; }
    // ---- 조회 — 평문 기본, --json 이면 같은 내용을 JSON 으로. 꺼진 세션은 로그 파일에서
    case 'status': {
      const s = await snapshot(rest[0]);
      const meta = s.info as SessionInfo & { model?: string | null; effort?: string | null }; // meta 의 setModel/setEffort 값 (꺼진 세션의 유일한 단서)
      let model: string | null = meta.model ?? null, effort: string | null = meta.effort ?? null, context: { tokens: number; max: number; pct: number } | null = null;
      if (s.client) {
        try { const m = await s.client.request('session.models', { id: s.id }); model = m.current ?? model; effort = m.effort ?? effort; } catch {}
        try { context = (await s.client.request('session.status', { id: s.id })).context; } catch {}
        s.client.close();
      }
      // turn.end.costUsd 는 벤더 프로세스 누계 — resume 뒤 0 부터 다시 시작하므로 줄어드는 경계에서 기준선에 합친다 (web/app.js 와 같은 셈)
      let costBase = 0, costLast = 0, costKnown = false;
      for (const e of s.history) if (e.ev.kind === 'turn.end' && e.ev.costUsd != null) { costKnown = true; if (e.ev.costUsd < costLast) costBase += costLast; costLast = e.ev.costUsd; }
      const turns = s.history.filter((e) => e.ev.kind === 'turn.start').length;
      const costUsd = costKnown || !turns ? costBase + costLast : null; // 턴이 있는데 비용을 하나도 모르면(가격표에 없는 Codex 모델) null
      const out = { id: s.id, title: s.info.title, vendor: s.info.vendor, cwd: s.info.cwd, live: s.live, state: s.info.state, model, effort, permissionMode: s.info.permissionMode, turns, costUsd, context, pending: s.pending.length, seq: s.info.seq, updatedAt: s.info.updatedAt ?? s.info.createdAt };
      if (flags.json) { print(out); break; }
      console.log([
        `id        ${out.id}${out.title ? ` (${out.title})` : ''}`, `vendor    ${out.vendor}`, `cwd       ${out.cwd}`,
        `state     ${out.state}${out.live ? '' : '  (not live — slcode resume ' + out.id + ')'}`,
        `model     ${out.model ?? '-'}${out.effort ? `  effort ${out.effort}` : ''}`, `mode      ${out.permissionMode ?? 'default'}`,
        `turns     ${out.turns}  cost ${out.costUsd != null ? `$${out.costUsd.toFixed(4)}` : '-'}${out.context ? `  context ${Math.round(out.context.pct)}%` : ''}`,
        `pending   ${out.pending}${out.pending ? `  (slcode pending ${out.id})` : ''}`,
      ].join('\n'));
      break;
    }
    case 'pending': {
      const s = await snapshot(rest[0]); s.client?.close();
      if (flags.json) { print(s.pending); break; }
      if (!s.pending.length) console.log(`(nothing pending — ${s.info.state}${s.live ? '' : ', not live'})`);
      for (const r of s.pending) renderPending(r);
      break;
    }
    case 'last': {
      const s = await snapshot(rest[0]); s.client?.close();
      const back = num(flags.turn, 'turn') ?? 0;
      const turn = turnSlice(s.history, back);
      if (!turn) { err(`no such turn (${s.history.filter((e) => e.ev.kind === 'turn.start').length} turns)`); process.exit(1); }
      if (flags.json) { print(turn); break; }
      for (const e of turn) render(e);
      console.log();
      break;
    }
    case 'log': {
      const s = await snapshot(rest[0], num(flags.since, 'since') ?? 0); s.client?.close();
      const tail = num(flags.tail, 'tail');
      const events = tail !== undefined ? s.history.slice(Math.max(0, s.history.length - tail)) : s.history;
      if (flags.json) { for (const e of events) console.log(JSON.stringify(e)); break; }
      for (const e of events) render(e);
      console.log();
      break;
    }
    // ---- 응답 — 요청 id 필수. 열려 있지 않은 id 면 오류 + 지금 대기 중인 목록 (미리 보관하지 않는다, 사용자 2026-10-02)
    case 'respond': {
      const [, req, word] = rest;
      if (!req) usage('respond <s> <req> allow|deny | --answer <text> | --json <updatedInput>');
      if (flags.answer === undefined && !flags.json && word !== 'allow' && word !== 'deny') usage('respond <s> <req> allow|deny | --answer <text> | --json <updatedInput>');
      const s = await snapshot(rest[0]);
      const notOpen = (): never => { s.client?.close(); err(`request ${req} is not open in ${s.id}${s.pending.length ? ` — pending: ${s.pending.map((r) => r.requestId).join(', ')}` : ' — nothing pending'}`); process.exit(1); };
      const r = s.pending.find((x) => x.requestId === req);
      if (!r || !s.client) notOpen();
      let params: Methods['session.approve']['params'];
      if (flags.answer !== undefined) {
        const qs = questionsOf(r!);
        if (!qs.length) usage(`${req} is an approval (${r!.name}) — respond ${req} allow|deny`);
        if (qs.length > 1) usage(`${req} has ${qs.length} questions — respond ${req} --json '{"answers":{...}}'`);
        const q = qs[0]; const a = flags.answer.trim();
        const n = Number(a); const picked = Number.isInteger(n) && q.options?.[n - 1] ? q.options[n - 1].label : a; // 번호면 그 선택지 라벨, 아니면 라벨 또는 자유 텍스트
        params = { id: s.id, requestId: req, decision: 'allow', updatedInput: { ...(r!.input as object), answers: { [q.question]: picked } } };
      } else if (flags.json) {
        let updatedInput: Record<string, unknown>;
        try { updatedInput = JSON.parse(word ?? ''); if (!updatedInput || typeof updatedInput !== 'object') throw 0; } catch { usage(`respond --json needs a JSON object: respond ${rest[0]} ${req} --json '{...}'`); }
        params = { id: s.id, requestId: req, decision: 'allow', updatedInput };
      } else {
        if (questionsOf(r!).length) usage(`${req} is a question — respond ${req} --answer <text>`);
        params = { id: s.id, requestId: req, decision: word as 'allow' | 'deny', remember: flags.remember };
      }
      // 이 세션의 팀원이면 리더 core 를 거쳐 — 리더 모델은 질문 수신 팀원의 질문에만 답한다 (도구 승인은 core 가 거절한다)
      const child = await viaParent(s.id, 'session.approve', params);
      const out = (child ? child.result : await s.client!.request('session.approve', params)) as { ok: boolean };
      if (!out.ok) notOpen(); // 그 사이 풀렸다
      s.client!.close();
      print({ ok: true, requestId: req, decision: params.decision });
      break;
    }
    // ---- 메시지 (ticket slcode-p2p-messaging, 사용자 결정 2026-10-19): 보낸 이는 --from, 없으면 SLCODE_SESSION_ID, 둘 다 없으면 unknown.
    // via 는 옵션으로 열지 않는다 — 세션 안에서 다른 이름으로 보내면 그 세션 id, 세션 밖이면 outside (env 를 바꿔 치는 것은 막지 않는다)
    case 'mail': {
      if (!rest[1]) usage('mail <to> <text> [--from X] [--re <id>]');
      if ((rest[0] === 'leader' || rest[0] === 'parent') && process.env.SLCODE_PARENT_ID) rest[0] = process.env.SLCODE_PARENT_ID; // link 팀원의 리더 (ticket slcode-team-agent)
      rest[0] = pairAlias(rest[0]);
      const me = process.env.SLCODE_SESSION_ID;
      // Claude Code 세션 (ticket slcode-claude-peer-relay) — 보내는 slcode 세션의 core 가 보낸다 (보류·거절 통보가 그 세션으로 돌아온다)
      if (rest[0].startsWith(CLAUDE_PREFIX)) {
        const sender = flags.from ?? me;
        if (!sender) { err('mail claude:<name> needs a sending slcode session — run it inside a session, or pass --from <live session>'); process.exit(2); }
        const { client, id } = await liveClient(sender);
        try { print(await client.request('session.peerSend', { id, to: rest[0].slice(CLAUDE_PREFIX.length), text: rest.slice(1).join(' ') })); } finally { client.close(); }
        break;
      }
      const from = flags.from ?? me ?? 'unknown';
      const via = !me ? 'outside' : from !== me ? me : undefined;
      const r = await sendMail(P.sessionsDir, rest[0], { from, kind: flags.re ? 'reply' : 'message', body: rest.slice(1).join(' '), ...(flags.re ? { re: flags.re } : {}), ...(via ? { via } : {}), ...(flags.lazy ? { lazy: true } : {}) });
      print(r); break;
    }
    case 'check': { const sid = inSession(); const { client } = await liveClient(sid); const r = await client.request('session.check', { id: sid }); console.log(r.count ? r.text : '(no mail)'); client.close(); break; }
    case 'ask': {
      const sid = inSession(); if (!rest[1]) usage('ask <to> <text>');
      const { client } = await liveClient(sid);
      try { const r = await client.request('session.ask', { id: sid, to: pairAlias(rest[0]), text: rest.slice(1).join(' '), ...(flags.timeout ? { timeoutMs: Number(flags.timeout) * 1000 } : {}) }); console.log(r.text); }
      finally { client.close(); }
      break;
    }
    case 'reply': { // 실패(받는 이가 꺼짐 등)에도 소켓을 닫는다 — 열린 채 두면 이 명령이 끝나지 않아 부른 벤더 도구가 멈춘다 (데모 실측 2026-10-19)
      const sid = inSession(); if (!rest[1]) usage('reply <id> <text>');
      const { client } = await liveClient(sid);
      try { print(await client.request('session.reply', { id: sid, re: rest[0], text: rest.slice(1).join(' ') })); } finally { client.close(); }
      break;
    }
    // ---- 에이전트 플러그인 (ticket slcode-agent-plugin)
    case 'plugin': { const [sub, ...args] = rest; const [{ pluginCommand }, { parseFlow }] = await Promise.all([import('slcode-plugin/cli'), import('./flowDef.js')]); await pluginCommand(sub, args, flags, P.dir, usage, 'slcode', BUILTIN_DIR, (text, file) => { parseFlow(text, file); }); break; } // slcode-plugin 과 같은 명령 (ticket slcode-plugin-split)
    case 'hook': { process.exitCode = await (await import('slcode-plugin/hookMain')).main(rest); break; } // export 한 hooks.json 은 상태 폴더의 런처로 hookMain.js 를 바로 부른다 (빨리 뜨게)
    // ---- 세션 시작 프로필 (ticket slcode-session-profile)
    case 'profile': {
      const [sub, ...args] = rest;
      const { addProfile, listProfiles, removeProfile, renameProfile, resetProfile, setProfile } = await import('./profiles.js');
      if (sub === 'add') { if (args.length < 1) usage('profile add <name> [--from <profile>] [<key>=<value> ...]'); const r = await addProfile(args[0], flags.from, P.dir, args.slice(1)); if (flags.json) print(r); else console.log(`${r.name} 프로필을 만들었습니다 (${r.from} 에서 시작)\n${describeProfile(r.name, listProfiles(P.dir).find((x) => x.name === r.name)!.profile)}`); break; }
      if (sub === 'remove') { if (args.length !== 1) usage('profile remove <name>'); const r = await removeProfile(args[0], P.dir); if (flags.json) print(r); else console.log(r.removed ? `${r.name} 프로필을 지웠습니다` : `${r.name} 프로필은 없습니다`); break; }
      if (sub === 'set') { const unset = flags.unset ?? []; if (args.length < 1 || (args.length < 2 && !unset.length)) usage('profile set <name> [--unset <key> ...] <key>=<value> ...'); const r = await setProfile(args[0], args.slice(1), P.dir, unset); if (flags.json) print(r); else console.log(describeProfile(r.name, r.profile)); break; }
      if (sub === 'rename') { if (args.length !== 2) usage('profile rename <old> <new>'); const r = await renameProfile(args[0], args[1], P.dir); if (flags.json) print(r); else console.log(`${r.from} 프로필의 이름을 ${r.to} 로 바꿨습니다`); break; }
      if (sub === 'reset') { if (args.length !== 1) usage('profile reset <name>'); const r = await resetProfile(args[0], P.dir); if (flags.json) print(r); else console.log(r.cleared.length ? `${r.name} 프로필을 기본 제공 값으로 되돌렸습니다 (고친 값 ${r.cleared.length}개 지움: ${r.cleared.join(', ')})` : `${r.name} 프로필은 고친 값이 없습니다`); break; }
      if (sub !== 'list') usage('profile add|remove|set|reset|rename|list');
      const rows = listProfiles(P.dir);
      if (flags.json) { print(rows); break; }
      console.log(rows.map((r) => describeProfile(r.name + (r.builtin ? (r.edited?.length ? ` (built-in, ${r.edited.length} edited: ${r.edited.join(' ')})` : ' (built-in)') : ''), r.profile)).join('\n'));
      break;
    }
    case 'start-page': { // superlite 카드의 시작 화면 (views/session.js) — css·모듈을 넣은 html 한 장. --json 이면 화면의 list(프로필·플러그인·그 폴더의 꺼진 세션)
      const cwd = path.resolve(rest[0] ?? process.cwd());
      const { startList, startPageHtml } = await import('./startPage.js');
      if (flags.json) print(await startList(P.dir, cwd)); else process.stdout.write(startPageHtml(P.dir, 'superlite', cwd, true));
      break;
    }
    case 'start-call': { // 카드 시작 화면의 에이전트 플러그인 관리 (ticket slcode-agent-plugin-export-action) — 웹 시작 화면의 api/<method> 와 같은 것을 카드가 CLI 로
      const [method, params] = rest;
      if ((PROVIDER_METHODS as readonly string[]).includes(method)) { print(await providerMethod(P.dir, method as ProviderMethod, params ? JSON.parse(params) : {})); break; } // 프로바이더 관리 (ticket slcode-custom-provider)
      const { profileMethod, PROFILE_METHODS } = await import('./profileMethods.js');
      if ((PROFILE_METHODS as readonly string[]).includes(method)) { print(await profileMethod(P.dir, method as ProfileMethod, params ? JSON.parse(params) : {})); break; } // 프로필 관리 (ticket slcode-profile-manager)
      const [{ promptMethod, PROMPT_METHODS }, { pluginMethod, PLUGIN_METHODS }] = await Promise.all([import('./promptMethods.js'), import('./serve.js')]);
      // prompt.* 는 system prompt 편집 창 (ticket slcode-profile-system-prompt) — 폴더는 --cwd(카드가 연 폴더), 없으면 지금 폴더
      if ((PROMPT_METHODS as readonly string[]).includes(method)) { print(await promptMethod(P.dir, path.resolve(flags.cwd ?? '.'), method as PromptMethod, params ? JSON.parse(params) : {})); break; }
      if (!(PLUGIN_METHODS as readonly string[]).includes(method)) usage(`start-call <${[...PLUGIN_METHODS, ...PROMPT_METHODS, ...PROFILE_METHODS, ...PROVIDER_METHODS].join('|')}> [<json>]`);
      print(await pluginMethod(P.dir, method as (typeof PLUGIN_METHODS)[number], params ? JSON.parse(params) : {}));
      break;
    }
    default: usage(`unknown verb: ${cmd}`);
  }
} catch (e) {
  lastError = (e as Error).message;
  console.error(`error: ${lastError}`);
  process.exit(1); // exitCode 만 두면 열린 core 연결이 프로세스를 붙잡아 거절된 명령(slcode prompt <잠긴 팀원>)이 끝나지 않았다
}
