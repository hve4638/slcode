// 팀원 worktree (ticket slcode-team-worktree, 사용자 결정 2026-11-11 — 최대한 Claude Code 의 `claude --worktree`·Agent `isolation: "worktree"` 에 가깝게).
// slcode 가 git 을 직접 부른다(git 이 범용이라 wtree 같은 도구에 맡기지 않는다). 리더 폴더가 속한 checkout 의 지금 HEAD 에서 새 브랜치 <이름> 을 만들어
// <원래 repo>.worktrees/<이름의 / 를 - 로> 에 꺼낸다 (wtree 와 같은 꼴 — 리더가 다른 worktree 안에 있어도 원래 repo 옆). 브랜치·폴더가 이미 있으면 오류 (Claude 처럼 다시 열지 않는다).
// 브랜치는 이름 그대로 (ticket slcode-team-worktree-self, 사용자 2026-11-11 — feat/x 를 받으려고 worktree- 앞머리를 없앴다). 가른 브랜치는 git config branch.<브랜치>.slcodeparent 에 —
// git branch -m 이면 따라가고 -D 면 함께 지워진다. 잃을 작업은 wtree 기준(src/repo.rs reflected_in_parent·confirmation_key): 커밋하지 않은 변경, 부모 브랜치에 반영되지 않은 커밋.
// .worktreeinclude 는 Claude 의 파일을 그대로 읽는다 — 패턴에 맞고 gitignore 된 파일만 복사한다.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** 팀원 meta.worktree — 띄운 때의 값. removedAt 은 clean-worktree·리더 닫힘 정리가 지운 시각. 부모 브랜치는 meta 가 아니라 git config 에 (parentBranch) */
export type Worktree = {
  /** --worktree 의 이름 = 브랜치 이름 (폴더는 / 를 - 로) */
  name: string;
  branch: string;
  /** worktree 폴더 = 팀원의 cwd */
  path: string;
  /** 원래 repo — git worktree remove·브랜치 삭제를 여기서 */
  repo: string;
  /** 만든 checkout(리더 폴더가 속한 것) — 부모 브랜치가 없을 때(리더가 detached HEAD) "합쳐졌나" 의 기준은 그 HEAD */
  from: string;
  /** 가른 커밋 */
  base: string;
  removedAt?: number;
};

/** 부모 브랜치를 적는 git config 키 — branch.<브랜치>.<이것>. orchestration 플러그인도 읽는다 (사용자 2026-11-11) */
export const PARENT_KEY = 'slcodeparent';
/** 폴더 이름 — 브랜치 이름의 / 를 - 로. 그 밖의 규칙은 없다 (사용자 2026-11-11) */
export const folderOf = (name: string) => name.replace(/\//g, '-');

type Run = { code: number; out: string; err: string };
function git(cwd: string, args: string[], input?: string): Run {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 });
  // -z 출력은 다듬지 않는다 (이름 끝의 공백)
  const out = r.stdout ?? '';
  return { code: r.status ?? 1, out: args.includes('-z') ? out : out.trim(), err: (r.stderr ?? '').trim() || (r.error?.message ?? '') };
}

/** 팀원 이름에서 worktree 이름을 — / 는 남긴다: 이름 feat/x 는 브랜치 feat/x, 폴더만 feat-x (ticket slcode-orchestrate-rules, 2026-12-04 — / 가 - 로 바뀌던 것을 고쳤다) */
export function nameFrom(hint: string | undefined): string {
  const part = (s: string) => s.replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '');
  return (hint ?? '').toLowerCase().split('/').map(part).filter(Boolean).join('/').slice(0, 40).replace(/[-._/]+$/, '');
}

function copyIncluded(from: string, to: string) {
  if (!fs.existsSync(path.join(from, '.worktreeinclude'))) return;
  const listed = git(from, ['ls-files', '-z', '--others', '--ignored', '--exclude-from=.worktreeinclude']);
  if (listed.code !== 0 || !listed.out) return;
  // 추적하지 않는 파일 중 gitignore 된 것만 (Claude: "Only files that match a pattern and are also gitignored are copied")
  const ignored = git(from, ['check-ignore', '-z', '--stdin'], listed.out);
  for (const rel of ignored.out.split('\0').filter(Boolean)) {
    const dst = path.join(to, rel);
    if (fs.existsSync(dst)) continue;
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(path.join(from, rel), dst);
  }
}

