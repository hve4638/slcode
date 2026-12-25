// 화면 설정과 달리 웹·카드 공용이다. 세션의 현재 권한은 모델 선택에 따라 저장하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { acquireLock, releaseLock } from './lock.js';
import { FILES, PERMISSION_MODES, type PermissionMode, type Vendor } from './protocol.js';

type Slot = 'main' | 'side';
type Choice = { vendor: Vendor; provider?: string; model?: string; effort?: string };
type Defaults = Partial<Choice> & { permissionMode?: PermissionMode };

function read(dir: string): Partial<Record<Slot, Defaults>> {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, FILES.startupDefaults), 'utf8'));
    if (data && typeof data === 'object' && !Array.isArray(data)) return { main: normalize(data.main), side: normalize(data.side) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    if (!(e instanceof SyntaxError)) throw e;
  }
  return { main: { permissionMode: 'default' }, side: { permissionMode: 'default' } };
}

export function startupDefaults(dir: string, slot: Slot): Defaults {
  return read(dir)[slot] ?? {};
}

function normalize(saved?: Defaults): Defaults | undefined {
  if (saved === undefined) return;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return { permissionMode: 'default' };
  const { vendor, provider, model, effort, permissionMode } = saved;
  const mode = permissionMode === undefined || PERMISSION_MODES.includes(permissionMode) ? permissionMode : 'default';
  if (vendor === undefined && provider === undefined && model === undefined && effort === undefined) return { permissionMode: mode };
  if ((vendor !== 'claude' && vendor !== 'codex' && vendor !== 'antigravity')
    || [provider, model, effort].some((v) => v !== undefined && (typeof v !== 'string' || !v.trim()))) return { permissionMode: 'default' };
  return { vendor, provider, model, effort, permissionMode: mode };
}

export async function rememberChoice(dir: string, slot: Slot, choice: Choice | PermissionMode) {
  const file = path.join(dir, FILES.startupDefaults), lock = file + '.lock', tmp = file + '.' + process.pid + '.tmp';
  if (!(await acquireLock(lock)).ok) throw new Error('다른 세션이 시작 설정을 저장하고 있습니다');
  try {
    const data = read(dir), prev = data[slot];
    if (typeof choice === 'string') data[slot] = { ...prev, permissionMode: choice };
    else {
      const same = prev?.vendor === choice.vendor && prev.provider === choice.provider;
      // effort만 바꾼 경우 그 세션의 --model이나 자동 대체 모델을 새 기본값에 섞지 않는다.
      data[slot] = { ...choice, model: choice.model ?? (same && choice.effort ? prev.model : undefined),
        effort: choice.effort ?? (same ? prev.effort : undefined), permissionMode: prev?.permissionMode };
    }
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    releaseLock(lock);
    try { fs.unlinkSync(tmp); } catch {}
  }
}
