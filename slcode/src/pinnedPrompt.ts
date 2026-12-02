// 프롬프트 고정 (ticket slcode-session-config-session-tab 2차, 사용자 2026-12-02 B안) — Claude Code 가 판을 올려 기본 프롬프트 글을 바꿔도 세션은 받아 둔 글을 쓴다.
// 세션 폴더의 pinned-prompt.json 에 Claude Code 가 이 세션에 보내는 글(promptCapture.captureOriginal)을 두고, 띄울 때 그 글을 직접 넘긴다(프롬프트 판과 같은 길: promptOption + append 플래그).
// 세션마다 다른 값은 자리표시로 저장하고(promptLibrary.filler) 띄울 때 지금 값으로 바꾼다. 세션을 지우면 폴더와 함께 지워진다.
// basis 는 받을 때 글을 바꾸는 slcode 쪽 값(세션 구성 항목의 env·설정·로드, 모델)의 지문 — 사용자가 그 값을 바꾸면 받아 둔 글을 쓰지 않고 다시 받는다.
// 글을 직접 넘기면 Claude Code 가 첫 메시지의 git 상태를 빼므로 같은 꼴의 글을 slcode 가 끝에 붙인다 (사용자 2026-12-02).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Capture } from './promptCapture.js';
import { filler } from './promptLibrary.js';
import type { Norm } from './systemPrompt.js';
import { dropSections } from './units.js';

export const PINNED_FILE = 'pinned-prompt.json';
export type Pinned = { fetchedAt: number; basis: string; identity: string; blocks: string[]; tail: string };

export const pinBasis = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

export function readPinned(dir: string): Pinned | null {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, PINNED_FILE), 'utf8')) as Pinned;
    return Array.isArray(p.blocks) && typeof p.basis === 'string' ? p : null;
  } catch { return null; }
}

export function writePinned(dir: string, cap: Capture, basis: string, norm: Norm): void {
  const file = path.join(dir, PINNED_FILE), tmp = `${file}.${process.pid}.tmp`;
  const p: Pinned = { fetchedAt: Date.now(), basis, identity: norm(cap.identity), blocks: cap.blocks.map(norm), tail: norm(cap.tail) };
  fs.writeFileSync(tmp, JSON.stringify(p), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** 보낼 배열 블록 글 — cuts 의 '# <제목>' 절을 빼고 자리표시를 채운 뒤, git 상태를 마지막 블록 끝에 */
export function pinnedBlocks(p: Pinned, cuts: readonly string[], at: { configDir: string; cwd: string; home: string }, git: string | null): string[] {
  const fill = filler(at);
  const out = p.blocks.map((b) => fill(dropSections(b, cuts)));
  if (git) out[out.length - 1] = `${out[out.length - 1]}\n\n${git}`;
  return out;
}

const run = (cwd: string, args: string[]): string | null => {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trimEnd(); } catch { return null; }
};
/** Claude Code 의 gitStatus 와 같은 꼴 (2.1.322 의 첫 메시지 글) — git 저장소가 아니면 null */
export function gitStatusText(cwd: string): string | null {
  const branch = run(cwd, ['branch', '--show-current']);
  if (branch === null) return null;
  const main = run(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])?.replace(/^origin\//, '')
    ?? (run(cwd, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']) !== null ? 'main' : 'master');
  const user = run(cwd, ['config', 'user.name']);
  let status = run(cwd, ['--no-optional-locks', 'status', '--short']) ?? '';
  if (status.length > 2000) status = `${status.slice(0, 2000)}\n... (truncated because it exceeds 2k characters. If you need more information, run "git status" using BashTool)`;
  const log = run(cwd, ['--no-optional-locks', 'log', '--oneline', '-n', '5']) ?? '';
  return [
    'gitStatus: This is the git status at the start of the conversation. Note that this status is a snapshot in time, and will not update during the conversation.',
    `Current branch: ${branch}`, `Main branch (you will usually use this for PRs): ${main}`, ...(user ? [`Git user: ${user}`] : []),
    `Status:\n${status || '(clean)'}`, `Recent commits:\n${log}`,
  ].join('\n\n');
}
