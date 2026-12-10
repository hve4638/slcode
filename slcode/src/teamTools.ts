// 팀원 도구 (ticket slcode-team-agent, 사용자 2026-11-08) — Claude 세션에 넣는 in-process MCP 서버. Claude 의 Agent·SendMessage 처럼 subagent 팀원을 띄우고 이어 시킨다.
// 도구는 CLI 를 부른다(`slcode team new --subagent --wait`, `slcode prompt --wait`) — 같은 일을 Bash 로도 하게 CLI 가 원본이다.
// Bash 도구는 최대 10분에 끊기지만 MCP 도구 호출은 서버별 timeout 까지 기다린다 — 그래서 답을 도구 결과로 받는 길은 MCP 다.
// 백그라운드(run_in_background)면 id 만 바로 돌려주고, 답은 끝날 때 kind=result 메시지로 온다. Esc 로 리더 턴을 멈추면 팀원의 턴도 멈춘다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { bgTools } from './background.js';
import { EventLog } from './eventLog.js';
import { pairOf } from './live.js';
import { corePaths } from './paths.js';
import { PairReader, READ_PAIR } from './pairRead.js';

/** setTimeout 의 상한 — SDK 는 MCP 도구 시간 제한을 이 값으로 자른다 (SDK 0.3.282 실측) */
const NO_LIMIT_MS = 2147483647;

/** 세션이 보는 도구 이름 — mcp__<서버 키>__<도구>. 서버 키 slcode 는 core 의 mcpServers 키다. 이 이름들은 승인을 묻지 않는다 */
export const TEAM_TOOL_NAMES = ['mcp__slcode__Subagent', 'mcp__slcode__ContinueSubagent'] as const;
/** flow 도구 (ticket slcode-flow-core, slcode-flow-next-tool) — 모든 Claude·ACP 세션에, 승인을 묻지 않는다 */
/** dual chat 의 짝 기록 읽기 (ticket slcode-dual-chat-reader) — 모든 Claude·ACP 세션에, 승인을 묻지 않는다 */
export const PAIR_TOOL_NAME = `mcp__slcode__${READ_PAIR}`;
export const FLOW_TOOL_NAMES = ['mcp__slcode__FlowEnter', 'mcp__slcode__FlowNext', 'mcp__slcode__FlowTool', 'mcp__slcode__FlowLeave', 'mcp__slcode__FlowStatus'] as const;

type Run = { code: number; out: string; err: string };
export type TeamToolsOptions = {
  /** slcode CLI — dist/cli.js */
  cli: string;
  /** 리더 세션의 벤더 env — SLCODE_SESSION_ID 가 리더 */
  env: NodeJS.ProcessEnv;
  /** 리더의 작업 폴더 — 상대 폴더의 기준 */
  cwd: string;
};

/** input 은 파일로 stdin 에 — CLI 는 파이프·파일만 읽고 소켓(Node 의 자식 stdin 파이프)은 읽지 않는다. 인자로 넘기면 긴 지시가 인자 길이 상한(약 128KB)에 걸린다 */
function runCli(o: TeamToolsOptions, args: string[], input: string | null, signal: AbortSignal | undefined, onErr?: (text: string) => void): Promise<Run> {
  let tmp: string | null = null, fd: number | null = null;
  if (input !== null) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-team-'));
    const file = path.join(tmp, 'prompt');
    fs.writeFileSync(file, input, { mode: 0o600 });
    fd = fs.openSync(file, 'r');
  }
  const cleanup = () => { if (fd !== null) fs.closeSync(fd); if (tmp) fs.rmSync(tmp, { recursive: true, force: true }); fd = null; tmp = null; };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [o.cli, ...args], { cwd: o.cwd, env: o.env, stdio: [fd ?? 'ignore', 'pipe', 'pipe'], windowsHide: true });
    cleanup(); // 자식이 fd 를 물려받았다
    let out = '', err = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => { out += d; });
    child.stderr!.setEncoding('utf8').on('data', (d: string) => { err += d; onErr?.(err); });
    const stop = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', stop, { once: true });
    child.on('error', (e) => { err += e.message; });
    child.on('close', (code) => { signal?.removeEventListener('abort', stop); resolve({ code: code ?? 1, out: out.trim(), err: err.trim() }); });
  });
}

