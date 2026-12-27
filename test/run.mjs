// Tests: unit + tool-registration stub + real-ffmpeg integration (if present).
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyByExtension, normalizeTarget, allowedTargets, canStreamCopy,
  buildFfmpegArgs, uniqueOutputPath, planConversion, convertBatch, checkEnvironment,
  isPathWithin, formatVerify,
} from '../lib/core.js';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.log(`FAIL - ${name}: ${e.message}`); }
}

await test('classification', () => {
  assert.equal(classifyByExtension('a.PNG'), 'image');
  assert.equal(classifyByExtension('a.heic'), 'image');
  assert.equal(classifyByExtension('a.flac'), 'audio');
  assert.equal(classifyByExtension('a.mkv'), 'video');
  assert.equal(classifyByExtension('a.txt'), null);
  assert.equal(normalizeTarget('.JPEG'), 'jpg');
  assert.ok(allowedTargets('video').includes('mp3'));
  assert.ok(!allowedTargets('audio').includes('mp4'));
});

await test('stream-copy decisions', () => {
  const p = { videoCodec: 'h264', audioCodec: 'aac', hasVideo: true, hasAudio: true };
  assert.equal(canStreamCopy('video', 'mp4', p), true);
  assert.equal(canStreamCopy('video', 'webm', p), false);
  assert.equal(canStreamCopy('video', 'm4a', p), true);
  assert.equal(canStreamCopy('video', 'gif', p), false);
  assert.equal(canStreamCopy('audio', 'mp3', { audioCodec: 'mp3' }), true);
  assert.equal(canStreamCopy('audio', 'mp3', { audioCodec: 'flac' }), false);
});

await test('argv construction is shell-free and sane', () => {
  const a = buildFfmpegArgs({ input: 'C:\\a b\\中文.mp4', output: 'o.mp4', kind: 'video', target: 'mp4', copy: false, quality: 'balanced' });
  assert.ok(a.includes('C:\\a b\\中文.mp4'));
  assert.ok(a.includes('libx264') && a.includes('+faststart'));
  const g = buildFfmpegArgs({ input: 'i.mp4', output: 'o.gif', kind: 'video', target: 'gif', copy: false });
  assert.ok(g.join(' ').includes('palettegen'));
  const j = buildFfmpegArgs({ input: 'i.png', output: 'o.jpg', kind: 'image', target: 'jpg', copy: false });
  assert.ok(j.join(' ').includes('drawbox=c=white'));
});

await test('unique output naming', () => {
  const taken = new Set();
  assert.equal(uniqueOutputPath('/x/a.mp4', taken, 'rename'), '/x/a.mp4');
  assert.equal(uniqueOutputPath('/x/a.mp4', taken, 'rename'), '/x/a (1).mp4');
  assert.equal(uniqueOutputPath('/x/a.mp4', taken, 'skip'), '');
});

await test('isPathWithin windows semantics + verify formatting', () => {
  assert.equal(isPathWithin('C:\\Users\\A\\样本\\converted\\x.mp4', 'c:\\users\\a\\样本\\converted\\', 'win32'), true);
  assert.equal(isPathWithin('C:/Users/A/样本/converted', 'C:\\Users\\A\\样本', 'win32'), true);
  assert.equal(isPathWithin('C:\\Users\\A\\样本2\\x.mp4', 'C:\\Users\\A\\样本', 'win32'), false);
  assert.equal(isPathWithin('/x/converted/a.mp4', '/x/converted', 'linux'), true);
  assert.equal(isPathWithin('/x/converted2/a.mp4', '/x/converted', 'linux'), false);
  const s = formatVerify('video', { durationSec: 3.02, width: 640, height: 360, videoCodec: 'h264', audioCodec: 'aac' });
  assert.ok(s.includes('验收通过') && s.includes('时长 3.0s') && s.includes('640×360') && s.includes('h264+aac'), s);
});

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-mc-test-'));
await test('plan expansion, dedupe, skip reasons', async () => {
  const dir = path.join(tmp, 'in');
  await fs.mkdir(path.join(dir, 'sub'), { recursive: true });
  await fs.writeFile(path.join(dir, 'a.png'), 'x');
  await fs.writeFile(path.join(dir, 'b.mp3'), 'x');
  await fs.writeFile(path.join(dir, 'c.txt'), 'x');
  await fs.writeFile(path.join(dir, 'sub', 'd.wav'), 'x');
  const plan = await planConversion(
    { inputs: [dir, path.join(dir, 'a.png'), path.join(dir, 'nope.mp4')], imageTo: 'webp', audioTo: 'mp3', outputDir: path.join(tmp, 'out') },
    {},
  );
  const byInput = Object.fromEntries(plan.items.map((i) => [path.basename(i.input), i]));
  assert.equal(byInput['a.png'].status, 'ready');
  assert.equal(byInput['b.mp3'].status, 'skipped'); // already mp3
  assert.equal(byInput['c.txt'].status, 'skipped');
  assert.equal(byInput['nope.mp4'].status, 'missing');
  assert.ok(!byInput['d.wav'], 'non-recursive should not descend');
  const plan2 = await planConversion(
    { inputs: [dir], recursive: true, imageTo: 'webp', audioTo: 'ogg', outputDir: path.join(tmp, 'out') }, {},
  );
  assert.ok(plan2.items.some((i) => i.input.endsWith('d.wav') && i.status === 'ready'));
});

