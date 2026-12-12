// serve — 화면이 세션에 닿는 통로 (ticket slcode-core-serve-split, 설계 ws docs/report/slcode-core-serve-split.md, 사용자 확정 2026-10-15).
// 세션은 core(core.ts)가 쥔다. serve 는 core 를 detached 로 띄우는 데 필요한 최소 정보(폴더·이어받을 id·세션 옵션)만 넘기고,
// 그 뒤로는 세션 소켓으로만 이야기한다:
//   제어 연결 하나   core.own(소유자) · serve.register(TCP 웹 주소) — 이 연결의 수명이 곧 serve 가 core 를 붙든 시간
//   중계 연결        화면 연결(WS·stdio·서비스 웹) 하나마다 세션 소켓 연결 하나. 프레임은 해석하지 않고 그대로 넘긴다
//                    (화면 설정 settings.get·set 만 serve 가 답한다 — 설정은 세션이 아니라 입구(웹·superlite)의 것, ticket slcode-web-settings)
// 루프백 밖 웹은 core.auth 가 통과할 때까지 다른 요청을 막고 core 의 프레임도 넘기지 않는다 (토큰 검사는 core).
// 세션 파일은 inspect 캐시 정리(꺼진 세션의 inspect/) 말고는 건드리지 않는다. 직접 다루는 파일은 자기 설치 폴더의 web/ 정적 파일(시작 때 한 번 읽어 고정)과 상태 폴더의 settings-*.json(읽기·쓰기·감시)뿐이다.
// 수명: 소유자 serve 가 닫히면(Ctrl-C·SIGTERM) session.close 를 보내고 core 가 끝나기를 기다린다. core 가 끝나면 serve 도 끝난다.
// attach 면 이미 떠 있는 core 에 붙는 중계일 뿐이다 (소유자 아님 — superlite 카드가 떠 있는 세션에 붙는 길). stdin 이 닫히면 끝난다.
// attach.takeover 면 떠 있는 core 의 소유권을 빼앗는다 — 카드 핸드오프의 새 카드. 그 뒤로는 소유자 serve 와 같다.
// 웹 모드(터미널의 slcode new)에서는 진입 프로세스(entry.ts)가 포트를 쥐고 들어온 연결을 넘긴다(feed) — 이 serve 는 그 자식이고 소유자가 아니다.
// serve 가 답하는 것: settings.get·set(화면 설정), serve.info·update.run·serve.restart(serve 교체, 2단계), inspect.usage·clean(inspect 캐시 정리) — 그 밖은 core 로 그대로 넘긴다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { BUILD, BUILTIN_DIR, connectSession, connectSock, diskBuild, PKG, VERSION, type RpcClient } from './client.js';
import { corePaths, readOrCreateToken } from './paths.js';
import { closedSessions, familySessions, isLoopback, pairOf, spawnCore } from './live.js';
import { readSettings, watchSettings, writeSettings } from './settings.js';
import { CoreError, ERR, FILES, type SessionInfo, type SettingsKind, type SettingsPatch, type UpdateCheck, type Vendor } from './protocol.js';
import { inspectBlocked } from './inspect.js';
import { forkSession } from './fork.js';
import { exportBundle } from './bundle.js';
import { EventLog } from './eventLog.js';
import { cleanInspect, inspectUsage } from './inspectDb.js';
import { providerMethod, PROVIDER_METHODS, type ProviderMethod } from './providerMethods.js';
import { profileMethod, PROFILE_METHODS, type ProfileMethod } from './profileMethods.js';
import { promptMethod, PROMPT_METHODS, type PromptMethod } from './promptMethods.js';
import { listPlugins } from 'slcode-plugin/agentPlugins';
import { addItem, copyPlugin, editManifest, editRoot, manifestText, removeItem, saveItem, type ItemKind, type ManifestOp } from 'slcode-plugin/agentEdit';

export const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.pdf': 'application/pdf', // 로컬 파일 (fileHandler)
};
/** 화면 연결(웹·stdio)에서는 부를 수 없는 제어 메서드 — 소유권·웹 주소 등록(토큰이 붙은 url 을 돌려준다)·core 교체는 serve 의 제어 연결만 */
const CONTROL_ONLY = new Set(['core.own', 'serve.register', 'core.retire']);
/** 프레임의 요청·응답 id — 앞머리만 본다 (첨부가 실린 큰 프레임을 해석하지 않게). 화면·core 는 id 를 맨 앞에 쓴다 ({id, method, params}·{id, result}). 아니면 null */
const idOf = (line: string): string | null => /^\{"id":(-?\d+|"(?:[^"\\]|\\.)*")[,}]/.exec(line)?.[1] ?? null;
/** 인증 전 줄 세워 둘 수 있는 요청 수 — 인증 안 된 원격 클라이언트가 serve 메모리를 키우지 못하게 */
const HELD_MAX = 64;

export type ServeOptions = {
  dir?: string;
  cwd: string;
  /** 이어받을 세션 id (저장 세션) */
  resume?: string;
  /** 이 cwd 에서 가장 최근에 꺼진 세션을 이어받는다 (살아 있는 세션은 빼고, 없으면 새 세션) */
  continueLast?: boolean;
  title?: string;
  raw?: boolean;
  inspect?: boolean;
  /** 새 세션이 팀원을 만들지 못한다 (CoreOptions.noTeam — 입구 설정 team 이 꺼졌을 때, ticket slcode-team-agent) */
  noTeam?: boolean;
  permissionMode?: string;
  /** 새 세션의 모델 — 없으면 벤더 기본. 이어받는 세션은 meta.model 을 따른다 */
  model?: string;
  /** 새 세션의 effort·첫 프롬프트 — core 로 넘긴다 (CoreOptions) */
  effort?: string;
  prompt?: string;
  /** 새 세션의 벤더 — 기본 claude. 이어받는 세션은 meta.vendor 를 따른다 */
  vendor?: Vendor;
  /** 새 세션의 시작 프로필 — core 로 넘긴다 (CoreOptions) */
  profile?: string;
  /** 새 세션의 env — core 로 넘긴다 (CoreOptions.env, ticket slcode-new-session-env) */
  env?: Record<string, string>;
  /** 새 세션의 세션 인자 — core 로 넘긴다 (CoreOptions.params, ticket slcode-agent-plugin-part-when) */
  params?: Record<string, string>;
  /** 시작 화면에서 연 새 세션 (CoreOptions.fromStart — 카드가 new --from-start 로) */
  fromStart?: boolean;
  /** 웹 서버 — 기본 켬. false 면 웹 없이 (superlite 카드 서비스) */
  web?: boolean;
  host?: string;
  port?: number;
  /** 이 프로세스의 stdin/stdout 을 세션 소켓 연결 하나로 중계한다 (superlite 백그라운드 서비스의 stdio 통로, ticket agent-plugin-card 2026-10-04).
   *  인증은 UDS 처럼 없다 — 띄운 쪽(데몬)이 곧 신뢰 경계. 로그는 stderr 로만 */
  stdio?: boolean;
  /** superlite 서비스 웹 소켓 (SUPERLITE_SERVICE_WEB, ticket plugin-service-web) — uds 경로(`/` 시작) 또는 host:port. 여기에도 웹을 연다.
   *  superlite relay /svc 입구가 데몬을 거쳐 붙으므로 인증은 UDS 처럼 없다 (데몬·superlite 인증이 신뢰 경계) */
  webSock?: string;
  /** 이미 떠 있는 세션에 붙기만 한다 — core 를 띄우지 않고 소유자도 아니다. url 은 hello 에 낸 주소 (옛 빌드 세션의 server.info 에 url 이 없으면 채운다).
   *  takeover 면 소유권을 빼앗아 소유자가 된다 (카드 핸드오프 — resume --stdio --takeover) */
  attach?: { id: string; sock: string; url: string | null; takeover?: boolean };
  /** 웹 모드 진입 프로세스가 넘겨주는 TCP 연결 (entry.ts) — host·port 는 진입 프로세스가 listen 한 주소. 이 serve 는 listen 하지 않고 받은 연결만 서빙한다 */
  feed?: { host: string; port: number; onConn: (cb: (sock: net.Socket) => void) => void };
  /** serve.restart — 진입 프로세스에 교체를 맡긴다. 새 serve 가 준비되면 풀리고, 못 뜨면 사유로 거절된다. 없으면(카드·--no-web) 이 serve 는 스스로 바뀌지 못한다 */
  onRestart?: () => Promise<void>;
  /** start.back — 진입 프로세스에 시작 화면으로 돌아가기를 맡긴다 (ticket slcode-session-profile). 받아들이면 풀리고 세션이 닫힌다. 없으면(카드·--no-web) 이 serve 는 돌아가지 못한다 */
  onBack?: () => Promise<void>;
  log?: (msg: string) => void;
};

