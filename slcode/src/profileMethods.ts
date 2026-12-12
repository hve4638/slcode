// 프로필 관리 화면의 요청 (ticket slcode-profile-manager, 사용자 2026-11-18: 시작 화면의 "system prompt" 단추 자리를 "프로필" 로) — 웹은 시작 화면 서버(startPage)의 api/,
// superlite 카드는 `slcode start-call`. plugins.*·prompt.* 와 같은 길이다. 화면은 web/profiles.js. 고치는 요청은 CLI `slcode profile` 과 같은 함수를 부른다.
import { listPlugins } from 'slcode-plugin/agentPlugins';
import { BUILTIN_DIR } from './client.js';
import { addProfile, listProfiles, profileSummary, removeProfile, renameProfile, resetProfile, setChildPolicy, setProfile } from './profiles.js';
import { CoreError, ERR } from './protocol.js';

export const PROFILE_METHODS = ['profile.list', 'profile.add', 'profile.set', 'profile.remove', 'profile.rename', 'profile.catalog', 'profile.setChild', 'profile.reset'] as const;
export type ProfileMethod = (typeof PROFILE_METHODS)[number];

const bad = (m: string) => new CoreError(ERR.badRequest, m);
const str = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v) throw bad(`${what} must be a non-empty string`); return v; };
const strs = (v: unknown, what: string): string[] => { if (v === undefined) return []; if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw bad(`${what} must be an array of strings`); return v; };

export async function profileMethod(dir: string, method: ProfileMethod, params: unknown): Promise<unknown> {
  const p = (params ?? {}) as Record<string, unknown>;
  if (method === 'profile.list') {
    return {
      profiles: listProfiles(dir).map((r) => ({ ...r, summary: profileSummary(r.profile) })),
      // part 의 on·옵션의 value 는 플러그인 자체 설정(plugin set) — 프로필이 정하지 않으면 이 값을 따른다
      plugins: listPlugins(dir, BUILTIN_DIR).map((x) => ({ name: x.name, version: x.version, ...(x.builtin ? { builtin: true } : {}), parts: x.parts.map(({ name, on, required, default: d }) => ({ name, on, required, default: d })), options: x.options.map(({ name, type, value, default: d, label }) => ({ name, type, value, default: d, label })) })),
    };
  }
  // 프로필 창의 도구·스킬 목록 (ticket slcode-profile-builtin-revamp 할 것 3) — claude 를 돌리는 무거운 모듈이라 쓸 때 import 한다 (start-call 이 요청마다 이 모듈을 싣는다)
  if (method === 'profile.catalog') {
    const { profileCatalog } = await import('./profileCatalog.js');
    try { return await profileCatalog(dir, p.fresh === true); } catch (e) { throw bad((e as Error).message); }
  }
  try {
    switch (method) {
      case 'profile.add': return await addProfile(str(p.name, 'name'), typeof p.from === 'string' && p.from ? p.from : undefined, dir);
      case 'profile.set': {
        const set = strs(p.set, 'set'), unset = strs(p.unset, 'unset');
        if (!set.length && !unset.length) throw new Error('profile.set {name, set?: ["<key>=<value>"], unset?: ["<key>"]} needs set or unset');
        return await setProfile(str(p.name, 'name'), set, dir, unset);
      }
      case 'profile.remove': return await removeProfile(str(p.name, 'name'), dir);
      case 'profile.rename': return await renameProfile(str(p.from, 'from'), str(p.to, 'to'), dir);
      case 'profile.setChild': return await setChildPolicy(str(p.name, 'name'), p.child, dir); // 프로필의 하위 세션 정책 (ticket profile-child-default)
      case 'profile.reset': return await resetProfile(str(p.name, 'name'), dir); // 기본 제공 프로필의 고친 값을 모두 지운다 (ticket builtin-profile-edit)
    }
  } catch (e) { throw e instanceof CoreError ? e : bad((e as Error).message); }
}
