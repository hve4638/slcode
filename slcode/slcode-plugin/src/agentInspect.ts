// 에이전트 플러그인 분석 (ticket plugin-inspect, 사용자 결정 2026-12-05) — `slcode plugin inspect <이름|폴더> [--json]`.
// part 별로 든 것(skill·지시문·훅·명령·MCP·flow·서브에이전트·bin·raw·그 밖의 파일)과 내용, 오류·경고, 하네스별 빠지는 것을 한 번에 돌려준다.
// 검사는 임시 폴더에 모든 part 를 켠 Claude 빌드를 실제로 만들어 그 보고를 모은다 — 빌드가 빼는 것과 같은 판단이다. 끝나면 임시 폴더는 지운다.
// 오류는 add 가 거부하거나 빌드가 빼는 것, 경고는 실리지만 고칠 것이다. 하네스별 빠지는 것(lost)은 plugin list 와 같은 규칙이고 problems 에 섞지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ADDON_MANIFEST, aliasErrors, commandErrors, compat, frontmatter, MANIFEST, mcpTransport, partRoot, readManifest, walk, whenText, type Harness, type Manifest, type Resolved } from './agentFormat.js';
import { buildClaude, BUILD_FILES, type Report } from './agentBuild.js';
import { readCommands, readScripts, type CommandEntry, type ScriptEntry } from './agentHooks.js';
import { agentPaths, builtinPlugins, readConfig } from './agentPlugins.js';
import { addonDir, assemble, type AddonState } from './agentAddons.js';
import { checkScripts } from './scriptCheck.js';
import { defaultStateDir } from './paths.js';
import { cachedLinks, forHere, platformOf } from './externalFiles.js';

export type ItemKind = 'skill' | 'instruction' | 'hook' | 'command' | 'mcp' | 'flow' | 'agent' | 'bin' | 'raw' | 'file';
/** 든 것 하나 — file 은 part 의 root 기준 "<part>/<경로>". only 는 그 하네스만 받는 raw/ 의 것. text 는 글 파일의 내용(훅 command 항목·MCP 서버는 그 JSON).
 *  variants 는 skill 의 SKILL.md 옆에 있는 SKILL.*.md(예: SKILL.ko.md) — 하네스는 읽지 않는다. 어느 것이 번역본인지는 화면(slcode web/skilldoc.js)이 가린다:
 *  채팅의 스킬 미리보기와 같은 규칙을 한 곳에 두려고 (사용자 2026-12-11). 파일 이름 순.
 *  at 은 한 파일에 여럿이 든 항목(hooks.json 의 command 항목·raw/claude hooks.json 의 묶음·.mcp.json 서버)의 그 JSON 안의 위치 — 편집기가 그 항목만 바꾸고 뺀다 (ticket plugin-editor) */
export type InspectItem = { kind: ItemKind; name: string; description: string | null; detail: string | null; file: string; only: 'claude' | 'pi' | null; text?: string; truncated?: true; variants?: InspectVariant[]; at?: (string | number)[] };
export type InspectVariant = { file: string; text?: string; truncated?: true };
/** file 은 "<part>/<경로>"(part 의 root 기준)이거나 manifest 파일 이름, 가리킬 곳이 없으면 null */
export type InspectProblem = { level: 'error' | 'warning'; file: string | null; message: string };
/** root 는 그 part 폴더가 있는 폴더 — 애드온을 합친 플러그인은 part 마다 다르다 */
export type InspectPart = { name: string; required: boolean; default: boolean; when: string | null; addon: string | null; root: string; items: InspectItem[]; files: InspectFile[] };
/** 외부 파일 하나 (ticket plugin-external-files) — to 는 manifest 그대로, platform 은 "<os>-<arch>"(빠진 칸은 any).
 *  state: ready 는 받아 sha256 을 확인한 것이 캐시에 있다(압축이면 적은 경로를 다 꺼냈다), missing 은 이 머신이 받을 것인데 아직 없다(설치하지 않은 폴더는 add 때 받는다), other platform 은 이 머신이 받지 않는다 */
