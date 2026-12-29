// Tests: unit + tool-registration stub + real-ffmpeg integration (if present).
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  classifyByExtension, normalizeTarget, allowedTargets, canStreamCopy,
  buildFfmpegArgs, uniqueOutputPath, planConversion, convertBatch, checkEnvironment,
  isPathWithin, formatVerify, explainFfmpegError, parseFfmpegProgress,
  createProgressTracker, startConversionJob, getConversionJob, pauseConversionJob,
  resumeConversionJob, cancelConversionJob, listConversionJobs,
  normalizeHardwareAcceleration, hardwareEncoderForTarget, probeHardwareEncoders,
  normalizeEdit, applicableEdit, describeEdit, expectedDimensions, expectedTrimDuration,
  visualFilterChain, probeFile,
  normalizeExtras, applicableExtras, describeExtras, escapeDrawtextText, escapeFilterPath,
  drawtextFilter, fontCandidates, metadataMismatches, parseImageMetadata, visualPipeline, listFilters,
} from '../lib/core.js';
import {
  PANEL_API_PREFIX, PANEL_VERSION, createPanelRouteHandler,
  validatePanelConversionRequest, validatePanelJobId, validatePanelPlanRequest,
} from '../lib/panel-api.js';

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

await test('hardware acceleration normalization, encoder choice and probe', async () => {
  assert.equal(normalizeHardwareAcceleration({}), 'auto');
  assert.equal(normalizeHardwareAcceleration({ hardwareAcceleration: 'off' }), 'off');
  assert.equal(normalizeHardwareAcceleration({ hardware: true }), 'on');
  assert.throws(() => normalizeHardwareAcceleration({ hardwareAcceleration: 'turbo' }), /只能填 auto/);
  assert.equal(hardwareEncoderForTarget(['h264_qsv', 'h264_nvenc'], 'mp4'), 'h264_nvenc');
  assert.equal(hardwareEncoderForTarget(['vp9_qsv'], 'webm'), 'vp9_qsv');
  assert.equal(hardwareEncoderForTarget(['h264_nvenc'], 'gif'), '');
  const nvenc = buildFfmpegArgs({
    input: 'i.mkv', output: 'o.mp4', kind: 'video', target: 'mp4', copy: false,
    hardwareEncoder: 'h264_nvenc',
  });
  assert.ok(nvenc.includes('h264_nvenc') && nvenc.includes('-cq') && !nvenc.includes('libx264'));
  const qsv = buildFfmpegArgs({
    input: 'i.mkv', output: 'o.webm', kind: 'video', target: 'webm', copy: false,
    hardwareEncoder: 'vp9_qsv',
  });
  assert.ok(qsv.includes('vp9_qsv') && qsv.includes('-global_quality'));
  const probeRunner = async (_cmd, argv) => ({
    code: argv.includes('h264_nvenc') ? 0 : 1,
    stdout: '',
    stderr: argv.includes('h264_nvenc') ? '' : 'no device',
  });
  const verified = await probeHardwareEncoders(
    'ffmpeg-probe-test', new Set(['h264_nvenc', 'h264_qsv']), probeRunner, 'win32',
  );
  assert.deepEqual(verified, ['h264_nvenc']);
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
  for (const f of ['index.js', 'core.js', 'panel-api.js']) {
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
  const routes = [];
  let routeDisposed = false;
  plugin.apply({
    tools: { register: (t) => tools.push(t) },
    inject: (deps, callback) => {
      assert.deepEqual(deps, ['webServer']);
      callback({
        webServer: {
          register: (route) => {
            routes.push(route);
            return () => { routeDisposed = true; };
          },
        },
        effect: (register) => register(),
      });
    },
  });
  assert.equal(routes.length, 1);
  assert.equal(routes[0].kind, 'prefix');
  assert.equal(routes[0].path, PANEL_API_PREFIX);
  assert.equal(routes[0].auth, 'required');
  assert.equal(typeof routes[0].handler, 'function');
  assert.equal(routeDisposed, false);
  assert.deepEqual(tools.map((t) => t.name), ['media_convert_check', 'media_convert_plan', 'media_convert', 'media_convert_start', 'media_convert_status', 'media_convert_pause', 'media_convert_resume', 'media_convert_cancel']);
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
  for (const k of Object.keys(v)) assert.ok(k in check.output.schema.properties, `undeclared output property ${k} (additionalProperties: false would reject it on device)`);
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
      kind: 'video', target: 'mp4', status: 'copied', method: 'copy（直接拷贝，不重编码）', encoder: 'copy',
      reason: '', verify: '验收通过 · 时长 3.0s · 640×360 · h264+aac', edits: '',
      bytesIn: 100, bytesOut: 90, durationSec: 3, width: 640, height: 360, fps: 30, elapsedMs: 100,
    }],
  };
  const text = convert.output.render({}, fake)[0].text;
  assert.ok(text.includes('视频 测试.mkv') && text.includes('视频 测试.mp4'), text);
  assert.ok(text.includes('验收通过') && text.includes('640×360'), text);
  for (const k of Object.keys(convert.output.schema.properties.results.items.properties)) {
    assert.ok(k in fake.results[0], `result missing ${k}`);
  }
  // Job tools: status render shows percent/counts; unknown jobId errors clearly.
  const statusTool = tools[4];
  const fakeJob = {
    jobId: 'job-test-1', state: 'running', queuePosition: 0, hardwareAcceleration: 'auto', hardwareEncoders: ['h264_nvenc'], total: 3, done: 1, converted: 1, copied: 0,
    failed: 0, skipped: 0, cancelled: 0, running: 1, queued: 1, percent: 50,
    elapsedMs: 5000, startedAt: '', finishedAt: '', outputDir: '', message: '',
    entries: [
      { input: 'a.mkv', output: 'a.mp4', kind: 'video', target: 'mp4', state: 'converted', percent: 100, reason: '', verify: '验收通过', method: 'hardware（硬件编码 h264_nvenc）', encoder: 'h264_nvenc', edits: '硬件编码 h264_nvenc', bytesOut: 10 },
      { input: 'b.mkv', output: 'b.mp4', kind: 'video', target: 'mp4', state: 'running', percent: 50, reason: '', verify: '', method: '', encoder: '', edits: '', bytesOut: 0 },
      { input: 'c.mkv', output: 'c.mp4', kind: 'video', target: 'mp4', state: 'queued', percent: 0, reason: '', verify: '', method: '', encoder: '', edits: '', bytesOut: 0 },
    ],
  };
  const jobText = statusTool.output.render({}, fakeJob)[0].text;
  assert.ok(jobText.includes('进度 50%') && jobText.includes('b.mkv') && jobText.includes('50%'), jobText);
  for (const k of Object.keys(statusTool.output.schema.properties)) assert.ok(k in fakeJob, `job missing ${k}`);
  for (const k of Object.keys(statusTool.output.schema.properties.entries.items.properties)) {
    assert.ok(k in fakeJob.entries[0], `entry missing ${k}`);
  }
  await assert.rejects(() => statusTool.execute({ jobId: 'job-nope' }), /找不到转换任务/);
});


await test('friendly error messages cover common ffmpeg failures', () => {
  const cases = [
    ['[mov,mp4] moov atom not found\nInvalid data found when processing input', {}, /损坏|不是真正的/],
    ['Error opening input: Invalid argument', { target: 'mp4' }, /损坏|不是真正的 mp4/],
    ['Permission denied', {}, /没有权限写入/],
    ['av_interleaved_write_frame(): No space left on device', {}, /磁盘空间不足/],
    ["Unknown encoder 'libx264'", { target: 'mp4' }, /缺少.*编码器/],
    ['Decoder (codec hevc) not found for input stream', {}, /无法识别.*编码/],
    ['Could not find codec parameters for stream 0', {}, /无法识别.*编码/],
    ['The file is being used by another process', {}, /被其他程序占用/],
    ['[timeout]', { timeout: true }, /转换超时/],
    ['', { cancelled: true }, /已取消/],
    ['输出文件为空', {}, /没有生成内容/],
    ['Output stream is encrypted, DRM protected', {}, /加密\/DRM/],
    ['something totally unexpected happened', { code: 1 }, /转换失败/],
  ];
  for (const [stderr, ctx, re] of cases) {
    const msg = explainFfmpegError(stderr, ctx);
    assert.match(msg, re, `${stderr} -> ${msg}`);
    assert.ok(!msg.includes('\n'), 'single line: ' + msg);
  }
  // No raw multi-line stderr dump leaks through.
  const dump = explainFfmpegError('line1\nline2\nInvalid data found when processing input', {});
  assert.ok(!dump.includes('line1'), dump);
});