const text = (s: string, isError = false) => ({ content: [{ type: 'text' as const, text: s }], ...(isError ? { isError: true } : {}) });
const signalOf = (extra: unknown) => (extra as { signal?: AbortSignal } | undefined)?.signal;

/** 기다리는 CLI 를 리더가 멈췄다(Esc) — 팀원의 턴도 멈춘다. 결과는 기다리지 않는다 */
function interrupt(o: TeamToolsOptions, id: string) {
  const c = spawn(process.execPath, [o.cli, 'interrupt', id], { cwd: o.cwd, env: o.env, stdio: 'ignore', detached: true, windowsHide: true });
  c.on('error', () => {});
  c.unref();
}

/** CLI 의 시작 줄 (cli teamNew 의 stderr) — `teammate <id> started in <폴더>[ on branch <브랜치>] — …` */
const STARTED = /teammate ([0-9a-f]{8}) started in (.+?)(?: on branch (\S+))? — /;
/** worktree 팀원이면 그 폴더·브랜치와 지우는 명령 (ticket slcode-team-worktree). 합치라는 지시는 넣지 않는다 (ticket slcode-team-worktree-self, 사용자 2026-11-11) */
function worktreeNote(id: string, err: string): string {
  const m = STARTED.exec(err);
  return m?.[3] ? ` It works in the git worktree ${m[2]} on branch ${m[3]}; \`slcode team clean-worktree ${id}\` removes them.` : '';
}

/** 기다린 끝의 결과 — 답과 이어 시키는 법 (Claude Agent 도구의 agentId 안내와 같은 자리) */
function answered(id: string, r: Run) {
  if (r.code !== 0) return text(r.err || `slcode exited with ${r.code}`, true);
  return text(`${r.out || '(no answer text)'}\n\n[subagent ${id} finished and closed. To give it more work with its context, call ContinueSubagent with to: "${id}".${worktreeNote(id, r.err)}]`);
}

/** 도구 정의 — teamMcp 가 서버로 묶는다 (시험은 handler 를 바로 부른다) */
export function teamTools(o: TeamToolsOptions) {
  const subagent = tool(
    'Subagent',
    'Start a subagent: a separate slcode session, with its own agent and model, that does one task and returns its final answer as this tool result. '
      + 'It starts with no knowledge of this conversation, so the prompt must hold everything it needs. It cannot ask the user questions or start teammates. '
      + 'It closes after it answers; call ContinueSubagent to give it more work with its context. Launch several in one message to run them in parallel. '
      + 'Each subagent costs as much as a session of its own: for a short lookup use your built-in Agent tool.',
    {
      description: z.string().describe('A short (3-5 word) description of the task. It becomes the subagent name.'),
      prompt: z.string().describe('The task for the subagent to perform'),
      agent: z.string().optional().describe('An agent definition from the slcode agent list in your instructions. It gives the subagent that agent\'s instructions, and its model unless you set model'),
      model: z.string().optional().describe('A model name, or anthropic:<model> / openai:<model>. Defaults to the agent definition\'s model, else your model'),
      cwd: z.string().optional().describe('The folder it works in. Defaults to your current folder'),
      isolation: z.enum(['worktree']).optional().describe('"worktree" runs it in a git worktree of its own, a copy of the repository on a new branch from your HEAD, so its edits do not collide with yours. Commit what it needs first. Do not combine with cwd'),
      run_in_background: z.boolean().optional().describe('Return at once with its id. Its answer arrives later as a <slcode-message kind="result">. Do not poll for it'),
    },
    async (a, extra) => {
      const bg = !!a.run_in_background;
      const args = ['team', 'new', ...(a.cwd !== undefined ? ['--cwd', a.cwd] : []), ...(a.isolation === 'worktree' ? ['--worktree'] : []), '--subagent', '-n', a.description,
        ...(a.agent ? ['--agent', a.agent] : []), ...(a.model ? ['-m', a.model] : []), ...(bg ? [] : ['--wait'])];
      let id = '';
      const signal = signalOf(extra);
      const onAbort = () => { if (id) interrupt(o, id); };
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const r = await runCli(o, args, a.prompt, signal, (err) => { id ||= STARTED.exec(err)?.[1] ?? ''; });
        if (bg) return r.code === 0
          ? text(`Subagent ${r.out} started in the background. Its answer will arrive as a <slcode-message from="${r.out}" kind="result">. Do not poll for it; continue with other work.${worktreeNote(r.out, r.err)}`)
          : text(r.err || `slcode exited with ${r.code}`, true);
        return answered(id || '?', r);
      } finally { signal?.removeEventListener('abort', onAbort); }
    },
  );
  const cont = tool(
    'ContinueSubagent',
    'Give more work to a subagent you started with the Subagent tool. It keeps its context from earlier tasks. Returns its final answer as this tool result.',
    {
      to: z.string().describe('The subagent id (or name)'),
      prompt: z.string().describe('The next task or follow-up'),
      run_in_background: z.boolean().optional().describe('Return at once. Its answer arrives later as a <slcode-message kind="result">'),
    },
    async (a, extra) => {
      const bg = !!a.run_in_background;
      const signal = signalOf(extra);
      const onAbort = () => interrupt(o, a.to);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        const r = await runCli(o, ['prompt', a.to, ...(bg ? [] : ['--wait']), '--', a.prompt], null, signal);
        if (bg) return r.code === 0 ? text(`Sent to subagent ${a.to}. Its answer will arrive as a <slcode-message kind="result">. Do not poll for it.`) : text(r.err || `slcode exited with ${r.code}`, true);
        return answered(a.to, r);
      } finally { signal?.removeEventListener('abort', onAbort); }
    },
  );
  return [subagent, cont] as const;
}

