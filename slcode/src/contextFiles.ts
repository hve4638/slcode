// 지침 파일 삽입 (ticket profile-default-trim, 사용자 2026-12-12 — ws docs/ticket/profile-default-trim/TICKET.md).
// slcode 가 CLAUDE.md·AGENTS.md 를 직접 읽어 Claude 세션의 대화 맥락(system-reminder 자리)에 싣는다 — system prompt 에 두면 저장소가 쓴 글이 운영자 권위를 얻는다
// (ticket instructions-as-reminder, 사용자 2026-12-12). 고른 파일의 글을 세션 폴더의 CLAUDE.md 하나로 써 Claude Code 가 직접 읽게 한다(instructionDir). Claude Code 는 지침 파일 읽기를 settingSources 에 묶어 두어
// 설정을 읽지 않는 default 에서 함께 빠졌고, "지침 파일만 읽기" 옵션이 없다(추가 폴더 + CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD 는 넘긴 폴더의
// CLAUDE.md 만 읽고 위 폴더·AGENTS.md 는 읽지 않는다, 2.1.322 실측). 규칙과 글의 꼴은 Claude Code 를 따른다 — 고르는 순서만 항목 값(claude.contextFiles)이 정한다.
// 세션을 띄울 때만 읽는다: 하위 폴더 지침의 지연 로드와 .claude/rules 는 하지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContextFiles } from './units.js';
import type { ExtraFile } from './protocol.js';

/** kind — user 는 사용자 지침, local 은 CLAUDE.local.md, extra 는 추가 지침 파일(slcode.extraContextFiles), project 는 그 밖(가져온 파일은 가져온 파일의 것) */
export type InstructionFile = { path: string; text: string; kind: 'user' | 'project' | 'local' | 'extra' };

const CLAUDE_NAMES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md'];
const AGENTS_NAMES = ['AGENTS.md', '.claude/AGENTS.md'];
const MAX_DEPTH = 4; // Claude Code 의 import 단계

const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const inside = (p: string, root: string) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** 작업 폴더에서 위로 — 파일시스템 루트는 빼고(Claude Code 와 같다), 위 폴더부터 */
function ancestors(cwd: string): string[] {
  const out: string[] = [];
  for (let d = path.resolve(cwd); path.dirname(d) !== d; d = path.dirname(d)) out.unshift(d);
  return out;
}

/** 코드 울타리 밖의 블록 HTML 주석(줄 전체)을 뺀다 — Claude Code 가 모델에 넘기기 전에 빼는 것 */
function stripComments(text: string): string {
  return text.split(/(^```[\s\S]*?^```[^\n]*$)/m).map((part, i) => (i % 2 ? part : part.replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*(?:\r?\n|$)/gm, ''))).join('');
}

/** `@경로` import — 코드 울타리·백틱 안은 건너뛰고, 공백은 백슬래시로. 따옴표로 감싼 것은 import 가 아니다 */
function importsOf(text: string): string[] {
  const out: string[] = [];
  const body = text.replace(/^```[\s\S]*?^```[^\n]*$/gm, '').replace(/`[^`\n]*`/g, '');
  for (const m of body.matchAll(/(?:^|\s)@((?:\\ |[^\s"'`])+)/g)) out.push(m[1].replace(/\\ /g, ' '));
  return out;
}

/** 파일 하나와 그 import — seen 은 이미 실은 실제 경로, root 가 있으면 그 폴더 아래의 import 만 따른다 */
function load(file: string, kind: InstructionFile['kind'], root: string | null, seen: Set<string>, out: InstructionFile[], depth = 0) {
  const r = real(file);
  if (seen.has(r)) return;
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return; }
  if (raw.includes('\0')) return;
  seen.add(r);
  const text = stripComments(raw).trim();
  if (text) out.push({ path: file, text, kind });
  if (depth >= MAX_DEPTH) return;
  for (const imp of importsOf(raw)) {
    const p = imp.startsWith('~/') ? path.join(os.homedir(), imp.slice(2)) : path.resolve(path.dirname(file), imp);
    if (!isFile(p) || (root && !inside(real(p), root))) continue;
    load(p, kind === 'local' ? 'project' : kind, root, seen, out, depth + 1);
  }
}