export type InspectFile = { url: string; sha256: string; platform: string; to: string | Record<string, string>; state: 'ready' | 'missing' | 'other platform' };
export type InspectResult = {
  name: string;
  /** manifest 를 읽지 못하면 null */
  version: string | null;
  /** installed 는 설치한 플러그인(설치 복사본, 애드온까지 합친다), builtin 은 내장, addon 은 설치한 애드온(그 폴더만), folder 는 설치하지 않은 폴더 */
  from: 'installed' | 'builtin' | 'addon' | 'folder';
  root: string;
  /** 설치할 때 준 폴더나 주소 */
  source: string | null;
  addon: { base: string; version: string } | null;
  grade: 'full' | 'partial' | null;
  parts: InspectPart[];
  options: { name: string; type: string; default: unknown; label: string | null }[];
  env: Record<string, string>;
  /** 이 플러그인에 합친 애드온 (설치한 플러그인만) */
  addons: AddonState[];
  problems: InspectProblem[];
  lost: Record<Harness, string[]>;
};
/** builtinRoot 는 내장 플러그인 폴더(slcode 가 준다). checkFlow 는 FLOW.yaml 검사 — 틀리면 던진다. flow 형식은 slcode 의 것이라 쓰는 쪽이 준다 */
export type InspectOptions = { builtinRoot?: string; checkFlow?: (text: string, file: string) => void };

const TEXT_MAX = 64 * 1024;
const TEXT_BUDGET = 4 * 1024 * 1024;
const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const readJson = (f: string): unknown => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; } };

/** / 나 \ 가 들어가거나 . 으로 시작하면 폴더 — 플러그인 이름은 . 으로 시작할 수 없고 / 를 담지 못한다 */
export const isFolderArg = (arg: string) => /[\\/]/.test(arg) || arg.startsWith('.');

/** owners 는 애드온이 가진 part·옵션 이름 → 애드온 이름 (agentAddons.assemble) */
type Loaded = { m: Manifest; addons: AddonState[]; owners?: Record<string, string> };
type Meta = { from: InspectResult['from']; source: string | null };

export async function inspectPlugin(target: string, stateDir = defaultStateDir(), opts: InspectOptions = {}): Promise<InspectResult> {
  if (isFolderArg(target)) {
    const dir = path.resolve(target);
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`no folder ${dir}`);
    return inspectDir(dir, () => ({ m: readManifest(dir), addons: [] }), { from: 'folder', source: null }, stateDir, opts);
  }
  const ap = agentPaths(stateDir);
  const c = readConfig(ap);
  const e = c.plugins[target];
  if (e) return inspectDir(path.join(ap.installed, target), () => assemble(ap, target, e, c.addons), { from: 'installed', source: e.source }, stateDir, opts);
  const b = builtinPlugins(opts.builtinRoot).find((x) => x.name === target);
  if (b) return inspectDir(b.dir, () => ({ m: readManifest(b.dir), addons: [] }), { from: 'builtin', source: null }, stateDir, opts);
  const a = c.addons?.[target];
  if (a) { const dir = addonDir(ap, target); return inspectDir(dir, () => ({ m: readManifest(dir), addons: [] }), { from: 'addon', source: a.source }, stateDir, opts); }
  throw new Error(`no agent plugin ${target} (slcode plugin list; a folder is given as a path, e.g. ./${target})`);
}

const manifestFile = (dir: string) => [MANIFEST, ADDON_MANIFEST].find((f) => fs.existsSync(path.join(dir, f))) ?? null;

