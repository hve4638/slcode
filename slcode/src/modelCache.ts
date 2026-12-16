// 벤더별 마지막 모델 목록 (ticket slcode-model-switch-wait, 사용자 결정 2026-11-29) — 모델 메뉴의 벤더 토글이 새 벤더가 뜨기 전에 그 목록을 곧바로 그린다.
// 상태 폴더의 models.json 하나: { <vendor>: { <로그인 설정 폴더>: { at, models } } }. 로그인 설정 폴더(CLAUDE_CONFIG_DIR·CODEX_HOME·~/.gemini)가 다르면 따로 —
// 계정마다 목록이 다르다 (Claude 는 API 키 5개, 구독 로그인 14개 실측). 기한은 1시간(MODELS_TTL_MS, ticket model-cache-stale 사용자 2026-12-16): 지난 목록도 그리되
// 새 세션이 뒤에서 다시 받아 덮어쓴다. 벤더를 업데이트한 직후처럼 기다릴 수 없으면 모델 메뉴의 ↻ (session.refreshModels) 가 곧바로 다시 받는다
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FILES, type Vendor } from './protocol.js';
import type { ModelsResult } from './base.js';
import { claudeModelList } from './session.js';
import { codexModelList } from './codex.js';

export type CachedModel = ModelsResult['models'][number];
type Entry = { at: number; models: CachedModel[] };
type Cache = Partial<Record<Vendor, Record<string, Entry>>>;

const VENDORS: Vendor[] = ['claude', 'codex', 'antigravity'];
/** 기억한 목록의 기한 — 지나면 다음 새 세션이 뒤에서 다시 받는다 (ticket model-cache-stale, 사용자 2026-12-16) */
export const MODELS_TTL_MS = 60 * 60 * 1000;
const fileOf = (dir: string) => path.join(dir, FILES.models);

/** 그 벤더가 로그인 정보를 읽는 폴더 — 벤더 자식 프로세스의 env 로 정한다 */
export function loginDir(vendor: Vendor, env: NodeJS.ProcessEnv): string {
  const home = env.HOME || os.homedir();
  if (vendor === 'codex') return env.CODEX_HOME || path.join(home, '.codex');
  if (vendor === 'antigravity') return path.join(home, '.gemini');
  return env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
}

function read(dir: string): Cache {
  try { const c = JSON.parse(fs.readFileSync(fileOf(dir), 'utf8')); return c && typeof c === 'object' ? c : {}; } catch { return {}; }
}

/** except 를 뺀 벤더들의 마지막 목록 — 이 env 의 로그인 폴더 것만, 없으면 그 벤더는 빠진다 */
export function cachedModels(dir: string, env: NodeJS.ProcessEnv, except: Vendor | null): Partial<Record<Vendor, CachedModel[]>> {
  const c = read(dir), out: Partial<Record<Vendor, CachedModel[]>> = {};
  for (const v of VENDORS) {
    const models = v === except ? null : c[v]?.[loginDir(v, env)]?.models;
    if (Array.isArray(models) && models.length) out[v] = models;
  }
  return out;
}

/** 벤더가 준 목록을 받은 때와 함께 남긴다 — 빈 목록(벤더가 아직 안 떴다)은 쓰지 않는다. 같은 목록이어도 받은 때를 새로 한다(기한). 임시 파일 + rename — 여러 core 가 같이 쓴다 */
export function saveModels(dir: string, vendor: Vendor, env: NodeJS.ProcessEnv, models: CachedModel[]) {
  if (!models.length) return;
  const c = read(dir), key = loginDir(vendor, env);
  c[vendor] = { ...c[vendor], [key]: { at: Date.now(), models } };
  const tmp = `${fileOf(dir)}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n'); fs.renameSync(tmp, fileOf(dir)); } catch { try { fs.unlinkSync(tmp); } catch {} }
}

/** 이 로그인 폴더로 받은 지 기한(MODELS_TTL_MS)이 지났거나 받은 적이 없는 벤더의 목록을 받아 둔다 — 벤더 토글이 곧바로 그리게 (사용자 결정 2026-11-29 안 1).
 *  all 이면 기한과 상관없이 모두 (↻, ticket model-cache-stale). Claude·Codex 만: Antigravity 는 목록을 받으려면 대화를 하나 열어야 해서 받지 않고,
 *  그 벤더는 처음 한 번 실제로 바꿔 받는다. 하나씩 차례로, 실패는 조용히 */
export async function prefetchModels(dir: string, env: NodeJS.ProcessEnv, cwd: string, except: Vendor | null, signal: AbortSignal, all = false) {
  for (const v of ['claude', 'codex'] as const) {
    const at = read(dir)[v]?.[loginDir(v, env)]?.at ?? 0;
    if (v === except || signal.aborted || (!all && Date.now() - at < MODELS_TTL_MS)) continue;
    try { saveModels(dir, v, env, await (v === 'claude' ? claudeModelList : codexModelList)(env, cwd, signal)); } catch {}
  }
}