await test('ffmpeg progress parsing + throttled percent tracker', () => {
  const p = parseFfmpegProgress('frame=120\nfps=24.0\nout_time_ms=5000000\nspeed=2x\nprogress=continue\n');
  assert.equal(p.outTimeSec, 5);
  assert.equal(p.frame, 120);
  assert.equal(p.done, false);
  assert.equal(parseFfmpegProgress('out_time=00:01:30.500000\nprogress=end\n').outTimeSec, 90.5);
  const seen = [];
  const tracker = createProgressTracker({ durationSec: 10, onPercent: (x) => seen.push(x.percent) });
  tracker.push('out_time_ms=1000000\nprogress=continue\n'); // 10%
  tracker.push('out_time_ms=1050000\nprogress=continue\n'); // 10% again, throttled
  tracker.push('out_time_ms=5000000\nprog'); // split chunk
  tracker.push('ress=continue\n'); // 50%
  tracker.push('out_time_ms=10000000\nprogress=end\n'); // 100%
  assert.deepEqual(seen, [10, 50, 100]);
  const unknown = [];
  createProgressTracker({ durationSec: 0, onPercent: (x) => unknown.push(x.percent) })
    .push('out_time_ms=1000000\nprogress=end\n');
  assert.deepEqual(unknown, [-1]);
  const argv = buildFfmpegArgs({ input: 'i.mkv', output: 'o.mp4', kind: 'video', target: 'mp4', copy: false });
  assert.ok(argv.includes('-progress') && argv.includes('pipe:1'));
});

await test('edit normalization: aliases, rotate wrap, combinable', () => {
  assert.equal(normalizeEdit({}), null);
  assert.equal(normalizeEdit({ rotate: 0 }), null);
  assert.deepEqual(normalizeEdit({ start: 1, end: 3 }), { trimStart: 1, trimEnd: 3 });
  assert.deepEqual(normalizeEdit({ duration: 2 }), { trimDuration: 2 });
  assert.equal(normalizeEdit({ rotate: -90 }).rotate, 270);
  assert.equal(normalizeEdit({ rotate: 450 }).rotate, 90);
  const combo = normalizeEdit({ trimStart: 1, trimDuration: 2, height: 720, rotate: 90, fps: 29.97 });
  assert.deepEqual(combo, { trimStart: 1, trimDuration: 2, height: 720, rotate: 90, fps: 29.97 });
  assert.ok(describeEdit(combo).includes('裁剪 1s 起 2s'));
  assert.ok(describeEdit(combo).includes('高度 720px'));
  assert.equal(expectedTrimDuration(combo, 10), 2);
  assert.equal(expectedTrimDuration({ trimStart: 8, trimEnd: 20 }, 10), 2);
  assert.deepEqual(
    expectedDimensions({ rotate: 90, height: 64 }, { width: 128, height: 96 }, { even: true }),
    { width: 48, height: 64 },
  );
  assert.deepEqual(
    expectedDimensions({ scale: 0.5 }, { width: 64, height: 48 }, { even: false }),
    { width: 32, height: 24 },
  );
  const chain = visualFilterChain(combo, { even: true, fallbackEvenScale: true }).join(',');
  assert.ok(chain.startsWith('transpose=1,fps=29.97,scale=-2:720'), chain);
  const argv = buildFfmpegArgs({ input: 'a.mkv', output: 'o.mp4', kind: 'video', target: 'mp4', copy: false, edit: combo });
  assert.ok(argv.indexOf('-ss') < argv.indexOf('-i'), 'trim seek before input');
  assert.equal(argv[argv.indexOf('-t') + 1], '2');
});

await test('edit validation rejects illegal params with Chinese guidance', () => {
  const cases = [
    [{ trimStart: -1 }, /裁剪起点.*负数/],
    [{ trimStart: 5, trimEnd: 5 }, /终点.*必须晚于起点/],
    [{ trimStart: 5, trimEnd: 3 }, /终点.*必须晚于起点/],
    [{ trimDuration: 0 }, /裁剪时长.*大于 0/],
    [{ trimEnd: 10, trimDuration: 5 }, /只能给一个/],
    [{ width: 0 }, /宽度.*正整数/],
    [{ height: -720 }, /高度.*正整数/],
    [{ width: 12.5 }, /宽度.*正整数/],
    [{ scale: 0 }, /缩放倍数.*大于 0/],
    [{ scale: 50 }, /倍数不是百分比/],
    [{ scale: 0.5, width: 640 }, /只能给一种/],
    [{ rotate: 45 }, /只支持 90、180、270/],
    [{ fps: 0 }, /帧率.*大于 0/],
    [{ fps: -24 }, /帧率.*大于 0/],
    [{ fps: 'abc' }, /帧率.*必须是数字/],
  ];
  for (const [args, re] of cases) {
    assert.throws(() => normalizeEdit(args), re, JSON.stringify(args));
  }
});

await test('edit applicability per kind/target with ignored reporting', () => {
  const edit = normalizeEdit({ trimStart: 1, trimDuration: 2, width: 640, rotate: 90, fps: 24 });
  const img = applicableEdit(edit, 'image', 'jpg');
  assert.deepEqual(Object.keys(img.applied).sort(), ['rotate', 'width']);
  assert.ok(img.ignored.some((x) => x.includes('裁剪对图片无效')));
  assert.ok(img.ignored.some((x) => x.includes('调帧率对图片无效')));
  const aud = applicableEdit(edit, 'audio', 'mp3');
  assert.deepEqual(Object.keys(aud.applied).sort(), ['trimDuration', 'trimStart']);
  assert.equal(aud.ignored.length, 3);
  const extract = applicableEdit(edit, 'video', 'mp3');
  assert.deepEqual(Object.keys(extract.applied).sort(), ['trimDuration', 'trimStart']);
  const gif = applicableEdit(edit, 'video', 'gif');
  assert.equal(Object.keys(gif.applied).length, 5);
  assert.equal(applicableEdit(null, 'video', 'mp4').applied, null);
});

await test('plan shows edits, same-format+edit is ready, no-ffprobe still plans edits', async () => {
  const dir = path.join(tmp, 'edit-plan');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, '视频 测试.mp4'), 'x');
  await fs.writeFile(path.join(dir, '图 片.png'), 'x');
  const plan = await planConversion(
    { inputs: [dir], imageTo: 'png', videoTo: 'mp4', trimStart: 1, trimDuration: 2, height: 720, outputDir: path.join(tmp, 'edit-plan-out') },
    {},
  );
  assert.equal(plan.ffprobeAvailable, false);
  assert.ok(plan.note.includes('降级') && plan.note.includes('编辑/水印/字幕/元数据'), plan.note);
  assert.ok(plan.edits.includes('裁剪') && plan.edits.includes('720'), plan.edits);
  const vid = plan.items.find((i) => i.input.endsWith('.mp4'));
  assert.equal(vid.status, 'ready', 'same format + trim must really process');
  assert.equal(vid.method, 'reencode', 'edit forces re-encode');
  assert.ok(vid.edits.includes('裁剪 1s 起 2s') && vid.edits.includes('高度 720px'), vid.edits);
  const img = plan.items.find((i) => i.input.endsWith('.png'));
  assert.equal(img.status, 'ready', 'same format + resize must really process');
  assert.ok(img.edits.includes('裁剪对图片无效'), img.edits);
  // Illegal edit params reject the whole plan with a Chinese message.
  await assert.rejects(
    () => planConversion({ inputs: [dir], videoTo: 'mp4', fps: 0 }, {}),
    /帧率 fps 必须大于 0/,
  );
  await assert.rejects(
    () => convertBatch({ inputs: [dir], videoTo: 'mp4', rotate: 45 }),
    /只支持 90、180、270/,
  );
});

await test('extras normalization: watermark/subtitle/metadata, aliases', () => {
  assert.equal(normalizeExtras({}), null);
  const x = normalizeExtras({
    watermarkText: '梦轩出品', watermarkPosition: '右下', watermarkOpacity: 0.5,
    watermarkColor: '#FFCC00', watermarkFontSize: 36,
    subtitleFile: 'D:\\字幕\\a.srt',
    metadataTitle: '标题', metadataAuthor: '作者', metadataDate: '2026-12-28',
  });
  assert.equal(x.watermarkPosition, 'bottom-right');
  assert.equal(x.watermarkColor, '0xFFCC00');
  assert.deepEqual(x.metadata, { title: '标题', artist: '作者', date: '2026-12-28' });
  const y = normalizeExtras({ metadata: { author: '甲', album: '乙' }, clearMetadata: true, subtitleTrack: 1 });
  assert.deepEqual(y.metadata, { artist: '甲', album: '乙' });
  assert.equal(y.clearMetadata, true);
  assert.ok(describeExtras(x).includes('文字水印「梦轩出品」@bottom-right'));
  assert.ok(describeExtras(x).includes('烧字幕 a.srt'));
  assert.ok(describeExtras(y).includes('清除原有元数据'));
  // Escaping: colon/quote/percent/Chinese survive the filter parser.
  assert.equal(escapeDrawtextText("a:b'c%d"), "a\\:b\\'c%d");
  assert.equal(escapeFilterPath('C:\\Windows\\Fonts\\msyh.ttc'), 'C\\:/Windows/Fonts/msyh.ttc');
  assert.equal(escapeFilterPath('/tmp/字幕 测试.srt'), '/tmp/字幕 测试.srt');
  const dt = drawtextFilter({ watermarkText: '中文:水印', watermarkPosition: 'center', fontFile: 'C:\\Windows\\Fonts\\msyh.ttc' });
  assert.ok(dt.includes("fontfile='C\\:/Windows/Fonts/msyh.ttc'"), dt);
  assert.ok(dt.includes("text='中文\\:水印'"), dt);
  assert.ok(dt.includes('expansion=none'), dt);
  const winFonts = fontCandidates('win32', {});
  assert.ok(winFonts[0].endsWith('simhei.ttf'), winFonts.join(','));
  assert.ok(winFonts.some((p) => p.endsWith('msyh.ttc')));
  assert.ok(!winFonts.some((p) => p.endsWith('arial.ttf')), 'arial has no CJK glyphs');
  assert.deepEqual(metadataMismatches({ title: 'a', date: '2026-12-28' }, { title: 'a', date: '2026:12:28 00:00:00' }), []);
  assert.deepEqual(metadataMismatches({ title: 'a' }, {}), ['title']);
  const pipe = visualPipeline(null, { watermarkImage: 'wm.png', watermarkScale: 0.25, watermarkOpacity: 0.6 },
    { even: true, fallbackEvenScale: true });
  assert.equal(pipe.complex, true);
  assert.ok(pipe.graph.includes('scale2ref') && pipe.graph.includes('overlay='), pipe.graph);
  assert.ok(pipe.graph.includes("w='in_w*0.25'"), pipe.graph);
  const argv = buildFfmpegArgs({
    input: 'a.mp4', output: 'o.mp4', kind: 'video', target: 'mp4', copy: true,
    extras: { metadata: { title: 'T' }, clearMetadata: true },
  });
  assert.ok(argv.includes('-map_metadata') && argv[argv.indexOf('-map_metadata') + 1] === '-1');
  assert.ok(argv.includes('title=T'));
  const ex = buildFfmpegArgs({
    input: 'a.mkv', output: 'o.srt', kind: 'video', target: 'srt', copy: false,
    extras: { extractSubtitle: true, subtitleTrack: 1 },
  });
  assert.ok(ex.includes('0:s:1') && ex.includes('srt'));
});