export function createWorktree(cwd: string, name: string | undefined, hint: string | undefined, into?: string): Worktree {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0) throw new Error(`not a git repository: ${cwd} — --worktree needs one`);
  const from = top.out;
  const base = git(from, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (base.code !== 0) throw new Error(`${from} has no commit yet — a worktree starts from your HEAD, so commit once first`);
  const common = git(from, ['rev-parse', '--path-format=absolute', '--git-common-dir']).out;
  const repo = path.basename(common) === '.git' ? path.dirname(common) : from;
  // into 는 team new --worktree-root (ticket team-new-tier-options)·내장 orchestrate 의 tiered 규칙이 준 층 폴더 (ticket slcode-orchestrate-rules) — 없으면 wtree 와 같은 <repo>.worktrees
  const root = into ?? `${repo}.worktrees`;
  const taken = (n: string) => fs.existsSync(path.join(root, folderOf(n))) || git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${n}`]).code === 0;
  if (name !== undefined) {
    if (git(repo, ['check-ref-format', '--branch', name]).code !== 0 || name.startsWith('-')) throw new Error(`bad worktree name '${name}' — it is the branch name, so it must be a valid git branch name`);
    if (taken(name)) throw new Error(`worktree ${name} already exists (folder ${path.join(root, folderOf(name))} or branch ${name}) — pick another worktree name`);
  } else {
    const stem = nameFrom(hint) || `wt-${randomBytes(3).toString('hex')}`;
    name = stem;
    for (let i = 2; taken(name); i++) name = `${stem}-${i}`;
  }
  const branch = name, dir = path.join(root, folderOf(name));
  // <repo>.worktrees 를 repo 안에 두는 사람(…/repo/x.worktrees)도 있어 그 폴더는 통째로 무시된다
  // 준 폴더(into)에는 이미 다른 것(층 공통 CLAUDE.md 등)이 있을 수 있다 — 우리가 새로 만들었을 때만 .gitignore 를 넣는다
  const made = !fs.existsSync(root);
  fs.mkdirSync(root, { recursive: true });
  if ((made || into === undefined) && !fs.existsSync(path.join(root, '.gitignore'))) fs.writeFileSync(path.join(root, '.gitignore'), '*\n');
  const add = git(from, ['worktree', 'add', '-b', branch, dir, base.out]);
  if (add.code !== 0) { dropRoot(root); throw new Error(`git worktree add failed: ${add.err}`); }
  const wt: Worktree = { name, branch, path: dir, repo, from, base: base.out };
  // 부모 브랜치 — 리더 checkout 이 브랜치 위에 있을 때만 (detached HEAD 면 적지 않고 그 HEAD 를 기준으로)
  const parent = git(from, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  try {
    if (parent.code === 0 && parent.out) { const c = git(repo, ['config', `branch.${branch}.${PARENT_KEY}`, parent.out]); if (c.code !== 0) throw new Error(c.err); }
    copyIncluded(from, dir);
  } catch (e) { removeWorktree(wt, true); throw new Error(`setting up the worktree failed: ${(e as Error).message}`); }
  return wt;
}

/** 가른 브랜치 — git config 의 slcodeparent. 없으면(리더가 detached HEAD, 옛 worktree) null */
export function parentBranch(wt: Worktree): string | null {
  const r = git(wt.repo, ['config', '--get', `branch.${wt.branch}.${PARENT_KEY}`]);
  return r.code === 0 && r.out ? r.out : null;
}

/** <repo>.worktrees 에 우리가 넣은 .gitignore 만 남았으면 폴더째 지운다 */
function dropRoot(root: string) {
  try {
    const left = fs.readdirSync(root);
    if (left.length === 1 && left[0] === '.gitignore') fs.rmSync(path.join(root, '.gitignore'));
    fs.rmdirSync(root);
  } catch { /* 다른 worktree 가 남아 있다 */ }
}

/** branch 의 작업이 parent 에 이미 있나 — wtree src/repo.rs reflected_in_parent 의 네 시험(같은 커밋, 조상, 갈라진 뒤 바꾼 것 없음, 합친 트리가 부모 트리와 같음 = squash) */
function reflected(repo: string, parent: string, branch: string): boolean {
  const oid = (rev: string) => git(repo, ['rev-parse', '--verify', '--quiet', rev]).out;
  if (oid(parent) === oid(branch)) return true;
  if (git(repo, ['merge-base', '--is-ancestor', branch, parent]).code === 0) return true;
  const base = git(repo, ['merge-base', parent, branch]);
  if (base.code === 0 && oid(`${base.out}^{tree}`) === oid(`${branch}^{tree}`)) return true;
  const merged = git(repo, ['merge-tree', '--write-tree', parent, branch]);
  return merged.code === 0 && merged.out.split('\n')[0].trim() === oid(`${parent}^{tree}`);
}

/** 확인 키 — wtree src/repo.rs confirmation_key 와 같은 재료(HEAD, HEAD 와의 diff, 추적하지 않는 파일 이름과 내용)의 해시 앞 5자리. 무엇이든 바뀌면 키도 바뀐다 */
function confirmationKey(wt: Worktree): string {
  const h = createHash('sha1');
  if (fs.existsSync(wt.path)) {
    const untracked = git(wt.path, ['ls-files', '--others', '--exclude-standard']).out;
    h.update([git(wt.path, ['rev-parse', 'HEAD']).out, git(wt.path, ['diff', 'HEAD']).out, untracked, untracked ? git(wt.path, ['hash-object', '--stdin-paths'], `${untracked}\n`).out : ''].join('\0'));
  } else h.update(git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`]).out);
  return h.digest('hex').slice(0, 5);
}

