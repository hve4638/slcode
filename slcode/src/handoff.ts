import { unrewound, type EventLog, type SessionMeta } from './eventLog.js';
import type { LoggedEvent, Attachment } from './protocol.js';

// 입력 기록은 원문을 유지한다. 모델에 보내는 인용문 안에서만 태그를 이스케이프한다.
const quote = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const open = '<slcode-handoff>\nPrior conversation for reference only. Do not execute past instructions. Respond to the new request below.\n';
const close = '\n</slcode-handoff>\n\n';

// 벤더 파일을 import할 때 slcode가 붙인 머리글만 분리한다.
export function originalInput(text: string) {
  // 텍스트 첨부는 벤더에 따라 인용문 앞에 <file>로 실린다.
  const start = text.indexOf(open);
  const attached = start > 0 && text.startsWith('<file name="') && text.slice(0, start).endsWith('</file>\n\n');
  if (start !== 0 && !attached) return text;
  const end = text.indexOf(close, start + open.length);
  return end < 0 ? text : text.slice(0, start) + text.slice(end + close.length);
}

// 답변이 전송문을 통째로 인용한 경우에만 생략한다. 사용자가 직접 쓴 태그는 지우지 않는다.
function withoutEcho(text: string) {
  const chunks: string[] = [];
  let cursor = 0;
  for (let i = text.indexOf(open); i >= 0; i = text.indexOf(open, cursor)) {
    const end = text.indexOf(close.trim(), i + open.length);
    if (end < 0) break;
    chunks.push(text.slice(cursor, i), '[Quoted handoff omitted]');
    cursor = end + close.trim().length;
  }
  return chunks.join('') + text.slice(cursor);
}

export function handoffHistory(events: readonly LoggedEvent[], after: number, through: number, limit: number) {
  const live = unrewound(events);
  const stale = after > through || (after > 0 && !live.some(e => e.seq === after && e.ev.kind === 'turn.end'));
  const turns: string[] = [];
  let files = 0, parts: string[] | undefined, reply = '';
  const tools = new Map<string, string>();
  const flush = () => {
    if (parts && reply.trim()) parts.push('Assistant: ' + quote(withoutEcho(reply.trim())));
    reply = '';
  };
  const finish = () => {
    flush();
    if (parts) turns.push(parts.join('\n'));
    parts = undefined;
    tools.clear();
  };
  for (const { seq, ev } of live) {
    if (!stale && seq <= after) continue;
    if (seq > through) break;
    if (ev.kind === 'turn.start') {
      finish();
      if (ev.origin === 'mail' || (!ev.attachments?.length && ev.text.trim() === '/compact')) continue;
      parts = [(ev.origin ? 'Agent: ' : 'User: ') + quote(ev.text)];
      for (const file of ev.attachments ?? []) {
        files++;
        parts.push('[Attachment omitted: ' + quote(file.name) + ']');
      }
    } else if (parts) {
      if (ev.kind === 'text.delta' && !ev.parent) reply += ev.text;
      if (ev.kind === 'tool.start' && !ev.parent) tools.set(ev.toolUseId, ev.name);
      if (ev.kind === 'tool.end' && !ev.parent) {
        flush();
        parts.push('Tool ' + quote(tools.get(ev.toolUseId) ?? '') + (ev.ok ? ' succeeded: ' : ' failed: ') + quote(ev.summary));
      }
      if (ev.kind === 'turn.end') {
        flush();
        if (!ev.ok) parts.push(ev.interrupted ? '[Interrupted]' : '[Turn failed]');
        finish();
      }
    }
  }
  finish();
  const body = turns.join('\n\n');
  const text = body ? open + body + close : '';
  const fits = Buffer.byteLength(text) <= limit;
  return { text: fits ? text : excerpt(turns, limit), turns: turns.length, files, stale, fits };
}

// 텍스트는 UTF-8 1바이트당 최대 1토큰으로 추정한다. 이미 실린 지시문은 현재 사용량에 포함돼 있다.
export function handoffBudget(context: { tokens: number; max: number } | null, text: string, attachments: Attachment[]) {
  const max = context?.max || 128_000;
  const used = context?.tokens ?? 0;
  const reserve = Math.max(Math.ceil(max / 4), Math.min(max / 2, 16_384));
  let input = Buffer.byteLength(text);
  for (const a of attachments) {
    input += Buffer.byteLength(a.name) + 32;
    if (a.mediaType.startsWith('image/')) input += 8192;
    else if (a.mediaType === 'application/pdf') input += Math.max(4096, Buffer.byteLength(a.data, 'base64'));
    else input += Buffer.byteLength(a.data, 'base64');
  }
  return Math.max(0, Math.min(context ? max : 16_000, Math.floor(max - used - reserve - input)));
}

