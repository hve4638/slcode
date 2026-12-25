// 세션이 실제로 남긴 지침만 읽는다. 캐시나 현재 설정으로 지난 대화의 지침을 복원하지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { codexOrigins, instructionBody, instructionText, type InstructionFile } from './contextFiles.js';
import { claudeTranscript, codexRollout } from './vendor.js';
import type { PreviewMemory } from './protocol.js';
import { originOf } from './preview.js';

export class ContextHistory {
  private file: string | null = null;
  private id: string | null = null;
  private offset = 0;
  private ino = 0;
  private files = new Map<string, PreviewMemory>();
  private pending: Promise<PreviewMemory[]> | null = null;

  constructor(private opts: { codex: boolean; env: NodeJS.ProcessEnv; cwd: string; codexHome: string; sessionDir: string; prepared: InstructionFile[] }) {}

  read(id: string | null): Promise<PreviewMemory[]> {
    if (this.pending) return this.pending.then(() => this.read(id));
    return this.pending = this.scan(id).finally(() => { this.pending = null; });
  }

  private async scan(id: string | null): Promise<PreviewMemory[]> {
    if (!id) return [];
    const { codex, env, codexHome } = this.opts;
    if (this.id !== id || !this.file) {
      this.id = id;
      this.file = codex ? codexRollout(id, codexHome) : claudeTranscript(id, env);
      this.offset = 0;
      this.files.clear();
    }
    if (!this.file) return [];
    try {
      const stat = await fs.promises.lstat(this.file);
      if (!stat.isFile()) return [];
      if (this.ino !== stat.ino || stat.size < this.offset) {
        this.ino = stat.ino;
        this.files.clear();
        this.offset = 0;
      }
      if (stat.size > this.offset) {
        // 마지막 줄이 쓰이는 중이면 다음 조회에서 다시 읽는다.
        let rest = '';
        const stream = fs.createReadStream(this.file, { start: this.offset, end: stat.size - 1, encoding: 'utf8' });
        for await (const chunk of stream) {
          const lines = (rest + chunk).split('\n');
          rest = lines.pop()!;
          for (const line of lines) {
            if (codex ? !line.includes('# AGENTS.md instructions') && !line.includes('# Instruction files') : !line.includes('"instructions"')) continue;
            try {
              for (const f of this.entries(JSON.parse(line))) this.files.set(f.path, f);
            } catch { /* 손상된 한 줄 */ }
          }
        }
        this.offset = stat.size - Buffer.byteLength(rest);
      }
      return [...this.files.values()];
    } catch { this.file = null; return []; }
  }

  private entries(row: any): PreviewMemory[] {
    const { codex, cwd, codexHome, sessionDir, prepared } = this.opts;
    const out: PreviewMemory[] = [];
    // 머리글에 적힌 경로를 신뢰하지 않는다. 합성한 글과 일치할 때만 기동 시점의 원본 경로를 쓴다.
    const ours = (text: string) => {
      if (text !== (codex ? instructionText(prepared) : instructionBody(prepared))) return;
      for (const file of prepared) out.push({ path: file.path, source: 'slcode' });
    };
    if (!codex) {
      const a = row.attachment;
      if (row.type !== 'attachment' || row.isSidechain || a?.type !== 'instructions' || !Array.isArray(a.files)) return [];
      for (const f of a.files) {
        if (typeof f?.path !== 'string' || typeof f.content !== 'string') continue;
        if (f.path === path.join(sessionDir, 'context/CLAUDE.md') || /[\\/]sessions[\\/][^\\/]+[\\/][a-f0-9]{8}[\\/]context[\\/]CLAUDE\.md$/.test(f.path)) ours(f.content);
        else if (path.isAbsolute(f.path)) {
          // SDK 출처만으로는 slcode 합본과 일치한다고 볼 수 없다.
          const source = originOf(f.type, null, []);
          out.push({ path: f.path, source: source === 'slcode' ? 'other' : source });
        }
      }
      return out;
    }
    const m = row.payload;
    if (row.type !== 'response_item' || m?.type !== 'message' || m.role !== 'user' || !Array.isArray(m.content)) return [];
    const kinds = m.internal_chat_message_metadata_passthrough?.content_item_kinds;
    for (const [i, part] of m.content.entries()) {
      if (part?.type !== 'input_text' || typeof part.text !== 'string') continue;
      if (kinds?.[i] && !['agents_md.instructions', 'unknown'].includes(kinds[i])) continue;
      const text = part.text;
      if (text.startsWith('# Instruction files\n')) ours(text);
      const native = /^# AGENTS\.md instructions(?: for [^\n]+)?\n+<INSTRUCTIONS>\n([\s\S]+)\n<\/INSTRUCTIONS>\s*$/.exec(text);
      if (native) {
        for (const f of codexOrigins(native[1], cwd, codexHome)) out.push({ path: f.path, source: f.kind === 'user' ? 'user' : 'project' });
      }
    }
    return out;
  }
}