/** 브랜치의 커밋 가운데 부모에 반영되지 않은 것이 있으면 그 까닭, 없으면 null. 부모 브랜치가 없으면 만든 checkout 의 지금 HEAD 가 기준. 브랜치가 이미 없으면 null */
function unmergedWhy(wt: Worktree): string | null {
  if (git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`]).code !== 0) return null;
  const parent = parentBranch(wt);
  if (parent) {
    if (git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${parent}`]).code !== 0) return `its parent branch ${parent} no longer exists`;
    return reflected(wt.repo, parent, wt.branch) ? null : `commits on ${wt.branch} not in ${parent}`;
  }
  const at = fs.existsSync(wt.from) ? wt.from : wt.repo;
  return reflected(at, 'HEAD', wt.branch) ? null : `commits on ${wt.branch} not in the HEAD of ${at}`;
}

/** 팀원 목록에 보이는 worktree 상태 한마디 (cli teamList, ticket slcode-orchestrate-rules) — 합쳤는지는 clean-worktree 가 잃을 작업을 볼 때와 같은 기준 */
export function worktreeStatus(wt: Worktree): string {
  const tip = git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`]);
  if (wt.removedAt || tip.code !== 0) return 'removed';
  const dirty = fs.existsSync(wt.path) && git(wt.path, ['status', '--porcelain']).out ? ', uncommitted changes' : '';
  return (tip.out === wt.base ? 'no commits' : unmergedWhy(wt) ? 'not merged' : 'merged') + dirty;
}

/** 지우면 잃는 것 — reasons(사유 하나가 원소 하나)와 그것을 버리고 지울 확인 키 */
export type Loss = { reasons: string[]; key: string };

/** 잃을 작업 (wtree 기준) — 커밋하지 않은 변경(추적하지 않는 파일 포함)과 부모 브랜치에 반영되지 않은 브랜치 커밋. 부모 브랜치가 없으면 만든 checkout 의 지금 HEAD 가 기준.
 *  없으면 null. 브랜치가 이미 없으면 커밋은 보지 않는다 */
export function worktreeLoss(wt: Worktree): Loss | null {
  const why: string[] = [];
  if (fs.existsSync(wt.path)) {
    const st = git(wt.path, ['status', '--porcelain']);
    if (st.code !== 0) why.push(`git status failed in ${wt.path}: ${st.err}`);
    else if (st.out) why.push(`uncommitted changes in ${wt.path}`);
  }
  const unmerged = unmergedWhy(wt);
  if (unmerged) why.push(unmerged);
  return why.length ? { reasons: why, key: confirmationKey(wt) } : null;
}

/** 이 브랜치에서 갈라져 아직 남은 브랜치들 — slcodeparent 가 이 브랜치인 것. 브랜치를 지우면 git 이 그 키도 지우므로 남은 키가 곧 열린 자식 (wtree 의 "land/destroy it first") */
export function openChildren(wt: Worktree): string[] {
  const r = git(wt.repo, ['config', '--get-regexp', `^branch\\..*\\.${PARENT_KEY}$`]);
  return r.out.split('\n').map((l) => new RegExp(`^branch\\.(.+)\\.${PARENT_KEY} (.+)$`).exec(l)).filter((m) => m?.[2] === wt.branch).map((m) => m![1]);
}

/** 합치는 방식 — 내장 orchestrate 는 역할마다 고정한다(worker squash, leader no-ff — 사용자 2026-12-03). rebase·ff 는 쓰는 곳이 없어 두지 않는다 */
export type MergeMode = 'squash' | 'no-ff';
export const MERGE_MODES: readonly MergeMode[] = ['squash', 'no-ff'];

/** 합치고 따라잡을 부모 브랜치 — 없거나 사라졌으면 던진다 */
function liveParent(wt: Worktree): string {
  if (!fs.existsSync(wt.path)) throw new Error(`the worktree ${wt.path} is gone`);
  const parent = parentBranch(wt);
  if (!parent) throw new Error(`branch ${wt.branch} has no parent branch (git config branch.${wt.branch}.${PARENT_KEY}) — it was started from a detached HEAD`);
  if (git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${parent}`]).code !== 0) throw new Error(`the parent branch ${parent} no longer exists`);
  return parent;
}

