// side chat 의 짝 기록 읽기 (ticket slcode-dual-chat-reader, 사용자 2026-12-11) — ReadPair 도구(teamTools.pairTools)가 돌려주는 정리본과 이미 준 부분의 기억.
// 정리본: 사용자 말·상대의 글은 그대로, 도구는 화면의 도구 줄과 같은 한 줄(web/tools.js — 사본을 두지 않는다), 생각·서브에이전트 안·성공한 결과는 뺀다. detail 이면 그것들을 더한다.
// 자기 참조: 읽는 쪽이 이미 가진 것(ReadPair 결과, 읽는 쪽이 보낸 메시지, 인용 묶음)은 한 줄로 줄인다 — 서로의 기록이 서로를 감싸며 커지지 않게.
// 기억은 이 객체(세션의 MCP 서버 프로세스) 메모리에만 — 디스크 형식 없음. 턴 단위로 어디까지(seq) 줬는지를 정리본·detail 따로 센다.
import type { LoggedEvent } from './protocol.js';
import { parseMails } from './mail.js';
import { failLabel, toolArg, toolLabel } from '../web/tools.js';

export const READ_PAIR = 'ReadPair';
export type ReadArgs = { from?: number; to?: number; detail?: boolean; again?: boolean };
/** 읽는 상대 — side 는 상대의 자리: 짝이 읽으면 main, 메인이 읽으면 pair */
export type PairTarget = { id: string; title: string | null; side: 'main' | 'pair' };

type Turn = { n: number; key: number; events: LoggedEvent[]; done: boolean };
type Given = { upTo: number; n: number };

const ARG_MAX = 80;
const firstLine = (s: string, max = ARG_MAX) => { const l = s.split('\n').find((x) => x.trim()) ?? ''; return l.length > max ? l.slice(0, max) + '…' : l; };
const range = (a: number, b: number) => (a === b ? `turn ${a}` : `turns ${a}-${b}`);
const isReadPair = (name: string) => toolLabel(name) === READ_PAIR; // mcp__slcode__ReadPair(Claude)·mcp:slcode/ReadPair(ACP, acp.acpTool) — 화면 이름이 앞머리 없는 ReadPair

/** 되돌린 턴을 뺀 턴들 — 번호는 1 부터, 첫 turn.start 앞의 이벤트는 턴이 아니다 */
function turnsOf(events: readonly LoggedEvent[]): Turn[] {
  const kept: LoggedEvent[] = [];
  for (const e of events) { if (e.ev.kind === 'turn.rewound') { const cut = e.ev.seq; while (kept.length && kept[kept.length - 1].seq >= cut) kept.pop(); } else kept.push(e); }
  const turns: Turn[] = [];
  for (const e of kept) {
    if (e.ev.kind === 'turn.start') turns.push({ n: turns.length + 1, key: e.seq, events: [e], done: false });
    else if (turns.length) { const t = turns[turns.length - 1]; t.events.push(e); if (e.ev.kind === 'turn.end') t.done = true; }
  }
  return turns;
}

/** 사용자 줄 — 인용(> 로 시작하는 줄) 묶음은 첫 줄과 줄 수로 줄인다 (side chat 의 인용은 대개 읽는 쪽의 글이다) */
function userText(text: string): string {
  const out: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('>')) { out.push(lines[i]); continue; }
    let j = i; while (j < lines.length && lines[j].startsWith('>')) j++;
    const n = j - i;
    out.push(n === 1 ? `> ${firstLine(lines[i].replace(/^>\s?/, ''))}` : `> ${firstLine(lines[i].replace(/^>\s?/, ''))} (${n} lines quoted)`);
    i = j - 1;
  }
  return out.join('\n').trim();
}

/** turn.start 한 줄 — 읽는 쪽이 보낸 메시지는 [from you] 첫 줄로 (이미 그 대화에 있다) */
function startLine(ev: Extract<LoggedEvent['ev'], { kind: 'turn.start' }>, self: string): string {
  if (!ev.origin) return `[user] ${userText(ev.text)}`;
  if (ev.origin === 'mail') {
    const mails = parseMails(ev.text);
    if (mails.length && mails.every((m) => m.from === self)) {
      const body = ev.text.replace(/<slcode-message\b[^>]*>/g, '').replace(/<\/slcode-message>/g, '');
      return `[from you] ${firstLine(body)}`;
    }
    return `[message] ${ev.text.trim()}`;
  }
  return `[${ev.origin}] ${ev.text.trim()}`;
}