export type ServeHandle = { url: string | null; sock: string; session: SessionInfo; close: (reason?: string) => Promise<void>; done: Promise<void> };

/** web/ 아래 파일 전부 — 상대 경로('/' 구분) → 내용. serve 가 시작할 때 한 번 읽어 고정한다 (ticket slcode-settings-set-unknown-method).
 *  플러그인 Update 는 떠 있는 serve 를 둔 채 설치 폴더의 파일만 바꾼다. 요청마다 디스크를 읽으면 옛 serve 가 새 웹을 내보내고, 새 웹이 보낸
 *  settings.set 을 옛 serve 가 모른 채 core 로 넘겨 unknown method 가 됐다 (2026-10-16 실측). web/ 을 고치면 serve 를 다시 띄워야 보인다 */
export function loadWeb(root = WEB_DIR): Map<string, Buffer> {
  const web = new Map<string, Buffer>();
  for (const f of fs.readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    const fp = path.join(root, f), rel = f.split(path.sep).join('/');
    if (rel.startsWith('vendor/')) continue; // 그림 라이브러리 — webVendor 가 필요할 때 읽는다
    if (fs.statSync(fp).isFile()) web.set(rel, fs.readFileSync(fp));
  }
  return web;
}

/** 그림 라이브러리 한 파일 (web.vendor, ticket slcode-inline-visuals) — web/vendor/ 의 mermaid·vega 묶음(약 6.6MB). 답 글에 그림이 처음 나올 때 화면이 받아 blob 주소로 싣는다.
 *  serve 마다 메모리에 고정하지 않고(loadWeb 이 뺀다) 요청 때 디스크에서 읽는다 — 세션마다 serve 가 하나라 고정하면 그만큼 는다. 웹과 카드(주소 없음)가 같은 길 */
export function webVendor(name: unknown): { text: string } {
  if (typeof name !== 'string' || !/^[\w.-]+\.js$/.test(name)) throw new CoreError(ERR.badRequest, 'bad vendor name');
  try { return { text: fs.readFileSync(path.join(WEB_DIR, 'vendor', name), 'utf8') }; }
  catch { throw new CoreError(ERR.badRequest, `no vendor file ${name}`); }
}

/** 웹 정적 파일 (loadWeb 이 고정한 web/) — 세션 웹과 서비스 웹이 같이 쓴다. 경로는 상대(경로 접두사 아래에서도 — relay /svc).
 *  dir 이 있으면 index.html 의 <html> 에 그 상태 폴더·입구(kind)의 테마(data-theme)를 넣어 보낸다 — 연결 전 첫 화면부터 그 테마로
 *  (카드 iframe 이 다시 로드될 때 시스템 색이 비치지 않게, ticket slcode-web-settings). 이 serve 의 버전(data-version)도 함께 — 웹은 이 serve 가 고정한 것이라
 *  화면의 버전이다. 설정 창이 세션(core) 버전과 견준다 (ticket slcode-web-version-display). 빌드(data-build)는 다시 붙은 serve 가 바뀌었는지(serve.info), 입구(data-kind)는
 *  [업데이트] 를 serve 와 플러그인 중 누구에게 물을지 화면이 안다 (ticket slcode-core-serve-split 2단계) */
export function staticHandler(req: http.IncomingMessage, res: http.ServerResponse, web: Map<string, Buffer>, dir?: string, kind: SettingsKind = 'web'): void {
  const file = path.posix.normalize(decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '') || 'index.html').replace(/\/+$/, '');
  // 세션 주소 /s/<id> 도 같은 화면 — 어느 세션인지는 화면이 주소에서 읽어 /ws?id= 로 묻는다. 여기서는 id 를 보지 않는다 (ticket slcode-web-session-url)
  const name = /^s\/[^/]+$/.test(file) ? 'index.html' : web.has(file) ? file : `${file}/index.html`;
  const body = web.get(name);
  if (!body) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  if (dir && name === 'index.html') { res.end(withPageAttrs(body.toString('utf8'), dir, kind)); return; }
  res.end(body);
}

/** 화면 html 의 <html> 에 테마·serve 버전·빌드·입구를 넣는다 (staticHandler 의 index.html, 카드 모드 web.files 의 card.html) */
export function withPageAttrs(html: string, dir: string, kind: SettingsKind): string {
  const { theme } = readSettings(dir, kind);
  const attr = (/^[\w-]+$/.test(theme) ? ` data-theme="${theme}"` : '') + ` data-version="${VERSION}" data-build="${BUILD}" data-kind="${kind}"`;
  return html.replace('<html lang="ko">', `<html lang="ko"${attr}>`);
}

/** 카드 모드 화면 파일 (ticket slcode-card-svc-token-dead) — superlite 플러그인이 stdio 로 받아 카드 문서에 그린다 (card.js, 옛 플러그인은 card.html 을 주소 없는 iframe 에).
 *  html 은 card.html(테마·버전을 넣은), files 는 그 밖의 글 파일 전부 (모듈·css) */
export function webFiles(web: Map<string, Buffer>, dir: string, kind: SettingsKind): { html: string; files: Record<string, string> } {
  const files: Record<string, string> = {};
  for (const [name, body] of web) if (/\.(js|css)$/.test(name)) files[name] = body.toString('utf8');
  return { html: withPageAttrs(web.get('card.html')?.toString('utf8') ?? '', dir, kind), files };
}

/** 답변 속 링크에 적힌 경로 → 실제로 있는 파일, 없으면 null (ticket slcode-link-hash-in-filename, 사용자 2026-11-11). 링크 대상은 파일 경로라 # 도 이름일 수 있다:
 *  적힌 그대로를 먼저, 없으면 꼬리 — # 뒤(a.ts#L12, a.md#install)와 끝의 :줄(:열)(Codex 꼴 a.ts:12) — 를 뗀 후보를 긴 것부터 */
