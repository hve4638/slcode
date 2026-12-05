// slcode 플러그인 main (새 방식 apiVersion 2, ticket slcode-plugin-v2) — 세션 머신의 node 에서 머신마다 한 번 돈다. 카드 하나 = slcode 세션 하나.
//
// 세 갈래 (사용자 확정 2026-10-21): main(이 파일) — 바이너리 받기·설치, `slcode list`·`close --force` 같은 명령, 셸 동사
// slcode.new·slcode.resume·slcode.team, 다른 플러그인용 open·list·close·mail·cleanWorktree(activate 반환값). renderer.js — 창마다: 팔레트 명령, 액티비티바 사이드바·배지, 카드 열기(이 main 이
// 부른다). views/session.js — 카드마다: 서비스 기동·연결·알림·다시 붙기, slcode 화면 그리기·중계. views/sessions.js — 세션 목록 사이드바.
// 카드 화면이 서비스를 띄우는 명령은 여기서 짓는다 (command) — 받은 바이너리의 경로가 이 머신의 것이라서다.
// slcode.new: 이 main 이 key 를 정해 요청자 터미널의 메인 창 renderer 에 카드를 열게 하고, 카드 화면이 hello 로 세션 id 를 알면 started 로
// 알려 동사가 끝난다 (결정 문서 plugin-architecture.md "slcode 이행용 빈 곳").

const CARDS = 'slcode/cards'; // renderer 가 공개한 인터페이스 (scope own)
/** Claude 의 effort 이름 — slcode/src/base.ts CLAUDE_EFFORTS 와 같다 (플러그인은 slcode 를 import 하지 못한다) */
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
/** 권한 모드 — slcode/src/protocol.ts PERMISSION_MODES 와 같다 */
const PERMISSION_MODES = ['default', 'auto', 'bypassPermissions'];
/** model 의 공급자 앞머리 → 벤더 (`<공급자>:<모델>`, 사용자 2026-10-24 정식 형식) — slcode/src/cli.ts PROVIDERS 와 같다 */
const PROVIDERS = { anthropic: 'claude', openai: 'codex', antigravity: 'antigravity' };
/** slcode.new --env → NAME=VALUE 목록 (ticket slcode-new-session-env) — slcode/src/base.ts sessionEnv 와 같은 규칙. superlite 동사 인자는 같은 option 을
 *  여러 번 주면 마지막 값만 남겨 한 값에 줄바꿈으로 여러 쌍을 받는다. 배열(option 반복을 모으는 superlite)도 받는다. 카드를 열기 전에 거절한다 */
function sessionEnv(v) {
  const out = [];
  for (const line of (Array.isArray(v) ? v : v === undefined ? [] : [v]).flatMap((p) => String(p).split(/\r?\n/))) {
    if (!line) continue;
    const name = line.slice(0, line.indexOf('='));
    if (!line.includes('=')) throw new Error(`--env needs NAME=VALUE: ${line}`);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`bad env name '${name}' (letters, digits and _, not starting with a digit)`);
    if (/^SLCODE_/i.test(name)) throw new Error(`env ${name} is set by slcode — SLCODE_* names cannot be given`);
    out.push(line);
  }
  return out;
}
/** slcode.new --param → NAME=VALUE 목록 (ticket slcode-agent-plugin-part-when) — slcode/src/base.ts sessionParams 와 같은 규칙(줄바꿈·배열은 sessionEnv 와 같다).
 *  이름은 env 이름 글자(SLCODE_PARAM_<이름> 이 된다), 대소문자만 다른 두 이름은 거절. 카드를 열기 전에 거절한다 */
function sessionParams(v) {
  const out = [], seen = new Map();
  for (const line of (Array.isArray(v) ? v : v === undefined ? [] : [v]).flatMap((p) => String(p).split(/\r?\n/))) {
    if (!line) continue;
    if (!line.includes('=')) throw new Error(`--param needs NAME=VALUE: ${line}`);
    const name = line.slice(0, line.indexOf('='));
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`bad param name '${name}' (letters, digits and _, not starting with a digit)`);
    const other = seen.get(name.toUpperCase());
    if (other !== undefined && other !== name) throw new Error(`params ${other} and ${name} differ only in case`);
    seen.set(name.toUpperCase(), name);
    out.push(line);
  }
  return out;
}

// ---- 바이너리 자가 설치 (ticket slcode-plugin-selfinstall) — 순수 함수. export 는 slcode/test/plugin.test.ts 용
// plugin.json binary {repo, version} 의 version 은 semver 조건: `1.2.3`(고정)·`^1.2.3`·`~1.2.3`(범위, 정식 release 만).
// release 는 태그 `v<ver>`, 자산 `slcode-<ver>-<platform>.zip` (slcode/README.md "바이너리 배포")

