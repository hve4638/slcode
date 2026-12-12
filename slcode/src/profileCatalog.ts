// 프로필 창의 목록 (ticket slcode-profile-builtin-revamp 할 것 3, 사용자 2026-12-09) — 프로필 창은 세션 구성 창(web/preview.js)을 그대로 쓰는데, 세션이 없어 도구·스킬·서브에이전트 목록을 모른다.
// 세션 구성 창의 미리 보기와 같은 길로 받는다: 설치된 claude 를 가짜 Messages API 에 한 번 돌린다(요금·대화 기록 없음, 훅은 끈다). 모든 항목을 켠 꼴로 돌려 끈 항목도 다시 켤 줄이 보이게 한다.
// 빈 폴더에서 돌린다 — 프로필은 어느 프로젝트에나 쓰이므로 한 프로젝트의 CLAUDE.md·스킬·.mcp.json·훅을 보이지 않는다. 프로젝트 것은 스위치(프로젝트 설정·프로젝트 CLAUDE.md)로만 정한다 (사용자 2026-12-09 "프로필이면 어느 프로젝트에서 가져올지 모르잖아").
// 이름·출처는 목록 캐시(listCache — 세션 구성 창과 같은 파일, 빈 폴더·모든 항목을 켠 옵션의 키)에 두어 창을 열면 먼저 보이고, 화면이 fresh 로 다시 받는다(프로필 창에는 고쳐 줄 첫 턴이 없다). 프롬프트 원문은 디스크에 남기지 않는다(unit-effects.json 과 같은 결정, 사용자 2026-11-30) — 다시 받은 응답에만 실린다.
// 에이전트 플러그인은 싣지 않는다 — 세션 폴더에 빌드해 링크하는 것이라 세션 없이는 없다. 그 켜고 끄기는 플러그인 탭이 profile.list 의 플러그인 목록으로 한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Options, SDKSystemMessage } from '@anthropic-ai/claude-agent-sdk';
import { stripEnv } from './childEnv.js';
import { listEntry, listKey, readList, writeList, type ListEntry } from './listCache.js';
import { labelSystem, listHooks, listStyles, type LoadSources } from './preview.js';
import { familyPrompt, SLCODE_PROMPT } from './prompt.js';
import { captureSystem } from './promptCapture.js';
import type { PreviewBlock, PreviewHook, PreviewSkill } from './protocol.js';
import type { VendorSources } from './base.js';

/** at 은 받은 때(ms), prompt 는 이번에 받았을 때만 */
export type ProfileCatalog = ListEntry & { hooks: PreviewHook[]; styles: PreviewSkill[]; prompt: { blocks: PreviewBlock[]; context: string[] } | null };

let running: Promise<ProfileCatalog> | null = null; // 받는 중 (같은 serve 안에서 겹쳐 돌리지 않는다)
/** 돌리는 빈 폴더 — 이름이 늘 같아야 Claude Code 가 ~/.claude.json 의 projects 에 폴더를 하나만 남긴다. 사용자마다 따로 */
const emptyDir = () => { const d = path.join(os.tmpdir(), `slcode-profile-catalog-${process.getuid?.() ?? 'u'}`); fs.mkdirSync(d, { recursive: true }); return d; };

/** 캐시가 있고 fresh 가 아니면 캐시를, 아니면 claude 를 돌려 받고 캐시를 고친다 */
export async function profileCatalog(dir: string, fresh: boolean): Promise<ProfileCatalog> {
  const cwd = emptyDir(), hit = readList(dir, listKey(options(cwd)));
  if (hit && !fresh) return { ...hit, ...fileRows(cwd, hit.ready.plugins), prompt: null };
  running ??= capture(dir, cwd).finally(() => { running = null; });
  return running;
}

const FAKE_KEY = 'sk-ant-api03-slcode-profile-catalog';
const withoutAuth = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => Object.fromEntries(Object.entries(env).filter(([k]) => !['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL'].includes(k)));
const configDir = () => path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const sources = (cwd: string, plugins: LoadSources['plugins'] = []): LoadSources => ({ settingSources: ['user', 'project', 'local'], configDir: configDir(), cwd, plugins, agent: [], scripts: [] });
/** 설정 파일에서 바로 읽는 것 — 캐시하지 않는다 */
const fileRows = (cwd: string, plugins?: LoadSources['plugins']) => ({ hooks: listHooks(sources(cwd, plugins)), styles: listStyles(sources(cwd, plugins)) });
const family = () => familyPrompt({ team: true, leader: null, options: null, tools: true });

/** 세션(ClaudeSession.loadOptions)과 같은 바탕에 모든 항목을 켠 꼴 — 할 일 도구만 Claude Code 기본이 꺼져 있어 켠다 */
function options(cwd: string): Options {
  return {
    cwd, settingSources: ['user', 'project', 'local'],
    systemPrompt: { type: 'preset', preset: 'claude_code', append: [SLCODE_PROMPT, family()].join('\n\n') },
    settings: { remoteControlAtStartup: false } as never,
    // 로그인 없이 — 늘 가짜 API 키로 돌린다. 로그인하지 않은 PC 에서도 받고(Claude Code 는 인증이 없으면 요청을 보내지 않는다), 사용자의 로그인 토큰이 가짜 API 로 가지 않는다.
    // 그래서 claude.ai 커넥터(로그인에만 실린다)는 목록에 없다 (사용자 2026-12-09 "SDK 를 돌리면 인증 없이 되지 않나")
    env: { ...withoutAuth(stripEnv(process.env)), ANTHROPIC_API_KEY: FAKE_KEY, IS_SANDBOX: '1', CLAUDE_CODE_DISABLE_ARTIFACT: '1', CLAUDE_CODE_ENABLE_TODO_TOOLS: '1' },
  };
}

async function capture(dir: string, cwd: string): Promise<ProfileCatalog> {
  const o = options(cwd);
  const seen: { init?: SDKSystemMessage; sources?: VendorSources } = {};
  const got = await captureSystem(o, 60000, {
    init: (m) => { seen.init ??= m; },
    after: async (q) => {
      seen.sources = await q.getContextUsage({ detail: 'summary' }).then((u) => ({
        memory: u.memoryFiles.map((m) => ({ path: m.path, type: m.type })),
        skills: (u.skills?.skillFrontmatter ?? []).map((k) => ({ name: k.name, source: k.source, plugin: k.pluginName ?? null, path: k.path ?? null })),
        agents: u.agents.map((a) => ({ name: a.agentType, source: a.source, plugin: a.pluginId?.replace(/@.*$/, '') ?? null, path: a.path ?? null })),
      }), () => null);
    },
  });
  const i = seen.init;
  const plugins = (i?.plugins ?? []).map((p) => ({ name: p.name, path: p.path }));
  // 도구는 init 과 본 요청의 것을 합친다 — init 은 MCP 서버가 아직 붙지 않았으면 그 도구가 없고, 본 요청에는 나중에 불러오는(ToolSearch) 도구가 없다
  const names = { tools: [...new Set([...(i?.tools ?? []), ...got.tools.map((t) => t.name)])], skills: i?.skills ?? [], agents: i?.agents ?? [], plugins, mcp: (i?.mcp_servers ?? []).map((m) => ({ name: m.name, status: m.status })) };
  const e = listEntry(names, seen.sources ?? null, sources(cwd, plugins));
  writeList(dir, listKey(o), e);
  return { ...e, ...fileRows(cwd, plugins), prompt: { blocks: labelSystem(got.system, [{ source: 'slcode', text: SLCODE_PROMPT }, { source: 'team', text: family() }]), context: got.context } };
}
