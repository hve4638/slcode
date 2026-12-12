// 시작 화면 (web/start.html·start.js, ticket slcode-session-profile, 사용자 2026-10-30) — 동사 없는 `slcode`. 프로그램의 첫 화면 자리다: 가운데 new session,
// 아래 왼쪽은 지금 폴더의 세션, 오른쪽은 모든 폴더의 세션(마지막 활동 순, 꺼진 세션 위주 — 떠 있는 세션은 열려 있다고만). 프로필은 세션에 들어가 대화 화면
// 가운데에서 고르고, 프로필 설정은 나중에 이 화면의 설정에 둔다(사용자). 대시보드도 나중에 여기서 들어간다.
// 웹은 진입 프로세스(entry.ts)가 세션을 띄우기 전에 이 핸들러로 그 포트에서 서빙하고, 고르면 새 세션을 또는 그 세션을 이어서 띄운다.
// 카드는 superlite 플러그인이 `slcode start-page` 의 html(css·모듈을 넣은 것)을 카드 문서에 그리고, 목록은 플러그인이 `start-page --json` 으로 받는다.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { summarize } from './activity.js';
import { EventLog } from './eventLog.js';
import { closedTime, sockAlive } from './live.js';
import { corePaths } from './paths.js';
import { loopbackAllowed, pluginMethod, PLUGIN_METHODS, WEB_DIR, withPageAttrs } from './serve.js';
import { promptMethod, PROMPT_METHODS, type PromptMethod } from './promptMethods.js';
import { profileMethod, PROFILE_METHODS, type ProfileMethod } from './profileMethods.js';
import { providerMethod, PROVIDER_METHODS, type ProviderMethod } from './providerMethods.js';
import { providerOpenError } from './provider.js';
import { sessionProfile } from './profiles.js';
import type { SettingsKind } from './protocol.js';

/** at 은 마지막 활동 — 꺼진 세션은 꺼진 시각, 떠 있는 세션은 활동 기록의 마지막 상태 변화(없으면 마지막 턴) */
/** profile 은 시작 프로필의 지금 이름 — 없거나 지운 프로필이면 default (ticket profile-start-friction) */
export type StartSession = { id: string; title: string | null; vendor: string; cwd: string; live: boolean; at: number; profile: string };
export type StartList = { cwd: string; here: StartSession[]; all: StartSession[] };

/** 화면이 그리는 것 — 그 폴더의 세션(here)과 모든 세션(all), 마지막 활동 순(최근 먼저) */
export async function startList(dir: string, cwd: string): Promise<StartList> {
  const sessionsDir = corePaths(dir).sessionsDir;
  const metas = EventLog.list(sessionsDir).filter((m) => !m.team?.inputControl); // 서브에이전트(리더가 입력을 쥔 팀원)는 뺀다 — resume 목록(live.closedSessions)과 같은 기준 (ticket session-exit-resume-new)
  const names = new Map<string | undefined, string>(); // 프로필 이름 풀기는 config.json 을 읽는다 — 이름마다 한 번
  const profileOf = (n: string | undefined) => { if (!names.has(n)) names.set(n, sessionProfile(n, dir).name); return names.get(n)!; };
  const rows = await Promise.all(metas.map(async (m): Promise<StartSession> => {
    const log = new EventLog(sessionsDir, m);
    const live = await sockAlive(log.sockPath);
    const at = live ? Math.max(summarize(log.dir)?.stateSince ?? 0, m.updatedAt ?? m.createdAt) : closedTime(m);
    return { id: m.id, title: m.title ?? null, vendor: m.vendor ?? 'claude', cwd: m.cwd, live, at, profile: profileOf(m.profile) };
  }));
  const all = rows.sort((a, b) => b.at - a.at);
  return { cwd, here: all.filter((r) => r.cwd === cwd), all };
}