type Line = { text: string; kind: 'text' | 'thinking' | 'other' };

/** 한 턴의 새 부분(seq > after)을 줄로 — 앞 부분은 도구 줄을 잇는 데(실패·답이 뒤에 올 때)만 본다 */
function renderTurn(t: Turn, after: number, detail: boolean, self: string, side: string): string[] {
  const lines: Line[] = [];
  const toolName = new Map<string, string>(), toolLine = new Map<string, Line>(), askOf = new Map<string, string>(), subTools = new Set<string>();
  const lineFor = (id: string): Line => {
    let l = toolLine.get(id);
    if (!l) { const name = toolName.get(id) ?? '?'; l = { text: `  ${toolLabel(name)}`, kind: 'other' }; toolLine.set(id, l); lines.push(l); }
    return l;
  };
  const showInput = (id: string, name: string, input: unknown) => {
    const sub = subTools.has(id), arg = firstLine(toolArg(name, input));
    const l = lineFor(id);
    l.text = `${sub ? '    ↳ ' : '  '}${toolLabel(name)}${arg ? ` ${arg}` : ''}`;
    if (detail && !isReadPair(name)) l.text += `\n${sub ? '      ' : '    '}input: ${JSON.stringify(input)}`;
  };
  const delta = (kind: 'text' | 'thinking', text: string) => {
    const last = lines[lines.length - 1];
    if (last?.kind === kind) last.text += text;
    else lines.push({ text: `[${kind === 'text' ? side : 'thinking'}] ${text.replace(/^\s+/, '')}`, kind });
  };
  for (const e of t.events) {
    const ev = e.ev, fresh = e.seq > after;
    const parent = (ev as { parent?: string }).parent;
    if (ev.kind === 'tool.start') { toolName.set(ev.toolUseId, ev.name); if (parent) subTools.add(ev.toolUseId); }
    if (ev.kind === 'approval.requested' && ev.toolUseId) askOf.set(ev.requestId, ev.toolUseId);
    if (!fresh) continue;
    if (parent && !detail) continue; // 서브에이전트 안 — 띄운 Agent·Subagent 줄 하나만 남는다
    switch (ev.kind) {
      case 'turn.start': lines.push({ text: startLine(ev, self), kind: 'other' }); break;
      case 'text.delta': if (!parent) delta('text', ev.text); break;
      case 'thinking.delta': if (detail && !parent) delta('thinking', ev.text); break;
      case 'tool.start': showInput(ev.toolUseId, ev.name, ev.input); break;
      case 'tool.end': {
        const name = toolName.get(ev.toolUseId) ?? '';
        if (ev.input !== undefined && name) showInput(ev.toolUseId, name, ev.input);
        if (!ev.ok) { const l = lineFor(ev.toolUseId); const rest = ev.summary.replace(/^Exit code \d+\s*\n?/, ''); l.text = withTail(l.text, ` ✗ ${failLabel(ev.summary)}${firstLine(rest) ? ` · ${firstLine(rest)}` : ''}`); }
        else if (detail && !isReadPair(name) && !name.endsWith('AskUserQuestion') && ev.summary.trim()) {
          const pad = subTools.has(ev.toolUseId) ? '      ' : '    ';
          lineFor(ev.toolUseId).text += `\n${pad}→ ${ev.summary.trim().replace(/\n/g, `\n${pad}  `)}`;
        }
        break;
      }
      case 'approval.resolved': {
        const id = askOf.get(ev.requestId);
        if (!id || !toolName.get(id)?.endsWith('AskUserQuestion')) break;
        const l = lineFor(id);
        l.text = withTail(l.text, ev.decision === 'allow' && ev.answers ? ` → ${ev.answers.map((a) => a.join(', ')).join(' · ')}` : ' ✗ not answered');
        break;
      }
    }
  }
  return lines.map((l) => (l.kind === 'other' ? l.text : l.text.trim()).replace(/[ \t]+$/gm, ''));
}
/** 한 줄 도구 머리 끝에 붙인다 — detail 의 input·결과 줄은 그 아래에 남긴다 */
function withTail(text: string, tail: string): string { const i = text.indexOf('\n'); return i < 0 ? text + tail : text.slice(0, i) + tail + text.slice(i); }

