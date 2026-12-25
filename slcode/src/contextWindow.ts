// 공식 모델의 컨텍스트 창. 단위는 토큰이고, ctx 비율은 벤더가 보고한 실제 창을 기준으로 한다.
import { FILES, type WindowScope } from './protocol.js';
import fs from 'node:fs';
import path from 'node:path';

// 사용자가 보는 기본 압축 시점은 두 벤더 모두 450k다. 전역 기본값을 제외한 저장값과 RPC는 벤더에 넘길 창 크기를 쓴다.
export const DEFAULT_WINDOW = { codex: 500_000, claude: 483_000 } as const;
export type WindowRange = { min: number; max: number };

type WindowVendor = keyof typeof DEFAULT_WINDOW;
export type WindowSettings = { models?: Record<string, number>; family?: number; global?: number };

export function selectedWindow(settings: WindowSettings | undefined, model: string) {
  return settings?.models?.[model] ?? settings?.family ?? settings?.global;
}

export function windowTokens(vendor: WindowVendor, range: WindowRange, selected: number = DEFAULT_WINDOW[vendor]): number {
  return Math.min(range.max, Math.max(range.min, selected));
}

/** model/list에는 상한이 없다. 세션이 쓰는 CODEX_HOME의 카탈로그에서 확인한 모델만 조정한다. */
export function codexWindows(home: string): Map<string, WindowRange & { percent: number }> {
  const out = new Map<string, WindowRange & { percent: number }>();
  let models;
  try { models = JSON.parse(fs.readFileSync(path.join(home, 'models_cache.json'), 'utf8')).models; }
  catch { return out; }
  if (!Array.isArray(models)) return out;
  for (const row of models) {
    const { slug, context_window: min, max_context_window: max, effective_context_window_percent: pct } = row ?? {};
    if (typeof slug !== 'string' || !slug || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min <= 0 || max < min) continue;
    const percent = Number.isInteger(pct) && pct > 0 && pct <= 100 ? pct : 95;
    out.set(slug, { min, max, percent });
  }
  return out;
}

// https://code.claude.com/docs/en/model-config — SDK supportedModels에는 별도 1M 필드가 없다.
// 직접 붙인 [1m]만으로는 지원을 판별할 수 없다. SDK가 풀어 준 공식 id로 판별한다.
const variant = /^claude-(?:opus|sonnet)-4-6(?:-\d{8})?$/;

export function claudeWindow(model: string, disabled = false): WindowRange {
  const id = model.replace(/\[1m\]$/i, '');
  const native = /^claude-(?:fable-\d+|sonnet-[5-9]|haiku-5-5|opus-(?:4-[789]|[5-9]))(?:-\d+)*$/.test(id);
  return { min: 100_000, max: !disabled && (native || variant.test(id)) ? 1_000_000 : 200_000 };
}

/** 200k를 넘길 때만 4.6의 1M 변형을 요청한다. 기본 창이 1M이면 압축 창만 조절하면 된다. */
export function claudeWindowModel(model: string, tokens: number): string {
  if (!model.startsWith('claude-')) return model; // 별칭은 SDK가 풀어 준다
  const id = model.replace(/\[1m\]$/i, '');
  return variant.test(id) && tokens > 200_000 ? id + '[1m]' : id;
}

function readTokens(file: string): number | undefined {
  try {
    const n = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isSafeInteger(n) && n > 0) return n;
  } catch { /* 미설정이거나 손상된 범위는 건너뛴다. */ }
}

// 전역 기본값은 같은 압축 시점을 공유한다. 예를 들어 450k라면 Codex 창은 500k, Claude 창은 483k다.
export function readWindows(dir: string, vendor: WindowVendor): WindowSettings {
  const root = path.join(dir, FILES.contextWindows);
  const base = path.join(root, vendor);
  const models: Record<string, number> = Object.create(null);
  if (fs.existsSync(base)) for (const file of fs.readdirSync(base)) {
    if (!file.endsWith('.json')) continue;
    const n = readTokens(path.join(base, file));
    if (n != null) {
      try { models[decodeURIComponent(file.slice(0, -5))] = n; } catch { /* 잘못된 파일 이름 */ }
    }
  }
  const target = readTokens(path.join(root, 'global.json'));
  const global = target == null ? undefined : vendor === 'codex' ? Math.ceil(target * 10 / 9) : target + 33000;
  return { models, family: readTokens(path.join(root, vendor + '.json')), global };
}

export function writeWindow(dir: string, vendor: WindowVendor, model: string, scope: WindowScope, tokens: number | null) {
  const root = path.join(dir, FILES.contextWindows);
  const file = scope === 'model' ? path.join(root, vendor, encodeURIComponent(model) + '.json')
    : path.join(root, scope === 'family' ? vendor + '.json' : 'global.json');
  if (tokens === null) { fs.rmSync(file, { force: true }); return; }
  const value = scope !== 'global' ? tokens : vendor === 'codex' ? Math.floor(tokens * 9 / 10) : tokens - 33000;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(tmp, value + '\n');
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}
