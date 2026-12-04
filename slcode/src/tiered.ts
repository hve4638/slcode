// 내장 orchestrate 의 3단계 규칙 (ticket slcode-orchestrate-rules, 사용자 결정 2026-12-04) — orchestrator → 층 leader → worker 구조를 `.slcode/orchestrate/tiered.yaml` 에 적는다.
// 고급 선택 사항이다: 파일이나 그 repo 의 항목이 없으면 orchestrate 는 2단계 범용 구조 그대로 돈다. 읽는 곳은 `slcode orchestrate new`·`merge` 뿐 — `slcode team new` 는 이 파일을 모른다.
// 찾는 곳은 그 repo 의 본 checkout 폴더에서 위로 올라가며 처음 만난 파일 하나. 꼴과 칸은 slcode/docs/orchestrate.md.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { MERGE_MODES, parentBranch, type MergeMode, type Worktree } from './worktree.js';

export const TIERED_FILE = path.join('.slcode', 'orchestrate', 'tiered.yaml');
export type Role = 'leader' | 'worker';
type RepoRules = { leader?: { branch: string; folder: string }; worker?: { names: string[] }; mergeIn: [string, MergeMode][]; include: string[] };
/** root 는 파일이 든 .slcode 의 부모 폴더 — 파일 안의 경로는 모두 이 폴더 기준. repos 의 키는 본 checkout 의 절대 경로 */
export type Tiered = { file: string; root: string; repos: Record<string, RepoRules> };
/** 팀원 하나를 띄울 때 규칙이 정한 것 — root 는 새 worktree 를 둘 폴더, standing 은 오래 사는 층 leader, instructions 는 붙일 지침 글 */
export type TierPlan = { file: string; root?: string; standing: boolean; instructions: string };
type Slots = Record<string, string>;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export function parseTiered(text: string, file: string): Tiered {
  const bad = (why: string): never => { throw new Error(`${file}: ${why}`); };
  let doc: unknown;
  // 대괄호 목록 안의 {이름} 은 YAML 이 매핑으로 읽는다 — 흔한 실수라 고칠 길을 붙인다
  try { doc = parse(text); } catch (e) { bad(`not valid YAML: ${(e as Error).message.split('\n')[0]}${text.includes('{') ? " (inside [ ], quote a value that has { }: ['docs/{lane}.md'])" : ''}`); }
  const only = (o: Obj, keys: string[], where: string) => { for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${where}: unknown field '${k}' (${keys.join(', ')})`); };
  if (!isObj(doc) || !isObj(doc.repos)) bad('the file must be a mapping with repos');
  only(doc as Obj, ['repos'], 'top level');
  const root = path.dirname(path.dirname(path.dirname(file)));
  const texts = (v: unknown, where: string): string[] => {
    if (!Array.isArray(v) || !v.length || v.some((x) => typeof x !== 'string' || !x.trim())) bad(`${where} must be a list of text`);
    return (v as string[]).map((x) => x.trim());
  };
  const repos: Record<string, RepoRules> = {};
  for (const [key, raw] of Object.entries((doc as Obj).repos as Obj)) {
    const at = `repos ${key}`;
    if (!isObj(raw)) bad(`${at}: must be a mapping`);
    const r = raw as Obj;
    only(r, ['leader', 'worker', 'merge-in', 'include'], at);
    const rules: RepoRules = { mergeIn: [], include: r.include === undefined ? [] : texts(r.include, `${at} include`) };
    if (r.leader !== undefined) {
      if (!isObj(r.leader)) bad(`${at} leader: must be { branch, folder }`);
      only(r.leader as Obj, ['branch', 'folder'], `${at} leader`);
      const { branch, folder } = r.leader as Obj;
      if (typeof branch !== 'string' || !branch.trim()) bad(`${at} leader: branch must be text (the branch name of a lane leader, like dev/{lane})`);
      if (typeof folder !== 'string' || !folder.trim()) bad(`${at} leader: folder must be text (where a leader's worktree and its workers' worktrees go)`);
      rules.leader = { branch: (branch as string).trim(), folder: (folder as string).trim() };
      if (fill(rules.leader.folder, matchSlots(rules.leader.branch)) === null) bad(`${at} leader: folder uses a {name} that branch does not capture`);
    }
    if (r.worker !== undefined) {
      if (!isObj(r.worker)) bad(`${at} worker: must be { names }`);
      only(r.worker as Obj, ['names'], `${at} worker`);
      rules.worker = { names: texts((r.worker as Obj).names, `${at} worker names`) };
    }
    if (r['merge-in'] !== undefined) {
      if (!isObj(r['merge-in'])) bad(`${at} merge-in: must map branch patterns to ${MERGE_MODES.join(' or ')}`);
      for (const [pattern, mode] of Object.entries(r['merge-in'] as Obj)) {
        if (!(MERGE_MODES as readonly unknown[]).includes(mode)) bad(`${at} merge-in ${pattern}: must be ${MERGE_MODES.join(' or ')}`);
        rules.mergeIn.push([pattern, mode as MergeMode]);
      }
    }
    repos[real(path.resolve(root, key))] = rules;
  }
  return { file, root, repos };
}

export function findTiered(from: string): Tiered | null {
  for (let d = path.resolve(from); ; d = path.dirname(d)) {
    const file = path.join(d, TIERED_FILE);
    if (fs.existsSync(file)) return parseTiered(fs.readFileSync(file, 'utf8'), file);
    if (path.dirname(d) === d) return null;
  }
}

/** `*` 는 한 글자 이상, `{이름}` 은 `/` 가 없는 한 글자 이상을 잡는다 (wtree 의 name-allow `dev/{lane}` 과 같다) */
export function matchName(pattern: string, name: string): Slots | null {
  const keys: string[] = [];
  const re = pattern.replace(/\{([a-z][a-z0-9_]*)\}|\*|[^{*]+|[{]/g, (part, slot: string | undefined) => {
    if (slot) { keys.push(slot); return '([^/]+)'; }
    return part === '*' ? '.+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  const m = new RegExp(`^${re}$`).exec(name);
  return m && Object.fromEntries(keys.map((k, i) => [k, m[i + 1]]));
}

/** 꼴이 잡는 이름들 — 값은 비운다 (folder 가 branch 에 없는 이름을 쓰는지 볼 때) */
const matchSlots = (pattern: string): Slots => Object.fromEntries([...pattern.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((m) => [m[1], '']));

function fill(template: string, slots: Slots): string | null {
  let missing = false;
  const out = template.replace(/\{([a-z][a-z0-9_]*)\}/g, (_, k: string) => { if (!Object.hasOwn(slots, k)) missing = true; return slots[k] ?? ''; });
  return missing ? null : out;
}

function rulesOf(checkout: string): { tiered: Tiered; rules: RepoRules } | null {
  const r = spawnSync('git', ['-C', checkout, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const common = r.stdout.trim(), repo = real(path.basename(common) === '.git' ? path.dirname(common) : checkout);
  const tiered = findTiered(repo), rules = tiered?.repos[repo];
  return tiered && rules ? { tiered, rules } : null;
}

export function planTeammate(role: Role, from: string, branch?: string): TierPlan | null {
  const found = rulesOf(from);
  if (!found) return null;
  const { tiered, rules } = found, firstMatch = (names: string[], name: string) => names.map((p) => matchName(p, name)).find(Boolean) ?? null;
  const allowed = (names: string[]) => `${names.join(', ')} (${tiered.file})`;
  let lane: Slots | null = null;
  if (branch !== undefined && role === 'leader') {
    if (rules.leader && !(lane = matchName(rules.leader.branch, branch))) throw new Error(`a leader's branch here must be named like ${allowed([rules.leader.branch])}, not '${branch}'`);
  } else {
    if (branch !== undefined && rules.worker && !firstMatch(rules.worker.names, branch)) throw new Error(`a worker's branch here must be named like ${allowed(rules.worker.names)}, not '${branch}'`);
    const on = spawnSync('git', ['-C', from, 'symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    if (rules.leader && on) lane = matchName(rules.leader.branch, on);
  }
  const folder = lane && rules.leader ? fill(rules.leader.folder, lane) : null;
  const texts: string[] = [];
  for (const inc of rules.include) {
    const rel = fill(inc, lane ?? {});
    if (rel === null) continue; // 층 밖의 팀원 — 층 이름이 든 지침은 붙이지 않는다
    const file = path.resolve(tiered.root, rel);
    // {이름} 이 든 항목은 그 파일이 있는 층에만 붙는다 (지침 파일이 없는 층도 있다). 이름 없는 항목의 파일이 없으면 오타다
    if (!fs.existsSync(file)) { if (rel !== inc) continue; throw new Error(`${tiered.file}: include ${inc} points to ${file}, which does not exist`); }
    texts.push(`Contents of ${file}:\n\n${fs.readFileSync(file, 'utf8').trim()}`);
  }
  return { file: tiered.file, ...(branch !== undefined && folder ? { root: path.resolve(tiered.root, folder) } : {}), standing: role === 'leader' && !!lane, instructions: texts.join('\n\n') };
}

export function mergeMode(role: Role, wt: Worktree): MergeMode {
  const parent = parentBranch(wt), found = parent ? rulesOf(wt.repo) : null;
  return found?.rules.mergeIn.find(([pattern]) => matchName(pattern, parent!))?.[1] ?? (role === 'worker' ? 'squash' : 'no-ff');
}