export function parseVersion(s) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(s).trim());
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? null } : null;
}
function cmpVersion(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch
    || (a.pre === b.pre ? 0 : a.pre === null ? 1 : b.pre === null ? -1 : a.pre < b.pre ? -1 : 1);
}
/** version 이 조건 cond 를 만족하는가. 읽을 수 없는 조건은 throw */
export function satisfies(version, cond) {
  const c = String(cond).trim();
  const op = c[0] === '^' || c[0] === '~' ? c[0] : '';
  const b = parseVersion(op ? c.slice(1) : c);
  if (!b) throw new Error(`binary.version 조건을 읽을 수 없습니다: ${cond}`);
  const v = parseVersion(version);
  if (!v) return false;
  if (!op) return cmpVersion(v, b) === 0;
  if (v.pre !== null || cmpVersion(v, b) < 0) return false;
  if (op === '~') return v.major === b.major && v.minor === b.minor;
  if (b.major > 0) return v.major === b.major; // ^ 는 왼쪽 첫 0 아닌 자리를 고정 (npm 과 같다)
  if (b.minor > 0) return v.major === 0 && v.minor === b.minor;
  return v.major === 0 && v.minor === 0 && v.patch === b.patch;
}
export const assetName = (version, platform) => `slcode-${version}-${platform}.zip`;
/** id 없는 resume 카드의 목록 — `slcode list --all` 행에서 그 폴더의 꺼진 세션을 꺼진 순서(최근 먼저)로. 꺼진 시각은 slcode
 *  serve.closedTime 과 같은 셈 (closedAt 과 updatedAt 중 늦은 쪽 — 옛 세션·옛 바이너리는 closedAt 이 없다).
 *  서브에이전트(리더가 입력을 쥔 팀원, team.inputControl)는 뺀다 — slcode closedSessions 와 같은 기준 (ticket session-exit-resume-new) */
export const closedTime = (s) => Math.max(s.closedAt ?? 0, s.updatedAt);
export const closedRows = (rows, cwd) => rows.filter((s) => !s.live && s.cwd === cwd && !s.team?.inputControl).sort((a, b) => closedTime(b) - closedTime(a));
/** GitHub Releases API(GET /repos/:repo/releases) 응답에서 조건에 맞는 최신 release 의 그 플랫폼 자산 → {version, url} | {error} */
export function pickRelease(releases, cond, platform) {
  let best = null, noAsset = null;
  for (const r of Array.isArray(releases) ? releases : []) {
    const tag = String(r?.tag_name ?? '');
    if (r.draft || !tag.startsWith('v')) continue;
    const ver = tag.slice(1), v = parseVersion(ver);
    if (!v || !satisfies(ver, cond)) continue;
    const a = (r.assets ?? []).find((x) => x.name === assetName(ver, platform));
    if (!a) { noAsset ??= ver; continue; }
    if (!best || cmpVersion(v, best.v) > 0) best = { v, version: ver, url: a.browser_download_url };
  }
  if (best) return { version: best.version, url: best.url };
  return { error: noAsset ? `slcode ${noAsset} release 에 ${assetName(noAsset, platform)} 가 없습니다` : `조건 ${cond} 에 맞는 slcode release 가 없습니다` };
}
/** 받아 둔 bin/<platform>/manifest.json 의 원문(없으면 null) → 'none' | 'outdated'(조건 밖) | 'installed'.
 *  manifest 가 원장이다 — 플러그인 폴더를 다시 받아 bin/ 이 지워져도 거짓 "설치됨" 이 없다 */
export function installState(manifestText, cond, platform) {
  let m = null;
  try { m = manifestText == null ? null : JSON.parse(manifestText); } catch { m = null; }
  if (typeof m?.version !== 'string' || m.platform !== platform) return 'none';
  return satisfies(m.version, cond) ? 'installed' : 'outdated';
}
/** api.platform() 의 {os, arch}(Rust 표기) → zip 의 플랫폼 이름. 그 밖은 throw */
export function platformOf({ os, arch } = {}) {
  if (os === 'linux' && arch === 'x86_64') return 'linux-x64';
  if (os === 'linux' && arch === 'aarch64') return 'linux-arm64';
  if (os === 'windows' && arch === 'x86_64') return 'win-x64';
  throw new Error(`지원하지 않는 플랫폼입니다: ${os ?? '?'}/${arch ?? '?'} (linux-x64·linux-arm64·win-x64 만)`);
}

/** 사이드바 둘째 줄·묶음 머리용 git 정보 (ticket slcode-sidebar-orca) — gitScript 출력 → cwd → {branch, repo, worktree}. git 이 아닌 폴더는 빠진다.
 *  branch 는 브랜치 이름(HEAD 가 떨어져 있으면 짧은 커밋), repo 는 본 저장소 폴더 이름, worktree 는 본 저장소가 아닌 연결된 워크트리인가 */