await test('listFilters parses ffmpeg 6.0 (3 flag chars) and 9.x (2 flag chars)', async () => {
  const fake = (out) => async () => ({ code: 0, stdout: out, stderr: '' });
  const ff6 = [
    'Filters:',
    '  T.. = Timeline support',
    '  .S. = Slice threading',
    '  ..C = Command support',
    ' ------',
    ' T.. drawtext          V->V       Draw text on top of video frames using libfreetype library.',
    ' TS. overlay           VV->V      Overlay a video source on top of the input.',
    ' T.. subtitles         V->V       Render text subtitles onto input video using libass.',
  ].join('\n');
  const set6 = await listFilters('ffmpeg', fake(ff6));
  assert.ok(set6.has('drawtext') && set6.has('overlay') && set6.has('subtitles'), [...set6].join(','));
  const ff9 = ' T. drawtext          V->V       Draw text\n TS overlay           VV->V      Overlay\n .. subtitles         V->V       Render';
  const set9 = await listFilters('ffmpeg', fake(ff9));
  assert.ok(set9.has('drawtext') && set9.has('overlay') && set9.has('subtitles'), [...set9].join(','));
});

await test('extras validation rejects illegal params with Chinese guidance', () => {
  const cases = [
    [{ watermarkText: 'x', watermarkPosition: 'middle' }, /九宫格/],
    [{ watermarkText: 'x', watermarkOpacity: 50 }, /不是百分比/],
    [{ watermarkText: 'x', watermarkOpacity: 0 }, /0 到 1/],
    [{ watermarkText: 'x', watermarkFontSize: 4 }, /字号/],
    [{ watermarkText: 'x', watermarkColor: 'red!' }, /颜色/],
    [{ watermarkImage: 'a.txt' }, /不是图片文件/],
    [{ watermarkImage: 'a.png', watermarkScale: 20 }, /不是百分比/],
    [{ watermarkPosition: 'center' }, /没有给水印内容/],
    [{ subtitleFile: 'a.txt' }, /只支持 .srt 或 .ass/],
    [{ subtitleTrack: -1 }, /字幕轨序号/],
    [{ subtitleTrack: 0.5 }, /字幕轨序号/],
    [{ metadata: { genre: '流行' } }, /不支持/],
    [{ metadataDate: '28/12/2026' }, /日期.*格式不对/],
    [{ metadataTitle: 'x'.repeat(501) }, /太长/],
  ];
  for (const [args, re] of cases) {
    assert.throws(() => normalizeExtras(args), re, JSON.stringify(args));
  }
});

await test('extras applicability per kind/target with ignored reporting', () => {
  const x = normalizeExtras({
    watermarkText: '水印', subtitleFile: 'a.srt', metadataTitle: '标题',
  });
  const aud = applicableExtras(x, 'audio', 'mp3');
  assert.deepEqual(Object.keys(aud.applied), ['metadata']);
  assert.equal(aud.ignored.length, 2);
  const img = applicableExtras(x, 'image', 'webp');
  assert.ok(img.applied.watermarkText);
  assert.ok(img.ignored.some((s) => s.includes('烧字幕对图片无效')));
  assert.ok(img.ignored.some((s) => s.includes('元数据写入 webp')));
  const png = applicableExtras(x, 'image', 'png');
  assert.ok(png.applied.metadata, 'png metadata applies');
  const extract = applicableExtras(x, 'video', 'srt');
  assert.equal(extract.applied.extractSubtitle, true);
  assert.equal(extract.ignored.length, 3);
  const bareExtract = applicableExtras(null, 'video', 'srt');
  assert.equal(bareExtract.applied.extractSubtitle, true);
  assert.equal(applicableExtras(null, 'video', 'mp4').applied, null);
});

await test('plan shows extras, missing prerequisites fail per item', async () => {
  const dir = path.join(tmp, 'extras-plan');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, '视频 测试.mp4'), 'x');
  await fs.writeFile(path.join(dir, '图 片.png'), 'x');
  const plan = await planConversion(
    {
      inputs: [dir], imageTo: 'png', videoTo: 'mp4', outputDir: path.join(tmp, 'extras-plan-out'),
      watermarkText: '梦轩', metadataTitle: '标题',
    }, {},
  );
  const vid = plan.items.find((i) => i.input.endsWith('.mp4'));
  assert.equal(vid.status, 'ready');
  assert.equal(vid.method, 'reencode', 'watermark forces re-encode');
  assert.ok(vid.edits.includes('文字水印「梦轩」') && vid.edits.includes('写元数据 标题=标题'), vid.edits);
  assert.ok(plan.edits.includes('文字水印'), plan.edits);
  const badFont = await planConversion(
    { inputs: [dir], videoTo: 'mp4', watermarkText: 'x', fontFile: path.join(tmp, '没有这个字体.ttc') }, {},
  );
  assert.ok(badFont.items.every((i) => i.status !== 'ready' || !i.input.endsWith('.mp4')));
  const badVid = badFont.items.find((i) => i.input.endsWith('.mp4'));
  assert.equal(badVid.status, 'failed');
  assert.ok(badVid.reason.includes('fontFile'), badVid.reason);
  const badSub = await planConversion(
    { inputs: [dir], videoTo: 'mp4', subtitleFile: path.join(tmp, '没有这个字幕.srt') }, {},
  );
  const badSubVid = badSub.items.find((i) => i.input.endsWith('.mp4'));
  assert.equal(badSubVid.status, 'failed');
  assert.ok(badSubVid.reason.includes('字幕文件'), badSubVid.reason);
  await assert.rejects(
    () => planConversion({ inputs: [dir], videoTo: 'mp4', watermarkOpacity: 50, watermarkText: 'x' }, {}),
    /不是百分比/,
  );
});