/** 프로필 창이 쓰는 세션 구성 창과 그 모듈 (ticket slcode-profile-builtin-revamp 할 것 3) — inline 이면 이 차례로 한 모듈에 이어 붙인다: 서로 부르는 import 줄과 export 를 떼면 한 스코프의 이름이 된다(겹치는 이름이 없어야 한다) */
const PREVIEW_FILES = ['origin.js', 'translate.js', 'settings.js', 'preview.js'];
/** 에이전트 플러그인 창과 그 모듈 (ticket plugin-inspect — 든 것의 스킬 문서를 채팅의 스킬 미리보기와 같은 skilldoc.js 로 그린다). inline 이면 PREVIEW_FILES 처럼 이어 붙인다 */
const PLUGIN_FILES = ['markdown.js', 'skilldoc.js', 'plugins.js'];
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** start.html 에 테마·입구(data-start: web|card)·폴더를 넣는다. inline 이면 style.css·plugins.js·prompt.js·profiles.js·start.js 를 넣어 주소 없이 돈다 (카드 문서, 옛 플러그인은 iframe srcdoc).
 *  세 모듈(과 설정 화면 settingsPage.js)은 import 가 닿지 않아 export 를 떼고 globalThis.slcodePlugins·slcodePrompt·slcodeProfiles 로 건넨다 — start.js 가 그것을 먼저 본다. 플러그인 창(PLUGIN_FILES)·세션 구성 창(PREVIEW_FILES)은 그 모듈들과 이어 붙여 globalThis.slcodePlugins·slcodePreview 로 */
export function startPageHtml(dir: string, kind: SettingsKind, cwd: string | null, inline: boolean): string {
  const read = (f: string) => fs.readFileSync(path.join(WEB_DIR, f), 'utf8');
  const joined = (files: string[]) => files.map((f) => read(f).replace(/^import [^;]*from '\.\/[a-z]+\.js';$/gm, '').replace(/^export /gm, '')).join('\n');
  let html = withPageAttrs(read('start.html'), dir, kind).replace('<html lang="ko"', `<html lang="ko" data-start="${inline ? 'card' : 'web'}"${cwd ? ` data-cwd="${attr(cwd)}"` : ''}`);
  if (inline) {
    // 스크립트 안의 </script 는 html 을 끊는다 — 모듈 글에는 없지만 막아 둔다
    html = html.replace('<link rel="stylesheet" href="./style.css">', () => `<style>${read('style.css')}</style>`)
      .replace('<script type="module" src="./start.js"></script>', () => [
        `${joined(PLUGIN_FILES)}\nglobalThis.slcodePlugins = { pluginsPanel };`,
        `${read('prompt.js').replace('export function promptPanel', 'function promptPanel')}\nglobalThis.slcodePrompt = { promptPanel };`,
        `${read('profiles.js').replace('export function profilesPanel', 'function profilesPanel')}\nglobalThis.slcodeProfiles = { profilesPanel };`,
        `${read('providers.js').replace('export function providersPanel', 'function providersPanel')}\nglobalThis.slcodeProviders = { providersPanel };`,
        `${read('settingsPage.js').replace(/^export /gm, '')}\nglobalThis.slcodeSettingsPage = { settingsPage };`,
        `${joined(PREVIEW_FILES)}\nglobalThis.slcodePreview = { previewDialog, h };`, read('start.js'),
      ].map((js) => `<script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>`).join('\n'));
  }
  return html;
}

export type StartChoice = { new: true } | { resume: string };
/** 웹 입구의 시작 화면 서버 — 진입 프로세스가 고르기 전의 연결을 넘긴다. 루프백 웹만 (토큰이 없다 — 출처 검사로 같은 PC 의 다른 사이트를 막는다).
 *  go 가 오면 chosen 이 새 세션이나 그 세션(이어서)으로 풀린다. 응답은 모두 연결을 닫는다 — 고른 뒤 새로 고친 화면이 새 연결로 세션 serve 에 닿게 */
