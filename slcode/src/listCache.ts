// 세션 구성 창·프로필 창의 목록 캐시 (ticket slcode-profile-builtin-revamp, 사용자 2026-12-10 "프로필 구성에 대해 해시를 구성하고, 그 해시를 키로 캐싱") — 도구·스킬·서브에이전트·플러그인·MCP 서버 목록과 출처는 첫 턴의 init 에서야 와
// 세션 구성 창이 첫 턴 전에 비어 있었다. 목록을 정하는 결정적인 입력을 해시해 키로 쓰고, 그 키로 받아 둔 목록을 먼저 보인다.
// 동적인 것은 싣지 않는다: system prompt 글·첫 메시지 글(날짜·git 상태·원격 기능 플래그로 바뀐다), 바깥 MCP 서버의 도구(서버가 붙을 때 준다 — 서버 이름만 싣는다). slcode 자체 MCP 서버의 도구는 싣는다.
// 키에 넣지 못하는 변화(원격 기능 플래그, 같은 판 플러그인 폴더 안의 파일, 하위 폴더의 스킬 파일)는 실제 실행이 고친다 — 첫 턴의 init 이 오면 그 세션의 키로 다시 쓴다.
// 이름과 출처만 디스크에 남긴다 — 프롬프트 원문은 남기지 않는다(unit-effects.json 과 같은 결정, 사용자 2026-11-30)
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import type { VendorSources } from './base.js';
import { VERSION } from './client.js';
import { sdkVersion } from './inspect.js';
import { originOf, skillOrigin, type LoadSources } from './preview.js';
import type { PreviewMemory, PreviewSkill } from './protocol.js';

/** init 의 이름들 — 도구·스킬·서브에이전트·Claude Code 플러그인, MCP 서버(이름·상태) */
export type ListNames = { tools: string[]; skills: string[]; agents: string[]; plugins: { name: string; path: string }[]; mcp: { name: string; status: string }[] };
/** 캐시 한 칸 — at 은 받은 때(ms) */
export type ListEntry = { at: number; ready: Omit<ListNames, 'mcp'>; mcp: ListNames['mcp']; skills: PreviewSkill[]; agents: PreviewSkill[]; memory: PreviewMemory[] };

export const FILE = 'list-cache.json';
const MAX = 32;
// 목록을 바꾸는 env — Claude Code 의 켜고 끄는 값과 설정 폴더. 세션마다 다른 값(…_ID)과 연결 값(API 키·주소)은 넣지 않는다
const ENV_KEY = /^(CLAUDE_CODE_|DISABLE_|ENABLE_|MAX_|ANTHROPIC_MODEL$|ANTHROPIC_DEFAULT_|ANTHROPIC_SMALL_FAST_MODEL$|CLAUDE_CONFIG_DIR$|HOME$)/;
const mtime = (f: string): number | null => { try { return fs.statSync(f).mtimeMs; } catch { return null; } };
const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** 목록을 정하는 결정적인 입력의 해시(sha256 앞 16자) — o 는 실행 옵션, extra 는 옵션 밖의 것(slcode MCP 서버를 싣는가 등) */
export function listKey(o: Options, extra: unknown = null): string {
  const env = o.env ?? {}, home = env.HOME || os.homedir();
  const configDir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')), cwd = path.resolve(o.cwd ?? process.cwd());
  // 설정 파일과 폴더의 수정 시각 — 폴더는 바로 아래 항목이 생기거나 지워질 때 바뀐다
  const stamps = [
    ...['settings.json', 'settings.local.json', 'plugins/installed_plugins.json', 'skills', 'commands', 'agents', 'CLAUDE.md'].map((f) => path.join(configDir, f)),
    ...['.claude/settings.json', '.claude/settings.local.json', '.claude/skills', '.claude/commands', '.claude/agents', '.mcp.json'].map((f) => path.join(cwd, f)),
  ].map((f) => [f, mtime(f)]);
  // ~/.claude.json 은 턴마다 바뀌어 파일 전체는 넣지 않는다 — MCP 서버 정의만
  const g = readJson(env.CLAUDE_CONFIG_DIR ? path.join(configDir, '.claude.json') : path.join(home, '.claude.json'));
  const md: string[] = [];
  for (let d = cwd; ; d = path.dirname(d)) {
    for (const f of ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md']) if (fs.existsSync(path.join(d, f))) md.push(path.join(d, f));
    if (path.dirname(d) === d) break;
  }
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
  const input = {
    v: [sdkVersion(), VERSION], model: o.model ?? null, cwd, extra,
    settingSources: o.settingSources ?? null, skills: o.skills ?? null, settings: o.settings ?? null,
    disallowed: o.disallowedTools ?? [], allowed: o.allowedTools ?? [],
    env: Object.entries(env).filter(([k]) => ENV_KEY.test(k) && !k.endsWith('_ID')).sort(([a], [b]) => a.localeCompare(b)),
    plugins: (o.plugins ?? []).map((p) => real(p.path)), stamps, mcp: [g?.mcpServers ?? null, g?.projects?.[cwd]?.mcpServers ?? null], md,
  };
  return crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex').slice(0, 16);
}

/** init 의 이름과 Claude Code 가 준 출처(getContextUsage)로 캐시 한 칸 — 출처를 주지 않은 스킬은 이름과 파일로(skillOrigin), 서브에이전트는 내장 */
export function listEntry(names: ListNames, got: VendorSources, src: LoadSources): ListEntry {
  const of = (list: NonNullable<VendorSources>['skills'], ns: string[], miss: (name: string) => PreviewSkill) => ns.map((name) => {
    const k = list.find((x) => x.name === name || (x.plugin && `${x.plugin}:${x.name}` === name));
    return k ? { name, source: originOf(k.source, k.plugin, src.agent), plugin: k.plugin, path: k.path } : miss(name);
  });
  const { mcp, ...ready } = names;
  return {
    at: Date.now(), ready, mcp,
    skills: of(got?.skills ?? [], names.skills, (n) => skillOrigin(n, src)),
    agents: of(got?.agents ?? [], names.agents, (name) => ({ name, source: 'builtin', plugin: null, path: null })),
    memory: (got?.memory ?? []).map((m) => ({ path: m.path, source: originOf(m.type, null, src.agent) })),
  };
}

const readAll = (dir: string): Record<string, ListEntry> => { const j = readJson(path.join(dir, FILE)); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; };

/** 상태 폴더의 list-cache.json 에서 그 키 — 없으면 null */
export function readList(dir: string, key: string): ListEntry | null { return readAll(dir)[key] ?? null; }

/** 그 키로 쓴다 — 바깥 MCP 서버 도구(mcp__<서버>__*, slcode 것은 빼고)는 버리고(이번 응답에는 남는다), 받은 때가 오래된 것부터 지워 MAX 개까지 둔다 */
export function writeList(dir: string, key: string, e: ListEntry): void {
  const entry = { ...e, ready: { ...e.ready, tools: e.ready.tools.filter((t) => !t.startsWith('mcp__') || t.startsWith('mcp__slcode__')) } };
  const all = { ...readAll(dir), [key]: entry };
  const keep = Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX);
  try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, FILE), JSON.stringify(Object.fromEntries(keep))); } catch { /* 캐시를 못 써도 이번 응답은 준다 */ }
}