async function inspectDir(root: string, load: () => Loaded, meta: Meta, stateDir: string, opts: InspectOptions): Promise<InspectResult> {
  const empty: InspectResult = { name: path.basename(root), version: null, ...meta, root, addon: null, grade: null, parts: [], options: [], env: {}, addons: [], problems: [], lost: { claude: [], codex: [] } };
  let loaded: Loaded;
  try { loaded = load(); } catch (e) { return { ...empty, problems: [{ level: 'error', file: manifestFile(root), message: (e as Error).message }] }; }
  const { m, addons, owners = {} } = loaded;
  const problems: InspectProblem[] = [];
  const roots = [...new Set([root, ...Object.values(m.roots ?? {})])];
  for (const dir of roots) problems.push(...manifestWarnings(dir, dir === root ? '' : `addon ${path.basename(dir)}: `));
  const partNames = Object.keys(m.parts);
  for (const p of partNames) if (!fs.statSync(path.join(partRoot(root, m, p), p), { throwIfNoEntry: false })?.isDirectory()) problems.push({ level: 'warning', file: null, message: `part folder ${p} does not exist` });
  if (meta.from === 'folder') for (const n of fs.readdirSync(root).sort()) {
    if (n.startsWith('.') || n === 'node_modules' || Object.hasOwn(m.parts, n) || !fs.statSync(path.join(root, n)).isDirectory()) continue;
    problems.push({ level: 'warning', file: null, message: `folder ${n} is not a part in ${manifestFile(root)}: add does not copy it` });
  }
  problems.push(...[...aliasErrors(root, m), ...commandErrors(root, m)].map((l) => splitLine('error', l)));
  const ap = agentPaths(stateDir);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slcode-inspect-'));
  const parts: InspectPart[] = [];
  try {
    // 모든 part 를 켠다 — when 은 세션마다 보는 것이라 여기서는 무시하고, 옵션은 기본값
    const all: Resolved = { parts: Object.fromEntries(partNames.map((p) => [p, true])), options: Object.fromEntries(Object.entries(m.options).map(([k, o]) => [k, o.default])) };
    const report = buildClaude(root, m, all, 'inspect', tmp, path.join(ap.dir, 'tools'), path.join(ap.dir, 'files'));
    problems.push(...reportProblems(report, (p) => partRoot(root, m, p)));
    const scripts = readScripts(path.join(tmp, BUILD_FILES.scripts)), commands = readCommands(path.join(tmp, BUILD_FILES.commands));
    problems.push(...await typeWarnings(root, m, scripts, commands, stateDir));
    const plugin = path.join(tmp, 'claude', m.name);
    const text = texter();
    for (const p of partNames) {
      const proot = partRoot(root, m, p);
      problems.push(...rootRefs(proot, p, plugin));
      const r = partItems(proot, p, scripts, commands, text, opts.checkFlow);
      problems.push(...r.problems);
      const spec = m.parts[p];
      const files = (spec.files ?? []).map((f): InspectFile => ({ url: f.url, sha256: f.sha256, platform: platformOf(f), to: f.to, state: !forHere(f) ? 'other platform' : cachedLinks(ap.files, [f]).missing.length ? 'missing' : 'ready' }));
      parts.push({ name: p, required: spec.required, default: spec.default, when: spec.when ? whenText(spec.when) : null, addon: owners[p] ?? null, root: proot, items: r.items, files });
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const { grade, lost } = compat(root, m);
  return {
    ...empty, name: m.name, version: m.version, addon: m.addon ?? null, grade, parts,
    options: Object.entries(m.options).map(([k, o]) => ({ name: k, type: o.type, default: o.default, label: o.label ?? null })),
    env: m.env, addons, problems: sortProblems(problems).map((p) => ({ ...p, message: p.message.replaceAll(`${root}${path.sep}`, '') })), lost, // 빌드 사유에 든 절대 경로를 줄인다
  };
}

const sortProblems = (ps: InspectProblem[]) => [...ps.filter((p) => p.level === 'error'), ...ps.filter((p) => p.level === 'warning')];

/** "<part>/<경로>[ [n]]: 사유" → file 과 message. 경로 꼴이 아니면 줄 전체가 message */
function splitLine(level: InspectProblem['level'], line: string): InspectProblem {
  const x = /^([^\s:]+?)( \[\d+\])?: ([\s\S]*)$/.exec(line);
  return x && x[1].includes('/') ? { level, file: x[1], message: x[2] ? `${x[2].trim()} ${x[3]}` : x[3] } : { level, file: null, message: line };
}

const MANIFEST_KEYS = new Set(['name', 'version', 'options', 'parts', 'env', 'addon']);
const PART_KEYS = new Set(['required', 'default', 'when', 'files']);
const FILE_KEYS = new Set(['url', 'sha256', 'os', 'arch', 'to']);
const OPTION_KEYS = new Set(['type', 'default', 'label']);
/** manifest 의 모르는 칸 — 오타는 형식이 조용히 무시한다 */
function manifestWarnings(dir: string, prefix: string): InspectProblem[] {
  const file = manifestFile(dir);
  const j = file ? readJson(path.join(dir, file)) : undefined;
  if (!isObj(j)) return [];
  const out: InspectProblem[] = [];
  const unknown = (keys: string[], known: Set<string>, where: string) => {
    for (const k of keys) if (!known.has(k)) out.push({ level: 'warning', file, message: `${prefix}unknown key ${where}${k} (known: ${[...known].join(', ')})` });
  };
  unknown(Object.keys(j), MANIFEST_KEYS, '');
  if (isObj(j.parts)) for (const [p, v] of Object.entries(j.parts)) if (isObj(v)) {
    unknown(Object.keys(v), PART_KEYS, `parts.${p}.`);
    if (Array.isArray(v.files)) v.files.forEach((f: unknown, i: number) => { if (isObj(f)) unknown(Object.keys(f), FILE_KEYS, `parts.${p}.files[${i}].`); });
  }
  if (isObj(j.options)) for (const [o, v] of Object.entries(j.options)) if (isObj(v)) unknown(Object.keys(v), OPTION_KEYS, `options.${o}.`);
  return out;
}

/** 임시 빌드의 report.json → problems. partDir 는 part 이름 → 그 part 의 root */
function reportProblems(r: Report, partDir: (part: string) => string): InspectProblem[] {
  const out: InspectProblem[] = [];
  const missing = r.toolMissing;
  for (const d of r.dropped) {
    if (/^skills\/[^/]+: alias /.test(d)) continue; // 별칭은 aliasErrors 가 같은 것을 알린다
    if (/^[^\s:]+$/.test(d)) { // 파일째 뺀 것 — 문법이 깨졌거나 꼴이 틀림
      out.push({ level: 'error', file: d, message: /(^|\/)hooks\/hooks\.json$/.test(d) && !d.includes('/raw/claude/')
        ? 'must be {"hooks": [...]} (the Claude format goes in raw/claude/hooks/hooks.json): the build leaves this file out'
        : 'is not a valid JSON object: the build leaves this file out' });
      continue;
    }
    const x = splitLine('error', d);
    out.push({ ...x, message: `${x.message}: the build leaves this entry out` });
  }
  for (const f of [...(r.scripts?.failed ?? []), ...(r.commands?.failed ?? [])]) if (!missing || !f.endsWith(missing)) out.push(splitLine('error', f));
  for (const w of [...(r.scripts?.warnings ?? []), ...(r.commands?.warnings ?? [])]) out.push(splitLine('warning', w));
  for (const o of r.overridden) {
    const x = /^(.*) \((\S+) → (\S+)\)$/.exec(o);
    if (!x) { out.push({ level: 'warning', file: null, message: `overridden: ${o}` }); continue; }
    const [, what, from, to] = x;
    const mcp = /^\.mcp\.json (.+)$/.exec(what);
    if (mcp) { out.push({ level: 'warning', file: `${to}/.mcp.json`, message: `MCP server ${mcp[1]} overrides the one in part ${from}` }); continue; }
    const rel = what === 'session.json' ? 'raw/claude/session.json' : fs.existsSync(path.join(partDir(to), to, what)) ? what : `raw/claude/${what}`;
    out.push({ level: 'warning', file: `${to}/${rel}`, message: `overrides ${what} of part ${from}` });
  }
  for (const s of r.instructions.skipped) if (/\(no boolean option /.test(s)) out.push(splitLine('warning', s));
  if (missing) out.push({ level: 'warning', file: null, message: `js/ts hooks and commands were not checked: ${missing}` });
  return out;
}

/** 묶은 js/ts 훅(claude·codex 표)과 명령(claude 표)의 tsc 검사 — 같은 진단이 두 하네스에 나오면 한 줄로 */
async function typeWarnings(root: string, m: Manifest, scripts: ScriptEntry[], commands: CommandEntry[], stateDir: string): Promise<InspectProblem[]> {
  const byRoot = new Map<string, { scripts: string[]; commands: string[] }>();
  const add = (src: string, kind: 'scripts' | 'commands') => {
    const r = partRoot(root, m, src.split('/')[0]);
    if (!byRoot.has(r)) byRoot.set(r, { scripts: [], commands: [] });
    byRoot.get(r)![kind].push(path.join(r, src));
  };
  scripts.forEach((s) => add(s.src, 'scripts'));
  commands.forEach((c) => add(c.src, 'commands'));
  const seen = new Map<string, string[]>();
  let skipped: string | null = null;
  for (const [base, f] of byRoot) for (const r of [await checkScripts(f.scripts, ['claude', 'codex'], stateDir, base), await checkScripts(f.commands, ['claude'], stateDir, base)]) {
    skipped ??= r.skipped;
    for (const [h, ws] of Object.entries(r.warnings)) for (const w of ws ?? []) seen.set(w, [...(seen.get(w) ?? []), h === 'codex' ? 'codex export' : h]);
  }
  const out: InspectProblem[] = [...seen].map(([w, hs]) => {
    const x = /^(.+?):(\d+): ([\s\S]*)$/.exec(w);
    return x ? { level: 'warning', file: x[1], message: `line ${x[2]}: ${x[3]} (${hs.join(', ')})` } : { level: 'warning', file: null, message: `${w} (${hs.join(', ')})` };
  });
  if (skipped) out.push({ level: 'warning', file: null, message: `type check skipped: ${skipped}` });
  return out;
}

/** 글 파일의 내용 — 파일당 TEXT_MAX, 모두 합쳐 TEXT_BUDGET 까지. NUL 이 있으면 바이너리로 보고 넣지 않는다 */
function texter() {
  let left = TEXT_BUDGET;
  return (body: Buffer | string): Pick<InspectItem, 'text' | 'truncated'> => {
    const b = typeof body === 'string' ? Buffer.from(body) : body;
    if (b.includes(0)) return {};
    if (left <= 0) return { truncated: true };
    const n = Math.min(b.length, TEXT_MAX, left);
    left -= n;
    return { text: b.subarray(0, n).toString('utf8'), ...(n < b.length ? { truncated: true as const } : {}) };
  };
}

/** skill 폴더 바로 아래의 SKILL.*.md (SKILL.md 자신은 빼고) */
const VARIANT = /^SKILL\.[^/]+\.md$/;

const KIND_ORDER: ItemKind[] = ['skill', 'instruction', 'hook', 'command', 'mcp', 'flow', 'agent', 'bin', 'raw', 'file'];

/** part 폴더의 든 것과 그 파일만 보면 아는 문제 — skill·명령·flow 폴더 안의 다른 파일과 훅이 부르는 스크립트는 그 항목에 속한다 */
function partItems(root: string, part: string, scripts: ScriptEntry[], commands: CommandEntry[], text: ReturnType<typeof texter>, checkFlow?: InspectOptions['checkFlow']): { items: InspectItem[]; problems: InspectProblem[] } {
  const pdir = path.join(root, part);
  const files = walk(pdir);
  const used = new Set<string>();
  const items: InspectItem[] = [], problems: InspectProblem[] = [];
  const warn = (rel: string, message: string) => problems.push({ level: 'warning', file: `${part}/${rel}`, message });
  const read = (rel: string) => fs.readFileSync(path.join(pdir, rel));
  const item = (kind: ItemKind, rel: string, name: string, more: Partial<InspectItem> = {}, body: Buffer | string = read(rel)) => {
    items.push({ kind, name, description: null, detail: null, file: `${part}/${rel}`, only: rel.startsWith('raw/claude/') ? 'claude' : rel.startsWith('raw/pi/') ? 'pi' : null, ...text(body), ...more });
    used.add(rel);
  };
  const claim = (prefix: string) => { for (const f of files) if (f.startsWith(prefix)) used.add(f); };
  const fm = (rel: string) => frontmatter(read(rel).toString('utf8')).fields;

  for (const base of ['', 'raw/claude/']) for (const rel of files) {
    const s = new RegExp(`^${base}skills/([^/]+)/SKILL\\.md$`).exec(rel);
    if (!s) continue;
    const f = fm(rel);
    if (!f.description) warn(rel, 'no description: harnesses fall back to the first line of the body');
    const dir = `${base}skills/${s[1]}/`;
    const variants = files.filter((x) => x.startsWith(dir) && VARIANT.test(x.slice(dir.length))).sort().map((x) => ({ file: `${part}/${x}`, ...text(read(x)) }));
    item('skill', rel, f.name || s[1], { description: f.description || null, detail: f.aliases ? `aliases ${f.aliases.replace(/^\[|\]$/g, '')}` : null, ...(variants.length ? { variants } : {}) });
    claim(dir);
  }
  for (const rel of files) {
    if (!/^instructions\/[^/]+\.md$/.test(rel)) continue;
    const f = fm(rel);
    const extra = Object.keys(f).filter((k) => k !== 'if');
    if (extra.length) warn(rel, `only "if" is read from the front matter: ${extra.join(', ')} ignored`);
    item('instruction', rel, path.basename(rel, '.md'), { detail: f.if ? `if ${f.if}` : null });
  }
  const hooks = readJson(path.join(pdir, 'hooks/hooks.json'));
  if (isObj(hooks) && Array.isArray(hooks.hooks)) {
    used.add('hooks/hooks.json');
    for (const [i, e] of hooks.hooks.entries()) {
      if (!isObj(e)) continue;
      if (e.type === 'script' && typeof e.file === 'string' && e.file) {
        const rel = path.relative(pdir, path.resolve(pdir, e.file)).split(path.sep).join('/');
        if (!files.includes(rel)) continue; // 없는 파일은 빌드 보고가 알린다
        const regs = scripts.find((x) => x.src === `${part}/${rel}`)?.regs?.claude ?? [];
        item('hook', rel, rel, { detail: regs.map((r) => `${r.event}${r.matcher ? `(${r.matcher})` : ''}`).join(' · ') || null });
      } else if (e.type === 'command' && typeof e.event === 'string') {
        item('hook', 'hooks/hooks.json', e.event, { detail: `${typeof e.matcher === 'string' ? `(${e.matcher}) ` : ''}${e.command ?? ''}`, at: ['hooks', i] }, JSON.stringify(e, null, 2));
      }
    }
  }
  const raw = readJson(path.join(pdir, 'raw/claude/hooks/hooks.json'));
  if (isObj(raw) && isObj(raw.hooks)) {
    used.add('raw/claude/hooks/hooks.json');
    for (const [ev, groups] of Object.entries(raw.hooks)) if (Array.isArray(groups)) for (const [i, g] of groups.entries()) {
      const cmds = isObj(g) && Array.isArray(g.hooks) ? g.hooks.map((h: any) => h?.command).filter((c: unknown) => typeof c === 'string') : [];
      item('hook', 'raw/claude/hooks/hooks.json', ev, { detail: `${isObj(g) && typeof g.matcher === 'string' && g.matcher ? `(${g.matcher}) ` : ''}${cmds.join(' ; ')}`, at: ['hooks', ev, i] }, JSON.stringify(g, null, 2));
    }
  }
  for (const rel of files) {
    const c = /^commands\/([^/]+)\/COMMAND\.(ts|js)$/.exec(rel);
    if (!c) continue;
    const built = commands.find((x) => x.src === `${part}/${rel}`);
    item('command', rel, `/${c[1]}`, { description: built?.description || null, detail: built?.argumentHint || null });
    claim(`commands/${c[1]}/`);
  }
  for (const rel of files) {
    const c = /^raw\/claude\/commands\/(.+)\.md$/.exec(rel);
    if (c) item('command', rel, `/${c[1].replaceAll('/', ':')}`, { description: fm(rel).description || null });
  }
  for (const rel of ['.mcp.json', 'raw/claude/.mcp.json']) {
    const j = readJson(path.join(pdir, rel));
    if (!isObj(j)) continue;
    used.add(rel);
    const wrapped = isObj(j.mcpServers);
    for (const [name, def] of Object.entries(wrapped ? j.mcpServers : j)) {
      const t = mcpTransport(def);
      const d = def as Record<string, any>;
      item('mcp', rel, name, { detail: t === 'stdio' ? [d.command, ...(Array.isArray(d.args) ? d.args : [])].join(' ') : t === 'http' ? `http ${d.url}` : t, at: wrapped ? ['mcpServers', name] : [name] }, JSON.stringify(def, null, 2));
    }
  }
  for (const rel of files) {
    const f = /^flows\/([^/]+)\/FLOW\.ya?ml$/.exec(rel);
    if (!f) continue;
    const body = read(rel).toString('utf8');
    if (checkFlow) try { checkFlow(body, path.join(pdir, rel)); } catch (e) { problems.push({ level: 'error', file: `${part}/${rel}`, message: (e as Error).message.replace(`${path.join(pdir, rel)}: `, '') }); }
    const d = /^description:[ \t]*(.+)$/m.exec(body)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2') ?? null;
    item('flow', rel, f[1], { description: d });
  }
  for (const rel of files) {
    const a = /^(?:raw\/claude\/agents\/|flows\/([^/]+)\/agents\/)([^/]+)\.md$/.exec(rel);
    if (!a) continue;
    const f = fm(rel);
    if (!a[1] && (!f.name || !f.description)) warn(rel, 'Claude does not load a subagent without name and description in the front matter');
    item('agent', rel, f.name || a[2], { description: f.description || null, detail: a[1] ? `flow ${a[1]}` : null });
  }
  for (const rel of files) {
    if (used.has(rel)) continue;
    const kind: ItemKind = /^(raw\/claude\/)?bin\//.test(rel) ? 'bin' : rel.startsWith('raw/') ? 'raw' : 'file';
    if (kind === 'bin' && process.platform !== 'win32' && !(fs.statSync(path.join(pdir, rel)).mode & 0o111)) warn(rel, 'not executable: harnesses put bin/ on PATH');
    item(kind, rel, rel.replace(/^(raw\/claude\/)?bin\//, ''));
  }
  items.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));
  return { items, problems };
}

/** ${CLAUDE_PLUGIN_ROOT}/<경로> 가 빌드한 Claude 플러그인 폴더에 없으면 경고 — 명령(플러그인 폴더에 들지 않는다)과 raw/pi 는 보지 않는다 */
function rootRefs(root: string, part: string, plugin: string): InspectProblem[] {
  const out: InspectProblem[] = [];
  const pdir = path.join(root, part);
  for (const rel of walk(pdir)) {
    if (rel.startsWith('commands/') || rel.startsWith('raw/pi/')) continue;
    const b = fs.readFileSync(path.join(pdir, rel));
    if (b.includes(0) || b.length > 1024 * 1024) continue;
    const seen = new Set<string>();
    for (const x of b.toString('utf8').matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^\s"'`)\]}>,;|&]+)/g)) {
      const ref = x[1].replace(/[.:]+$/, '');
      if (!ref || /[$*]/.test(ref) || seen.has(ref)) continue;
      seen.add(ref);
      if (!fs.existsSync(path.join(plugin, ref))) out.push({ level: 'warning', file: `${part}/${rel}`, message: `\${CLAUDE_PLUGIN_ROOT}/${ref} does not exist in the built plugin` });
    }
  }
  return out;
}

/** 사람용 출력 — 내용(text)은 찍지 않는다 */
export function inspectText(r: InspectResult): string {
  const cut = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const where = r.from === 'folder' ? `folder ${r.root}` : `${r.from}${r.source ? `  source ${r.source}` : ''}`;
  const lines = [[r.name, r.version ?? '?', r.grade, where].filter(Boolean).join('  ')];
  if (r.addon) lines.push(`addon of ${r.addon.base} ${r.addon.version}`);
  const width = Math.min(24, Math.max(0, ...r.parts.flatMap((p) => p.items.map((i) => i.name.length))));
  for (const p of r.parts) {
    const tags = [p.required ? 'required' : !p.default ? 'off by default' : null, p.when ? `when ${p.when}` : null, p.addon ? `addon ${p.addon}` : null].filter(Boolean);
    lines.push(`part ${p.name}${tags.length ? ` (${tags.join(', ')})` : ''}`);
    if (!p.items.length && !p.files.length) lines.push('  (empty)');
    for (const f of p.files) lines.push(`  ${'external'.padEnd(11)} ${[typeof f.to === 'string' ? f.to : Object.values(f.to).join(', '), f.platform, f.state, f.url].join('  ')}`);
    for (const i of p.items) lines.push(`  ${i.kind.padEnd(11)} ${[i.name.padEnd(width), i.detail && cut(i.detail, 40), i.description && cut(i.description), i.only && `(${i.only} only)`, i.file, i.variants && `+ ${i.variants.map((v) => path.posix.basename(v.file)).join(', ')}`].filter(Boolean).join('  ')}`);
  }
  if (r.options.length) lines.push(`options  ${r.options.map((o) => `${o.name} ${o.type} ${JSON.stringify(o.default)}${o.label ? ` (${o.label})` : ''}`).join(' · ')}`);
  if (Object.keys(r.env).length) lines.push(`env      ${Object.entries(r.env).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  if (r.addons.length) lines.push(`addons   ${r.addons.map((a) => `${a.name} ${a.version}${a.on ? '' : ` (left out: ${a.why})`}`).join(' · ')}`);
  const n = (level: string) => r.problems.filter((p) => p.level === level).length;
  lines.push(r.problems.length ? `problems  ${n('error')} errors · ${n('warning')} warnings` : 'problems  none');
  for (const p of r.problems) lines.push(`  ${p.level.padEnd(8)} ${p.file ? `${p.file}: ` : ''}${p.message}`);
  for (const [h, l] of Object.entries(r.lost)) if (l.length) lines.push(`lost in ${h}: ${l.join('; ')}`);
  return lines.join('\n');
}
