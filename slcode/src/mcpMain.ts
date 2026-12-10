// slcode 도구의 stdio MCP 서버 (ticket slcode-antigravity-vendor) — ACP 세션(acp.ts)의 에이전트가 이 파일을 자식으로 띄운다.
// Claude 세션은 같은 도구를 in-process 서버(teamTools.slcodeMcp)로 받는다. 도구 정의·handler 는 그것을 그대로 쓴다(CLI 가 원본).
// 인자 하나: JSON {cli, cwd, team}. env 는 리더의 벤더 env(SLCODE_SESSION_ID) — 에이전트가 넘겨 준다.
// MCP 는 손으로 짠 줄 단위 JSON-RPC 다 — 새 의존성 없이 initialize·tools/list·tools/call·ping·notifications/cancelled 만.
import readline from 'node:readline';
import { z } from 'zod';
import { flowTools, pairTools, teamTools } from './teamTools.js';
import { bgTools } from './background.js';

const o = JSON.parse(process.argv[2] ?? '{}') as { cli: string; cwd: string; team?: boolean };
const opts = { cli: o.cli, cwd: o.cwd, env: process.env };
const tools = [...(o.team ? teamTools(opts) : []), ...bgTools(opts), ...flowTools(opts), ...pairTools(opts)];
const calls = new Map<string | number, AbortController>();

const write = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n');
const ok = (id: unknown, result: unknown) => write({ jsonrpc: '2.0', id, result });

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m: any; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'notifications/cancelled') { calls.get(m.params?.requestId)?.abort(); return; }
  if (m.id === undefined || typeof m.method !== 'string') return;
  switch (m.method) {
    case 'initialize': return ok(m.id, { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'slcode', version: '0' } });
    case 'ping': return ok(m.id, {});
    case 'tools/list': return ok(m.id, { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: z.toJSONSchema(z.object(t.inputSchema as z.ZodRawShape)) })) });
    case 'tools/call': {
      const t = tools.find((x) => x.name === m.params?.name);
      if (!t) return ok(m.id, { content: [{ type: 'text', text: `unknown tool ${m.params?.name}` }], isError: true });
      const ac = new AbortController();
      calls.set(m.id, ac);
      const parsed = z.object(t.inputSchema as z.ZodRawShape).safeParse(m.params?.arguments ?? {});
      if (!parsed.success) { calls.delete(m.id); return ok(m.id, { content: [{ type: 'text', text: parsed.error.message }], isError: true }); }
      (t.handler as (a: unknown, extra: unknown) => Promise<unknown>)(parsed.data, { signal: ac.signal })
        .then((r) => ok(m.id, r), (e) => ok(m.id, { content: [{ type: 'text', text: (e as Error).message }], isError: true }))
        .finally(() => calls.delete(m.id));
      return;
    }
    default: return write({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `unsupported ${m.method}` } });
  }
});
process.stdin.on('end', () => process.exit(0));