/** 실을 파일을 실을 순서대로 — user 면 <configDir>/CLAUDE.md 를 맨 앞에. 그 뒤 위 폴더부터 작업 폴더까지 mode 가 고른 파일들 */
export function instructionFiles(mode: ContextFiles | null, cwd: string, configDir: string, user: boolean): InstructionFile[] {
  const out: InstructionFile[] = [], seen = new Set<string>();
  if (user) load(path.join(configDir, 'CLAUDE.md'), 'user', null, seen, out);
  if (!mode || mode === 'off') return out;
  // 조상의 .claude 가 사용자 설정 폴더면 그 안은 사용자 것이라 프로젝트 지침으로 싣지 않는다
  const dirs = ancestors(cwd);
  const at = (d: string, names: string[]) => names.filter((n) => !(n.startsWith('.claude/') && real(path.join(d, '.claude')) === real(configDir))).map((n) => path.join(d, n)).filter(isFile);
  const claude = dirs.flatMap((d) => at(d, CLAUDE_NAMES)), agents = dirs.flatMap((d) => at(d, AGENTS_NAMES));
  const files = mode === 'both' ? dirs.flatMap((d) => [...at(d, CLAUDE_NAMES), ...at(d, AGENTS_NAMES)])
    : mode === 'claude-first' ? (claude.length ? claude : agents) : (agents.length ? agents : claude);
  for (const f of files) {
    // import 는 그 파일이 든 폴더(.claude/ 안이면 그 위) 아래만 — 저장소에 올린 파일이 홈의 파일을 끌어오지 못하게
    const dir = path.dirname(f), root = real(path.basename(dir) === '.claude' ? path.dirname(dir) : dir);
    load(f, path.basename(f) === 'CLAUDE.local.md' ? 'local' : 'project', root, seen, out);
  }
  return out;
}

/** Git worktree의 .git 파일도 경계다. Git 밖에서는 작업 폴더 바깥을 검색하지 않는다. */
function projectRoot(cwd: string): string {
  return ancestors(cwd).reverse().find((d) => fs.existsSync(path.join(d, '.git'))) ?? path.resolve(cwd);
}

/** slcode 자동 지침은 명시적 추가 지침보다 먼저, 기존 지침과 같은 권한으로 싣는다. */
export function slcodeFiles(cwd: string, home: string, known: string[]): InstructionFile[] {
  const seen = new Set(known.filter(isFile).map(real)), files: InstructionFile[] = [];
  const global = path.resolve(home, '.slcode/AGENTS.md');
  if (isFile(global)) load(global, 'user', null, seen, files);
  const root = projectRoot(cwd), project = path.join(root, '.slcode/AGENTS.md');
  if (isFile(project) && inside(real(project), real(root))) load(project, 'project', real(root), seen, files);
  return files;
}

const DESC: Record<InstructionFile['kind'], string> = {
  user: "user's private global instructions for all projects",
  extra: "additional instructions the user chose to load",
  project: 'project instructions, checked into the codebase',
  local: "user's private project instructions, not checked in",
};
/** 추가 지침 파일의 결과 — text 는 이 항목이 더하는 글(instructionText), report 는 줄마다 */
export type ExtraLoad = { files: InstructionFile[]; text: string; report: ExtraFile[] };

/** 추가 지침 파일 (ticket custom-context-files, 사용자 2026-12-12) — 한 줄에 경로 하나. ~ 는 home(세션 env 의 HOME), 상대 경로는 작업 폴더 기준, 글롭은 없다. 빈 줄·# 로 시작하는 줄은 건너뛴다.
 *  같은 파일(실제 경로)은 한 번만 — known 은 이미 실은 파일과 하네스가 스스로 읽는 파일. import 는 사용자 지침처럼 다 따른다(사용자가 고른 파일이다) */
export function extraFiles(text: string, cwd: string, home: string, known: string[]): ExtraLoad {
  const seen = new Set(known.filter(isFile).map(real)), files: InstructionFile[] = [], report: ExtraFile[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const p = line === '~' || line.startsWith('~/') ? path.join(home, line.slice(1)) : path.resolve(cwd, line);
    if (!isFile(p)) { report.push({ line, path: p, state: 'missing' }); continue; }
    if (seen.has(real(p))) { report.push({ line, path: p, state: 'duplicate' }); continue; }
    const n = files.length;
    load(p, 'extra', null, seen, files);
    // 읽지 못했거나 글이 비었으면 실린 것이 없다 — 읽지 못한 파일은 찾지 못함으로
    report.push({ line, path: p, state: files.length > n || seen.has(real(p)) ? 'loaded' : 'missing' });
  }
  return { files, text: instructionText(files), report };
}