/** ReadPair 의 기억 — 세션 하나(MCP 서버 하나)에 하나. self 는 읽는 세션의 id.
 *  알림은 괄호 한 줄로 짧게 (사용자 2026-12-11 — Gemini Neon·GPT sol 과 상의, 세 모델 이해도 시험 통과): 몇 번째 결과였는지는 압축 뒤에 오히려 헷갈려 적지 않는다 */
export class PairReader {
  private target: string | null = null;
  private rewindSeen = 0;
  private given = { digest: new Map<number, Given>(), detail: new Map<number, Given>() };
  constructor(private readonly self: string) {}

  read(p: PairTarget, events: readonly LoggedEvent[], a: ReadArgs = {}): { text: string; isError?: true } {
    if (this.target !== p.id) { this.target = p.id; this.rewindSeen = 0; this.given.digest.clear(); this.given.detail.clear(); }
    const notes: string[] = [];
    // 되돌림 — 처음 보는 turn.rewound 마다 사라진 턴을 기억에서 지우고, 그중 받은 것이 있으면 한 줄. slcode 의 되돌리기는 대화만 — 파일은 그대로다 (session.rewind)
    for (const e of events) {
      if (e.ev.kind !== 'turn.rewound' || e.seq <= this.rewindSeen) continue;
      this.rewindSeen = e.seq;
      const cut = e.ev.seq, gone: number[] = [];
      for (const m of [this.given.digest, this.given.detail]) for (const [k, g] of m) if (k >= cut) { gone.push(g.n); m.delete(k); }
      const lo = Math.min(...gone), hi = Math.max(...gone);
      if (gone.length) notes.push(`(chat rewound from turn ${lo}; ${range(lo, hi)} gone, files unchanged)`);
    }
    const turns = turnsOf(events), total = turns.length;
    const last = turns[total - 1];
    const head = `${p.side === 'main' ? 'Main' : 'Pair'} session ${p.id}${p.title ? ` (${p.title})` : ''}: ${total ? `turns 1-${total}${last.done ? '' : `, turn ${total} is in progress`}` : 'no turns yet'}.`;
    if (!total) return { text: [head, ...notes].join('\n') };
    const from = a.from ?? (a.to ?? total), to = a.to ?? (a.from !== undefined ? total : from);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to > total || from > to) return { text: `${head}\nNo turns ${from}-${to}: pick from 1 to ${total}.`, isError: true };
    const mem = a.detail ? this.given.detail : this.given.digest;
    const body: string[] = [], sent: string[] = [];
    let run: [number, number] | null = null;
    const flush = () => { if (run) sent.push(`(${range(...run)} already sent)`); run = null; };
    for (const t of turns.slice(from - 1, to)) {
      const g = a.again ? undefined : mem.get(t.key);
      const end = t.events[t.events.length - 1].seq;
      mem.set(t.key, { upTo: end, n: t.n });
      if (g && g.upTo >= end) { if (run && run[1] === t.n - 1) run[1] = t.n; else { flush(); run = [t.n, t.n]; } continue; }
      flush();
      const state = [t.done ? '' : 'in progress', g ? 'continued' : ''].filter(Boolean).join(', ');
      body.push(`## Turn ${t.n}${state ? ` (${state})` : ''}`, ...renderTurn(t, g?.upTo ?? 0, !!a.detail, this.self, p.side), '');
    }
    flush();
    // 새 것이 없으면 어느 턴을 이미 줬는지는 넣지 않는다 — 다시 받는 법만
    notes.push(...(body.length ? sent : ['(nothing new; again: true to resend)']));
    return { text: [head, ...notes, ...(body.length ? ['', ...body] : [])].join('\n').trimEnd() };
  }
}