const waitForJob = async (jobId, states) => {
  for (let i = 0; i < 200; i++) {
    const snap = getConversionJob(jobId);
    if (snap && states.includes(snap.state)) return snap;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('job did not reach ' + states.join('/'));
};

await test('job lifecycle with fake runner: start -> status done, percent 100', async () => {
  const dir = path.join(tmp, 'job-ok');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.png'), 'x');
  await fs.writeFile(path.join(dir, 'b.wav'), 'x');
  await fs.writeFile(path.join(dir, 'c.txt'), 'x');
  const fakeRunner = async (cmd, argv, opts) => {
    if (cmd === 'ffprobe') {
      return { code: 0, stdout: JSON.stringify({ format: { duration: '10' }, streams: [{ codec_type: 'video', codec_name: 'png', width: 8, height: 8 }] }), stderr: '' };
    }
    const output = argv[argv.length - 1];
    if (opts.onStdout) opts.onStdout('out_time_ms=5000000\nprogress=continue\n');
    await new Promise((r) => setTimeout(r, 20));
    await fs.writeFile(output, 'converted');
    if (opts.onStdout) opts.onStdout('out_time_ms=10000000\nprogress=end\n');
    return { code: 0, stdout: '', stderr: '' };
  };
  const started = await startConversionJob(
    { inputs: [dir], imageTo: 'jpg', audioTo: 'mp3', outputDir: path.join(tmp, 'job-ok-out') },
    { ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe', runner: fakeRunner, hardwareEncoders: [] },
  );
  assert.ok(started.jobId.startsWith('job-'));
  assert.equal(started.total, 3);
  assert.equal(started.state, 'running');
  const done = await waitForJob(started.jobId, ['done', 'failed', 'cancelled']);
  assert.equal(done.state, 'done', JSON.stringify(done));
  assert.equal(done.percent, 100);
  assert.equal(done.done, 2);
  assert.equal(done.skipped, 1);
  assert.equal(done.failed, 0);
  assert.ok(done.entries.every((e) => e.percent === 100));
  assert.ok(done.elapsedMs >= 0 && done.finishedAt);
  assert.equal(getConversionJob('job-does-not-exist'), null);
});

await test('job cancel kills running work and marks the rest cancelled', async () => {
  const dir = path.join(tmp, 'job-cancel');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'a.wav'), 'x');
  await fs.writeFile(path.join(dir, 'b.wav'), 'x');
  let ffmpegStarted = false;
  const hangingRunner = (cmd, argv, opts) => new Promise((resolve) => {
    ffmpegStarted = true;
    const done = () => resolve({ code: -1, stdout: '', stderr: '' });
    if (opts.signal && opts.signal.aborted) done();
    else if (opts.signal) opts.signal.addEventListener('abort', done, { once: true });
  });
  const started = await startConversionJob(
    { inputs: [dir], audioTo: 'mp3', outputDir: path.join(tmp, 'job-cancel-out'), concurrency: 1 },
    { ffmpegPath: 'ffmpeg', ffprobePath: '', runner: hangingRunner, hardwareEncoders: [] },
  );
  for (let i = 0; i < 100 && !ffmpegStarted; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(ffmpegStarted, 'ffmpeg should be running before cancel');
  const mid = getConversionJob(started.jobId);
  assert.equal(mid.state, 'running');
  assert.equal(mid.running, 1);
  assert.equal(mid.queued, 1);
  const cancelled = await cancelConversionJob(started.jobId);
  assert.equal(cancelled.state, 'cancelled', JSON.stringify(cancelled));
  assert.equal(cancelled.cancelled, 2);
  assert.ok(cancelled.entries.every((e) => e.state === 'cancelled' && /已取消/.test(e.reason)), JSON.stringify(cancelled.entries));
  assert.equal(await cancelConversionJob('job-does-not-exist'), null);
  // Originals untouched.
  assert.equal(await fs.readFile(path.join(dir, 'a.wav'), 'utf8'), 'x');
});

await test('job queue: second batch waits, pause/resume and cancel work', async () => {
  const dir = path.join(tmp, 'job-queue');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'slow.wav'), 'x');
  await fs.writeFile(path.join(dir, 'fast.wav'), 'x');
  const runner = (cmd, argv, opts) => new Promise((resolve) => {
    const input = argv.find((arg) => String(arg).endsWith('.wav')) || '';
    const output = argv[argv.length - 1];
    if (input.includes('slow.wav')) {
      const done = () => resolve({ code: -1, stdout: '', stderr: '' });
      if (opts.signal && opts.signal.aborted) done();
      else if (opts.signal) opts.signal.addEventListener('abort', done, { once: true });
      return;
    }
    fs.writeFile(output, 'converted').then(() => resolve({ code: 0, stdout: '', stderr: '' }));
  });
  const deps = { ffmpegPath: 'ffmpeg', ffprobePath: '', runner, hardwareEncoders: [] };
  const first = await startConversionJob(
    { inputs: [path.join(dir, 'slow.wav')], audioTo: 'mp3', outputDir: path.join(tmp, 'job-queue-out1'), concurrency: 1 },
    deps,
  );
  const second = await startConversionJob(
    { inputs: [path.join(dir, 'fast.wav')], audioTo: 'mp3', outputDir: path.join(tmp, 'job-queue-out2'), concurrency: 1 },
    deps,
  );
  assert.equal(first.state, 'running', JSON.stringify(first));
  assert.equal(second.state, 'queued', JSON.stringify(second));
  assert.equal(second.queuePosition, 1);
  const pausedSecond = await pauseConversionJob(second.jobId);
  assert.equal(pausedSecond.state, 'paused');
  const resumedSecond = await resumeConversionJob(second.jobId);
  assert.equal(resumedSecond.state, 'queued');
  const pausedFirst = await pauseConversionJob(first.jobId);
  assert.equal(pausedFirst.state, 'paused', JSON.stringify(pausedFirst));
  assert.equal(pausedFirst.entries[0].state, 'queued');
  assert.match(pausedFirst.entries[0].reason, /续转时会从这个文件重新开始/);
  const doneSecond = await waitForJob(second.jobId, ['done', 'failed', 'cancelled']);
  assert.equal(doneSecond.state, 'done', JSON.stringify(doneSecond));
  const resumedFirst = await resumeConversionJob(first.jobId);
  assert.equal(resumedFirst.state, 'running', JSON.stringify(resumedFirst));
  const cancelledFirst = await cancelConversionJob(first.jobId);
  assert.equal(cancelledFirst.state, 'cancelled');
  assert.ok(listConversionJobs().some((job) => job.jobId === first.jobId));
});

