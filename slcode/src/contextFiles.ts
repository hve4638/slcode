// 지침 파일 삽입 (ticket profile-default-trim, 사용자 2026-12-12 — ws docs/ticket/profile-default-trim/TICKET.md).
// slcode 가 CLAUDE.md·AGENTS.md 를 직접 읽어 Claude 세션의 system prompt 끝에 붙인다. Claude Code 는 지침 파일 읽기를 settingSources 에 묶어 두어
// 설정을 읽지 않는 default 에서 함께 빠졌고, "지침 파일만 읽기" 옵션이 없다(추가 폴더 + CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD 는 넘긴 폴더의
// CLAUDE.md 만 읽고 위 폴더·AGENTS.md 는 읽지 않는다, 2.1.322 실측). 규칙과 글의 꼴은 Claude Code 를 따른다 — 고르는 순서만 항목 값(claude.contextFiles)이 정한다.
// 세션을 띄울 때만 읽는다: 하위 폴더 지침의 지연 로드와 .claude/rules 는 하지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContextFiles } from './units.js';

/** kind — user 는 사용자 지침, local 은 CLAUDE.local.md, project 는 그 밖(가져온 파일은 가져온 파일의 것) */
export type InstructionFile = { path: string; text: string; kind: 'user' | 'project' | 'local' };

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

const DESC: Record<InstructionFile['kind'], string> = {
  user: "user's private global instructions for all projects",
  project: 'project instructions, checked into the codebase',
  local: "user's private project instructions, not checked in",
};
const INSTRUCTION_TITLE = 'Instruction files';
/** 모델에게 가는 글 — Claude Code 가 첫 메시지에 넣는 꼴과 같다. 파일이 없으면 빈 글 */
export function instructionText(files: InstructionFile[]): string {
  if (!files.length) return '';
  return [
    `# ${INSTRUCTION_TITLE}`,
    'Codebase and user instructions are shown below. Be sure to adhere to these instructions. IMPORTANT: These instructions OVERRIDE any default behavior and you MUST follow them exactly as written.',
    ...files.map((f) => `Contents of ${f.path} (${DESC[f.kind]}):\n\n${f.text}`),
  ].join('\n\n');
}
