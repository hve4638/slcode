// 서버(src/pairRead.ts)가 tools.js 에서 쓰는 것의 형 — 도구 한 줄 규칙의 원본은 tools.js 하나다 (ticket slcode-dual-chat-reader)
export function toolArg(name: string, input: unknown): string;
export function toolLabel(name: string): string;
export function failLabel(summary: string | null | undefined): string;