function existingFile(want: string): string | null {
  const bases = [want, ...[...want.matchAll(/#/g)].map((m) => want.slice(0, m.index)).reverse()];
  const all = [...new Set(bases.flatMap((b) => [b, b.replace(/:\d+(:\d+)?$/, '')]))].sort((a, b) => b.length - a.length);
  return all.find((c) => { try { return fs.statSync(c).isFile(); } catch { return false; } }) ?? null;
}

/** 답변 속 로컬 파일 경로 → 실제 파일(existingFile)과 content-type. 없으면 null */
function localFile(want: string): { path: string; type: string } | null {
  const p = existingFile(want);
  if (!p) return null;
  let type = TYPES[path.extname(p).toLowerCase()];
  if (!type) { // 소스·로그 같은 글은 브라우저에 보이게, 나머지는 내려받기
    const head = Buffer.alloc(8192), fd = fs.openSync(p, 'r');
    try { type = head.subarray(0, fs.readSync(fd, head, 0, head.length, 0)).includes(0) ? 'application/octet-stream' : 'text/plain; charset=utf-8'; } finally { fs.closeSync(fd); }
  }
  return { path: p, type };
}

/** 카드 모드에서 링크를 열기 전에 (file.resolve) — superlite 의 open·download 동사는 다시 찾지 않아서 화면이 실제 경로를 물어 넘긴다. 없으면 path null */
export function fileResolve(want: unknown): { path: string | null } {
  if (typeof want !== 'string' || !path.isAbsolute(want)) throw new CoreError(ERR.badRequest, 'absolute path required');
  return { path: existingFile(want) };
}

/** 내보내기 모달의 경로 자동완성 (file.complete, ticket slcode-session-bundle) — '/' 로 끝나면 그 폴더 안, 아니면 마지막 조각으로 시작하는 폴더.
 *  폴더만(가리키는 링크 포함), 숨김은 조각이 '.' 로 시작할 때만, 이름 순 COMPLETE_MAX 개까지. 없는 폴더면 빈 목록 */
const COMPLETE_MAX = 50;
export function fileComplete(want: unknown): { dirs: string[]; truncated: boolean } {
  if (typeof want !== 'string' || !path.isAbsolute(want)) throw new CoreError(ERR.badRequest, 'absolute path required');
  const inside = want.endsWith('/') || want.endsWith(path.sep);
  const parent = inside ? want : path.dirname(want), part = inside ? '' : path.basename(want);
  let ents: fs.Dirent[];
  try { ents = fs.readdirSync(parent, { withFileTypes: true }); } catch { return { dirs: [], truncated: false }; }
  const names = ents.filter((e) => e.name.startsWith(part) && (part.startsWith('.') || !e.name.startsWith('.'))
    && (e.isDirectory() || (e.isSymbolicLink() && !!fs.statSync(path.join(parent, e.name), { throwIfNoEntry: false })?.isDirectory())))
    .map((e) => e.name).sort((a, b) => (a < b ? -1 : 1));
  return { dirs: names.slice(0, COMPLETE_MAX).map((n) => path.join(parent, n) + '/'), truncated: names.length > COMPLETE_MAX };
}

/** 내보내기 기본 이름 — '<세션 이름 또는 id>.slsession', 파일 이름에 못 쓰는 글자는 -, dir 에 있으면 -1·-2… */
export function exportName(log: EventLog, dir: string): string {
  const base = (log.meta.title ?? log.meta.id).replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').trim() || log.meta.id;
  for (let n = 0; ; n++) {
    const name = `${base}${n ? `-${n}` : ''}.slsession`;
    if (!fs.existsSync(path.join(dir, name))) return name;
  }
}

/** 카드 모드의 file (file.get) — 화면이 포트로 받아 blob 주소로 그린다. 범위는 fileHandler 와 같다 */
const FILE_GET_MAX = 32 * 1024 * 1024;
export function fileGet(want: unknown): { mediaType: string; size: number; data: string } {
  if (typeof want !== 'string' || !path.isAbsolute(want)) throw new CoreError(ERR.badRequest, 'absolute path required');
  const f = localFile(want);
  if (!f) throw new CoreError(ERR.badRequest, 'not found');
  const size = fs.statSync(f.path).size;
  if (size > FILE_GET_MAX) throw new CoreError(ERR.badRequest, `file too large (${size} bytes)`);
  return { mediaType: f.type, size, data: fs.readFileSync(f.path).toString('base64') };
}

/** 폴더 아래 파일들 (file.list, 세션 구성 창의 스킬 하위 파일) — file.get 과 같은 범위. 숨김 항목과 링크된 폴더(돌고 도는 링크)는 빼고, 이름의 코드 순서로 FILE_LIST_MAX 개까지 */
const FILE_LIST_MAX = 200;
export function fileList(want: unknown): { files: { path: string; size: number }[]; truncated: boolean } {
  if (typeof want !== 'string' || !path.isAbsolute(want)) throw new CoreError(ERR.badRequest, 'absolute path required');
  const files: { path: string; size: number }[] = [];
  let truncated = false;
  const walk = (rel: string) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(path.join(want, rel), { withFileTypes: true }); } catch { if (!rel) throw new CoreError(ERR.badRequest, 'not a folder'); return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) { // 코드 순서 — 대문자(SKILL.md·README)가 먼저
      if (truncated || e.name.startsWith('.')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else {
        let st: fs.Stats;
        try { st = fs.statSync(path.join(want, r)); } catch { continue; }
        if (!st.isFile()) continue;
        if (files.length === FILE_LIST_MAX) { truncated = true; continue; }
        files.push({ path: r, size: st.size });
      }
    }
  };
  walk('');
  return { files, truncated };
}

/** 로컬 파일 — 답변의 마크다운 링크·이미지가 가리키는 절대 경로를 `file?path=` 로 (ticket slcode-append-system-prompt, 사용자 결정 2026-10-17).
 *  범위는 serve 사용자가 읽을 수 있는 모든 파일 — 토큰을 통과한 화면은 이미 에이전트로 무엇이든 읽힐 수 있다. token 이 있으면(루프백 밖 웹) 같은 토큰만, allow 가 있으면(루프백 웹) 그것이 통과시킨 요청만.
 *  file 경로가 아니면 false — 정적 파일로 넘긴다 */
export function fileHandler(req: http.IncomingMessage, res: http.ServerResponse, token: string | null, allow?: (req: http.IncomingMessage) => boolean): boolean {
  const u = new URL(req.url ?? '/', 'http://x');
  if (u.pathname !== '/file') return false;
  const end = (code: number, msg: string) => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(msg); };
  if (allow && !allow(req)) { end(403, 'forbidden'); return true; }
  if (token !== null && u.searchParams.get('token') !== token) { end(401, 'unauthorized'); return true; }
  const want = u.searchParams.get('path') ?? '';
  if (!path.isAbsolute(want)) { end(400, 'absolute path required'); return true; }
  // 에이전트는 줄 번호를 붙인다 ([a.ts:12](/abs/a.ts:12), [a.ts](/abs/a.ts#L12)) — 그 경로가 없으면 떼고 다시 (existingFile)
  const f = localFile(want);
  if (!f) { end(404, 'not found'); return true; }
  const { path: p, type } = f;
  // 같은 출처로 열린 html·svg 가 스크립트로 화면의 토큰(localStorage)이나 /ws 에 닿지 못하게 sandbox
  res.writeHead(200, { 'content-type': type, 'content-security-policy': 'sandbox', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-cache' });
  fs.createReadStream(p).on('error', () => res.destroy()).pipe(res);
  return true;
}

export const PLUGIN_METHODS = ['plugins.list', 'plugins.inspect', 'plugins.set', 'plugins.add', 'plugins.update',
  'plugins.new', 'plugins.copy', 'plugins.itemSave', 'plugins.itemAdd', 'plugins.itemRemove', 'plugins.manifest'] as const;
/** serve 가 답하는 메서드 (ServeMethods) — core 로 넘기지 않는다. PLUGIN_METHODS 뒤에 둔다(모듈을 읽을 때 만든다) */
const SERVE_METHODS = new Set(['settings.get', 'settings.set', 'serve.info', 'serve.sessions', 'update.run', 'serve.restart', 'start.back', 'inspect.usage', 'inspect.clean', 'web.files', 'web.vendor', 'file.get', 'file.list', 'file.resolve', 'serve.fork', 'serve.pair', 'serve.export', 'serve.exportName', 'file.complete', ...PROVIDER_METHODS, ...PROFILE_METHODS, ...PLUGIN_METHODS, ...PROMPT_METHODS]);
/** 에이전트 플러그인 관리 화면의 요청 (ticket slcode-agent-plugin-ui) — 시작 화면(웹은 startPage 의 api/, superlite 카드는 `slcode start-call`)과
 *  웹 대화 화면의 설정 창(serve, ticket profile-editor-anywhere — 2026-11-01 의 "대화 화면에는 두지 않는다" 를 사용자가 2026-12-12 설정 창으로 바꿨다). 바꾸는 것은 `slcode plugin set·export` 를 자식으로 돌린다:
 *  같은 경로이고, 빌드·하네스 CLI(claude·codex)가 serve 의 중계를 멈추지 않게 */
export async function pluginMethod(dir: string, method: (typeof PLUGIN_METHODS)[number], params: unknown): Promise<unknown> {
  const p = (params ?? {}) as { name?: unknown; set?: unknown; to?: unknown; remove?: unknown; source?: unknown; dir?: unknown; file?: unknown; text?: unknown; at?: unknown; part?: unknown; kind?: unknown; item?: unknown };
  /** 창이 준 폴더 — 절대 경로나 ~ 로 시작하는 경로만 (상대 경로는 서버가 뜬 폴더 기준이 된다) */
  const folder = (v: unknown, usage: string) => {
    const f = typeof v === 'string' ? v.trim().replace(/^~(?=\/|$)/, os.homedir()) : '';
    if (!path.isAbsolute(f)) throw new CoreError(ERR.badRequest, usage);
    return f;
  };
  const named = (usage: string) => { if (typeof p.name !== 'string' || !p.name) throw new CoreError(ERR.badRequest, usage); return p.name; };
  const at = Array.isArray(p.at) && p.at.every((x) => typeof x === 'string' || typeof x === 'number') ? p.at as (string | number)[] : null;
  /** 원본 폴더만 쓰는 편집 — 빌드가 없어 이 프로세스에서. 실패는 bad_request */
  const edit = <T>(fn: () => T): T => { try { return fn(); } catch (e) { throw new CoreError(ERR.badRequest, (e as Error).message); } };
  switch (method) {
    case 'plugins.list': return { plugins: listPlugins(dir, BUILTIN_DIR) };
    // 든 것과 오류·경고 (ticket plugin-inspect) — 임시 빌드·tsc 검사가 serve 의 중계를 멈추지 않게 자식으로.
    // 고칠 수 있는 플러그인은 설치본이 아니라 원본 폴더를 본다 — 고친 내용이 든 것에 보이게 (ticket plugin-editor)
    case 'plugins.inspect': {
      const name = named('plugins.inspect {name: <installed name | absolute folder>}');
      let target = name;
      try { target = editRoot(name, dir); } catch {}
      return JSON.parse((await pluginCli(dir, ['inspect', target])).out);
    }
    case 'plugins.set': {
      if (typeof p.name !== 'string' || !Array.isArray(p.set) || !p.set.length || !p.set.every((a) => typeof a === 'string')) throw new CoreError(ERR.badRequest, 'plugins.set {name, set: ["<part>=on|off" | "<option>=<value>", ...]}');
      const r = await pluginCli(dir, ['set', p.name, ...p.set]);
      return { ...(JSON.parse(r.out) as object), warnings: r.err };
    }
    // 창에서 추가·업데이트 (ticket slcode-plugin-manager-add) — 상대 경로는 서버가 뜬 폴더 기준이 되어 받지 않는다. ~ 는 홈으로
    case 'plugins.add': {
      const src = typeof p.source === 'string' ? p.source.trim().replace(/^~(?=\/|$)/, os.homedir()) : '';
      if (!/^https:\/\//.test(src) && !path.isAbsolute(src)) throw new CoreError(ERR.badRequest, 'plugins.add {source: <absolute folder path | github url>}');
      const r = await pluginCli(dir, ['add', src, '--strict']); // 창의 설치·업데이트는 검사에 오류가 있으면 실패 (ticket plugin-editor, 사용자 2026-12-12)
      return { ...(JSON.parse(r.out) as object), warnings: r.err };
    }
    case 'plugins.update': {
      if (typeof p.name !== 'string') throw new CoreError(ERR.badRequest, 'plugins.update {name}');
      const r = await pluginCli(dir, ['update', p.name, '--strict']);
      return { ...(JSON.parse(r.out) as object), warnings: r.err };
    }
    // ---- 만들기·고치기 (ticket plugin-editor) — 편집은 원본 폴더만 쓰고, 세션에는 업데이트로 반영한다
    case 'plugins.new': {
      const r = await pluginCli(dir, ['new', folder(p.dir, 'plugins.new {dir: <absolute folder>}')]);
      return { ...(JSON.parse(r.out) as object), warnings: r.err };
    }
    case 'plugins.copy': {
      const name = named('plugins.copy {name, dir: <absolute folder>}');
      const to = folder(p.dir, 'plugins.copy {name, dir: <absolute folder>}');
      let warnings: string[] = [];
      const r = await copyPlugin(name, to, dir, process.env, BUILTIN_DIR, async (d) => { const x = await pluginCli(dir, ['add', d]); warnings = x.err; return JSON.parse(x.out); })
        .catch((e) => { throw e instanceof CoreError ? e : new CoreError(ERR.badRequest, (e as Error).message); });
      return { ...r, warnings };
    }
    case 'plugins.itemSave': {
      const name = named('plugins.itemSave {name, file, text, at?}');
      if (typeof p.file !== 'string' || typeof p.text !== 'string') throw new CoreError(ERR.badRequest, 'plugins.itemSave {name, file, text, at?}');
      edit(() => saveItem(name, p.file as string, p.text as string, at, dir));
      return {};
    }
    case 'plugins.itemAdd': {
      const name = named('plugins.itemAdd {name, part, kind, item}');
      if (typeof p.part !== 'string' || typeof p.kind !== 'string' || typeof p.item !== 'string') throw new CoreError(ERR.badRequest, 'plugins.itemAdd {name, part, kind, item}');
      return edit(() => addItem(name, p.part as string, p.kind as ItemKind, p.item as string, dir));
    }
    case 'plugins.itemRemove': {
      const name = named('plugins.itemRemove {name, file, at?}');
      if (typeof p.file !== 'string') throw new CoreError(ERR.badRequest, 'plugins.itemRemove {name, file, at?}');
      edit(() => removeItem(name, p.file as string, at, dir));
      return {};
    }
    case 'plugins.manifest': {
      const name = named('plugins.manifest {name, addPart | removePart | addOption | removeOption}');
      const { name: _n, ...op } = p as Record<string, unknown>;
      if (!Object.keys(op).length) return { text: edit(() => manifestText(name, dir)) }; // 바꿈이 없으면 원문 — 화면이 글로 고칠 때
      edit(() => editManifest(name, op as ManifestOp, dir));
      return {};
    }
  }
}
/** `slcode plugin <args> --json` 을 그 상태 폴더로 — out 은 stdout(JSON, CLI 의 기본은 사람이 읽는 글), err 는 stderr 의 [slcode] 경고 줄. 실패면 그 error: 줄로 던진다 */
function pluginCli(dir: string, args: string[]): Promise<{ out: string; err: string[] }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(PKG, 'dist', 'cli.js'), 'plugin', ...args, '--json', '--dir', dir], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (out += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (err += d));
    child.once('error', reject);
    child.once('close', (code) => {
      const lines = err.split('\n').filter((l) => l.trim());
      if (code === 0) resolve({ out, err: lines.map((l) => l.replace(/^\[slcode\] /, '')) });
      else reject(new CoreError(ERR.badRequest, lines.find((l) => l.startsWith('error: '))?.slice(7) ?? (lines.join(' ') || `slcode plugin exited ${code}`)));
    });
  });
}