await test('plan without ffprobe degrades by extension', async () => {
  const dir = path.join(tmp, 'no-probe');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, '损坏文件.mp4'), 'not a real mp4');
  await fs.writeFile(path.join(dir, 'a.mkv'), 'x');
  const plan = await planConversion(
    { inputs: [dir], videoTo: 'mp4', outputDir: path.join(tmp, 'out-np') }, {},
  );
  assert.equal(plan.ffprobeAvailable, false);
  assert.ok(plan.note.includes('ffprobe'));
  const mkv = plan.items.find((i) => i.input.endsWith('a.mkv'));
  assert.equal(mkv.status, 'ready');
  assert.equal(mkv.method, 'reencode'); // copy prediction unavailable
  const same = plan.items.find((i) => i.input.endsWith('损坏文件.mp4'));
  assert.equal(same.status, 'skipped');
  assert.ok(same.reason.includes('未验证'), same.reason);
});

await test('collision suffix increments past existing (1) and (2)', async () => {
  const dir = path.join(tmp, 'collide');
  const out = path.join(tmp, 'collide-out');
  await fs.mkdir(dir, { recursive: true });
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.png'), 'x');
  await fs.writeFile(path.join(out, 'a.jpg'), 'old');
  await fs.writeFile(path.join(out, 'a (1).jpg'), 'old1');
  const plan = await planConversion({ inputs: [dir], imageTo: 'jpg', outputDir: out }, {});
  assert.equal(plan.items[0].output, path.join(out, 'a (2).jpg'), JSON.stringify(plan.items));
  await fs.writeFile(path.join(out, 'a (2).jpg'), 'old2');
  const plan2 = await planConversion({ inputs: [dir], imageTo: 'jpg', outputDir: out }, {});
  assert.equal(plan2.items[0].output, path.join(out, 'a (3).jpg'), JSON.stringify(plan2.items));
  // skip policy still skips when the base name exists
  const plan3 = await planConversion({ inputs: [dir], imageTo: 'jpg', outputDir: out, overwrite: 'skip' }, {});
  assert.equal(plan3.items[0].status, 'skipped');
});

await test('batch inputs mapping to same output name get distinct outputs', async () => {
  const d1 = path.join(tmp, 'batch-a');
  const d2 = path.join(tmp, 'batch-b');
  await fs.mkdir(d1, { recursive: true });
  await fs.mkdir(d2, { recursive: true });
  await fs.writeFile(path.join(d1, 'same.png'), 'x');
  await fs.writeFile(path.join(d2, 'same.png'), 'x');
  const out = path.join(tmp, 'batch-out');
  const plan = await planConversion(
    { inputs: [path.join(d1, 'same.png'), path.join(d2, 'same.png')], imageTo: 'jpg', outputDir: out }, {},
  );
  const outputs = plan.items.map((i) => i.output);
  assert.deepEqual(outputs, [path.join(out, 'same.jpg'), path.join(out, 'same (1).jpg')]);
});