/** MCP 서버 slcode — 팀원 도구는 team 일 때만, background 도구(background.bgTools, ticket slcode-background-run-tool)는 모든 Claude 세션에 */
/** flow 도구 다섯 (ticket slcode-flow-next-tool, 사용자 결정 2026-12-04) — 에이전트의 주 경로. 이름은 CLI 동사와 같고, 도구는 그 CLI 를 부른다(동작은 core).
 *  FlowNext 는 곧 돌아오고 결과는 메시지로 온다(이어지는 동기 노드는 30초까지 기다린다). FlowTool 은 끝날 때까지(5분) 기다려 결과를 준다. 중단하면 CLI 가 끊겨 core 가 메시지로 넘긴다.
 *  선은 <flow>:<이름> — 바깥 flow 에 대고 고른 선이 맨 위의 같은 이름 선을 타지 않게 (ticket slcode-flow-stack, 사용자 결정 2026-11-29). 종료 코드가 0 이 아니면(거절·tool 실패) isError */
export function flowTools(o: TeamToolsOptions) {
  const call = async (args: string[], extra: unknown) => {
    const r = await runCli(o, args, null, signalOf(extra));
    return text([r.out, r.err].filter(Boolean).join('\n') || `slcode exited with ${r.code}`, r.code !== 0);
  };
  const json = (a?: Record<string, string | number>) => (a && Object.keys(a).length ? [JSON.stringify(a)] : []);
  const argsShape = (what: string) => z.record(z.string(), z.union([z.string(), z.number()])).optional()
    .describe(`The arguments the ${what} takes, as the node's list shows them, for example {"message": "fix: …"}. Leave out a key marked with ? to give no value`);
  return [
    tool('FlowEnter', 'Enter an slcode flow, the same as the shell command `slcode flow enter <name | path>`. Shows its first node: its guide, its next exits and its tools.',
      {
        flow: z.string().describe('A flow name from the flow list, or a path to a FLOW.yaml or a flow folder'),
        vars: z.record(z.string(), z.string()).optional().describe('Starting values of the flow\'s variables, if the flow declares any'),
      },
      (a, extra) => call(['flow', 'enter', a.flow, ...Object.entries(a.vars ?? {}).flatMap(([k, v]) => ['--var', `${k}=${v}`])], extra)),
    tool('FlowNext',
      'Take a next exit of the current slcode flow node, the same as the shell command `slcode flow next <flow>:<name> [\'<JSON arguments>\']`. '
        + 'slcode then runs the script nodes on that path itself (judged by their exit codes) and any teammate nodes. '
        + 'If the path goes only through sync steps, the result shows what ran and your next node\'s guide: continue with that node in this turn. '
        + 'Otherwise it says the result will come as a message: end your turn and wait for it.',
      { next: z.string().describe('The flow name and the next name joined by a colon, exactly as the Next list shows them, for example "release:commit"'), args: argsShape('next') },
      (a, extra) => call(['flow', 'next', a.next, ...json(a.args)], extra)),
    tool('FlowTool',
      'Use a tool of the current slcode flow node, the same as the shell command `slcode flow tool <flow>:<name> [\'<JSON arguments>\']`. '
        + 'slcode runs the tool\'s script nodes and comes back to the same node; the result shows each step and the last output. '
        + 'A failed tool is an error result; you are still at the same node either way. If it runs longer than 5 minutes, its result comes as a message.',
      { tool: z.string().describe('The flow name and the tool name joined by a colon, exactly as the Tools list shows them, for example "worker:merge"'), args: argsShape('tool') },
      (a, extra) => call(['flow', 'tool', a.tool, ...json(a.args)], extra)),
    tool('FlowLeave', 'Leave the top slcode flow, the same as the shell command `slcode flow leave`. A script it runs is stopped; a flow under it resumes.', {},
      (_a, extra) => call(['flow', 'leave'], extra)),
    tool('FlowStatus', 'Show where you are in an slcode flow, the same as the shell command `slcode flow status`: the node, its guide, its next exits and tools. Without a flow, it lists the flows.', {},
      (_a, extra) => call(['flow', 'status'], extra)),
  ] as const;
}