await test('hardware auto falls back to software, forced hardware reports missing encoder', async () => {
  const dir = path.join(tmp, 'hardware-fallback');
  await fs.mkdir(dir, { recursive: true });
  const input = path.join(dir, 'clip.mkv');
  await fs.writeFile(input, 'x');
  const runner = async (_cmd, argv) => {
    if (argv.includes('h264_nvenc')) {
      return { code: 1, stdout: '', stderr: 'Cannot load nvcuda.dll' };
    }
    await fs.writeFile(argv[argv.length - 1], 'converted');
    return { code: 0, stdout: '', stderr: '' };
  };
  const auto = await convertBatch(
    { inputs: [input], videoTo: 'mp4', outputDir: path.join(tmp, 'hardware-auto-out'), hardwareAcceleration: 'auto' },
    { ffmpegPath: 'ffmpeg', ffprobePath: '', runner, hardwareEncoders: ['h264_nvenc'] },
  );
  assert.equal(auto.failed, 0, JSON.stringify(auto.results));
  assert.equal(auto.results[0].encoder, 'libx264');
  assert.match(auto.results[0].method, /退回软件编码/);
  const forced = await convertBatch(
    { inputs: [input], videoTo: 'mp4', outputDir: path.join(tmp, 'hardware-on-out'), hardwareAcceleration: 'on' },
    { ffmpegPath: 'ffmpeg', ffprobePath: '', runner, hardwareEncoders: [] },
  );
  assert.equal(forced.failed, 1, JSON.stringify(forced.results));
  assert.match(forced.results[0].reason, /强制硬件加速/);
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
  await test('integration: background job converts with real ffmpeg', async () => {
    const out = path.join(tmp, 'job-real-out');
    const started = await startConversionJob({
      inputs: [path.join(media, 'tone.wav'), path.join(media, 'clip.mkv')],
      audioTo: 'mp3', videoTo: 'mp4', outputDir: out,
    });
    assert.equal(started.total, 2);
    const done = await waitForJob(started.jobId, ['done', 'failed', 'cancelled']);
    assert.equal(done.state, 'done', JSON.stringify(done));
    assert.equal(done.percent, 100);
    assert.equal(done.done, 2);
    assert.ok((await fs.stat(path.join(out, 'tone.mp3'))).size > 0);
    assert.ok((await fs.stat(path.join(out, 'clip.mp4'))).size > 0);
  });

  // ---- v0.3.0 edit suite (real ffmpeg) ----
  const editMedia = path.join(tmp, 'edit-media');
  await fs.mkdir(editMedia, { recursive: true });
  gen(['-f', 'lavfi', '-i', 'testsrc=duration=3:size=128x96:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=660:duration=3',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(editMedia, '视频 测试.mkv')]);
  gen(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', path.join(editMedia, '长音频.wav')]);
  gen(['-f', 'lavfi', '-i', 'color=c=blue:s=64x48', '-frames:v', '1', path.join(editMedia, '图 片.png')]);
  const env3 = await checkEnvironment({});
  const probeOut = (p) => probeFile(env3.ffprobePath, p);

  await test('integration edit: trim video (forces re-encode) + trim audio', async () => {
    const out = path.join(tmp, 'edit-trim-out');
    const r = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'mp4', outputDir: out,
      trimStart: 1, trimDuration: 1,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.equal(r.results[0].status, 'converted', 'trim must not stream-copy');
    assert.ok(r.results[0].edits.includes('裁剪'), r.results[0].edits);
    const p = await probeOut(r.results[0].output);
    assert.ok(Math.abs(p.durationSec - 1) < 0.35, `duration ${p.durationSec}`);
    assert.ok(r.results[0].verify.includes('验收通过'), r.results[0].verify);
    const r2 = await convertBatch({
      inputs: [path.join(editMedia, '长音频.wav')], target: 'mp3', outputDir: out,
      trimStart: 0.5, trimEnd: 1.5,
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    const p2 = await probeOut(r2.results[0].output);
    assert.ok(Math.abs(p2.durationSec - 1) < 0.35, `audio duration ${p2.durationSec}`);
    // Trim start beyond the file: human-readable failure, batch survives.
    const r3 = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv'), path.join(editMedia, '长音频.wav')],
      videoTo: 'mp4', audioTo: 'mp3', outputDir: path.join(tmp, 'edit-trim-bad-out'),
      trimStart: 99,
    });
    assert.equal(r3.failed, 2, JSON.stringify(r3.results));
    assert.ok(r3.results.every((x) => /超过这个文件的总时长/.test(x.reason)), JSON.stringify(r3.results));
  });

  await test('integration edit: resize height (720p style) + image scale half', async () => {
    const out = path.join(tmp, 'edit-resize-out');
    const r = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'mp4', outputDir: out, height: 48,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [64, 48]);
    assert.equal(r.results[0].width, 64);
    const r2 = await convertBatch({
      inputs: [path.join(editMedia, '图 片.png')], target: 'png', outputDir: out, scale: 0.5,
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    const p2 = await probeOut(r2.results[0].output);
    assert.deepEqual([p2.width, p2.height], [32, 24]);
    // Width+height box: fit inside, keep aspect, no stretch.
    const r3 = await convertBatch({
      inputs: [path.join(editMedia, '图 片.png')], target: 'jpg', outputDir: out, width: 32, height: 32,
    });
    assert.equal(r3.failed, 0, JSON.stringify(r3.results));
    const p3 = await probeOut(r3.results[0].output);
    assert.deepEqual([p3.width, p3.height], [32, 24]);
  });

  await test('integration edit: rotate image 90 + video 270 swaps dimensions', async () => {
    const out = path.join(tmp, 'edit-rotate-out');
    const r = await convertBatch({
      inputs: [path.join(editMedia, '图 片.png')], target: 'png', outputDir: out, rotate: 90,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [48, 64]);
    const r2 = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'mp4', outputDir: out, rotate: 270,
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    const p2 = await probeOut(r2.results[0].output);
    assert.deepEqual([p2.width, p2.height], [96, 128]);
  });

  await test('integration edit: fps change on video and GIF', async () => {
    const out = path.join(tmp, 'edit-fps-out');
    const r = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'mp4', outputDir: out, fps: 10,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    const p = await probeOut(r.results[0].output);
    assert.ok(Math.abs(p.fps - 10) < 1, `fps ${p.fps}`);
    assert.equal(r.results[0].fps, p.fps);
    assert.ok(r.results[0].verify.includes('10fps'), r.results[0].verify);
    const r2 = await convertBatch({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'gif', outputDir: out,
      fps: 5, width: 64, trimDuration: 1,
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    const p2 = await probeOut(r2.results[0].output);
    assert.deepEqual([p2.width, p2.height], [64, 48]);
    assert.ok(Math.abs(p2.fps - 5) < 1, `gif fps ${p2.fps}`);
  });

  await test('integration edit: combined trim+resize+rotate+fps, Chinese+space name, original untouched', async () => {
    const src = path.join(editMedia, '视频 测试.mkv');
    const before = await fs.readFile(src);
    const out = path.join(tmp, 'edit-combo-out');
    const r = await convertBatch({
      inputs: [src], target: 'mp4', outputDir: out,
      trimStart: 0.5, trimDuration: 1.5, rotate: 90, height: 64, fps: 15,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [48, 64], 'rotate then height=64');
    assert.ok(Math.abs(p.durationSec - 1.5) < 0.35, `duration ${p.durationSec}`);
    assert.ok(Math.abs(p.fps - 15) < 1.5, `fps ${p.fps}`);
    assert.ok((await fs.readFile(src)).equals(before), 'original must not change');
    // Rerun does not overwrite the first product.
    const r2 = await convertBatch({
      inputs: [src], target: 'mp4', outputDir: out,
      trimStart: 0.5, trimDuration: 1.5, rotate: 90, height: 64, fps: 15,
    });
    assert.ok(r2.results[0].output.includes('(1)'), r2.results[0].output);
  });

  await test('integration edit: background job carries edit params', async () => {
    const out = path.join(tmp, 'edit-job-out');
    const started = await startConversionJob({
      inputs: [path.join(editMedia, '视频 测试.mkv')], target: 'mp4', outputDir: out,
      trimDuration: 1, height: 48,
    });
    assert.ok(started.entries[0].edits.includes('裁剪'), JSON.stringify(started.entries));
    const done = await waitForJob(started.jobId, ['done', 'failed', 'cancelled']);
    assert.equal(done.state, 'done', JSON.stringify(done));
    assert.ok(done.entries[0].edits.includes('高度 48px'), JSON.stringify(done.entries));
    const p = await probeOut(done.entries[0].output);
    assert.deepEqual([p.width, p.height], [64, 48]);
    assert.ok(Math.abs(p.durationSec - 1) < 0.35, `duration ${p.durationSec}`);
  });

  await test('integration edit: without ffprobe edit still applies, verify degraded clearly', async () => {
    const out = path.join(tmp, 'edit-noprobe-out');
    const r = await convertBatch(
      { inputs: [path.join(editMedia, '图 片.png')], target: 'jpg', outputDir: out, scale: 0.5 },
      { ffmpegPath: env3.ffmpegPath, ffprobePath: '' },
    );
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.ok(r.results[0].verify.includes('未验收') && r.results[0].verify.includes('未核对'), r.results[0].verify);
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [32, 24], 'edit really applied without ffprobe');
  });

  // ---- v0.4.0 extras suite (real ffmpeg) ----
  const extrasMedia = path.join(tmp, 'extras-media');
  await fs.mkdir(extrasMedia, { recursive: true });
  gen(['-f', 'lavfi', '-i', 'testsrc=duration=2:size=320x240:rate=10', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(extrasMedia, '视频 测试.mp4')]);
  gen(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240', '-frames:v', '1', path.join(extrasMedia, '图 片.png')]);
  gen(['-f', 'lavfi', '-i', 'color=c=red:s=80x80', '-frames:v', '1', path.join(extrasMedia, '水印 图.png')]);
  gen(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', path.join(extrasMedia, '歌 曲.wav')]);
  await fs.writeFile(path.join(extrasMedia, '字幕 测试.srt'),
    '1\n00:00:00,200 --> 00:00:00,900\n第一句字幕\n\n2\n00:00:01,200 --> 00:00:01,900\n第二句字幕\n');
  // Video with an embedded subtitle track for extraction tests.
  gen(['-i', path.join(extrasMedia, '视频 测试.mp4'), '-i', path.join(extrasMedia, '字幕 测试.srt'),
    '-map', '0', '-map', '1', '-c', 'copy', '-c:s', 'mov_text', path.join(extrasMedia, '带字幕.mp4')]);

  await test('integration extras: text watermark on image (Chinese + colon + percent)', async () => {
    const out = path.join(tmp, 'extras-textwm-out');
    const r = await convertBatch({
      inputs: [path.join(extrasMedia, '图 片.png')], target: 'png', outputDir: out,
      watermarkText: '中文水印：测试 100%', watermarkPosition: 'bottom-right', watermarkOpacity: 0.8,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.equal(r.results[0].status, 'converted');
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [320, 240], 'watermark must not change dimensions');
    assert.ok((await fs.stat(r.results[0].output)).size > (await fs.stat(path.join(extrasMedia, '图 片.png'))).size);
  });

  await test('integration extras: image watermark on video', async () => {
    const out = path.join(tmp, 'extras-imgwm-out');
    const r = await convertBatch({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'mp4', outputDir: out,
      watermarkImage: path.join(extrasMedia, '水印 图.png'), watermarkScale: 0.25,
      watermarkOpacity: 0.6, watermarkPosition: 'top-right',
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.equal(r.results[0].status, 'converted', 'watermark forces re-encode');
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [320, 240]);
    assert.ok(Math.abs(p.durationSec - 2) < 0.35, `duration ${p.durationSec}`);
  });

  await test('integration extras: burn srt subtitles (Chinese+space path) + trim combo', async () => {
    const out = path.join(tmp, 'extras-burn-out');
    const r = await convertBatch({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'mp4', outputDir: out,
      subtitleFile: path.join(extrasMedia, '字幕 测试.srt'),
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.ok(r.results[0].edits.includes('烧字幕'), r.results[0].edits);
    const p = await probeOut(r.results[0].output);
    assert.deepEqual([p.width, p.height], [320, 240]);
    const r2 = await convertBatch({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'mp4', outputDir: out,
      subtitleFile: path.join(extrasMedia, '字幕 测试.srt'),
      trimStart: 1, trimDuration: 1, height: 120, watermarkText: '组合水印',
      metadataTitle: '组合标题',
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    const p2 = await probeOut(r2.results[0].output);
    assert.deepEqual([p2.width, p2.height], [160, 120]);
    assert.ok(Math.abs(p2.durationSec - 1) < 0.35, `duration ${p2.durationSec}`);
    assert.equal(p2.tags.title, '组合标题');
  });

  await test('integration extras: extract embedded subtitle track, no-track human failure', async () => {
    const out = path.join(tmp, 'extras-extract-out');
    const r = await convertBatch({
      inputs: [path.join(extrasMedia, '带字幕.mp4')], target: 'srt', outputDir: out,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.ok(r.results[0].method.includes('抽字幕轨'), r.results[0].method);
    assert.ok(r.results[0].verify.includes('字幕 2 条'), r.results[0].verify);
    const text = await fs.readFile(r.results[0].output, 'utf8');
    assert.ok(text.includes('-->') && text.includes('第一句字幕'), text);
    const r2 = await convertBatch({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'srt', outputDir: out,
    });
    assert.equal(r2.failed, 1, JSON.stringify(r2.results));
    assert.ok(r2.results[0].reason.includes('没有内嵌字幕轨'), r2.results[0].reason);
    const plan = await planConversion(
      { inputs: [path.join(extrasMedia, '带字幕.mp4')], target: 'srt', subtitleTrack: 3, outputDir: out },
      { ffprobePath: env3.ffprobePath },
    );
    assert.equal(plan.items[0].status, 'failed');
    assert.ok(plan.items[0].reason.includes('只有 1 条字幕轨'), plan.items[0].reason);
  });

  await test('integration extras: metadata write + verify (audio/video), metadata-only copies', async () => {
    const out = path.join(tmp, 'extras-meta-out');
    const r = await convertBatch({
      inputs: [path.join(extrasMedia, '歌 曲.wav')], target: 'mp3', outputDir: out,
      metadataTitle: '测试歌名', metadataArtist: '歌手甲', metadataAlbum: '测试专辑',
      metadataComment: '备注一', metadataDate: '2026',
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    assert.ok(r.results[0].verify.includes('元数据已核对'), r.results[0].verify);
    const p = await probeOut(r.results[0].output);
    assert.equal(p.tags.title, '测试歌名');
    assert.equal(p.tags.artist, '歌手甲');
    assert.equal(p.tags.album, '测试专辑');
    // Same-format metadata-only: stream copy, no re-encode.
    const r2 = await convertBatch({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'mp4', outputDir: out,
      metadataTitle: '新标题', metadataArtist: '作者甲', metadataDate: '2026-12-28',
    });
    assert.equal(r2.failed, 0, JSON.stringify(r2.results));
    assert.equal(r2.results[0].status, 'copied', `metadata-only should copy, got ${r2.results[0].status}`);
    const p2 = await probeOut(r2.results[0].output);
    assert.equal(p2.tags.title, '新标题');
    assert.equal(p2.tags.date, '2026-12-28');
  });

  await test('integration extras: clear metadata (mp3 + png + jpg), image metadata round-trip', async () => {
    const out = path.join(tmp, 'extras-clear-out');
    const withMeta = await convertBatch({
      inputs: [path.join(extrasMedia, '歌 曲.wav')], target: 'mp3', outputDir: out,
      metadataTitle: '要清掉的标题', metadataArtist: '要清掉的作者',
    });
    assert.equal(withMeta.failed, 0, JSON.stringify(withMeta.results));
    const cleared = await convertBatch({
      inputs: [withMeta.results[0].output], target: 'mp3', outputDir: out, clearMetadata: true,
    });
    assert.equal(cleared.failed, 0, JSON.stringify(cleared.results));
    assert.equal(cleared.results[0].status, 'copied');
    assert.ok(cleared.results[0].verify.includes('元数据已清除'), cleared.results[0].verify);
    const pc = await probeOut(cleared.results[0].output);
    assert.ok(!pc.tags.title && !pc.tags.artist, JSON.stringify(pc.tags));
    // PNG metadata: byte copy + text chunks, read back.
    const pngMeta = await convertBatch({
      inputs: [path.join(extrasMedia, '图 片.png')], target: 'png', outputDir: out,
      metadataTitle: '图片标题', metadataArtist: '作者乙', metadataComment: '备注二', metadataDate: '2026-12-28',
    });
    assert.equal(pngMeta.failed, 0, JSON.stringify(pngMeta.results));
    assert.equal(pngMeta.results[0].status, 'copied', 'same-format png metadata is a byte copy');
    const pngTags = await parseImageMetadata(pngMeta.results[0].output);
    assert.equal(pngTags.title, '图片标题');
    assert.equal(pngTags.artist, '作者乙');
    assert.equal(pngTags.comment, '备注二');
    const pngCleared = await convertBatch({
      inputs: [pngMeta.results[0].output], target: 'png', outputDir: out, clearMetadata: true,
    });
    assert.equal(pngCleared.failed, 0, JSON.stringify(pngCleared.results));
    assert.deepEqual(await parseImageMetadata(pngCleared.results[0].output), {});
    // JPG metadata via EXIF, with a watermark re-encode on top.
    const jpgMeta = await convertBatch({
      inputs: [path.join(extrasMedia, '图 片.png')], target: 'jpg', outputDir: out,
      watermarkText: '右下水印',
      metadataTitle: 'JPG标题', metadataArtist: '作者丙', metadataAlbum: '相册',
      metadataComment: '备注三', metadataDate: '2026-12-28',
    });
    assert.equal(jpgMeta.failed, 0, JSON.stringify(jpgMeta.results));
    const jpgTags = await parseImageMetadata(jpgMeta.results[0].output);
    assert.equal(jpgTags.title, 'JPG标题');
    assert.equal(jpgTags.artist, '作者丙');
    assert.equal(jpgTags.album, '相册');
    assert.equal(jpgTags.comment, '备注三');
    const jpgCleared = await convertBatch({
      inputs: [jpgMeta.results[0].output], target: 'jpg', outputDir: out, clearMetadata: true,
    });
    assert.equal(jpgCleared.failed, 0, JSON.stringify(jpgCleared.results));
    assert.deepEqual(await parseImageMetadata(jpgCleared.results[0].output), {});
  });

  await test('integration extras: image watermark scale is fraction of main width', async () => {
    const dir = path.join(tmp, 'wm-scale-media');
    await fs.mkdir(dir, { recursive: true });
    gen(['-f', 'lavfi', '-i', 'color=c=blue:s=800x500', '-frames:v', '1', path.join(dir, 'main.png')]);
    gen(['-f', 'lavfi', '-i', 'color=c=red:s=400x200', '-frames:v', '1', path.join(dir, 'logo.png')]);
    const out = path.join(tmp, 'wm-scale-out');
    const r = await convertBatch({
      inputs: [path.join(dir, 'main.png')], target: 'png', outputDir: out,
      watermarkImage: path.join(dir, 'logo.png'), watermarkScale: 0.2,
      watermarkPosition: 'top-right', watermarkOpacity: 1,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results));
    const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', r.results[0].output,
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 });
    let red = 0;
    for (let i = 0; i + 2 < raw.length; i += 3) {
      if (raw[i] > 150 && raw[i + 1] < 100 && raw[i + 2] < 100) red++;
    }
    // 20% of 800 = 160 wide, logo aspect 2:1 -> 160x80 = 12800 red px.
    // The v0.4.0 bug scaled the logo to 20% of itself: 80x40 = 3200.
    assert.ok(red > 10000 && red < 15000, `red pixels ${red}`);
  });

  await test('integration extras: background job carries watermark+metadata', async () => {
    const out = path.join(tmp, 'extras-job-out');
    const started = await startConversionJob({
      inputs: [path.join(extrasMedia, '视频 测试.mp4')], target: 'mp4', outputDir: out,
      watermarkText: '后台水印', metadataTitle: '后台标题',
    });
    assert.ok(started.entries[0].edits.includes('文字水印'), JSON.stringify(started.entries));
    const done = await waitForJob(started.jobId, ['done', 'failed', 'cancelled']);
    assert.equal(done.state, 'done', JSON.stringify(done));
    const p = await probeOut(done.entries[0].output);
    assert.equal(p.tags.title, '后台标题');
    assert.deepEqual([p.width, p.height], [320, 240]);
  });
} else {
  console.log('skip - ffmpeg not available, integration tests skipped');
}

await test('panel API validation keeps only whitelisted conversion fields', () => {
  const args = validatePanelConversionRequest({
    inputs: ['D:\\桌面\\测试 视频.mp4', 'D:\\桌面\\测试 视频.mp4'],
    imageTo: '.JPEG',
    audioTo: 'mp3',
    videoTo: 'mp4',
    quality: 'small',
    concurrency: 99,
    outputDir: 'D:\\桌面\\产物',
    recursive: true,
    overwrite: 'overwrite',
    ffmpegPath: 'C:\\evil.exe',
    start: 99,
    metadata: { title: '对象形式不应透传' },
    trimStart: 2,
    trimDuration: 3,
    height: 720,
    rotate: 90,
    fps: 24,
    watermarkText: '梦轩出品',
    watermarkPosition: 'bottom-right',
    watermarkOpacity: 0.6,
    subtitleFile: 'D:\\桌面\\字幕 测试.srt',
    subtitleTrack: 1,
    metadataTitle: '面板标题',
    metadataArtist: '梦轩',
    clearMetadata: true,
  });
  assert.deepEqual(args, {
    inputs: ['D:\\桌面\\测试 视频.mp4'],
    imageTo: 'jpg',
    audioTo: 'mp3',
    videoTo: 'mp4',
    quality: 'small',
    hardwareAcceleration: 'auto',
    concurrency: 2,
    recursive: true,
    overwrite: 'rename',
    outputDir: 'D:\\桌面\\产物',
    trimStart: 2,
    trimDuration: 3,
    height: 720,
    rotate: 90,
    fps: 24,
    watermarkText: '梦轩出品',
    watermarkPosition: 'bottom-right',
    watermarkOpacity: 0.6,
    subtitleFile: 'D:\\桌面\\字幕 测试.srt',
    subtitleTrack: 1,
    metadataTitle: '面板标题',
    metadataArtist: '梦轩',
    clearMetadata: true,
  });
  assert.equal(validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4' }).quality, 'balanced');
  assert.equal(validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4' }).hardwareAcceleration, 'auto');
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', hardwareAcceleration: 'turbo' }),
    /硬件加速只能选/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: [], videoTo: 'mp4' }),
    /至少一个文件/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'exe' }),
    /不支持/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', quality: 'ultra' }),
    /质量档位/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', trimEnd: 3, trimDuration: 2 }),
    /只能选一个/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', scale: 0.5, height: 720 }),
    /只能选一种/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', watermarkOpacity: 50 }),
    /水印透明度/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', watermarkOpacity: 0.5 }),
    /先填写文字水印/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', subtitleFile: 'D:\\字幕.txt' }),
    /只支持 .srt/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp3'], audioTo: 'mp3', metadataDate: '28-12-2026' }),
    /元数据日期/,
  );
  assert.equal(validatePanelJobId('job-abc123-4'), 'job-abc123-4');
  assert.throws(() => validatePanelJobId('../job-abc123-4'), /任务编号/);
});

await test('panel API check/plan/start/status/cancel and bad requests', async () => {
  let planArgs = null;
  let startArgs = null;
  let fakeJob = null;
  const fakeJobs = new Map();
  let fakeJobSeq = 0;
  const snapshot = (job = fakeJob) => ({ ...job, entries: job.entries.map((entry) => ({ ...entry })) });
  const handler = createPanelRouteHandler({
    checkEnvironment: async () => ({ ffmpegFound: true, ffmpegVersion: 'ffmpeg version 6.0' }),
    findBinary: async () => ({ path: 'C:\\ffmpeg\\bin\\ffprobe.exe', version: 'ffprobe version 9.1' }),
    planConversion: async (args, deps) => {
      planArgs = { args, deps };
      return {
        ok: true, total: 1, ready: 1, skipped: 0, missing: 0, failed: 0,
        ffprobeAvailable: true, edits: '', note: '',
        items: [{
          input: args.inputs[0], kind: 'video', target: 'mp4',
          output: 'D:\\桌面\\converted\\测试 视频.mp4', status: 'ready',
          method: 'reencode', reason: '', edits: '',
        }],
      };
    },
    startConversionJob: async (args) => {
      startArgs = args;
      fakeJobSeq += 1;
      fakeJob = {
        jobId: `job-paneltest-${fakeJobSeq}`,
        state: fakeJobSeq === 1 ? 'running' : 'queued',
        queuePosition: fakeJobSeq === 1 ? 0 : 1,
        hardwareAcceleration: args.hardwareAcceleration,
        hardwareEncoders: ['h264_nvenc'],
        total: 1, done: 0,
        converted: 0, copied: 0, failed: 0, skipped: 0, cancelled: 0,
        running: 1, queued: 0, percent: 25, elapsedMs: 100,
        startedAt: new Date().toISOString(), finishedAt: '', outputDir: '',
        message: '',
        entries: [{
          input: args.inputs[0], output: 'D:\\桌面\\converted\\测试 图片.webp',
          kind: 'image', target: 'webp', state: 'running', percent: 25,
          reason: '', verify: '', method: '', encoder: '', edits: '', bytesOut: 0,
        }],
      };
      fakeJobs.set(fakeJob.jobId, fakeJob);
      return snapshot();
    },
    getConversionJob: (jobId) => (fakeJobs.has(jobId) ? snapshot(fakeJobs.get(jobId)) : null),
    pauseConversionJob: async (jobId) => {
      const job = fakeJobs.get(jobId);
      if (!job) return null;
      job.state = 'paused';
      job.message = '已暂停。';
      return snapshot(job);
    },
    resumeConversionJob: async (jobId) => {
      const job = fakeJobs.get(jobId);
      if (!job) return null;
      job.state = 'queued';
      job.queuePosition = 1;
      job.message = '已续转，等待队列运行。';
      return snapshot(job);
    },
    cancelConversionJob: async (jobId) => {
      if (!fakeJobs.has(jobId)) return null;
      fakeJob = {
        ...fakeJobs.get(jobId),
        state: 'cancelled',
        running: 0,
        cancelled: 1,
        finishedAt: new Date().toISOString(),
        message: '已取消，半成品已清理。',
        entries: fakeJobs.get(jobId).entries.map((entry) => ({
          ...entry, state: 'cancelled', reason: '已取消，原文件没有动。',
        })),
      };
      fakeJobs.set(jobId, fakeJob);
      return snapshot();
    },
    maxBodyBytes: 1024,
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}${PANEL_API_PREFIX}`;
  const panelHeaders = {
    'Content-Type': 'application/json',
    'X-DSH-Media-Convert-Panel': '1',
  };
  const conversionBody = {
    inputs: ['D:\\桌面\\测试 图片.jpg'],
    imageTo: 'webp', audioTo: 'mp3', videoTo: 'mp4', quality: 'small', hardwareAcceleration: 'on',
    trimStart: 1, trimDuration: 2, height: 720, rotate: 90, fps: 24,
    watermarkText: '梦轩出品', watermarkOpacity: 0.6,
    metadataTitle: '面板标题', clearMetadata: true,
    overwrite: 'overwrite', ffmpegPath: 'C:\\evil.exe',
  };
  try {
    const checkResponse = await fetch(`${base}/check`);
    assert.equal(checkResponse.status, 200);
    const checkBody = await checkResponse.json();
    assert.equal(checkBody.ok, true);
    assert.equal(checkBody.data.panelVersion, PANEL_VERSION);
    assert.equal(checkBody.data.mode, 'panel');
    assert.equal(checkBody.data.readOnly, true);
    assert.equal(checkBody.data.environment.ffmpegFound, true);

    const planResponse = await fetch(`${base}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        inputs: ['D:\\桌面\\测试 视频.mp4'],
        imageTo: 'webp', audioTo: 'mp3', videoTo: 'mp4', quality: 'high',
      }),
    });
    assert.equal(planResponse.status, 200);
    const planBody = await planResponse.json();
    assert.equal(planBody.data.plan.items[0].status, 'ready');
    assert.equal(planArgs.args.inputs[0], 'D:\\桌面\\测试 视频.mp4');
    assert.equal(planArgs.args.quality, 'high');
    assert.equal(planArgs.deps.ffprobePath, 'C:\\ffmpeg\\bin\\ffprobe.exe');

    const noLatest = await fetch(`${base}/status`);
    assert.equal(noLatest.status, 404);
    assert.equal((await noLatest.json()).error.code, 'job_not_found');

    const startWithoutHeader = await fetch(`${base}/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(conversionBody),
    });
    assert.equal(startWithoutHeader.status, 403);
    assert.equal((await startWithoutHeader.json()).error.code, 'panel_header_required');

    const startResponse = await fetch(`${base}/start`, {
      method: 'POST',
      headers: panelHeaders,
      body: JSON.stringify(conversionBody),
    });
    assert.equal(startResponse.status, 202);
    const startBody = await startResponse.json();
    assert.equal(startBody.data.readOnly, false);
    assert.equal(startBody.data.job.state, 'running');
    assert.equal(startArgs.quality, 'small');
    assert.equal(startArgs.hardwareAcceleration, 'on');
    assert.equal(startArgs.overwrite, 'rename');
    assert.equal(startArgs.concurrency, 2);
    assert.equal(startArgs.ffmpegPath, undefined);
    assert.equal(startArgs.trimDuration, 2);
    assert.equal(startArgs.height, 720);
    assert.equal(startArgs.rotate, 90);
    assert.equal(startArgs.watermarkText, '梦轩出品');
    assert.equal(startArgs.metadataTitle, '面板标题');
    assert.equal(startArgs.clearMetadata, true);

    const queuedStart = await fetch(`${base}/start`, {
      method: 'POST',
      headers: panelHeaders,
      body: JSON.stringify(conversionBody),
    });
    assert.equal(queuedStart.status, 202);
    const queuedBody = await queuedStart.json();
    assert.equal(queuedBody.data.job.jobId, 'job-paneltest-2');
    assert.equal(queuedBody.data.job.state, 'queued');
    assert.equal(queuedBody.data.job.queuePosition, 1);
    assert.equal(queuedBody.data.jobs.length, 2);

    const pauseResponse = await fetch(`${base}/pause`, {
      method: 'POST',
      headers: panelHeaders,
      body: JSON.stringify({ jobId: 'job-paneltest-2' }),
    });
    assert.equal(pauseResponse.status, 200);
    assert.equal((await pauseResponse.json()).data.job.state, 'paused');

    const resumeResponse = await fetch(`${base}/resume`, {
      method: 'POST',
      headers: panelHeaders,
      body: JSON.stringify({ jobId: 'job-paneltest-2' }),
    });
    assert.equal(resumeResponse.status, 200);
    assert.equal((await resumeResponse.json()).data.job.state, 'queued');

    const statusResponse = await fetch(`${base}/status?jobId=job-paneltest-1`);
    assert.equal(statusResponse.status, 200);
    assert.equal((await statusResponse.json()).data.job.percent, 25);

    const latestResponse = await fetch(`${base}/status`);
    assert.equal(latestResponse.status, 200);
    assert.equal((await latestResponse.json()).data.job.jobId, 'job-paneltest-2');

    const invalidJob = await fetch(`${base}/status?jobId=..%2Fevil`);
    assert.equal(invalidJob.status, 400);

    const unknownJob = await fetch(`${base}/status?jobId=job-missing-9`);
    assert.equal(unknownJob.status, 404);

    const cancelWithoutHeader = await fetch(`${base}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 'job-paneltest-1' }),
    });
    assert.equal(cancelWithoutHeader.status, 403);

    const cancelResponse = await fetch(`${base}/cancel`, {
      method: 'POST',
      headers: panelHeaders,
      body: JSON.stringify({ jobId: 'job-paneltest-1' }),
    });
    assert.equal(cancelResponse.status, 200);
    const cancelBody = await cancelResponse.json();
    assert.equal(cancelBody.data.job.state, 'cancelled');
    assert.equal(cancelBody.data.job.entries[0].state, 'cancelled');

    const wrongPlanMethod = await fetch(`${base}/plan`);
    assert.equal(wrongPlanMethod.status, 405);
    assert.equal(wrongPlanMethod.headers.get('allow'), 'POST');

    const wrongStatusMethod = await fetch(`${base}/status`, { method: 'POST' });
    assert.equal(wrongStatusMethod.status, 405);
    assert.equal(wrongStatusMethod.headers.get('allow'), 'GET');

    const unknown = await fetch(`${base}/open-folder`, { method: 'POST' });
    assert.equal(unknown.status, 404);

    const badJson = await fetch(`${base}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    assert.equal(badJson.status, 400);

    const tooLarge = await fetch(`${base}/plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ inputs: [`D:\\${'x'.repeat(1100)}.mp4`], videoTo: 'mp4' }),
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

if (hasFfmpeg) {
  await test('panel API starts a real conversion and reports the output', async () => {
    const dir = path.join(tmp, 'panel-real');
    const out = path.join(tmp, 'panel-real-out');
    await fs.mkdir(dir, { recursive: true });
    const input = path.join(dir, '测试 图片.png');
    execFileSync('ffmpeg', [
      '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x32', '-frames:v', '1', input,
    ], { stdio: 'ignore' });
    const before = await fs.readFile(input);
    const handler = createPanelRouteHandler({
      checkEnvironment,
      planConversion,
      findBinary: async () => {
        const env = await checkEnvironment({});
        return { path: env.ffprobePath, version: env.ffprobeVersion };
      },
      startConversionJob,
      getConversionJob,
      pauseConversionJob,
      resumeConversionJob,
      cancelConversionJob,
    });
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}${PANEL_API_PREFIX}`;
    try {
      const startResponse = await fetch(`${base}/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DSH-Media-Convert-Panel': '1',
        },
        body: JSON.stringify({
          inputs: [input], imageTo: 'png', outputDir: out, quality: 'balanced',
          rotate: 90, watermarkText: '梦轩出品', watermarkOpacity: 0.6,
          metadataTitle: '面板高级设置',
        }),
      });
      assert.equal(startResponse.status, 202);
      const started = (await startResponse.json()).data.job;
      let job = started;
      for (let i = 0; i < 200 && job.state === 'running'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        const statusResponse = await fetch(`${base}/status?jobId=${encodeURIComponent(started.jobId)}`);
        assert.equal(statusResponse.status, 200);
        job = (await statusResponse.json()).data.job;
      }
      assert.equal(job.state, 'done', JSON.stringify(job));
      assert.equal(job.percent, 100);
      assert.equal(job.entries[0].state, 'converted');
      assert.ok(job.entries[0].output.endsWith('测试 图片.png'), job.entries[0].output);
      assert.ok(job.entries[0].edits.includes('旋转 90°'), job.entries[0].edits);
      assert.ok(job.entries[0].edits.includes('文字水印'), job.entries[0].edits);
      assert.ok(job.entries[0].edits.includes('写元数据'), job.entries[0].edits);
      assert.ok((await fs.stat(job.entries[0].output)).size > 0);
      assert.deepEqual(await fs.readFile(input), before);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
}

await test('client bundle registers sidebar entry and main panel', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = await fs.readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
  let registration = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load: (value) => { registration = value; },
    },
    __DSH_HOST_PATHS__: {
      pathFor: (file) => `D:\\桌面\\${file.name}`,
    },
    __DSH_DESKTOP_FILE_PATH__: {
      getPathForFile: () => '',
    },
  };
  const fakeDocument = {
    head: { appendChild: () => {} },
    querySelector: () => null,
    createElement: () => ({
      setAttribute: () => {},
      parentNode: null,
      textContent: '',
    }),
  };
  vm.runInNewContext(source, { window: fakeWindow, document: fakeDocument, console });
  assert.equal(registration.id, 'dsh-media-convert');

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (initial) => [initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  };
  const plugin = registration.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });
  assert.equal(plugin.name, 'dsh-media-convert');
  assert.deepEqual(plugin.inject, ['slots', 'locale']);

  const localeRegistrations = [];
  const slotRegistrations = [];
  plugin.apply({
    effect: (fn) => fn(),
    locale: {
      register: (ns, dictionaries) => {
        localeRegistrations.push({ ns, dictionaries });
        return () => {};
      },
      bind: () => (key) => key,
    },
    slots: {
      inject: (slot, register) => {
        assert.ok(['sidebar.panellist', 'main'].includes(slot));
        register();
      },
      register: (options, component) => {
        slotRegistrations.push({ options, component });
        return () => {};
      },
    },
  });
  assert.equal(localeRegistrations.length, 1);
  assert.equal(localeRegistrations[0].ns, 'media-convert');
  assert.deepEqual(
    Object.keys(localeRegistrations[0].dictionaries.zh).sort(),
    Object.keys(localeRegistrations[0].dictionaries.en).sort(),
  );
  assert.equal(slotRegistrations.length, 2);
  assert.equal(slotRegistrations[0].options.name, 'sidebar.panellist');
  assert.equal(slotRegistrations[0].options.id, 'media-convert');
  assert.equal(slotRegistrations[0].options.label(), '格式转换');
  assert.equal(slotRegistrations[1].options.name, 'main');
  assert.equal(slotRegistrations[1].options.key, 'media-convert');

  const panelTree = slotRegistrations[1].component({});
  const panelText = JSON.stringify(panelTree);
  assert.ok(panelText.includes('把文件或文件夹拖到这里'), panelText);
  assert.ok(panelText.includes('v0.7.4 面板'), panelText);
  assert.ok(panelText.includes('开始转换'), panelText);
  assert.ok(panelText.includes('画质优先'), panelText);
  assert.ok(panelText.includes('开始与进度'), panelText);
  assert.ok(panelText.includes('添加文件'), panelText);
  assert.ok(panelText.includes('目标格式'), panelText);
  assert.ok(panelText.includes('质量与硬件'), panelText);
  assert.ok(panelText.includes('开始与进度'), panelText);
  assert.ok(panelText.includes('dmc-layout'), panelText);
  assert.ok(panelText.includes('dmc-format-chip is-active'), panelText);
  assert.ok(panelText.includes('提交反馈'), panelText);
  assert.ok(panelText.includes('去 GitHub 提交'), panelText);
  assert.ok(source.includes('https://github.com/nxjwqwe/dsh-media-convert/issues/new'), 'feedback must open the project GitHub Issues page');
  assert.ok(panelText.includes('高级设置'), panelText);
  assert.ok(panelText.includes('编辑：裁剪 / 尺寸 / 旋转 / 帧率'), panelText);
  assert.ok(panelText.includes('水印：文字 / 图片'), panelText);
  assert.ok(panelText.includes('字幕：烧字幕 / 抽字幕轨'), panelText);
  assert.ok(panelText.includes('元数据：标题 / 作者 / 专辑 / 备注 / 日期'), panelText);
  assert.ok(panelText.includes('硬件加速'), panelText);
  assert.ok(panelText.includes('加入队列'), panelText);
  assert.ok(panelText.includes('开始与进度'), panelText);
  assert.ok(panelText.includes('可暂停和续转'), panelText);
  assert.ok(source.includes("clear: '清空待转换'"), 'pending-files clear button must say what it clears');
  assert.ok(source.includes('dismissedJobIdsRef'), 'cleared job cards must not return on the next poll');
  assert.ok(source.includes("['done', 'cancelled', 'failed'].includes(item.state)"), 'clear result must dismiss finished job cards');
  assert.ok(panelText.includes('__DSH_HOST_PATHS__.pathFor'), panelText);
  assert.ok(
    source.indexOf('__DSH_HOST_PATHS__.pathFor') < source.indexOf('__DSH_DESKTOP_FILE_PATH__.getPathForFile'),
    'real-device host-paths bridge must be tried first',
  );
});

await test('package declares the client half for DSH', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const pkg = JSON.parse(await fs.readFile(path.join(here, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, PANEL_VERSION);
  assert.equal(pkg.exports['./client'], './lib/client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-layout'));
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'));
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale'));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