await test('old converted* dirs at input root are not rescanned', async () => {
  const dir = path.join(tmp, 'old-outputs');
  await fs.mkdir(path.join(dir, 'converted2'), { recursive: true });
  await fs.mkdir(path.join(dir, 'Converted3'), { recursive: true });
  await fs.mkdir(path.join(dir, 'sub', 'converted'), { recursive: true });
  await fs.writeFile(path.join(dir, 'keep.png'), 'x');
  await fs.writeFile(path.join(dir, 'converted2', 'old.wav'), 'x');
  await fs.writeFile(path.join(dir, 'Converted3', 'old2.wav'), 'x');
  await fs.writeFile(path.join(dir, 'sub', 'converted', 'nested.wav'), 'x');
  const plan = await planConversion(
    { inputs: [dir], recursive: true, imageTo: 'jpg', audioTo: 'mp3', outputDir: path.join(dir, 'converted') }, {},
  );
  const names = plan.items.map((i) => path.basename(i.input));
  assert.ok(names.includes('keep.png'), JSON.stringify(names));
  assert.ok(!names.includes('old.wav') && !names.includes('old2.wav'), JSON.stringify(names));
  // Only the input root is excluded; a nested converted/ is ordinary input.
  assert.ok(names.includes('nested.wav'), JSON.stringify(names));
  // Explicit inputs inside an old output dir are still processed.
  const explicitDir = await planConversion(
    { inputs: [path.join(dir, 'converted2')], recursive: true, audioTo: 'mp3', outputDir: path.join(tmp, 'oo-out') }, {},
  );
  assert.equal(explicitDir.items[0].status, 'ready');
  const explicitFile = await planConversion(
    { inputs: [path.join(dir, 'converted2', 'old.wav')], audioTo: 'mp3', outputDir: path.join(tmp, 'oo-out') }, {},
  );
  assert.equal(explicitFile.items[0].status, 'ready');
});