export function startServer(dir: string, cwd: string): { server: http.Server; chosen: Promise<StartChoice> } {
  let choose!: (c: StartChoice) => void;
  const chosen = new Promise<StartChoice>((r) => (choose = r));
  let picked = false;
  const server = http.createServer((req, res) => {
    const send = (code: number, type: string, body: string) => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-cache', connection: 'close' }); res.end(body); };
    const json = (code: number, o: unknown) => send(code, 'application/json', JSON.stringify(o));
    if (!loopbackAllowed(req)) { send(403, 'text/plain', 'forbidden'); return; }
    const url = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET') {
      if (url.startsWith('/s/')) { res.writeHead(302, { location: '/', connection: 'close' }); res.end(); return; } // 세션 주소를 연 탭이 시작 화면으로 돌아왔다 (ticket slcode-web-session-url)
      if (url === '/' || url === '/index.html') { send(200, 'text/html; charset=utf-8', startPageHtml(dir, 'web', cwd, false)); return; }
      const f = url.slice(1);
      if (f === 'style.css' || f === 'start.js' || f === 'prompt.js' || f === 'profiles.js' || f === 'providers.js' || f === 'settingsPage.js' || PLUGIN_FILES.includes(f) || PREVIEW_FILES.includes(f)) { send(200, f.endsWith('.css') ? 'text/css' : 'text/javascript', fs.readFileSync(path.join(WEB_DIR, f), 'utf8')); return; }
      send(404, 'text/plain', 'not found'); return;
    }
    if (req.method !== 'POST' || !url.startsWith('/api/')) { send(404, 'text/plain', 'not found'); return; }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      try {
        const a = body ? JSON.parse(body) : {};
        const action = url.slice(5);
        if ((PLUGIN_METHODS as readonly string[]).includes(action)) { json(200, await pluginMethod(dir, action as (typeof PLUGIN_METHODS)[number], a)); return; } // 에이전트 플러그인 관리 (ticket slcode-agent-plugin-ui)
        if ((PROMPT_METHODS as readonly string[]).includes(action)) { json(200, await promptMethod(dir, cwd, action as PromptMethod, a)); return; } // system prompt 편집 창 (ticket slcode-profile-system-prompt)
        if ((PROFILE_METHODS as readonly string[]).includes(action)) { json(200, await profileMethod(dir, action as ProfileMethod, a)); return; } // 프로필 관리 (ticket slcode-profile-manager)
        if ((PROVIDER_METHODS as readonly string[]).includes(action)) { json(200, await providerMethod(dir, action as ProviderMethod, a)); return; } // 프로바이더 관리 (ticket slcode-custom-provider)
        switch (action) {
          case 'list': json(200, await startList(dir, cwd)); return;
          case 'go': {
            if (picked) { json(200, {}); return; } // 두 번 눌러도 한 세션
            if (typeof a.resume === 'string') {
              // 이 폴더의 꺼진 세션만 — 떠 있는 세션은 그 화면이 따로 있다
              const m = (await startList(dir, cwd)).here.find((x) => x.id === a.resume && !x.live);
              if (!m) { json(400, { error: `no closed session ${a.resume} in ${cwd}` }); return; }
              // custom 세션은 프로바이더가 그대로일 때만 — 여기서 거르지 않으면 core 가 띄우다 던지고 시작 화면 프로세스가 끝난다 (ticket slcode-custom-provider)
              { const meta = EventLog.list(corePaths(dir).sessionsDir).find((x) => x.id === m.id); const why = meta && providerOpenError(dir, meta); if (why) { json(400, { error: why }); return; } }
              picked = true; choose({ resume: m.id }); json(200, {}); return;
            }
            if (a.new !== true) { json(400, { error: 'go {new: true} or {resume: <id>}' }); return; }
            picked = true; choose({ new: true }); json(200, {}); return;
          }
        }
        json(404, { error: 'unknown action' });
      } catch (e) { json(400, { error: (e as Error).message }); }
    });
  });
  return { server, chosen };
}