/** ReadPair (ticket slcode-dual-chat-reader, 사용자 2026-12-11) — dual chat 의 상대 기록을 정리본으로. 짝(Neon)은 메인을, 메인은 짝을 읽는다.
 *  짝은 세션 도중에 생기므로 모든 세션에 둔다(짝이 없으면 그렇다고 답한다). 기록은 이 프로세스가 events.jsonl 을 바로 읽는다 — 이미 준 부분의 기억(PairReader)이 이 프로세스에 있어서.
 *  상태 폴더는 이 세션의 CLI 와 같은 값($SLCODE_DIR) */
export function pairTools(o: TeamToolsOptions) {
  const self = o.env.SLCODE_SESSION_ID ?? '';
  const reader = new PairReader(self);
  return [tool(READ_PAIR,
    'Read the record of the session paired with you in slcode dual chat, where the user sees two chats side by side: the main session if you are its pair, or the pair chat beside you if you are the main session. '
      + 'With no arguments it gives the latest turn; from and to pick turns by number. The user\'s words and the session\'s text come as they are and each tool call as one line; thinking, successful tool results and the steps inside subagents are left out unless you pass detail. '
      + 'It remembers what it gave you in this session and gives only the new part, so pass again if you no longer have it. Without a pair it says so.',
    {
      from: z.number().int().optional().describe('First turn number. With from alone it reads from that turn to the latest'),
      to: z.number().int().optional().describe('Last turn number. With to alone it reads only that turn'),
      detail: z.boolean().optional().describe('Add thinking, successful tool results (as recorded, up to 400 characters), full tool input and the steps inside subagents'),
      again: z.boolean().optional().describe('Give the turns again even if you already received them, for example after your context was compacted'),
    },
    async (a) => {
      const { sessionsDir } = corePaths(o.env.SLCODE_DIR || undefined);
      const metas = EventLog.list(sessionsDir);
      const other = self ? pairOf(metas, self) : null;
      const log = other ? EventLog.open(sessionsDir, other) : null;
      if (!log) return text('You have no pair session: the user has not opened dual chat for this session.');
      const side = metas.find((m) => m.id === self)?.parent?.kind === 'pair' ? 'main' : 'pair';
      const r = reader.read({ id: log.meta.id, title: log.meta.title, side }, log.all, a);
      return text(r.text, !!r.isError);
    })] as const;
}

const slcodeTools = (o: TeamToolsOptions, team: boolean) => [...(team ? teamTools(o) : []), ...bgTools(o), ...flowTools(o), ...pairTools(o)];
export function slcodeMcp(o: TeamToolsOptions, team: boolean): McpSdkServerConfigWithInstance {
  // alwaysLoad — Agent 도구처럼 늘 보이게 (도구 검색 뒤로 미루지 않는다)
  return createSdkMcpServer({ name: 'slcode', tools: slcodeTools(o, team), alwaysLoad: true, timeout: NO_LIMIT_MS });
}
/** 서버의 도구 이름·설명 — 세션 탭 slcode.tools 항목의 영향 (ticket slcode-profile-builtin-revamp). 서버를 싣지 않은 세션에서도 보인다 */
export function slcodeToolDocs(o: TeamToolsOptions, team: boolean): { name: string; description: string }[] {
  return slcodeTools(o, team).map((t) => ({ name: t.name, description: t.description }));
}