await test('tool registration via stubbed @deepseek-ai/dsh-tools', async () => {
  const stubRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-mc-stub-'));
  await fs.mkdir(path.join(stubRoot, 'lib'), { recursive: true });
  await fs.mkdir(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools'), { recursive: true });
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ['index.js', 'core.js']) {
    await fs.copyFile(path.join(here, '..', 'lib', f), path.join(stubRoot, 'lib', f));
  }
  await fs.writeFile(path.join(stubRoot, 'package.json'), JSON.stringify({ type: 'module' }));
  await fs.writeFile(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.4.0-alpha.1', type: 'module', main: 'index.js', exports: { '.': './index.js' } }));
  await fs.writeFile(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools', 'index.js'),
    'export function defineTool(def) { return def; }\n');
  const plugin = await import(path.join(stubRoot, 'lib', 'index.js'));
  assert.equal(plugin.name, 'dsh-media-convert');
  assert.deepEqual(plugin.inject, ['tools']);
  const tools = [];
  plugin.apply({ tools: { register: (t) => tools.push(t) } });
  assert.deepEqual(tools.map((t) => t.name), ['media_convert_check', 'media_convert_plan', 'media_convert']);
  for (const t of tools) {
    assert.ok(t.description.length > 10);
    assert.equal(t.output.schema.type, 'object');
    assert.equal(t.output.schema.additionalProperties, false);
    assert.equal(typeof t.execute, 'function');
    assert.equal(typeof t.output.render, 'function');
  }
  // Execute check tool through the stub and validate shape.
  const check = tools[0];
  const v = await check.execute({});
  for (const k of Object.keys(check.output.schema.properties)) assert.ok(k in v, `missing ${k}`);
  const checkText = check.output.render({}, v)[0].text;
  assert.equal(typeof checkText, 'string');
  if (v.ffprobeFound) {
    assert.ok(v.ffprobeVersion.length > 0, 'ffprobe version reported');
    assert.ok(checkText.includes(v.ffprobeVersion), 'check render shows ffprobe version');
  }
  // Render preserves Chinese+space filenames exactly and shows verify detail.
  const convert = tools[2];
  const fake = {
    ok: true, total: 1, converted: 0, copied: 1, skipped: 0, failed: 0,
    bytesIn: 100, bytesOut: 90, elapsedMs: 100, outputDir: '',
    results: [{
      input: 'D:\\文档\\样本\\视频 测试.mkv', output: 'D:\\文档\\样本\\converted\\视频 测试.mp4',
      kind: 'video', target: 'mp4', status: 'copied', method: 'copy（直接拷贝，不重编码）',
      reason: '', verify: '验收通过 · 时长 3.0s · 640×360 · h264+aac',
      bytesIn: 100, bytesOut: 90, durationSec: 3, width: 640, height: 360, elapsedMs: 100,
    }],
  };
  const text = convert.output.render({}, fake)[0].text;
  assert.ok(text.includes('视频 测试.mkv') && text.includes('视频 测试.mp4'), text);
  assert.ok(text.includes('验收通过') && text.includes('640×360'), text);
  for (const k of Object.keys(convert.output.schema.properties.results.items.properties)) {
    assert.ok(k in fake.results[0], `result missing ${k}`);
  }
});

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

if (hasFfmpeg) {
  const media = path.join(tmp, 'media');
  await fs.mkdir(media, { recursive: true });
  const gen = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  gen(['-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1', path.join(media, '图 片.png')]);
  gen(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', path.join(media, 'tone.wav')]);
  gen(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=128x96:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(media, 'clip.mkv')]);
  await fs.writeFile(path.join(media, 'notes.txt'), 'hello');

  await test('integration: batch folder convert (image/audio/video, Chinese+space names)', async () => {
    const out = path.join(tmp, 'converted1');
    const r = await convertBatch({
      inputs: [media], imageTo: 'jpg', audioTo: 'mp3', videoTo: 'mp4', outputDir: out, quality: 'balanced',
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results, null, 2));
    assert.equal(r.skipped, 1); // notes.txt
    const mkv = r.results.find((x) => x.input.endsWith('clip.mkv'));
    assert.equal(mkv.status, 'copied', `mkv(h264+aac)->mp4 should stream-copy, got ${mkv.status} ${mkv.reason}`);
    for (const name of ['图 片.jpg', 'tone.mp3', 'clip.mp4']) {
      const st = await fs.stat(path.join(out, name));
      assert.ok(st.size > 0, name);
    }
    // Originals untouched
    assert.ok((await fs.stat(path.join(media, 'clip.mkv'))).size > 0);
  });

  await test('integration: video->mp3 extract + video->gif + rename on collision', async () => {
    const out = path.join(tmp, 'converted2');
    const r1 = await convertBatch({ inputs: [path.join(media, 'clip.mkv')], target: 'mp3', outputDir: out });
    assert.equal(r1.failed, 0, JSON.stringify(r1.results));
    assert.ok(r1.results[0].durationSec > 0.5);
    const r2 = await convertBatch({ inputs: [path.join(media, 'clip.mkv')], target: 'mp3', outputDir: out });
    assert.ok(r2.results[0].output.includes('(1)'), 'collision should auto-rename');
    const r3 = await convertBatch({ inputs: [path.join(media, 'clip.mkv')], target: 'gif', outputDir: out, gifWidth: 96 });
    assert.equal(r3.failed, 0, JSON.stringify(r3.results));
    assert.ok((await fs.stat(path.join(out, 'clip.gif'))).size > 0);
  });

  await test('integration: checkEnvironment reports formats + ffprobe version', async () => {
    const env = await checkEnvironment({});
    assert.equal(env.ffmpegFound, true);
    assert.ok(env.supportedVideo.includes('mp4'));
    assert.ok(env.supportedAudio.includes('mp3'));
    if (env.ffprobeFound) assert.match(env.ffprobeVersion, /ffprobe/i);
  });

  await test('integration: corrupt same-format file reported failed, valid one skipped', async () => {
    const env = await checkEnvironment({});
    if (!env.ffprobeFound) return;
    const dir = path.join(tmp, 'corrupt');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '损坏文件.mp4'), 'not a real mp4 file');
    gen(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x48:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, '好文件.mp4')]);
    const plan = await planConversion(
      { inputs: [dir], videoTo: 'mp4', outputDir: path.join(tmp, 'out-corrupt') },
      { ffprobePath: env.ffprobePath },
    );
    const bad = plan.items.find((i) => i.input.endsWith('损坏文件.mp4'));
    assert.equal(bad.status, 'failed', JSON.stringify(bad));
    assert.ok(bad.reason.includes('损坏'), bad.reason);
    assert.equal(plan.failed, 1);
    const good = plan.items.find((i) => i.input.endsWith('好文件.mp4'));
    assert.equal(good.status, 'skipped');
    const r = await convertBatch({ inputs: [dir], videoTo: 'mp4', outputDir: path.join(tmp, 'out-corrupt') });
    assert.equal(r.failed, 1, JSON.stringify(r.results));
    assert.equal(r.skipped, 1);
  });

  await test('integration: verification detail + outputDir-inside-input rerun exclusion', async () => {
    const dir = path.join(tmp, 'rerun');
    await fs.mkdir(dir, { recursive: true });
    await fs.copyFile(path.join(media, '图 片.png'), path.join(dir, '图 片.png'));
    await fs.copyFile(path.join(media, 'clip.mkv'), path.join(dir, 'clip.mkv'));
    const out = path.join(dir, 'converted');
    const args = { inputs: [dir], recursive: true, imageTo: 'jpg', videoTo: 'mp4', outputDir: out };
    const r1 = await convertBatch(args);
    assert.equal(r1.failed, 0, JSON.stringify(r1.results));
    assert.equal(r1.total, 2);
    const mkv = r1.results.find((x) => x.input.endsWith('clip.mkv'));
    assert.ok(mkv.verify.includes('验收通过') && mkv.verify.includes('128×96') && mkv.verify.includes('h264'), mkv.verify);
    const r2 = await convertBatch(args);
    assert.equal(r2.total, 2, `rerun must not rescan outputs: ${JSON.stringify(r2.results.map((x) => x.input))}`);
    assert.equal(r2.skipped, 0);
    assert.ok(r2.results.every((x) => x.output.includes('(1)')), 'rerun auto-renames');
    // Explicit direct file inside outputDir is still processed.
    const direct = await planConversion(
      { inputs: [path.join(out, 'clip.mp4')], videoTo: 'mkv', outputDir: out }, {},
    );
    assert.equal(direct.items[0].status, 'ready');
  });

  await test('integration: third run writes (2), never overwrites (1), plan matches convert', async () => {
    const out = path.join(tmp, 'converted-third');
    const args = { inputs: [path.join(media, 'tone.wav')], target: 'mp3', outputDir: out };
    const r1 = await convertBatch(args);
    assert.equal(r1.results[0].output, path.join(out, 'tone.mp3'));
    const r2 = await convertBatch(args);
    assert.equal(r2.results[0].output, path.join(out, 'tone (1).mp3'));
    const before = await fs.readFile(path.join(out, 'tone (1).mp3'));
    const env = await checkEnvironment({});
    const plan = await planConversion(args, { ffprobePath: env.ffprobePath });
    assert.equal(plan.items[0].output, path.join(out, 'tone (2).mp3'), JSON.stringify(plan.items));
    const r3 = await convertBatch(args);
    assert.equal(r3.failed, 0, JSON.stringify(r3.results));
    assert.equal(r3.results[0].output, plan.items[0].output, 'plan path must equal convert path');
    const after = await fs.readFile(path.join(out, 'tone (1).mp3'));
    assert.ok(before.equals(after), 'existing (1) product must not be overwritten');
    assert.ok((await fs.stat(path.join(out, 'tone (2).mp3'))).size > 0);
  });

  await test('integration: convert without ffprobe reports degraded verification', async () => {
    const env = await checkEnvironment({});
    const out = path.join(tmp, 'converted-noprobe');
    const r = await convertBatch(
      { inputs: [path.join(media, 'tone.wav')], target: 'mp3', outputDir: out },
      { ffmpegPath: env.ffmpegPath, ffprobePath: '' },
    );
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.ok(r.results[0].verify.includes('未验收') && r.results[0].verify.includes('ffprobe'), r.results[0].verify);
  });
} else {
  console.log('skip - ffmpeg not available, integration tests skipped');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