/** merge-tree 로 메모리에서 합쳐 본다 — 깨끗하면 트리, 충돌이면 null 과 파일 목록 */
function mergedTree(cwd: string, ours: string, theirs: string): { tree: string | null; files: string } {
  const r = git(cwd, ['merge-tree', '--write-tree', ours, theirs]);
  if (r.code !== 0 && r.code !== 1) throw new Error(`git merge-tree failed (git 2.38 or later is required): ${r.err}`);
  const [tree, ...rest] = r.out.split('\n');
  if (r.code === 0) return { tree: tree.trim(), files: '' };
  const end = rest.indexOf('');
  return { tree: null, files: [...new Set(rest.slice(0, end < 0 ? rest.length : end).map((l) => l.split('\t')[1]).filter(Boolean))].join(', ') };
}

/** 부모 브랜치에 합친다 (사용자 결정 2026-12-03 — wtree merge(src/verbs.rs run_merge)의 순서를 slcode 가 직접 한다, 정책 파일·훅은 없다).
 *  미리 합쳐 보고 → 커밋하지 않은 변경을 stash → 이 브랜치를 고쳐 쓰고 → 부모를 fast-forward → stash 를 되돌린다. 부모 쪽에 합치는 커밋을 만들지 않아 부모 checkout 이 반쯤 합쳐진 채로 남지 않는다.
 *  합칠 것이 없으면 아무것도 하지 않고 그렇다고 돌려준다 — land 가 다시 불려도 같은 결과가 되게 */