/** 루프백 TCP 웹의 요청이 자기 화면에서 왔는가 (ticket slcode-loopback-origin-check, 사용자 결정 2026-10-21) — 토큰이 없는 루프백 웹에 같은 PC 브라우저의 다른 사이트가 닿지 못하게.
 *  Host 는 루프백 이름만 (DNS rebinding 은 Origin 도 공격 도메인이라 Host 로만 막힌다). Origin 은 없거나(브라우저 밖 클라이언트, 링크·이미지로 연 /file) Host 와 같은 http 출처만.
 *  포트는 서버 포트와 대지 않는다 — superlite 포트 포워드(ssh -L 127.0.0.1:N:…)로 열면 Host·Origin 이 127.0.0.1:N 이다. 다른 포트의 페이지는 Origin 이 Host 와 달라 막힌다 */
const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];
export function loopbackAllowed(req: http.IncomingMessage): boolean {
  const site = (origin: string) => {
    try { const u = new URL(origin); return u.protocol === 'http:' && !u.username && !u.password && u.pathname === '/' && !u.search && LOOPBACK_NAMES.includes(u.hostname) ? u.host : null; } catch { return null; }
  };
  const { host, origin } = req.headers;
  const own = host ? site(`http://${host}`) : null;
  return own !== null && (origin === undefined || site(origin) === own);
}

