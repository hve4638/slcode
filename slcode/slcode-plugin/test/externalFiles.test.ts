// 외부 파일 (ticket plugin-external-files) — manifest parts.<part>.files 를 add 때 받아 sha256 으로 검증하고, 빌드·export 는 캐시에서 하드링크한다. 받기는 로컬 가짜 HTTP 서버로.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { parseManifest } from '../src/agentFormat.ts';
import { addPlugin, agentPaths, gcBuilds, readConfig, removePlugin, setPlugin, updatePlugin } from '../src/agentPlugins.ts';
import { exportBuild } from '../src/agentExport.ts';
import { inspectPlugin, inspectText } from '../src/agentInspect.ts';

const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), `slcode-ext-${p}-`));
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** zip (store 와 deflate 한 항목씩) — 앞의 이름은 그대로, 뒤의 것은 deflate */
function makeZip(entries: Record<string, Buffer>): Buffer {
  const locals: Buffer[] = [], centrals: Buffer[] = [];
  let off = 0;
  for (const [i, [name, body]] of Object.entries(entries).entries()) {
    const method = i % 2 ? 8 : 0, data = method ? zlib.deflateRawSync(body) : body, n = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(method, 8); lh.writeUInt32LE(zlib.crc32(body), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(body.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(method, 10); ch.writeUInt32LE(zlib.crc32(body), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(body.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data); centrals.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}
/** 시스템 tar 로 묶는다 — flag 는 J(xz)·j(bz2)·z(gz) */
function makeTar(flag: string, files: Record<string, string>, links: Record<string, string> = {}): Buffer {
  const d = tmp('tar'), out = path.join(tmp('tarout'), 'a.tar');
  for (const [rel, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true }); fs.writeFileSync(path.join(d, rel), body); }
  for (const [rel, target] of Object.entries(links)) fs.symlinkSync(target, path.join(d, rel));
  execFileSync('tar', [`-c${flag}f`, out, '-C', d, ...fs.readdirSync(d)]);
  return fs.readFileSync(out);
}

const TOOL = Buffer.from('#!/bin/sh\necho tool\n');
const ZIP = makeZip({ deno: Buffer.from('deno-bin'), 'README.md': Buffer.from('readme') });
const XZ = makeTar('J', { 'ffmpeg-n7/bin/ffmpeg': 'ffmpeg-bin', 'ffmpeg-n7/bin/ffprobe': 'ffprobe-bin', 'ffmpeg-n7/LICENSE.txt': 'GPL', 'ffmpeg-n7/lib/a.so': 'a', 'ffmpeg-n7/lib/sub/b.so': 'b' });
const BZ2 = makeTar('j', { 'dejavu-2.37/ttf/DejaVuSansMono.ttf': 'font', 'dejavu-2.37/ttf/DejaVuSans.ttf': 'other' });
const LINKED = makeTar('z', { 'pkg/real': 'x' }, { 'pkg/evil': '/etc/passwd' });
const OTHER = Buffer.from('other platform');
const BLOBS: Record<string, Buffer> = { '/tool': TOOL, '/deno.zip': ZIP, '/ffmpeg.tar.xz': XZ, '/font.tar.bz2': BZ2, '/linked.tgz': LINKED, '/other': OTHER };
const hits: string[] = [];
let server: http.Server, base = '';
before(async () => {
  server = http.createServer((req, res) => { hits.push(req.url!); const b = BLOBS[req.url!]; if (!b) { res.writeHead(404).end(); return; } res.writeHead(200).end(b); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

const here = { os: process.platform, arch: process.arch };
const elsewhere = { os: process.platform === 'win32' ? 'linux' : 'win32' };
function files() {
  return [
    { url: `${base}/tool`, sha256: sha(TOOL), ...here, to: 'bin/tool' },
    { url: `${base}/other`, sha256: sha(OTHER), ...elsewhere, to: 'bin/tool.exe' },
    { url: `${base}/deno.zip`, sha256: sha(ZIP), to: { deno: 'bin/deno' } },
    { url: `${base}/ffmpeg.tar.xz`, sha256: sha(XZ), to: { '*/bin/ffmpeg': 'bin/ffmpeg', '*/LICENSE.txt': 'bin/ffmpeg.LICENSE.txt', '*/lib/': 'lib/' } },
    { url: `${base}/font.tar.bz2`, sha256: sha(BZ2), to: { '*/ttf/DejaVuSansMono.ttf': 'share/mono.ttf' } },
  ];
}
function source(name: string, partFiles: unknown[], extraParts: Record<string, unknown> = {}): string {
  const src = tmp('src');
  fs.writeFileSync(path.join(src, 'slcode-plugin.json'), JSON.stringify({ name, version: '0.1.0', parts: { main: { required: true, files: partFiles }, ...extraParts } }));
  fs.mkdirSync(path.join(src, 'main/skills/yt'), { recursive: true });
  fs.writeFileSync(path.join(src, 'main/skills/yt/SKILL.md'), '---\ndescription: yt\n---\nrun ${CLAUDE_PLUGIN_ROOT}/bin/tool');
  return src;
}

test('manifest: files 의 꼴을 본다 — url·sha256·os·arch·to, 플러그인 밖이나 .. 경로는 거부', () => {
  const m = (f: unknown) => JSON.stringify({ name: 'x', parts: { main: { files: [f] } } });
  const ok = { url: 'https://e.x/a', sha256: 'a'.repeat(64), to: 'bin/a' };
  assert.deepEqual(parseManifest(m(ok)).parts.main.files, [ok]);
  assert.throws(() => parseManifest(m({ ...ok, url: 'ftp://e.x/a' })), /url must be/);
  assert.throws(() => parseManifest(m({ ...ok, sha256: 'A'.repeat(64) })), /sha256 must be/);
  assert.throws(() => parseManifest(m({ ...ok, os: 'macos' })), /os must be one of linux, darwin, win32/);
  assert.throws(() => parseManifest(m({ ...ok, arch: 'ia32' })), /arch must be/);
  for (const to of ['../a', '/etc/a', 'bin/../../a', 'bin/', 'a\\b', 'C:/a', 'bin/*']) assert.throws(() => parseManifest(m({ ...ok, to })), /to must be/, to);
  for (const to of [{}, { '../a': 'a' }, { a: '../a' }, { 'a/': 'a' }, { a: 'b/' }]) assert.throws(() => parseManifest(m({ ...ok, to })), /to/, JSON.stringify(to));
  for (const to of ['.mcp.json', '.claude-plugin/plugin.json', 'hooks/hooks.json', 'slcode-hooks/x', '.env']) assert.throws(() => parseManifest(m({ ...ok, to })), /is where slcode writes its own files/, to);
  assert.throws(() => parseManifest(m({ ...ok, to: { 'a/': 'hooks/' } })), /is where slcode writes/);
  assert.throws(() => parseManifest(JSON.stringify({ name: 'x', parts: { main: { files: {} } } })), /files must be an array/);
});

test('add: 이 머신 것만 받아 검증하고 꺼낸다 — 빌드는 캐시를 하드링크하고(실행 비트), 같은 sha256 은 다시 받지 않는다', async () => {
  const dir = tmp('state'), ap = agentPaths(dir);
  hits.length = 0;
  const r = await addPlugin(source('yt', files()), dir);
  assert.deepEqual([...hits].sort(), ['/deno.zip', '/ffmpeg.tar.xz', '/font.tar.bz2', '/tool']); // 다른 플랫폼 것은 받지 않는다
  const plugin = path.join(ap.build, r.build!, 'claude', 'yt');
  assert.equal(fs.readFileSync(path.join(plugin, 'bin/tool'), 'utf8'), TOOL.toString());
  assert.equal(fs.readFileSync(path.join(plugin, 'bin/deno'), 'utf8'), 'deno-bin');
  assert.equal(fs.readFileSync(path.join(plugin, 'bin/ffmpeg'), 'utf8'), 'ffmpeg-bin');
  assert.equal(fs.readFileSync(path.join(plugin, 'bin/ffmpeg.LICENSE.txt'), 'utf8'), 'GPL');
  assert.equal(fs.readFileSync(path.join(plugin, 'lib/sub/b.so'), 'utf8'), 'b');
  assert.equal(fs.readFileSync(path.join(plugin, 'share/mono.ttf'), 'utf8'), 'font');
  assert.ok(!fs.existsSync(path.join(plugin, 'bin/ffprobe')) && !fs.existsSync(path.join(plugin, 'bin/tool.exe')));
  assert.ok(fs.statSync(path.join(plugin, 'bin/tool')).mode & 0o111);
  assert.equal(fs.statSync(path.join(plugin, 'bin/tool')).ino, fs.statSync(path.join(ap.files, sha(TOOL))).ino);
  assert.ok(!fs.existsSync(path.join(ap.files, `${sha(XZ)}.d`, 'ffmpeg-n7/bin/ffprobe'))); // 적은 것만 꺼낸다
  const report = JSON.parse(fs.readFileSync(path.join(ap.build, r.build!, 'report.json'), 'utf8'));
  assert.equal(report.external.placed['bin/ffmpeg'], `${sha(XZ)}.d/ffmpeg-n7/bin/ffmpeg`);
  assert.deepEqual(report.external.missing, []);
  // Codex 빌드도 같은 파일을 하드링크한다
  const codex = path.join(ap.build, readConfig(ap).plugins.yt.builds.codex!, 'codex');
  assert.equal(fs.statSync(path.join(codex, 'bin/ffmpeg')).ino, fs.statSync(path.join(plugin, 'bin/ffmpeg')).ino);
  // 같은 sha256 을 쓰는 다른 플러그인은 받지 않는다
  hits.length = 0;
  await addPlugin(source('yt2', files().slice(0, 1)), dir);
  assert.deepEqual(hits, []);
  // export (Claude) 도 복사하지 않고 하드링크 — Codex 판은 캐시에서
  for (const h of ['claude', 'codex'] as const) {
    const x = exportBuild(ap, 'yt', readConfig(ap).plugins.yt, h, { HOME: dir });
    assert.equal(fs.statSync(path.join(x.plugin, 'bin/ffmpeg')).ino, fs.statSync(path.join(plugin, 'bin/ffmpeg')).ino, h);
  }
});

test('add: sha256 이 다르거나 받지 못하면 설치하지 않고 사유를 보인다', async () => {
  const dir = tmp('state');
  await assert.rejects(addPlugin(source('bad', [{ url: `${base}/tool`, sha256: 'b'.repeat(64), to: 'bin/tool' }]), dir), new RegExp(`/tool: sha256 is ${sha(TOOL)}, the manifest says b{64}`));
  await assert.rejects(addPlugin(source('bad', [{ url: `${base}/nope`, sha256: 'b'.repeat(64), to: 'bin/tool' }]), dir), /could not download http:\/\/127\.0\.0\.1:\d+\/nope: HTTP 404/);
  const closed = http.createServer();
  await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
  const port = (closed.address() as { port: number }).port;
  await new Promise((r) => closed.close(r));
  await assert.rejects(addPlugin(source('bad', [{ url: `http://127.0.0.1:${port}/x`, sha256: 'b'.repeat(64), to: 'bin/tool' }]), dir), /could not download http:\/\/127\.0\.0\.1:\d+\/x: ECONNREFUSED/);
  await assert.rejects(addPlugin(source('bad', [{ url: `${base}/ffmpeg.tar.xz`, sha256: sha(XZ), to: { '*/bin/ff*': 'bin/' + 'x' } }]), dir), /\*\/bin\/ff\* matches 2 files/);
  await assert.rejects(addPlugin(source('bad', [{ url: `${base}/ffmpeg.tar.xz`, sha256: sha(XZ), to: { '*/bin/nope': 'bin/x' } }]), dir), /no \*\/bin\/nope in the archive/);
  await assert.rejects(addPlugin(source('bad', [{ url: `${base}/linked.tgz`, sha256: sha(LINKED), to: { 'pkg/': 'pkg/' } }]), dir), /pkg\/evil is not a regular file/);
  assert.equal(readConfig(agentPaths(dir)).plugins.bad, undefined);
  assert.deepEqual(fs.readdirSync(agentPaths(dir).files).filter((n) => n.startsWith('.tmp-')), []); // 임시 파일을 남기지 않는다
});

test('캐시를 지우면 빌드는 missing 을 적고, update 가 다시 받아 빌드를 고친다. 지운 플러그인의 캐시는 gc 가 지운다', async () => {
  const dir = tmp('state'), ap = agentPaths(dir);
  const src = source('yt', files().slice(0, 1), { extra: { default: false } });
  await addPlugin(src, dir);
  fs.rmSync(ap.files, { recursive: true });
  const s = await setPlugin('yt', ['extra=on'], dir); // 새 빌드 — 캐시가 없다
  const report = JSON.parse(fs.readFileSync(path.join(ap.build, s.build, 'report.json'), 'utf8'));
  assert.deepEqual(report.external.missing, ['main: bin/tool']);
  hits.length = 0;
  const u = await updatePlugin('yt', dir);
  assert.deepEqual(hits, ['/tool']);
  assert.equal(u.changed, true); // 내용은 같아도 빠진 빌드라 다시 만든다
  assert.equal(fs.readFileSync(path.join(ap.build, u.build!, 'claude/yt/bin/tool'), 'utf8'), TOOL.toString());
  await removePlugin('yt', dir);
  gcBuilds(dir, 0);
  assert.deepEqual(fs.readdirSync(ap.files), []);
});

test('inspect: part 별 외부 파일과 상태(ready·missing·other platform), 모르는 칸은 경고', async () => {
  const dir = tmp('state');
  const src = source('yt', [...files().slice(0, 2), { url: `${base}/tool`, sha256: sha(TOOL), to: 'bin/tool2', size: 1 }]);
  const before = await inspectPlugin(src, dir);
  assert.deepEqual(before.parts[0].files.map((f) => f.state), ['missing', 'other platform', 'missing']);
  assert.ok(before.problems.some((p) => p.level === 'warning' && /unknown key parts\.main\.files\[2\]\.size/.test(p.message)));
  await addPlugin(src, dir);
  const r = await inspectPlugin('yt', dir);
  assert.deepEqual(r.parts[0].files.map((f) => [f.to, f.platform, f.state]), [['bin/tool', `${process.platform}-${process.arch}`, 'ready'], ['bin/tool.exe', `${elsewhere.os}-any`, 'other platform'], ['bin/tool2', 'any-any', 'ready']]);
  assert.ok(!r.problems.some((p) => /CLAUDE_PLUGIN_ROOT/.test(p.message))); // skill 이 부르는 bin/tool 이 빌드에 있다
  assert.match(inspectText(r), /external {4}bin\/tool {2}\S+ {2}ready {2}http:\/\/127/);
});