export function parseGit(stdout) {
  const out = {};
  for (const block of String(stdout).split('\n@@').map((b, i) => (i ? b : b.replace(/^@@/, '')))) {
    const [dir, common, top, branch] = block.split('\n');
    if (!dir || !common || !top || !branch) continue;
    const main = common.endsWith('/.git') ? common.slice(0, -5) : common;
    out[dir] = { branch, repo: main.split('/').pop().replace(/\.git$/, ''), worktree: top !== main };
  }
  return out;
}
/** cwd 마다 git 에 한 번씩 묻는 셸 스크립트 — 출력은 `@@<cwd>` 줄 뒤 common dir·toplevel·브랜치 (git 이 아니면 줄 없음) */
export const gitScript = (dirs, shq) => dirs.map((d) => `printf '@@%s\\n' ${shq(d)}; git -C ${shq(d)} rev-parse --path-format=absolute --git-common-dir --show-toplevel 2>/dev/null && { git -C ${shq(d)} symbolic-ref --short -q HEAD || git -C ${shq(d)} rev-parse --short HEAD; } 2>/dev/null`).join('; ');

/** @param {import('@superlite/plugin').MainApi} api */
export function activate(api) {
  const setting = async (k, d) => { const v = await api.settings.get(k); return v === undefined || v === '' ? d : String(v); };
  const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const newKey = () => 's' + Math.random().toString(36).slice(2, 8);

  // ---- 바이너리 받기 — api.folder(이 머신의 플러그인 폴더). main 의 fetch 는 진행률을 주지 않는다 — 카드는 '준비하는 중' 만 보인다
  /** plugin.json binary {repo, version} */
  let binarySpec = null;
  async function spec() {
    if (!binarySpec) {
      const b = JSON.parse((await api.folder.read('plugin.json')) ?? '{}').binary;
      if (typeof b?.repo !== 'string' || typeof b?.version !== 'string') throw new Error('plugin.json 에 binary {repo, version} 이 없습니다');
      binarySpec = b;
    }
    return binarySpec;
  }
  /** 플랫폼별 받기 — 여러 카드가 동시에 불러도 한 번. 끝나면 비워 다음 기동 때 manifest 를 다시 본다 (읽기 하나라 싸다) */
  const installing = new Map();
  function install(plat) {
    let p = installing.get(plat);
    if (!p) {
      p = (async () => {
        const { repo, version: cond } = await spec();
        const sub = `bin/${plat}`;
        if (installState(await api.folder.read(`${sub}/manifest.json`), cond, plat) === 'installed') return;
        const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`);
        if (!r.ok) throw new Error(`GitHub ${repo} releases 조회 실패 (${r.status})`);
        const pick = pickRelease(await r.json(), cond, plat);
        if (pick.error) throw new Error(pick.error);
        const { manifest } = await api.folder.fetch(pick.url, sub);
        if (installState(manifest == null ? null : JSON.stringify(manifest), cond, plat) !== 'installed') {
          throw new Error(`받은 zip 의 manifest.json 이 맞지 않습니다 (기대 ${pick.version} ${plat}, 받음 ${JSON.stringify(manifest)})`);
        }
        // plugin.json bin 은 플랫폼마다 다른 경로를 적지 못해 bin/linux-x64/bin/slcode 고정이다 — 터미널의 `slcode` 가 arm64 에서도 그 자리로 와서 찾도록 (ticket slcode-linux-arm64-release)
        if (plat === 'linux-arm64') await api.proc.run(`ln -sfn linux-arm64 ${shq(`${await api.folder.deploy(sub)}/../linux-x64`)}`);
      })();
      installing.set(plat, p);
      p.then(() => installing.delete(plat), () => installing.delete(plat));
    }
    return p;
  }
  /** 서비스·목록이 쓸 slcode — 설정 bin 이 있으면 그것(셸에 그대로), 없으면 받은 바이너리 `<플러그인 폴더>/bin/<platform>/bin/slcode`.
   *  cmd 는 셸 명령에 넣을 꼴 */
  async function resolveBin() {
    const over = await setting('bin', '');
    if (over) return { cmd: over };
    const plat = platformOf(await api.platform());
    await install(plat);
    const dir = await api.folder.deploy(`bin/${plat}`); // main 은 그 머신에 있어 폴더 경로 그대로다
    if (plat === 'win-x64') return { cmd: `"${dir}\\bin\\slcode.cmd"` };
    return { cmd: shq(`${dir}/bin/slcode`) };
  }
  const dirOpt = async () => { const dir = await setting('dir', ''); return dir ? ` --dir ${shq(dir)}` : ''; };

  /** 카드 서비스의 명령 — id 면 resume, 아니면 준 폴더·옵션으로 new (폴더가 없으면 slcode 가 사용법 오류로 끝나 카드가 그 오류를 보인다).
   *  첫 프롬프트는 맨 끝 `--` 뒤에. --no-web: TCP 웹을 열지 않는다. --takeover: 핸드오프의 새 카드 — 떠 있는 세션의 소유권을 옛 카드의 serve 에서 가져온다 */
  async function command({ id = null, spawn = null, takeover = false } = {}) {
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const sp = spawn ?? {};
    const verb = id ? `resume ${shq(id)}` : `new${sp.cwd ? ` ${shq(sp.cwd)}` : ''}${['vendor', 'title', 'mode', 'model', 'effort', 'profile'].map((k) => (sp[k] ? ` --${k} ${shq(sp[k])}` : '')).join('')}${(sp.env ?? []).map((p) => ` --env ${shq(p)}`).join('')}${(sp.params ?? []).map((p) => ` --param ${shq(p)}`).join('')}${sp.fromStart ? ' --from-start' : ''}`;
    return `${bin.cmd} ${verb} --stdio --no-web${takeover && id ? ' --takeover' : ''}${dir}${!id && sp.prompt ? ` -- ${shq(sp.prompt)}` : ''}`;
  }
  /** `slcode list` 행 — all 이면 꺼진 세션까지 */
  async function list(all = false) {
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const r = await api.proc.run(`${bin.cmd} list --json${all ? ' --all' : ''}${dir}`);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
    return JSON.parse(r.stdout || '[]');
  }
  /** 사이드바 목록 (ticket slcode-sidebar-orca) — 살아 있는 세션(상태 포함)에 cwd 의 git 정보를 붙이고, 이 머신의 지금 시각(now — 화면이 상태
   *  시각을 잴 때 시계 차이를 지운다)을 함께. git 정보는 cwd 마다 30초 캐시 — 사이드바가 열려 있는 동안 몇 초마다 부른다. Windows 는 git 정보 없이 */
  const gitCache = new Map();
  async function sidebar() {
    const rows = await list(false), now = Date.now();
    const stale = [...new Set(rows.map((r) => r.cwd))].filter((d) => !(now - (gitCache.get(d)?.at ?? 0) < 30e3));
    if (stale.length && (await api.platform()).os !== 'windows') {
      const r = await api.proc.run(gitScript(stale, shq));
      const got = parseGit(r.stdout);
      for (const d of stale) gitCache.set(d, { at: now, info: got[d] ?? null });
    }
    return { now, rows: rows.map((r) => ({ ...r, git: gitCache.get(r.cwd)?.info ?? null })) };
  }
  /** 카드가 스스로 다시 붙기 전에 묻는다 (ticket slcode-flow-superlite-robustness, 사용자 2026-12-01) — 그 세션이 일부러 닫혔으면(꺼져 있고 마지막 종료가
   *  closed by client: land 한 팀원의 slcode close, 리더가 닫은 팀원, 사용자의 닫기) {title}, 아니면 null. 카드는 그런 세션을 다시 띄우지 않고 닫힌 카드로 보인다 —
   *  창을 새로 고치거나 다시 열 때 land 한 팀원이 되살아났다. 닫힌 뒤에 누가 그 카드를 열라고 했으면(want — `slcode resume <id>`, 사이드바) 띄운다.
   *  새로고침 때 카드가 한꺼번에 물으므로 목록은 1초 동안 함께 쓴다 */
  let allRows = null;
  const wantedAt = new Map(); // 세션 id → 카드를 열라고 한 시각 (이 머신의 시계 — closedAt 과 견준다)
  function want(id) { wantedAt.set(id, Date.now()); }
  async function closedByClient(id) {
    allRows ??= list(true).finally(() => setTimeout(() => { allRows = null; }, 1000));
    const row = (await allRows).find((s) => s.id === id);
    return row && !row.live && row.exit === 'closed by client' && !(wantedAt.get(id) > (row.closedAt ?? 0)) ? { title: row.title } : null;
  }
  /** 팀원 카드를 사용자가 제거했다 (같은 ticket) — 팀원 세션은 리더 core 의 자식이고 카드의 서비스는 중계뿐이라 카드가 사라져도 세션이 돌았다. 부모가 있는
   *  살아 있는 세션이면 닫는다(사이드바 강제 종료와 같은 close --force). 부모 없는 세션은 서비스가 소유자라 superlite 가 끝내거나, 보기만 하는 카드라 그대로 둔다 */
  async function closeTeammate(id) {
    if ((await list(false)).find((s) => s.id === id)?.parent) await forceClose(id);
  }
  /** 카드 없는 팀원의 카드를 누가 열지 (같은 ticket) — 먼저 물은 쪽 하나만(창의 adopt, team new 의 slcode.resume --parent). 30초 안에 카드가 뜨면 storage 'cards' 에 남아 다시 묻지 않는다 */
  const adopted = new Map();
  function adopt(id) {
    const now = Date.now();
    if (now - (adopted.get(id) ?? 0) < 30e3) return false;
    adopted.set(id, now);
    return true;
  }
  /** 이 머신의 slcode 카드 서비스 전부 — owner(카드 id)와 root(그 카드를 띄운 superlite 세션의 워크스페이스 폴더). 창 쪽 services.list 는
   *  활성 세션의 것만 주므로, 다른 superlite 세션 탭의 카드를 알려면 여기서 (ticket slcode-sidebar-orca, 사용자 2026-10-28) */
  const cards = async () => (await api.services.list()).filter((s) => s.service === 'session' && s.owner).map((s) => ({ owner: s.owner, root: s.root }));
  /** id 없는 resume 카드의 목록 — 그 폴더의 꺼진 세션을 꺼진 순서(최근 먼저)로, 꺼진 시각은 closedTime 에 */
  const closed = async (cwd) => closedRows(await list(true), cwd).map((s) => ({ ...s, closedTime: closedTime(s) }));
  // ---- 시작 화면 (ticket slcode-session-profile, 사용자 2026-10-30) — 동사 없는 `slcode`(slcode.start 동사)의 카드가 slcode 의 start-page html 을 카드 문서에
  // 넣고, 목록은 여기서 CLI 로. 새 세션·이어서 하기는 카드가 그 자리에서 띄우고, 첫 메시지 전에 돌아가면 그 빈 세션을 discard 로 지운다
  const cli = async (args) => {
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const r = await api.proc.run(`${bin.cmd} ${args}${dir}`);
    if (r.code !== 0) throw new Error(r.stderr.trim().replace(/^\[slcode\] /, '').split('\n')[0] || `exit ${r.code}`);
    return r.stdout;
  };
  /** 시작 화면 html — 옛 slcode(start-page 없음)면 throw, 카드가 사유를 보인다 */
  const startPage = (cwd) => cli(`start-page ${shq(cwd)}`);
  /** 화면의 list — 그 폴더의 세션과 모든 세션, 마지막 활동 순 (startPage.ts StartList) */
  const startList = async (cwd) => JSON.parse(await cli(`start-page ${shq(cwd)} --json`));
  /** 시작 화면의 에이전트 플러그인 관리 요청 — plugins.list·check·set·export (ticket slcode-agent-plugin-export-action), system prompt 목록·편집 창의 prompt.list·create·remove·get·fetch·save(cwd 는 가져오기를 돌릴 폴더, ticket slcode-profile-system-prompt). 오류는 slcode 의 error: 줄에서 */
  const startCall = async (method, params, cwd) => {
    try { return JSON.parse(await cli(`start-call ${shq(method)} ${shq(JSON.stringify(params ?? {}))}${cwd ? ` --cwd ${shq(cwd)}` : ''}`)); }
    catch (e) { throw new Error(String(e?.message ?? e).replace(/^error: /, '')); }
  };
  /** 시작 화면으로 — 시작 화면에서 연 빈 세션(첫 메시지 전)을 닫고 지운다. 아니면 slcode 가 거절한다 */
  const discard = async (id) => { await cli(`discard ${shq(String(id))}`); return {}; };
  /** 사이드바 강제 종료 (사용자 2026-10-11) — `slcode close --force`: 정상 종료, 3초 안에 안 닫히면 kill */
  async function forceClose(id) {
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const r = await api.proc.run(`${bin.cmd} close ${shq(id)} --force${dir}`);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
  }
  /** 다른 플러그인용 close (ticket slcode-close-mail-verbs, 사용자 2026-10-24) — `slcode close` 로 정상 종료한 뒤 그 세션의 카드에 닫기
   *  요청([D], 사용자가 삭제를 누르면 카드가 사라진다). 이미 꺼진 세션은 성공(already) — 카드가 남아 있으면 닫기 요청만. 없는 세션은 throw.
   *  card: 닫기 요청을 건 창이 있었는가 (그 카드를 연 창이 없으면 세션만 끈다) */
  async function close(id) {
    const row = (await list(true)).find((s) => s.id === id);
    if (!row) throw new Error(`no session ${id}`);
    if (row.live) {
      const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
      const r = await api.proc.run(`${bin.cmd} close ${shq(id)}${dir}`);
      if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
    }
    // 삭제/거부 알림은 요청을 처리한 창에만 뜬다 — 이 머신의 메인 창(사용자가 마지막에 쓴 창)부터 묻는다
    const [main, all] = await Promise.all([api.window.main().catch(() => null), api.window.all(CARDS).catch(() => [])]);
    let card = false;
    for (const w of main ? [main, ...all.filter((x) => x.id !== main.id)] : all) if (await w.call(CARDS, 'closeCard', { id }).catch(() => false)) { card = true; break; }
    return { ok: true, ...(row.live ? {} : { already: true }), card };
  }
  /** 다른 플러그인용 mail — `slcode mail --from <from> -- <to> <text>`. 세션 밖에서 보내 받는 화면에 via=outside("세션 밖에서 보냄").
   *  from 이 없으면 CLI 처럼 unknown. 받는 이가 없거나 꺼져 있으면 throw (CLI 의 no session) */
  async function mail({ to, text, from } = {}) {
    if (typeof to !== 'string' || !to || typeof text !== 'string' || !text) throw new Error('mail needs {to, text}');
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const r = await api.proc.run(`${bin.cmd} mail${from ? ` --from ${shq(from)}` : ''}${dir} -- ${shq(to)} ${shq(text)}`);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit ${r.code}`);
    return JSON.parse(r.stdout);
  }
  /** 다른 플러그인용 cleanWorktree (ticket slcode-plugin-clean-worktree-export, 사용자 2026-11-13) — 팀원 세션 self 의 worktree 와 브랜치를
   *  `slcode team clean-worktree --self [--key K] --json` 으로 지운다(세션은 닫지 않는다). 지움 {removed: true, path, branch}, 이미 지움은 already: true 도,
   *  잃을 작업 때문에 거절하면 {removed: false, reasons(문자열 배열), key} — 그 key 를 다시 주면 버리고 지운다. 그 밖(없는 세션, worktree 없는 세션, git 실패)은 throw.
   *  세션은 slcode.team 처럼 셸 env 로 넘긴다 — Windows 는 아직 */
  async function cleanWorktree({ self, key } = {}) {
    if (typeof self !== 'string' || !self) throw new Error('cleanWorktree needs {self} (the teammate session id)');
    if ((await api.platform()).os === 'windows') throw new Error('cleanWorktree is not available on Windows yet');
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    const r = await api.proc.run(`SLCODE_SESSION_ID=${shq(self)} ${bin.cmd} team clean-worktree --self${key ? ` --key ${shq(String(key))}` : ''} --json${dir}`);
    let out = null;
    try { out = JSON.parse(r.stdout); } catch {}
    if (typeof out?.removed !== 'boolean') throw new Error(r.stderr.trim().replace(/^\[slcode\] /, '') || (r.code === 0 ? 'this slcode is too old for cleanWorktree (no clean-worktree --json)' : `exit ${r.code}`));
    return out;
  }
  /** [업데이트] — 지금 쓸 slcode(받기 포함)에 version·build 를 물어 카드 serve 의 것(화면이 보낸 값)과 견준다.
   *  deploy 경로는 내용 해시라 serve 가 자기 폴더를 봐서는 새 버전을 모른다 */
  async function checkUpdate(d) {
    const bin = await resolveBin();
    const r = await api.proc.run(`${bin.cmd} --version --json`);
    let b = null;
    try { b = JSON.parse(r.stdout); } catch {}
    if (r.code !== 0 || typeof b?.version !== 'string') return { status: 'failed', reason: r.stderr.trim() || `exit ${r.code}` };
    return b.version !== d?.version || String(b.build) !== String(d?.build) ? { status: 'restart-required', version: b.version, build: b.build } : { status: 'latest' };
  }

  // ---- 창 — 요청자 터미널을 연 창 가운데 메인 창 (tmux 가 없으면 이 머신의 메인 창). 카드 열기는 그 창의 renderer 가 한다
  async function windowFor(tmux) {
    const w = await api.window.main(tmux ? { tmux } : undefined);
    if (!w) throw new Error(tmux ? '이 터미널을 연 superlite 창이 없습니다' : '이 머신에 붙은 superlite 창이 없습니다');
    return w;
  }
  /** slcode.new 의 기다림 — key → {resolve, reject}. 같은 보존 카드를 두 창이 열면 started 가 두 번 올 수 있어 처음 것만 */
  const waits = new Map();

  // 임시 진단 (ticket slcode-card-switch-keyboard-focus) — 카드 화면이 보낸 포커스 기록 줄을 이 머신의 ~/.cache/slcode-focus-diag.log 에 붙인다. 설정 focusDiag 가
  // 꺼져 있으면 적지 않는다. 답은 켜짐 여부 — 카드는 이 답으로 기록을 켜고 끈다. 원인 확정 뒤 지운다
  async function focusDiag(lines) {
    if ((await api.settings.get('focusDiag')) !== true || (await api.platform()).os === 'windows') return false;
    if (Array.isArray(lines) && lines.length) await api.proc.run(`mkdir -p "$HOME/.cache" && printf '%s\\n' ${lines.map(shq).join(' ')} >> "$HOME/.cache/slcode-focus-diag.log"`);
    return true;
  }

  api.expose('host', {
    command, list, sidebar, cards, closed, forceClose, want, closedByClient, closeTeammate, adopt, checkUpdate, startPage, startList, startCall, discard, focusDiag,
    started(key, id) { const w = waits.get(key); if (w) { waits.delete(key); w.resolve(id); } },
    failed(key, reason) { const w = waits.get(key); if (w) { waits.delete(key); w.reject(new Error(String(reason))); } },
  });

  // 셸 동사 — superlite 터미널 안의 `slcode`·`slcode new` 가 부른다 (ticket slcode-bare-new). 요청자 터미널의 deck 끝에 카드를 붙인다.
  // 포커스는 --focus 일 때만 옮긴다 — 사람이 친 slcode new 가 붙인다, 다른 플러그인(orchestrate)은 기본값 (ticket slcode-new-card-no-focus). 세션 id 는 카드 화면이 서비스를 띄운 뒤 started 로 알린다 (심 stdout 한 줄)
  api.verbs.handle('slcode.new', async (a, ctx) => {
    // model 이 <공급자>:<모델> 이면 벤더를 고르고 앞머리를 뗀다 — 다른 앞머리는 이름 전체가 모델
    let { vendor, model } = a;
    const colon = model?.indexOf(':') ?? -1;
    const provider = colon > 0 && Object.hasOwn(PROVIDERS, model.slice(0, colon)) ? PROVIDERS[model.slice(0, colon)] : undefined;
    if (provider) {
      if (vendor !== undefined && vendor !== provider) throw new Error(`--model ${model} is a ${provider} model but --vendor is ${vendor}`);
      vendor = provider; model = model.slice(colon + 1);
      if (!model) throw new Error('--model <provider>:<model> needs a model name');
    }
    // effort 이름 오타는 카드를 열기 전에 거절 — slcode CLI 의 checkNew 와 같은 목록 (Codex·Antigravity 는 모델마다 열려 있어 보지 않는다)
    if (a.effort !== undefined && vendor !== 'codex' && vendor !== 'antigravity' && !CLAUDE_EFFORTS.includes(a.effort)) throw new Error(`unknown effort '${a.effort}' for claude (${CLAUDE_EFFORTS.join('|')})`);
    if (a.mode !== undefined && !PERMISSION_MODES.includes(a.mode)) throw new Error(`unknown mode '${a.mode}' (${PERMISSION_MODES.join('|')})`);
    const env = sessionEnv(a.env);
    const params = sessionParams(a.param);
    const key = newKey();
    const done = new Promise((resolve, reject) => waits.set(key, { resolve, reject }));
    try {
      const w = await windowFor(ctx.tmux);
      await w.call(CARDS, 'open', { key, spawn: { cwd: a.cwd ?? ctx.cwd, vendor, title: a.title, mode: a.mode, model, effort: a.effort, profile: a.profile, ...(env.length ? { env } : {}), ...(params.length ? { params } : {}), prompt: a.prompt }, title: a.title, tmux: ctx.tmux, ...(a.focus ? { focus: true } : {}) });
      return await done;
    } finally { waits.delete(key); }
  });
  // 셸 동사 — 동사 없는 `slcode` (ticket slcode-session-profile, 사용자 2026-10-30). 요청자 deck 에 그 폴더의 시작 화면 카드를. 기동을 기다리지 않는다
  api.verbs.handle('slcode.start', async (a, ctx) => {
    const w = await windowFor(ctx.tmux);
    await w.call(CARDS, 'open', { start: a.cwd ?? ctx.cwd, tmux: ctx.tmux, focus: true });
  });
  // 셸 동사 — `slcode resume`·`continue` (ticket slcode-resume-like-new). --id 면 그 세션의 카드를 활성화하고 없으면 요청자 deck 에
  // resume 카드로. --id 가 없으면 그 폴더의 꺼진 세션을 고르는 카드. 기동을 기다리지 않는다. --parent 는 team new 가 넘기는 리더 세션 — 카드를 리더 카드 아래에 묶는다
  // --focus 는 slcode.new 와 같다 — 사람이 친 resume 이 붙인다 (ticket slcode-card-replace-adopt, 사용자 2026-12-04)
  api.verbs.handle('slcode.resume', async (a, ctx) => {
    const w = await windowFor(ctx.tmux);
    // --parent(team new) 는 adopt 와 같은 표로 고른다 — 카드 없는 팀원을 창이 먼저 열었으면 또 열지 않고, 여기서 열었으면 창이 30초 동안 또 열지 않는다
    if (a.id && a.parent && !adopt(a.id)) return a.id;
    const focus = a.focus ? { focus: true } : {};
    if (a.id) { await w.call(CARDS, 'open', { id: a.id, tmux: ctx.tmux, ...focus, ...(a.parent ? { parent: a.parent } : {}) }); return a.id; }
    await w.call(CARDS, 'open', { pick: a.cwd ?? ctx.cwd, tmux: ctx.tmux, ...focus });
  });

  // 플러그인 동사 — 다른 플러그인(orchestration)이 api.verbs.run('slcode.team', argv, ctx) 로 부른다 (ticket slcode-team-plugin-verb, 사용자 2026-11-11).
  // --leader 세션을 리더로 `slcode team new` 와 같게 팀원을 띄우고 카드를 요청자 deck 에 열고 팀원 id 를 돌려준다. 리더를 env 가 아니라 인자로 받는 것은
  // superlite 가 verbs.run 으로 이어 부른 동사에 셸 env 를 넘기지 않아서다 — 부르는 쪽이 자기 동사의 ctx.env.SLCODE_SESSION_ID 를 넘긴다.
  // 인자 검사는 CLI 가 한다(옵션 이름도 team new 의 긴 이름 그대로). --wait 는 받지 않는다 — 동사가 팀원의 답까지 막힌다
  api.verbs.handle('slcode.team', async (a, ctx) => {
    if (!a.leader) throw new Error('slcode.team needs --leader <session id> (the leader session, e.g. SLCODE_SESSION_ID of the shell that asked)');
    if ((await api.platform()).os === 'windows') throw new Error('slcode.team is not available on Windows yet');
    const env = sessionEnv(a.env), params = sessionParams(a.param);
    const opt = (k) => (a[k] !== undefined ? [`--${k}`, a[k]] : []);
    const argv = ['team', 'new', ...['subagent', 'teammate', 'detached'].filter((k) => a[k]).map((k) => `--${k}`),
      ...['cwd', 'worktree', 'name', 'options', 'agent', 'model', 'effort', 'mode', 'profile'].flatMap(opt),
      ...env.flatMap((p) => ['--env', p]), ...params.flatMap((p) => ['--param', p])];
    const [bin, dir] = await Promise.all([resolveBin(), dirOpt()]);
    // SUPERLITE_SOCK 를 비워 CLI 가 superlite slcode.resume 으로 카드를 따로 열지 않게 한다 — 카드는 아래에서 요청자 deck 에. 상대 --cwd 는 요청자 cwd 기준
    const r = await api.proc.run(`SLCODE_SESSION_ID=${shq(a.leader)} SUPERLITE_SOCK= ${bin.cmd} ${argv.map(shq).join(' ')}${dir}${a.prompt !== undefined ? ` -- ${shq(a.prompt)}` : ''}`, { cwd: ctx.cwd });
    if (r.code !== 0) throw new Error(r.stderr.trim().replace(/^\[slcode\] /, '') || `exit ${r.code}`);
    const id = r.stdout.trim();
    // 카드를 못 열어도 팀원은 돈다 — id 를 돌려주고 알린다
    try { await (await windowFor(ctx.tmux)).call(CARDS, 'open', { id, tmux: ctx.tmux, parent: a.leader }); }
    catch (e) { api.notify(`팀원 ${id} 의 카드를 열지 못했습니다: ${e?.message ?? e}`, { color: 'orange', ...(ctx.tmux ? { tmux: ctx.tmux } : {}) }).catch(() => {}); }
    return id;
  });

  shutdown = () => { for (const w of waits.values()) w.reject(new Error('slcode 플러그인이 내려갔습니다')); waits.clear(); };
  return {
    /** 다른 플러그인용 (같은 머신 main 의 plugins.get) — 세션 id 로 카드 열기 (이 머신의 메인 창에). reveal: 카드가 다른 superlite 세션 탭에
     *  있으면 그 탭으로 옮겨 보인다 — 사용자가 누른 동작일 때만 (ticket slcode-plugin-list-reveal-export) */
    open: async (id, { reveal } = {}) => { await (await windowFor(null)).call(CARDS, 'open', { id, ...(reveal ? { reveal: true } : {}) }); },
    /** 살아 있는 세션의 `slcode list` 행 배열. 약속하는 칸은 id·state 뿐, 나머지는 CLI 를 따라 바뀔 수 있다. 캐시 없음 (사용자 2026-11-14) */
    list: () => list(false),
    /** 세션 끄기 + 그 카드에 닫기 요청 → {ok, already?, card} */
    close,
    /** 켜진 세션에 메시지 → {id, to} */
    mail,
    /** 팀원 세션의 worktree·브랜치 지우기 → {removed, path, branch, already?} | {removed: false, reasons, key} */
    cleanWorktree,
  };
}

let shutdown = () => {};
export function deactivate() { shutdown(); }