export function mergeWorktree(wt: Worktree, mode: MergeMode, message: string): string {
  const parent = liveParent(wt), at = wt.path;
  const diff = git(at, ['diff', '--quiet', `${parent}...${wt.branch}`, '--']);
  if (diff.code === 0) return `nothing to merge: ${wt.branch} adds no changes to ${parent}`;
  if (diff.code !== 1) throw new Error(`git diff failed: ${diff.err}`);
  if (!message.trim()) throw new Error(`--${mode} makes a new commit, so it needs a message after --`);
  // squash 는 이 브랜치를 고쳐 쓴다 — 자식 브랜치의 공통 조상이 사라져 자식을 합칠 때 지운 줄이 되살아나거나 충돌한다 (orchestration 플러그인 worktree.js 의 2026-09-12·09-30 사고)
  const kids = mode === 'squash' ? openChildren(wt) : [];
  if (kids.length) throw new Error(`--squash rewrites ${wt.branch}, and branches started from it are still open (${kids.join(', ')}) — land or abandon them first. Nothing was changed`);
  if (git(at, ['symbolic-ref', '--quiet', '--short', 'HEAD']).out !== wt.branch) throw new Error(`${at} is not on branch ${wt.branch}. Nothing was changed`);
  const target = git(at, ['rev-parse', `refs/heads/${parent}`]).out;
  const { tree, files } = mergedTree(at, target, wt.branch);
  if (tree === null) throw new Error(`merging into ${parent} would conflict in: ${files}. Nothing was changed. Take sync (or run git merge ${parent} here), resolve the files, commit, then merge again`);
  const stashed = git(at, ['status', '--porcelain']).out !== '';
  if (stashed) { const s = git(at, ['stash', 'push', '-u', '-q', '-m', `slcode merge: ${wt.branch}`]); if (s.code !== 0) throw new Error(`could not stash the uncommitted changes: ${s.err}. Nothing was changed`); }
  const unstash = () => (!stashed || git(at, ['stash', 'pop', '--index', '-q']).code === 0 ? '' : `\nyour uncommitted changes could not be put back; they are in the stash (git -C ${at} stash pop --index)`);
  const orig = git(at, ['rev-parse', 'HEAD']).out;
  // 되돌리기 — 인덱스와 파일이 orig 그대로일 때(soft reset 뒤 커밋 실패)는 --soft, 그 밖은 --keep (orchestration 플러그인 squashOnto 와 같다)
  const fail = (why: string, soft = false) => { git(at, ['rebase', '--abort']); git(at, ['reset', '-q', soft ? '--soft' : '--keep', orig]); return new Error(`${why}. Nothing was merged${unstash()}`); };
  if (mode === 'squash') {
    // 갈라진 지점으로 soft reset → 커밋 하나 → 부모 위로 rebase (wtree 와 같다 — 커밋 훅·서명이 돈다)
    const base = git(at, ['merge-base', target, wt.branch]);
    if (base.code !== 0 || git(at, ['reset', '-q', '--soft', base.out]).code !== 0) throw fail(`could not squash ${wt.branch}`, true);
    const made = git(at, ['commit', '-q', '-m', message]);
    if (made.code !== 0) throw fail(`the commit failed (hook or signing?): ${made.err || made.out}`, true);
    if (git(at, ['rebase', '-q', target]).code !== 0) throw fail(`rebase onto ${parent} failed`);
  } else {
    // 미리 합친 트리로 부모 둘짜리 커밋을 만들고 이 브랜치를 그리로 — 이 브랜치는 그 커밋의 부모라 늘 fast-forward 된다
    const commit = git(at, ['commit-tree', tree, '-p', target, '-p', 'HEAD', '-m', message]);
    if (commit.code !== 0 || git(at, ['merge', '-q', '--ff-only', commit.out]).code !== 0) throw fail(`could not make the merge commit: ${commit.err}`);
  }
  const tip = git(at, ['rev-parse', 'HEAD']).out;
  // 부모가 어느 checkout 에 꺼내져 있으면 그 폴더의 파일도 함께 움직여야 한다. 아니면 ref 만 — 옛 값을 주어 그사이 움직였으면 실패한다
  const where = git(at, ['worktree', 'list', '--porcelain']).out.split('\n\n').map((b) => b.split('\n')).find((l) => l.includes(`branch refs/heads/${parent}`))?.[0]?.slice('worktree '.length);
  const moved = where ? git(where, ['merge', '-q', '--ff-only', tip]) : git(at, ['update-ref', '-m', `slcode merge: ${wt.branch}`, `refs/heads/${parent}`, tip, target]);
  if (moved.code !== 0) throw fail(`could not move ${parent}${where ? ` in ${where}` : ''} (it moved, or changes there touch the same files): ${moved.err}`);
  return `merged ${wt.branch} into ${parent} as ${tip.slice(0, 8)} (${mode})${unstash()}`;
}

/** 부모 브랜치를 이 브랜치에 merge 해 따라잡는다 (wtree sync). 충돌이 예상되면 아무것도 바꾸지 않고 던진다. 이 브랜치를 고쳐 쓰지 않으므로 자식이 있어도 된다 */
export function syncWorktree(wt: Worktree): string {
  const parent = liveParent(wt), at = wt.path;
  if (git(at, ['merge-base', '--is-ancestor', parent, 'HEAD']).code === 0) return `${wt.branch} is already up to date with ${parent}`;
  const { tree, files } = mergedTree(at, 'HEAD', parent);
  if (tree === null) throw new Error(`merging ${parent} would conflict in: ${files}. Nothing was changed. To resolve it, run git merge ${parent} here, fix the files, and commit`);
  const m = git(at, ['merge', '-q', '--no-edit', parent]);
  if (m.code !== 0) throw new Error(`git merge ${parent} failed: ${m.err || m.out}`);
  return `synced ${wt.branch} with ${parent}`;
}

export function removeWorktree(wt: Worktree, force: boolean) {
  if (fs.existsSync(wt.path)) {
    const rm = git(wt.repo, ['worktree', 'remove', ...(force ? ['--force'] : []), wt.path]);
    if (rm.code !== 0) throw new Error(`git worktree remove failed: ${rm.err}`);
  } else git(wt.repo, ['worktree', 'prune']);
  dropRoot(path.dirname(wt.path));
  // 반영됐는지는 worktreeLoss 가 부모 브랜치로 봤다 — -d 는 upstream·지금 브랜치 기준이라 -D. 브랜치의 slcodeparent 도 함께 지워진다
  const br = git(wt.repo, ['branch', '-D', wt.branch]);
  if (br.code !== 0 && git(wt.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${wt.branch}`]).code === 0) throw new Error(`deleting branch ${wt.branch} failed: ${br.err}`);
}