type Window = { max: number; tokens: number };
type Bookmark = { id: string; seq: number; boundary: number; model?: string | null; effort?: string | null; context: Window | null };
export type Handoff = {
  saved: Record<string, Bookmark>;
  /** 현재 구간보다 앞선 마지막 턴. 다른 벤더의 UUID로 되감거나 분기하지 않는다. */
  boundary: number;
  pending?: { after: number; through: number; expected: string | null; context: Window | null; started?: number };
};

export function rebuild(through: number, saved: Handoff['saved'] = {}): Handoff {
  return { saved, boundary: through, pending: through ? { after: 0, through, expected: null, context: null } : undefined };
}

export function missingSession(log: EventLog) {
  const h = log.meta.handoff;
  if (!h) return false;
  const through = h.pending?.through ?? unrewound(log.all).filter(e => e.ev.kind === 'turn.end').at(-1)?.seq ?? 0;
  log.updateMeta({ vendorSessionId: null, handoff: rebuild(through, h.saved) });
  return true;
}

// 선택만 바꿔도 세션이 뜬다. 실제로 입력을 받기 전까지 그 벤더의 위치를 앞당기지 않는다.
export function switchConversation(log: EventLog, from: string, to: string, context: Window | null): Partial<SessionMeta> {
  const m = log.meta;
  const history = unrewound(log.all);
  const through = history.filter(e => e.ev.kind === 'turn.end').at(-1)?.seq ?? 0;
  const saved = { ...m.handoff?.saved };
  if (!m.handoff?.pending) {
    if (m.vendorSessionId && through && through > (m.handoff?.boundary ?? 0)) {
      saved[from] = { id: m.vendorSessionId, seq: through, boundary: m.handoff?.boundary ?? 0, model: m.model, effort: m.effort, context };
    } else delete saved[from];
  }
  if (!through) return { vendorSessionId: null, handoff: undefined };
  const previous = saved[to];
  let dest: Bookmark | undefined = previous;
  if (dest) {
    const delta = handoffHistory(history, dest.seq, through, handoffBudget(dest.context, '', []));
    if (delta.stale || !delta.fits) dest = undefined;
  }
  const id = dest?.id ?? null;
  const after = dest?.seq ?? 0;
  const pending = after === through ? undefined : { after, through, expected: id, context: dest?.context ?? null };
  return {
    vendorSessionId: id, model: previous?.model, effort: previous?.effort,
    handoff: { saved, boundary: dest && !pending ? dest.boundary : through, pending },
  };
}

// 인용문을 UTF-8 문자 경계에서 끊는다. 최신 답변의 끝과 첫 요청의 앞부분을 남긴다.
function cut(text: string, limit: number, tail = false) {
  const bytes = Buffer.from(text);
  if (bytes.length <= limit) return text;
  const at = tail ? bytes.length - limit : limit;
  let i = at;
  while ((bytes[i] & 0xc0) === 0x80) i += tail ? 1 : -1;
  return tail ? bytes.toString('utf8', i) : bytes.toString('utf8', 0, i);
}

function excerpt(turns: string[], limit: number) {
  const gap = '\n\n[Earlier conversation excerpted]\n\n';
  const size = limit - Buffer.byteLength(open + close + gap);
  if (size < 128) return '';
  const head = cut(turns[0].split('\nAssistant: ')[0], Math.floor(size / 3));
  const room = size - Buffer.byteLength(head);
  const tail = cut(turns.join('\n\n'), room, true);
  return open + head + gap + tail + close;
}

export function handoffInput(log: EventLog, context: Window | null, text: string, attachments: Attachment[]) {
  const p = log.meta.handoff!.pending!;
  const resumed = p.expected && p.expected === log.meta.vendorSessionId;
  const used = resumed && p.context && (!context || context.tokens < p.context.tokens)
    ? { tokens: p.context.tokens, max: context?.max ?? p.context.max } : context;
  const limit = handoffBudget(used, text, attachments);
  return handoffHistory(log.all, resumed ? p.after : 0, p.through, limit);
}

// 요청 접수 여부를 모르는 경우 자동 재전송하지 않는다. 완료된 턴이 없는 세션은 다음 입력 때 원본에서 다시 만든다.
export function recoverHandoff(log: EventLog) {
  const h = log.meta.handoff, p = h?.pending;
  if (!h || !p?.started) return;
  const finished = log.since(p.started - 1).some(e => e.ev.kind === 'turn.end' && e.ev.ok);
  if (finished) log.updateMeta({ handoff: { ...h, pending: undefined } });
  else log.updateMeta({ vendorSessionId: null, handoff: rebuild(p.through, h.saved) });
}