/** Codex 가 스스로 읽는 지침 파일 — <CODEX_HOME>/AGENTS.override.md·AGENTS.md 와 작업 폴더·그 위 폴더의 AGENTS.override.md·AGENTS.md. 추가 지침 파일의 중복 견주기용 */
export function codexReads(cwd: string, codexHome: string): string[] {
  const names = ['AGENTS.override.md', 'AGENTS.md'];
  return [...names.map((n) => path.join(codexHome, n)), ...ancestors(cwd).flatMap((d) => names.map((n) => path.join(d, n)))];
}

/** Codex는 전역과 프로젝트 글을 합쳐 경로 없이 기록한다. 기본 규칙으로 전체를 재현해도 경로는 추정이다. */
export function codexOrigins(text: string, cwd: string, home: string): InstructionFile[] {
  const root = projectRoot(cwd);
  function first(dir: string, kind: 'user' | 'project'): InstructionFile[] {
    for (const name of ['AGENTS.override.md', 'AGENTS.md']) {
      const file = path.join(dir, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > Buffer.byteLength(text) + 1024 || !inside(real(file), real(kind === 'user' ? home : root))) return [];
        const body = fs.readFileSync(file, 'utf8').trim();
        if (body) return [{ path: file, text: body, kind }];
      } catch { /* 다음 후보 */ }
    }
    return [];
  }
  const user = first(home, 'user');
  const project = ancestors(cwd).filter((d) => inside(d, root)).flatMap((d) => first(d, 'project'));
  // 파일 사이의 빈 줄 수만 다를 수 있다. 본문 안의 공백은 원문과 정확히 일치해야 한다.
  let left = text.trim();
  const files = [...user, ...project];
  for (const [i, file] of files.entries()) {
    if (i) {
      const separator = user.length && i === 1 ? /^\n{2,}--- project-doc ---\n{2,}/ : /^\n{2,}/;
      if (!separator.test(left)) return [];
      left = left.replace(separator, '');
    }
    if (!left.startsWith(file.text)) return [];
    left = left.slice(file.text.length);
  }
  return left ? [] : files;
}

const INSTRUCTION_TITLE = 'Instruction files';
/** 머리말을 붙인 글 — Claude Code 가 첫 메시지의 system-reminder 에 넣는 꼴과 같다. Codex 에 넣는 글(추가 지침 파일)이 이것이다. 파일이 없으면 빈 글 */
export function instructionText(files: InstructionFile[]): string {
  if (!files.length) return '';
  return [
    `# ${INSTRUCTION_TITLE}`,
    'Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.',
    instructionBody(files),
  ].join('\n\n');
}

/** Claude 세션에 넘기는 지침 파일의 글 — 파일마다 "Contents of <경로> (<설명>):" 와 글. 머리말은 Claude Code 가 붙인다(instructionDir). 파일이 없으면 빈 글 */
export function instructionBody(files: InstructionFile[]): string {
  return files.map((f) => `Contents of ${f.path} (${DESC[f.kind]}):\n\n${f.text}`).join('\n\n');
}

/** Claude Code 가 직접 읽게 둘 지침 파일 (ticket instructions-as-reminder, 사용자 2026-12-13 "바꾸자") — <세션 폴더>/context/CLAUDE.md 에 body 를 쓰고 그 폴더를 돌려준다.
 *  세션은 이 폴더를 추가 폴더로 넘기고 CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 을 켠다 — Claude Code 가 자기 CLAUDE.md 처럼 첫 메시지 맥락에 싣고,
 *  대화 기록에 남기며, resume 때 글이 같으면 다시 넣지 않고 바뀌었으면 새 글을 더하고, 압축 뒤 다시 싣고, 서브에이전트에도 준다(SDK 0.3.322 실측, 일반 Claude Code 와 같다).
 *  글이 없으면 파일을 지우고 null. 같은 글이면 다시 쓰지 않는다 */
export function instructionDir(sessionDir: string, body: string): string | null {
  const dir = path.join(sessionDir, 'context'), file = path.join(dir, 'CLAUDE.md');
  if (!body) { try { fs.rmSync(file); } catch { /* 없으면 그만 */ } return null; }
  let old: string | null = null;
  try { old = fs.readFileSync(file, 'utf8'); } catch { /* 처음 */ }
  if (old !== body) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, body); }
  return dir;
}