/** 서비스 웹 소켓 주소에 listen — `/` 로 시작하면 uds(0600), 아니면 host:port */
export function listenAddr(s: http.Server, addr: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    s.once('error', reject);
    if (addr.startsWith('/')) { try { fs.unlinkSync(addr); } catch {} s.listen(addr, () => { fs.chmodSync(addr, 0o600); resolve(); }); return; }
    const i = addr.lastIndexOf(':');
    s.listen(Number(addr.slice(i + 1)), addr.slice(0, i), () => resolve());
  });
}

export async function serveSession(opts: ServeOptions): Promise<ServeHandle> {
  const log = opts.log ?? (() => {});
  const P = corePaths(opts.dir);
  /** core 를 이 serve 가 띄웠다 — 웹을 열지 못하면 세션을 닫는다. attach(takeover 포함)는 남의 세션이라 닫지 않는다 */
  const spawned = !opts.attach;
  let owner = spawned || !!opts.attach?.takeover;
  const web = loadWeb();

  // ---- core: 띄우거나(소유자) 떠 있는 것에 붙는다(attach)
  let sid: string, sock: string, session: SessionInfo;
  if (opts.attach) ({ id: sid, sock } = opts.attach);
  else {
    let resume = opts.resume;
    if (!resume && opts.continueLast) {
      resume = (await closedSessions(P.sessionsDir, opts.cwd))[0]?.id;
      if (!resume) log(`no closed session in ${opts.cwd} — starting a new one`);
    }
    ({ id: sid, sock, session } = await spawnCore({ dir: P.dir, cwd: opts.cwd, resume, title: opts.title, raw: opts.raw, inspect: opts.inspect, noTeam: opts.noTeam, permissionMode: opts.permissionMode, model: opts.model, effort: opts.effort, prompt: opts.prompt, vendor: opts.vendor, profile: opts.profile, env: opts.env, params: opts.params, fromStart: opts.fromStart }));
  }
  let control = await connectSession(sock);
  const stopAll: (() => void)[] = [];
  const relays = new Set<net.Socket>();
  // ---- 수명 — hook 앞에 둔다: core 가 기동 중에 끝나면(벤더가 곧 죽는 세션 등) 제어 연결의 done 이 이 아래 await 도중에 shutdown 을 부른다
  let resolveDone!: () => void;
  const done = new Promise<void>((r) => (resolveDone = r));
  let down = false;
  const shutdown = () => {
    if (down) return;
    down = true;
    for (const f of stopAll) f();
    for (const s of relays) s.destroy();
    control.close();
    resolveDone();
  };
  // 소유권을 빼앗기면(core.owner — 카드 핸드오프) 이 serve 가 닫혀도 세션을 닫지 않는다
  let owns = owner;
  /** serve.register 로 알린 웹 주소 — core 가 바뀌면 새 core 에 다시 알린다 */
  let registered: { host: string; port: number } | null = null;
  /** 제어 연결의 이벤트. core.replaced 뒤에 끊기면 serve 를 끝내지 않고 새 core 에 다시 붙는다 (ticket slcode-core-serve-split 3단계) */
  const hook = (c: RpcClient) => {
    let replaced = false;
    c.onEvent((m) => {
      if (m.event === 'core.owner') { owns = false; log(`session ownership moved to pid ${(m.params as { pid: number | null }).pid ?? '?'}`); }
      else if (m.event === 'core.replaced') replaced = true;
    });
    void c.done.then(async () => {
      if (!replaced || down) { shutdown(); return; } // core 가 끝났다 (세션 닫힘·벤더 종료·크래시)
      try {
        const next = await connectSession(sock);
        control = next; hook(next);
        if (owns) await next.request('core.own', { pid: process.pid, follows: true });
        if (registered) await next.request('serve.register', { ...registered, version: VERSION });
        log(`core replaced (pid ${(await next.request('core.auth', {})).pid}) — reconnected`);
      } catch (e) {
        // 붙은 core 가 곧바로 또 교체 중이다(새 벤더를 못 띄워 되돌리는 교체 등, ticket slcode-model-switch-wait) — 세션이 끝난 것이 아니다. 그 core 가 core.replaced 를 보내고 끊으면 hook 이 다음 core 에 붙는다
        if ((e as CoreError).code === ERR.retiring) return;
        log(`core replaced but reconnecting failed: ${(e as Error).message}`); shutdown();
      }
    });
  };
  hook(control);
  // 부모가 소유한 자식 세션(ticket slcode-subagent-sessions)은 카드 핸드오프의 takeover 로도 가져가지 못한다 — 보기만 하는 attach 로 붙는다
  if (owner) await control.request('core.own', { pid: process.pid, takeover: opts.attach?.takeover, follows: true }).catch((e) => {
    if (opts.attach && (e as CoreError).code === ERR.parentOwned) { owner = false; owns = false; return; }
    control.close(); throw e;
  });
  if (opts.attach) {
    // 기록은 받지 않는다 — since 를 끝으로 (CLI 는 id 만 쓰지만 핸들 꼴을 맞춘다)
    session = (await control.request('session.attach', { id: sid, since: Number.MAX_SAFE_INTEGER })).info;
    await control.request('session.detach', { id: sid });
  }

  // ---- 화면 설정 (ticket slcode-web-settings) — settings.get·set 은 core 로 넘기지 않고 여기서 답한다 (설정은 세션이 아니라 입구의 것).
  // 묶음은 연결이 들어온 입구가 정한다: TCP 웹은 web, 서비스 웹·stdio 는 superlite (사용자 결정 2026-10-16 — 두 벌은 완전히 따로).
  // 파일이 바뀌면(어느 serve 가 썼든) 그 입구의 인증된 화면 연결 모두에 settings.changed. 쓴 serve 도 자기 감시로 알린다 — 길이 하나
  const screens: Record<SettingsKind, Set<(line: string) => void>> = { web: new Set(), superlite: new Set() };
  // ---- serve 교체 (ticket slcode-core-serve-split 2단계, 사용자 2026-10-19). update 는 [업데이트] 가 찾은 새 버전 — 화면을 다시 열어도 남는다
  let update: UpdateCheck | null = null;
  function checkUpdate(): UpdateCheck {
    const d = diskBuild();
    if (d.version === VERSION && d.build === BUILD) return { status: 'latest' };
    return (update = { status: 'restart-required', version: d.version, build: d.build });
  }
  /** ServeMethods 면 답하고 true — 메서드 이름이 들어 있을 때만 해석한다 */
  function serveCall(line: string, send: (line: string) => void, kind: SettingsKind): boolean {
    if (![...SERVE_METHODS].some((n) => line.includes(`"${n}"`))) return false;
    let m: { id?: unknown; method?: unknown; params?: { settings?: SettingsPatch; what?: unknown } };
    try { m = JSON.parse(line); } catch { return false; }
    if (typeof m?.method !== 'string' || !SERVE_METHODS.has(m.method)) return false;
    const answer = async () => {
      switch (m.method) {
        case 'settings.get': return readSettings(P.dir, kind);
        case 'settings.set': return writeSettings(P.dir, kind, m.params?.settings);
        case 'serve.info': return { version: VERSION, build: BUILD, pid: process.pid, update, inspectBlocked: inspectBlocked(path.join(P.dir, FILES.inspectBlocked)) };
        case 'update.run':
          if (kind !== 'web') throw new CoreError(ERR.badRequest, 'update.run is for the web entry — a card asks the plugin');
          return checkUpdate();
        case 'serve.sessions': {
          const family = await familySessions(P.sessionsDir, sid, kind === 'superlite');
          return { main: family[0]?.id ?? sid, sessions: family.map(({ sock: _sock, ...s }) => s) };
        }
        case 'serve.fork': { // 화면의 /fork·응답 아래 복제 버튼 (ticket slcode-session-fork) — 이 화면이 갈 수 있는 세션만
          const p = m.params as { id?: unknown; seq?: unknown } | undefined;
          const from = String(p?.id ?? '');
          if (!(await familySessions(P.sessionsDir, sid, kind === 'superlite')).some((s) => s.id === from)) throw new CoreError(ERR.badRequest, `session ${from} is not reachable from this screen`);
          const fork = await forkSession(P.sessionsDir, from, typeof p?.seq === 'number' ? { seq: p.seq } : {});
          log(`forked ${from} as ${fork.meta.id}`);
          // 웹은 켜진 가족 세션으로만 간다 — 복제본 core 를 띄워 이 serve 가 소유한다(이 웹을 닫으면 함께 닫힌다). 카드는 화면이 플러그인에 그 카드를 열어 달라고 한다
          if (kind === 'web') await ownFork((await spawnCore({ dir: P.dir, cwd: fork.meta.cwd, resume: fork.meta.id })).sock, fork.meta.id);
          return { id: fork.meta.id };
        }
        case 'serve.pair': { // side chat 의 짝 (ticket slcode-dual-chat) — 있으면 그것(꺼져 있으면 다시 띄운다), 없으면 같은 폴더에 빈 새 세션을 만든다(ticket dualchat-any-vendor)
          const p = m.params as { id?: unknown; fresh?: unknown } | undefined;
          const id = String(p?.id ?? '');
          const fam = await familySessions(P.sessionsDir, sid, kind === 'superlite');
          if (!fam.some((s) => s.id === id)) throw new CoreError(ERR.badRequest, `session ${id} is not reachable from this screen`);
          const metas = EventLog.list(P.sessionsDir);
          const me = metas.find((x) => x.id === id)!;
          if (me.parent?.kind === 'pair') throw new CoreError(ERR.badRequest, `session ${id} is itself a pair`);
          // 웹을 닫으면 짝도 닫힌다 — 복제본처럼 이 serve 가 소유한다. 카드는 화면이 플러그인에 그 카드를 열어 달라고 하고, 그 카드가 소유를 가져간다
          // fresh(짝 칸의 /new) — 있는 짝은 두고 새로 만든다. 가장 늦게 만든 짝이라 그 뒤 pairOf 가 이것을 고른다
          const have = p?.fresh === true ? null : pairOf(metas, id);
          if (have) {
            if (!fam.find((s) => s.id === have)?.live) await ownFork((await spawnCore({ dir: P.dir, cwd: me.cwd, resume: have })).sock, have);
            return { id: have };
          }
          const pair = await spawnCore({ dir: P.dir, cwd: me.cwd, parent: { id, kind: 'pair' } }) // 시작 화면에서 연 새 세션과 같은 기본값 — 프로필·모델은 그 화면에서 고른다;
          await ownFork(pair.sock, pair.id);
          log(`paired ${id} with ${pair.id}`);
          return { id: pair.id };
        }
        case 'serve.export': case 'serve.exportName': { // 세션 내보내기 모달 (ticket slcode-session-bundle, 사용자 2026-11-27) — 이 화면이 갈 수 있는 세션만
          const p = m.params as { id?: unknown; dir?: unknown; name?: unknown } | undefined;
          const id = String(p?.id ?? '');
          if (!(await familySessions(P.sessionsDir, sid, kind === 'superlite')).some((s) => s.id === id)) throw new CoreError(ERR.badRequest, `session ${id} is not reachable from this screen`);
          const src = EventLog.open(P.sessionsDir, id);
          if (!src) throw new CoreError(ERR.badRequest, `no session ${id}`);
          const dir = p?.dir === undefined && m.method === 'serve.exportName' ? src.meta.cwd : String(p?.dir ?? '');
          if (!path.isAbsolute(dir)) throw new CoreError(ERR.badRequest, 'absolute folder required');
          if (m.method === 'serve.exportName') return { dir, name: exportName(src, dir) };
          if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new CoreError(ERR.badRequest, `no folder ${dir}`);
          const name = String(p?.name ?? '');
          if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new CoreError(ERR.badRequest, `bad file name ${name}`);
          const file = path.join(dir, name);
          try { exportBundle(src, P.dir, file); }
          catch (e) { throw new CoreError(ERR.badRequest, (e as NodeJS.ErrnoException).code === 'EEXIST' ? `${name} already exists` : (e as Error).message); }
          return { path: file };
        }
        case 'file.complete': return fileComplete((m.params as { path?: unknown } | undefined)?.path);
        case 'web.files': return webFiles(web, P.dir, kind);
        case 'web.vendor': return webVendor((m.params as { name?: unknown } | undefined)?.name);
        case 'file.get': return fileGet((m.params as { path?: unknown } | undefined)?.path);
        case 'file.list': return fileList((m.params as { path?: unknown } | undefined)?.path);
        case 'file.resolve': return fileResolve((m.params as { path?: unknown } | undefined)?.path);
        case 'serve.restart':
          if (!opts.onRestart) throw new CoreError(ERR.badRequest, 'this serve cannot restart itself');
          await opts.onRestart();
          return { ok: true };
        case 'start.back':
          if (!opts.onBack) throw new CoreError(ERR.badRequest, 'this screen cannot go back to the start screen — a card asks the plugin');
          await opts.onBack();
          return { ok: true };
        // inspect 캐시 정리 (ticket slcode-inspect-storage, 사용자 확정 2026-10-20) — 상태 폴더의 꺼진 세션 inspect/ 만. 입구와 상관없다
        case 'inspect.usage': return inspectUsage(P.sessionsDir);
        case 'inspect.clean': {
          const what = m.params?.what;
          if (what !== 'old' && what !== 'compact' && what !== 'all') throw new CoreError(ERR.badRequest, 'inspect.clean what must be old, compact or all');
          return cleanInspect(P.sessionsDir, what, Date.now(), log);
        }
      }
      // 시작 화면과 같은 요청 — 프로바이더 관리(모델 메뉴의 "프로바이더 관리", ticket slcode-custom-provider), 세션 구성 창의 '새 프로필로 저장'(ticket slcode-profile-builtin-revamp 할 것 3),
      // 웹 대화 화면의 설정 창(프로필·플러그인·프로바이더 탭과 system prompt 편집 창, ticket profile-editor-anywhere). system prompt 가져오기는 화면이 준 cwd(그 세션의 폴더)에서
      const method = m.method as string, params = m.params as { cwd?: unknown } | undefined;
      if ((PROVIDER_METHODS as readonly string[]).includes(method)) return providerMethod(P.dir, method as ProviderMethod, params);
      if ((PROFILE_METHODS as readonly string[]).includes(method)) return profileMethod(P.dir, method as ProfileMethod, params);
      if ((PLUGIN_METHODS as readonly string[]).includes(method)) return pluginMethod(P.dir, method as (typeof PLUGIN_METHODS)[number], params);
      if ((PROMPT_METHODS as readonly string[]).includes(method)) return promptMethod(P.dir, typeof params?.cwd === 'string' && path.isAbsolute(params.cwd) ? params.cwd : os.homedir(), method as PromptMethod, params);
      return undefined;
    };
    answer().then((result) => send(JSON.stringify({ id: m.id, result })), (e) => send(JSON.stringify({ id: m.id, error: { code: (e as CoreError).code, message: (e as Error).message } })));
    return true;
  }

  // ---- 웹에서 복제한 세션 (ticket slcode-session-fork) — 이 serve 가 소유한다. core 가 교체되면 새 core 를 다시 소유하고, serve 를 닫으면 함께 닫는다
  const forks = new Map<RpcClient, string>();
  async function ownFork(fsock: string, fid: string): Promise<void> {
    const c = await connectSession(fsock);
    let replaced = false;
    c.onEvent((e) => { if (e.event === 'core.replaced') replaced = true; });
    await c.request('core.own', { pid: process.pid, follows: true });
    forks.set(c, fid);
    void c.done.then(() => { forks.delete(c); if (replaced && !down) ownFork(fsock, fid).catch((e) => log(`fork ${fid}: core replaced but reconnecting failed: ${(e as Error).message}`)); });
  }
  stopAll.push(() => { for (const c of forks.keys()) c.close(); });

  // ---- 중계: 화면 연결 하나 ↔ 세션 소켓 연결 하나
  /** gate 면 core.auth 가 통과할 때까지 다른 요청을 막고 core 의 프레임을 넘기지 않는다. 그 사이 온 요청은 줄 세워 두었다가(HELD_MAX 까지) 통과하면 보낸다.
   *  제어 메서드(CONTROL_ONLY)는 화면 연결에서 늘 거절한다. kind 는 이 연결이 들어온 입구 — 화면 설정의 묶음 */
  function relay(send: (line: string) => void, end: () => void, gate: boolean, kind: SettingsKind, fix?: (line: string) => string, to = sock) {
    let s!: net.Socket;
    let authed = !gate, authId: unknown, held: string[] = [], buf = '';
    if (authed) screens[kind].add(send);
    // ---- core 교체를 넘어 다시 붙기 (ticket slcode-core-serve-split 3단계) — 화면은 core 가 바뀐 것을 모른다
    let authLine: string | null = null; // 게이트를 통과한 core.auth (remote 를 붙인 것) — 새 core 에 다시
    let attached: string | null = null; // 화면이 붙은 세션
    let lastSeq = 0; // 화면에 넘긴 마지막 seq
    const asked = new Map<string, string>(); // 답을 받지 못한 요청 — id(프레임 앞머리 그대로) → 줄
    const attaches = new Set<string>(); // 그중 session.attach — 응답에서 마지막 seq 를 읽는다
    const internal = new Map<string, (line: string) => void>(); // 다시 붙을 때 serve 가 보낸 요청
    let paused: string[] | null = null; // core.replaced 뒤 새 core 에 붙을 때까지 줄 세운 화면 요청
    let replacedLine = ''; // 다시 붙은 뒤 화면에 알릴 core.replaced — 옛 core 에서 받은 목록을 새로 받게 한다 (ticket slcode-update-command-menu-stale)
    let gone = false; // 화면이 닫았다
    const toCore = (line: string) => {
      const k = idOf(line);
      if (k !== null) {
        asked.set(k, line);
        if (line.includes('"session.attach"') || line.includes('"session.detach"')) try {
          const m = JSON.parse(line);
          if (m.method === 'session.attach') { attached = m.params?.id ?? null; attaches.add(k); } else if (m.method === 'session.detach') attached = null;
        } catch {}
      }
      s.write(line + '\n');
    };
    const forward = (line: string) => { if (serveCall(line, send, kind)) return; if (paused) paused.push(line); else toCore(line); };
    const open = (next: net.Socket) => {
      s = next; buf = '';
      relays.add(s);
      s.setEncoding('utf8');
      s.on('data', (d: string) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const l = buf.slice(0, i); buf = buf.slice(i + 1);
          if (l.startsWith('{"event":"core.replaced"')) { paused ??= []; replacedLine = l; continue; }
          const k = idOf(l);
          if (k !== null && internal.has(k)) { internal.get(k)!(l); internal.delete(k); continue; }
          if (!authed) {
            let m: { id?: unknown; result?: unknown };
            try { m = JSON.parse(l); } catch { continue; }
            if (authId === undefined || m.id !== authId) continue;
            authId = undefined; send(l);
            if (m.result) { authed = true; screens[kind].add(send); for (const h of held.splice(0)) forward(h); }
            else { authLine = null; for (const h of held.splice(0)) deny(h); }
            continue;
          }
          if (k !== null) {
            const req = asked.get(k);
            asked.delete(k);
            // 내려가기로 정한 core 가 거절했다 — 새 core 에 다시 보낸다
            if (req && l.includes(`"code":"${ERR.retiring}"`)) { (paused ??= []).push(req); continue; }
            if (attaches.delete(k)) try { lastSeq = Math.max(lastSeq, JSON.parse(l).result?.history?.at(-1)?.seq ?? 0); } catch {}
          } else if (l.startsWith('{"event":"session.event"')) { const m = /"seq":(\d+)/.exec(l); if (m) lastSeq = Math.max(lastSeq, Number(m[1])); }
          send(fix ? fix(l) : l);
        }
      });
      s.on('close', () => {
        relays.delete(next);
        if (paused && !gone && !down) { void reopen(); return; }
        screens[kind].delete(send); end();
      });
      s.on('error', () => {});
    };
    /** serve 가 새 core 에 보내는 요청 — 응답 줄 (10초 안에 없으면 null) */
    let seq = 0;
    const call = (method: string, params: unknown, frame?: Record<string, unknown>) => new Promise<string | null>((resolve) => {
      const id = `slcode-relay-${++seq}`;
      const t = setTimeout(() => { internal.delete(JSON.stringify(id)); resolve(null); }, 10000);
      internal.set(JSON.stringify(id), (l) => { clearTimeout(t); resolve(l); });
      s.write(JSON.stringify({ id, method, params, ...frame }) + '\n');
    });
    const ok = (l: string | null) => { try { return !!l && !!JSON.parse(l).result; } catch { return false; } };
    async function reopen() {
      const stop = () => { screens[kind].delete(send); end(); };
      let next: net.Socket;
      try { next = await connectSock(to); } catch { stop(); return; }
      if (gone || down) { next.destroy(); return; }
      open(next);
      // 붙은 core 가 곧바로 또 교체 중이다(벤더를 못 띄워 되돌리는 교체 등) — 화면을 끊지 않는다. 그 core 가 연결을 닫으면 위의 close 가 다음 core 에 다시 붙는다 (ticket slcode-ci-swap-test-hang)
      const moving = (l: string | null) => !relays.has(next) || !!l?.includes(`"code":"${ERR.retiring}"`);
      if (authLine) { const m = JSON.parse(authLine), r = await call('core.auth', m.params); if (moving(r)) return; if (!ok(r)) { s.end(); stop(); return; } }
      if (attached) {
        const r = await call('session.attach', { id: attached, since: lastSeq });
        if (moving(r)) return;
        let res: { info?: unknown; history?: { seq: number }[] } | undefined;
        try { res = r ? JSON.parse(r).result : undefined; } catch {}
        if (!res) { s.end(); stop(); return; }
        // 끊긴 동안의 기록은 실시간 이벤트처럼 — 화면은 attach 를 다시 부르지 않았다
        for (const e of res.history ?? []) { lastSeq = Math.max(lastSeq, e.seq); send(JSON.stringify({ event: 'session.event', params: { id: attached, ...e } })); }
        send(JSON.stringify({ event: 'session.changed', params: res.info }));
        if (replacedLine) send(replacedLine);
      }
      const again = [...asked.values(), ...(paused ?? [])];
      asked.clear(); paused = null;
      for (const l of again) toCore(l);
    }
    open(net.createConnection(to));
    const refuse = (line: string, code: string, message: string) => { try { const m = JSON.parse(line); if (m?.id !== undefined) send(JSON.stringify({ id: m.id, error: { code, message } })); } catch {} };
    const deny = (line: string) => refuse(line, ERR.unauthorized, 'core.auth first');
    /** 제어 메서드인가 — 메서드 이름이 들어 있을 때만 해석한다 (첨부가 실린 큰 프레임을 매번 읽지 않게) */
    const isControl = (line: string) => { if (!line.includes('"core.own"') && !line.includes('"serve.register"') && !line.includes('"core.retire"')) return false; try { return CONTROL_ONLY.has(JSON.parse(line)?.method); } catch { return false; } };
    return {
      write(line: string) {
        if (isControl(line)) { refuse(line, ERR.badRequest, 'not allowed on a screen connection'); return; }
        if (authed) { forward(line); return; }
        let m: { id?: unknown; method?: unknown; params?: Record<string, unknown> };
        try { m = JSON.parse(line); } catch { return; }
        if (authId !== undefined) { if (held.length < HELD_MAX) held.push(line); else deny(line); return; }
        if (m?.method !== 'core.auth' || (typeof m.id !== 'number' && typeof m.id !== 'string')) { deny(line); return; }
        authId = m.id;
        authLine = JSON.stringify({ ...m, params: { ...m.params, remote: true } });
        s.write(authLine + '\n');
      },
      close() { gone = true; s.end(); },
    };
  }

  // ---- http + ws
  /** 화면이 고른 세션의 소켓 (ticket slcode-web-session-url) — 메인 세션의 자손이고 켜져 있을 때만. 아니면 메인 세션 소켓에 붙이고, 화면이 serve.sessions 를 보고 안내한다 */
  const socketFor = async (id: string | null): Promise<string> => {
    if (!id || id === sid) return sock;
    try { return (await familySessions(P.sessionsDir, sid)).find((s) => s.id === id && s.live)?.sock ?? sock; } catch { return sock; }
  };
  /** allow 가 있으면(루프백 TCP 웹) 업그레이드 전에 거른다 — 거절은 403 */
  const wsOn = (server: http.Server, gate: boolean, kind: SettingsKind, allow?: (req: http.IncomingMessage) => boolean) => {
    const w = new WebSocketServer({ server, path: '/ws', ...(allow ? { verifyClient: ({ req }: { req: http.IncomingMessage }, cb: (ok: boolean, code?: number) => void) => cb(allow(req), 403) } : {}) });
    w.on('error', () => {});
    w.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
      // 어느 소켓에 붙을지 정하는 동안 온 프레임은 모아 둔다
      let r: ReturnType<typeof relay> | null = null;
      const early: string[] = [];
      ws.on('message', (d) => { if (r) r.write(d.toString()); else early.push(d.toString()); });
      ws.on('close', () => r?.close());
      ws.on('error', () => {});
      void socketFor(new URL(req.url ?? '/', 'http://x').searchParams.get('id')).then((to) => {
        if (ws.readyState !== ws.OPEN) return;
        r = relay((l) => { if (ws.readyState === ws.OPEN) ws.send(l); }, () => ws.close(), gate, kind, undefined, to);
        for (const l of early.splice(0)) r.write(l);
      });
    });
    return w;
  };
  for (const kind of ['web', 'superlite'] as const) stopAll.push(watchSettings(P.dir, kind, (st) => { const l = JSON.stringify({ event: 'settings.changed', params: st }); for (const f of screens[kind]) f(l); }));
  const fail = async (e: unknown): Promise<never> => { if (spawned) await control.request('session.close', { id: sid }).catch(() => {}); control.close(); for (const f of stopAll) f(); throw e; };
  // superlite 서비스 웹 (ticket plugin-service-web) — TCP 웹과 별개, 인증 없음 (UDS 와 같은 신뢰 경계)
  if (opts.webSock) {
    const svc = http.createServer((q, r) => { if (!fileHandler(q, r, null)) staticHandler(q, r, web, P.dir, 'superlite'); });
    const svcWss = wsOn(svc, false, 'superlite');
    stopAll.push(() => { for (const c of svcWss.clients) c.close(); svcWss.close(); svc.close(); });
    // attach 는 서비스 웹을 열지 못해도 stdio 중계는 계속한다 (옛 proxyStdio 와 같다)
    await listenAddr(svc, opts.webSock).catch(spawned ? fail : (e: Error) => log(`service web: ${e.message}`));
  }
  let url: string | null = opts.attach?.url ?? null;
  const host = opts.host ?? '127.0.0.1';
  if (opts.web !== false && !opts.attach) {
    const allow = isLoopback(host) ? loopbackAllowed : undefined;
    const srv = http.createServer((q, r) => { if (!fileHandler(q, r, allow ? null : readOrCreateToken(P), allow)) staticHandler(q, r, web, P.dir, 'web'); });
    const wss = wsOn(srv, !allow, 'web', allow);
    stopAll.push(() => { for (const c of wss.clients) c.close(); wss.close(); srv.close(); });
    const port = await new Promise<number>((resolve, reject) => { srv.once('error', reject); srv.listen(opts.port ?? 0, host, () => resolve((srv.address() as net.AddressInfo).port)); }).catch(fail);
    url = (await control.request('serve.register', { host, port, version: VERSION }).catch(fail)).url;
    registered = { host, port };
  }
  if (opts.feed) {
    // 진입 프로세스가 넘긴 연결 — listen 은 진입 프로세스가 한다. 이 serve 가 끝나면 받은 연결을 모두 끊어 화면이 다음 serve 로 다시 붙게 한다
    const fh = opts.feed.host;
    const allow = isLoopback(fh) ? loopbackAllowed : undefined;
    const srv = http.createServer((q, r) => { if (!fileHandler(q, r, allow ? null : readOrCreateToken(P), allow)) staticHandler(q, r, web, P.dir, 'web'); });
    const wss = wsOn(srv, !allow, 'web', allow);
    const socks = new Set<net.Socket>();
    opts.feed.onConn((c) => { if (down) { c.destroy(); return; } socks.add(c); c.on('close', () => socks.delete(c)); srv.emit('connection', c); });
    stopAll.push(() => { for (const c of wss.clients) c.close(1012, 'serve restart'); wss.close(); for (const c of socks) c.end(); setTimeout(() => { for (const c of socks) c.destroy(); }, 200).unref(); });
    url = (await control.request('serve.register', { host: fh, port: opts.feed.port, version: VERSION }).catch(fail)).url;
    registered = { host: fh, port: opts.feed.port };
  }

  // ---- stdio (옵션) — 연결 하나. 첫 줄이 올 때 세션 소켓에 붙는다 (CLI 가 먼저 hello 를 내고, 그 앞에 core 의 방송이 끼지 않게)
  if (opts.stdio) {
    // 옛 빌드 세션(attach)은 server.info 에 url 이 없다 — 다시 붙는 쪽은 hello 를 못 보므로 hello 의 url 로 채운다
    const asked = new Set<unknown>();
    const fix = opts.attach?.url ? (l: string) => {
      if (!asked.size) return l;
      try { const m = JSON.parse(l); if (asked.delete(m.id) && m.result && !m.result.url) { m.result.url = url; return JSON.stringify(m); } } catch {}
      return l;
    } : undefined;
    let r: ReturnType<typeof relay> | null = null;
    let buf = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!l.trim()) continue;
        if (fix) try { const m = JSON.parse(l); if (m.method === 'server.info') asked.add(m.id); } catch {}
        r ??= relay((x) => process.stdout.write(x + '\n'), () => {}, false, 'superlite', fix);
        r.write(l);
      }
    });
    // 띄운 쪽이 떠났다 — 소유자면 세션은 그대로 (UDS 클라이언트가 끊긴 것과 같다), attach 면 중계가 끝난다
    process.stdin.on('end', () => { r?.close(); if (!owner) void close('stdin closed'); });
    process.stdin.on('error', () => {});
  }

  // core 교체 — 이 serve 가 core 보다 새 코드면 교체를 청한다. 새 serve 는 사용자가 [restart required] 를 눌러야 생기므로 core 도 그 뒤에 드러나지 않게 따라온다.
  // 소유자이거나 웹 모드 serve 자식일 때만 (다른 브라우저가 붙은 attach 는 청하지 않는다). 옛 core 가 모르는 메서드면 그만 (ticket slcode-core-serve-split 3단계)
  if (owner || opts.feed) void (async () => {
    const si = await control.request('server.info');
    if (!si.build || si.build >= BUILD) return;
    await control.request('core.retire', { pkg: PKG });
    log(`asked core ${si.version} to be replaced by this build (${VERSION})`);
  })().catch((e) => log(`core replacement not started: ${(e as Error).message}`));
  // 닫는 중에 다시 부르면(시그널 두 번 — superlite 서비스 중지는 SIGTERM 뒤 tmux 정리에서 한 번 더 온다) 같은 종료를 기다린다. 바로
  // 돌아오면 호출자의 process.exit 이 종료를 끊어 core 의 종료를 기다리지 못했다 (2026-10-11 실측)
  let closing: Promise<void> | null = null;
  const close = (reason = 'closed'): Promise<void> => (closing ??= (async () => {
    log(`closing: ${reason}`);
    // 소유자면 세션을 닫는다. core 는 detached 라 이 프로세스가 먼저 kill 돼도(superlite 는 SIGTERM 3초 뒤 SIGKILL) 스스로 닫기를 마친다
    const ending = [...forks].map(([c, fid]) => { c.request('session.close', { id: fid }).catch(() => {}); return c.done; }); // 웹에서 복제한 세션도 함께
    if (owns && !control.closed) { control.request('session.close', { id: sid }).catch(() => {}); ending.push(control.done); }
    if (ending.length) {
      let t: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(ending), new Promise((r) => (t = setTimeout(r, 15000)))]);
      clearTimeout(t);
    }
    shutdown();
  })());
  return { url, sock, session: session!, close, done };
}
