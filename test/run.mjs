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
  validatePerFile, resolveFileArgs, normalizeQuality, normalizeQualityTiers, resolveQualityTiers, qualityTierSuffix, estimateRemainingSeconds,
  resolveConcurrency, itemConcurrencyWeight, probeInputs, shapeProbeForKind, normalizeOutputName, qualitySpotCheckWarning, clearEnvironmentCacheForTests, PRESETS,
} from '../lib/core.js';
import {
  PANEL_API_PREFIX, PANEL_VERSION, createPanelRouteHandler,
  validatePanelConversionRequest, validatePanelJobId, validatePanelPlanRequest, validatePanelProbeRequest,
} from '../lib/panel-api.js';
import {
  FFMPEG_DOWNLOAD, installFfmpeg, cancelFfmpegInstall, getFfmpegInstallStatus, crc32,
  listZipEntries, extractZipEntry, pluginDataDir, downloadedBinaryPath,
  planDownloadSegments, parseContentRange, computeSpeedEta, downloadPartPaths,
  downloadCandidates, probeDownloadSources, buildDownloadRoutes, assignSegmentUrls,
  computeProbeSpeed, PROBE_BYTES, PROBE_TIMEOUT_MS,
} from '../lib/ffmpeg-install.js';
import { createHash } from 'node:crypto';
import { findBinary, ffmpegCandidateEntries } from '../lib/core.js';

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
  for (const f of ['index.js', 'core.js', 'panel-api.js', 'ffmpeg-install.js']) {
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
  assert.deepEqual(tools.map((t) => t.name), ['media_convert_check', 'media_convert_plan', 'media_convert', 'media_convert_start', 'media_convert_status', 'media_convert_pause', 'media_convert_resume', 'media_convert_cancel', 'media_convert_install_ffmpeg']);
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
    bytesIn: 100, bytesOut: 90, elapsedMs: 100, concurrency: 4, concurrencyMode: 'auto', concurrencyCap: 4, concurrencyCapped: false, outputDir: '',
    results: [{
      input: 'D:\\文档\\样本\\视频 测试.mkv', output: 'D:\\文档\\样本\\converted\\视频 测试.mp4',
      kind: 'video', target: 'mp4', status: 'copied', method: 'copy（直接拷贝，不重编码）', encoder: 'copy',
      reason: '', verify: '验收通过 · 时长 3.0s · 640×360 · h264+aac', edits: '',
      settingsSource: 'per-file', quality: 'high', qualityTier: 'high', qualityTiers: ['high'], hardwareAcceleration: 'off',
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
    jobId: 'job-test-1', state: 'running', queuePosition: 0, hardwareAcceleration: 'auto', hardwareEncoders: ['h264_nvenc'], concurrency: 4, concurrencyMode: 'auto', concurrencyCap: 4, concurrencyCapped: false, total: 3, done: 1, converted: 1, copied: 0,
    failed: 0, skipped: 0, cancelled: 0, running: 1, queued: 1, percent: 50,
    elapsedMs: 5000, estimatedRemainingSeconds: 5, startedAt: '', finishedAt: '', outputDir: '', message: '',
    entries: [
      { input: 'a.mkv', output: 'a.mp4', kind: 'video', target: 'mp4', state: 'converted', percent: 100, reason: '', verify: '验收通过', method: 'hardware（硬件编码 h264_nvenc）', encoder: 'h264_nvenc', edits: '硬件编码 h264_nvenc', settingsSource: 'batch', quality: 'balanced', qualityTier: 'balanced', qualityTiers: ['balanced'], hardwareAcceleration: 'auto', bytesOut: 10, estimatedRemainingSeconds: 0 },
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



await test('schema regression: every object node declares boolean additionalProperties (DSH 0.4 device rule)', async () => {
  // v0.8.0 shipped perFile without additionalProperties; DSH 0.4.0-rc.1
  // refused to enable the plugin: "parameters.perFile.additionalProperties
  // must be explicitly true or false". Walk all 8 tools' parameter and
  // output schemas and require every type:object node to declare an
  // explicit boolean (missing or sub-schema both fail here).
  const stubRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-mc-schema-'));
  await fs.mkdir(path.join(stubRoot, 'lib'), { recursive: true });
  await fs.mkdir(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools'), { recursive: true });
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const f of ['index.js', 'core.js', 'panel-api.js', 'ffmpeg-install.js']) {
    await fs.copyFile(path.join(here, '..', 'lib', f), path.join(stubRoot, 'lib', f));
  }
  await fs.writeFile(path.join(stubRoot, 'package.json'), JSON.stringify({ type: 'module' }));
  await fs.writeFile(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools', 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.4.0-alpha.1', type: 'module', main: 'index.js', exports: { '.': './index.js' } }));
  await fs.writeFile(path.join(stubRoot, 'node_modules', '@deepseek-ai', 'dsh-tools', 'index.js'),
    'export function defineTool(def) { return def; }\n');
  const plugin = await import(path.join(stubRoot, 'lib', 'index.js') + '?schema-regression');
  const tools = [];
  plugin.apply({ tools: { register: (tool) => tools.push(tool) }, inject: () => {} });
  assert.equal(tools.length, 9);
  let objectNodes = 0;
  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${where}[${i}]`)); return; }
    if ('additionalProperties' in node) {
      assert.equal(typeof node.additionalProperties, 'boolean',
        `${where}.additionalProperties must be explicitly true or false, got ${JSON.stringify(node.additionalProperties)}`);
    }
    if (node.type === 'object') {
      objectNodes++;
      assert.equal(typeof node.additionalProperties, 'boolean',
        `${where} is type:object but additionalProperties is not an explicit boolean (DSH rejects this on device)`);
    }
    for (const [k, v] of Object.entries(node)) walk(v, `${where}.${k}`);
  };
  for (const tool of tools) {
    walk(tool.parameters, `${tool.name}.parameters`);
    walk(tool.output.schema, `${tool.name}.output.schema`);
  }
  assert.ok(objectNodes >= 10, `expected many object schema nodes, walked ${objectNodes}`);
  // The exact v0.8.0 failure point:
  for (const name of ['media_convert_plan', 'media_convert', 'media_convert_start']) {
    const tool = tools.find((x) => x.name === name);
    assert.equal(tool.parameters.perFile.additionalProperties, true, `${name}.parameters.perFile`);
  }
});

await test('friendly error messages cover common ffmpeg failures', () => {
  const cases = [
    ['[mov,mp4] moov atom not found\nInvalid data found when processing input', {}, /损坏|不是真正的/],
    ['Error opening input: Invalid argument', { target: 'mp4' }, /损坏|不是真正的 mp4/],
    ['Permission denied', {}, /无权限写入/],
    ['av_interleaved_write_frame(): No space left on device', {}, /磁盘空间不足/],
    ["Unknown encoder 'libx264'", { target: 'mp4' }, /缺少.*编码器/],
    ['Decoder (codec hevc) not found for input stream', {}, /无法识别.*编码/],
    ['Could not find codec parameters for stream 0', {}, /无法识别.*编码/],
    ['The file is being used by another process', {}, /被其他程序占用/],
    ['[timeout]', { timeout: true }, /转换超时/],
    ['', { cancelled: true }, /已取消/],
    ['输出文件为空', {}, /未生成任何内容/],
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
    [{ scale: 50 }, /倍数而非百分比/],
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
    [{ watermarkPosition: 'center' }, /未提供水印内容/],
    [{ subtitleFile: 'a.txt' }, /仅支持 .srt 或 .ass/],
    [{ subtitleTrack: -1 }, /字幕轨序号/],
    [{ subtitleTrack: 0.5 }, /字幕轨序号/],
    [{ metadata: { genre: '流行' } }, /不支持/],
    [{ metadataDate: '28/12/2026' }, /日期.*格式无效/],
    [{ metadataTitle: 'x'.repeat(501) }, /长度超出限制/],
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
    assert.ok(r3.results.every((x) => /已超过该文件的总时长/.test(x.reason)), JSON.stringify(r3.results));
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
    assert.ok(r2.results[0].reason.includes('不包含内嵌字幕轨'), r2.results[0].reason);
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
    concurrency: 4,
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
    concurrency: 4,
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
    /请先填写文字水印/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', subtitleFile: 'D:\\字幕.txt' }),
    /仅支持 .srt/,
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
    assert.equal(startArgs.concurrency, 'auto');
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
  // v0.14.0 screen 1: env + feedback top row, drop area below, pager 1/5
  for (const text of ['环境检测', '提交反馈', '将文件拖放至此处开始转换', '1 / 5',
    '上一步', '下一步', 'v0.15.2 面板', 'dmc-toprow', 'dmc-pager']) {
    assert.ok(panelText.includes(text), text);
  }
  // no top step bar / numbered titles on screen 1
  for (const gone of ['1 文件添加', '开始与进度', '质量与硬件', 'dmc-layout']) {
    assert.ok(!panelText.includes(gone), `gone: ${gone}`);
  }
  assert.ok(source.includes('dmc-format-chip'), 'format chips render on screen 3');
  assert.ok(source.includes('https://github.com/nxjwqwe/dsh-media-convert/issues/new'), 'feedback must open the project GitHub Issues page');
  for (const text of ['高级设置', '编辑：裁剪 / 尺寸 / 旋转 / 帧率', '水印：文字 / 图片',
    '字幕：烧字幕 / 抽字幕轨', '元数据：标题 / 作者 / 专辑 / 备注 / 日期', '硬件加速']) {
    assert.ok(source.includes(text), text);
  }
  assert.ok(source.includes("addToQueue: '加入队列'"), 'queue button label exists for active jobs');
  assert.ok(source.includes("clear: '清空待转换'"), 'pending-files clear button must say what it clears');
  assert.ok(source.includes('dismissedJobIdsRef'), 'cleared job cards must not return on the next poll');
  assert.ok(source.includes('__DSH_HOST_PATHS__.pathFor'));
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

await test('perFile overrides target/quality/hardware and inherits the rest', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-perfile-'));
  const a = path.join(dir, '甲 图.png');
  const b = path.join(dir, '乙 图.png');
  await fs.writeFile(a, 'x'); await fs.writeFile(b, 'y');
  const plan = await planConversion({
    inputs: [a, b], imageTo: 'webp', quality: 'balanced', hardwareAcceleration: 'auto',
    rotate: 90,
    perFile: { [a]: { targetFormat: 'jpg', quality: 'high', hardwareAcceleration: 'off', rotate: null } },
  }, {});
  const itemA = plan.items.find((i) => i.input === a);
  const itemB = plan.items.find((i) => i.input === b);
  assert.equal(itemA.status, 'ready');
  assert.equal(itemA.target, 'jpg');
  assert.ok(itemA.output.endsWith('.jpg'), itemA.output);
  assert.equal(itemA.settingsSource, 'per-file');
  assert.equal(itemA.quality, 'high');
  assert.equal(itemA.hardwareAcceleration, 'off');
  assert.ok(itemA.edits.includes('单独设置'), itemA.edits);
  assert.ok(!itemA.edits.includes('旋转'), `null clears batch rotate: ${itemA.edits}`);
  assert.equal(itemB.target, 'webp');
  assert.equal(itemB.settingsSource, 'batch');
  assert.equal(itemB.quality, 'balanced');
  assert.ok(itemB.edits.includes('旋转'), `batch rotate inherited: ${itemB.edits}`);
  assert.ok(plan.edits.includes('单独设置'), plan.edits);
});

await test('perFile illegal values fail only that file; structure errors are Chinese', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-perfile-bad-'));
  const a = path.join(dir, 'a.png'); const b = path.join(dir, 'b.png');
  const c = path.join(dir, 'c.mp3');
  await fs.writeFile(a, 'x'); await fs.writeFile(b, 'y'); await fs.writeFile(c, 'z');
  const plan = await planConversion({
    inputs: [a, b, c], imageTo: 'webp', audioTo: 'm4a',
    perFile: {
      [a]: { quality: 'ultra' },
      [c]: { targetFormat: 'mp4' },
      [path.join(dir, '不存在.png')]: { targetFormat: 'jpg' },
    },
  }, {});
  const byInput = Object.fromEntries(plan.items.map((i) => [i.input, i]));
  assert.equal(byInput[a].status, 'failed');
  assert.ok(/质量档位|单独设置/.test(byInput[a].reason), byInput[a].reason);
  assert.equal(byInput[b].status, 'ready');
  assert.equal(byInput[c].status, 'failed');
  assert.ok(byInput[c].reason.includes('不适用于'), byInput[c].reason);
  const unmatched = plan.items.find((i) => i.input.endsWith('不存在.png'));
  assert.equal(unmatched.status, 'failed');
  assert.ok(unmatched.reason.includes('没有匹配'), unmatched.reason);
  assert.throws(() => validatePerFile({ perFile: [] }), /perFile/);
  assert.throws(() => validatePerFile({ perFile: { [a]: { overwrite: true } } }), /不支持的字段/);
  assert.throws(() => normalizeQuality({ quality: 'ultra' }), /质量档位/);
  const resolved = resolveFileArgs(
    { imageTo: 'webp', metadataTitle: '整批', perFile: { [a]: { metadataTitle: '单独' } } }, a);
  assert.equal(resolved.source, 'per-file');
  assert.equal(resolved.args.metadataTitle, '单独');
  assert.equal(resolved.args.imageTo, 'webp');
});

await test('panel API validates perFile whitelist and keeps batch safeguards', () => {
  const ok = validatePanelPlanRequest({
    inputs: ['D:\\图\\a.png', 'D:\\图\\b.png'], imageTo: 'webp',
    perFile: { 'D:\\图\\a.png': { targetFormat: 'jpg', quality: 'small', hardwareAcceleration: 'off' } },
    ffmpegPath: 'C:\\evil\\ffmpeg.exe', overwrite: 'overwrite',
  });
  assert.deepEqual(ok.perFile, { 'D:\\图\\a.png': { targetFormat: 'jpg', quality: 'small', hardwareAcceleration: 'off' } });
  assert.equal(ok.ffmpegPath, undefined);
  assert.notEqual(ok.overwrite, 'overwrite');
  const start = validatePanelConversionRequest({
    inputs: ['D:\\图\\a.png'], imageTo: 'webp', overwrite: 'overwrite',
    ffmpegPath: 'C:\\evil\\ffmpeg.exe',
    perFile: { 'D:\\图\\a.png': { targetFormat: 'jpg' } },
  });
  assert.equal(start.overwrite, 'rename');
  assert.equal(start.ffmpegPath, undefined);
  assert.equal(start.perFile['D:\\图\\a.png'].targetFormat, 'jpg');
  assert.throws(() => validatePanelPlanRequest({
    inputs: ['a.png'], imageTo: 'webp', perFile: { 'b.png': { targetFormat: 'jpg' } },
  }), /不在待转换列表/);
  assert.throws(() => validatePanelPlanRequest({
    inputs: ['a.png'], imageTo: 'webp', perFile: { 'a.png': { quality: 'ultra' } },
  }), /质量|quality/);
  assert.throws(() => validatePanelPlanRequest({
    inputs: ['a.png'], imageTo: 'webp', perFile: { 'a.png': { targetFormat: 'exe' } },
  }), /目标格式/);
  const adv = validatePanelPlanRequest({
    inputs: ['a.mp4'], videoTo: 'mp4', perFile: { 'a.mp4': { height: 720 } },
  });
  assert.equal(adv.perFile['a.mp4'].height, 720);
});

await test('client bundle has per-file settings UI strings', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = await fs.readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
  for (const text of ['统一处理：应用到全部同类', 'Apply to all of the same kind',
    '输出文件名', '输出位置',
    'unifyFrom', 'perFile', 'outputName', 'outputDir', 'v0.15.2 面板']) {
    assert.ok(source.includes(text), `client missing ${text}`);
  }
});

if (hasFfmpeg) {
  await test('integration perFile: two images to different formats, originals untouched', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-perfile-real-'));
    const a = path.join(dir, '甲 图.png');
    const b = path.join(dir, '乙 图.png');
    for (const file of [a, b]) {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1', '-y', file]);
    }
    const before = await fs.readFile(a);
    const outDir = path.join(dir, 'out');
    const summary = await convertBatch({
      inputs: [a, b], imageTo: 'webp', quality: 'balanced', outputDir: outDir,
      perFile: { [a]: { targetFormat: 'jpg', quality: 'high' } },
    });
    assert.equal(summary.failed, 0, JSON.stringify(summary.results));
    const ra = summary.results.find((r) => r.input === a);
    const rb = summary.results.find((r) => r.input === b);
    assert.ok(ra.output.endsWith('.jpg'), ra.output);
    assert.equal(ra.settingsSource, 'per-file');
    assert.equal(ra.quality, 'high');
    assert.ok(rb.output.endsWith('.webp'), rb.output);
    assert.equal(rb.settingsSource, 'batch');
    assert.ok((await fs.readFile(a)).equals(before), 'original untouched');
    assert.ok((await fs.stat(ra.output)).size > 0);
    assert.ok((await fs.stat(rb.output)).size > 0);
  });
}


await test('estimated remaining seconds: unknown, too early, normal, paused, done', () => {
  assert.equal(estimateRemainingSeconds({ state: 'running', percent: -1, elapsedMs: 60000 }), -1);
  assert.equal(estimateRemainingSeconds({ state: 'running', percent: 4, elapsedMs: 60000 }), -1);
  assert.equal(estimateRemainingSeconds({ state: 'running', percent: 50, elapsedMs: 60000 }), 60);
  assert.equal(estimateRemainingSeconds({ state: 'running', percent: 25, elapsedMs: 30000 }), 90);
  assert.equal(estimateRemainingSeconds({ state: 'paused', percent: 50, elapsedMs: 60000 }), -1);
  assert.equal(estimateRemainingSeconds({ state: 'queued', percent: 0, elapsedMs: 0 }), -1);
  assert.equal(estimateRemainingSeconds({ state: 'done', percent: 100, elapsedMs: 60000 }), 0);
  assert.equal(estimateRemainingSeconds({
    state: 'running', percent: 50, elapsedMs: 60000,
    entries: [{ state: 'running', percent: -1 }],
  }), -1, 'unknown per-file progress must not produce a made-up ETA');
});

await test('job snapshot carries estimatedRemainingSeconds on job and entries', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-eta-'));
  const a = path.join(dir, 'a.png');
  await fs.writeFile(a, 'x');
  const snap = await startConversionJob({ inputs: [a], imageTo: 'webp' }, {});
  assert.ok(Number.isInteger(snap.estimatedRemainingSeconds));
  assert.ok(snap.entries.every((e) => Number.isInteger(e.estimatedRemainingSeconds)));
  await cancelConversionJob(snap.jobId);
});

await test('client bundle has remaining-time and file-picker UI strings', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = await fs.readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
  for (const text of ['预计剩余约', '预计剩余时间估算中', '选择文件', '选择文件夹',
    'About {seconds}s remaining', 'Choose file', 'Choose folder',
    'advancedPathField', 'webkitdirectory', 'estimatedRemainingSeconds']) {
    assert.ok(source.includes(text), `client missing ${text}`);
  }
  for (const field of ['watermarkImage', 'fontFile', 'subtitleFile']) {
    assert.ok(source.includes(`advancedPathField(file, '${field}'`), `picker missing for ${field}`);
  }
  assert.ok(source.includes("pathPicker('outputDir'"), 'output folder picker missing');
});


// ---------- v0.10.0 one-click ffmpeg install (fake package, no real download) ----------
function buildFakeZip(entries) {
  // Store-method zip with central directory, enough for listZipEntries.
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = centrals.reduce((n, b) => n + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  const count = entries.length;
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

function fakeDownload(zipBuffer, overrides = {}) {
  return {
    version: '9.1-test',
    buildName: 'fake essentials',
    url: 'https://example.invalid/ffmpeg-test.zip',
    checksumUrl: 'https://example.invalid/ffmpeg-test.zip.sha256',
    sha256: createHash('sha256').update(zipBuffer).digest('hex'),
    sizeBytes: zipBuffer.length,
    license: 'GPLv3',
    licenseUrl: 'https://example.invalid/',
    ...overrides,
  };
}

function fakeFetch(zipBuffer, counter) {
  return async () => {
    if (counter) counter.count += 1;
    return {
      ok: true,
      status: 200,
      body: (async function* () {
        yield zipBuffer.subarray(0, 10);
        yield zipBuffer.subarray(10);
      })(),
    };
  };
}

const fakeFfmpegZip = () => buildFakeZip([
  { name: 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe', data: Buffer.from('FAKE-FFMPEG-BINARY') },
  { name: 'ffmpeg-9.1-essentials_build/bin/ffprobe.exe', data: Buffer.from('FAKE-FFPROBE-BINARY') },
  { name: 'ffmpeg-9.1-essentials_build/bin/ffplay.exe', data: Buffer.from('FAKE-FFPLAY') },
  { name: 'ffmpeg-9.1-essentials_build/LICENSE', data: Buffer.from('GPLv3 text') },
]);
const okRunner = async (cmd) => ({
  code: 0,
  stdout: cmd.includes('ffprobe') ? 'ffprobe version 9.1-test' : 'ffmpeg version 9.1-test',
  stderr: '',
});

await test('ffmpeg install: pinned download metadata is complete and https', () => {
  assert.ok(FFMPEG_DOWNLOAD.url.startsWith('https://www.gyan.dev/'));
  assert.ok(FFMPEG_DOWNLOAD.url.includes(FFMPEG_DOWNLOAD.version));
  assert.match(FFMPEG_DOWNLOAD.sha256, /^[0-9a-f]{64}$/);
  assert.ok(FFMPEG_DOWNLOAD.sizeBytes > 50 * 1024 * 1024);
  assert.equal(FFMPEG_DOWNLOAD.license, 'GPLv3');
  assert.ok(pluginDataDir({ LOCALAPPDATA: 'C:\\Users\\A\\AppData\\Local' }, 'win32')
    .includes('dsh-media-convert'));
});

await test('ffmpeg install: fake package installs only ffmpeg/ffprobe + license', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-install-'));
  const zip = fakeFfmpegZip();
  const counter = { count: 0 };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download: fakeDownload(zip),
    fetchImpl: fakeFetch(zip, counter), runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
  });
  assert.equal(status.state, 'done');
  assert.equal(status.alreadyInstalled, false);
  assert.equal(counter.count, 1);
  const binDir = path.join(dataDir, 'ffmpeg', 'bin');
  assert.equal(await fs.readFile(path.join(binDir, 'ffmpeg.exe'), 'utf8'), 'FAKE-FFMPEG-BINARY');
  assert.equal(await fs.readFile(path.join(binDir, 'ffprobe.exe'), 'utf8'), 'FAKE-FFPROBE-BINARY');
  assert.equal(await fs.readFile(path.join(binDir, 'LICENSE-ffmpeg.txt'), 'utf8'), 'GPLv3 text');
  await assert.rejects(fs.access(path.join(binDir, 'ffplay.exe')));
  const meta = JSON.parse(await fs.readFile(path.join(dataDir, 'ffmpeg', 'install.json'), 'utf8'));
  assert.equal(meta.sha256, fakeDownload(zip).sha256);
  assert.equal(meta.license, 'GPLv3');
  // No leftover .part download.
  const leftovers = (await fs.readdir(path.join(dataDir, 'ffmpeg')))
    .filter((n) => n.endsWith('.part') || n.startsWith('staging-'));
  assert.deepEqual(leftovers, []);
  // Repeat install: already downloaded, no second fetch.
  const again = await installFfmpeg({
    platform: 'win32', dataDir, download: fakeDownload(zip),
    fetchImpl: fakeFetch(zip, counter), runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
  });
  assert.equal(again.alreadyInstalled, true);
  assert.equal(counter.count, 1, 'repeat install must not download again');
});

await test('ffmpeg install: SHA256 mismatch deletes package and installs nothing', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-install-bad-'));
  const zip = fakeFfmpegZip();
  await assert.rejects(
    installFfmpeg({
      platform: 'win32', dataDir,
      download: fakeDownload(zip, { sha256: '0'.repeat(64) }),
      fetchImpl: fakeFetch(zip), runner: okRunner,
      checkSystemFfmpeg: async () => ({ found: false }),
    }),
    /校验未通过.*SHA256/,
  );
  assert.equal(getFfmpegInstallStatus().state, 'failed');
  await assert.rejects(fs.access(path.join(dataDir, 'ffmpeg', 'bin', 'ffmpeg.exe')));
  const leftovers = (await fs.readdir(path.join(dataDir, 'ffmpeg')))
    .filter((n) => n.endsWith('.part'));
  assert.deepEqual(leftovers, []);
});

await test('ffmpeg install: system ffmpeg blocks duplicate download; simulate overrides', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-install-sys-'));
  const zip = fakeFfmpegZip();
  const counter = { count: 0 };
  const blocked = await installFfmpeg({
    platform: 'win32', dataDir, download: fakeDownload(zip),
    fetchImpl: fakeFetch(zip, counter), runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: true, path: 'C:\\ffmpeg\\bin\\ffmpeg.exe', version: 'ffmpeg version 6.0' }),
  });
  assert.equal(blocked.alreadyInstalled, true);
  assert.equal(counter.count, 0, 'system ffmpeg must not trigger a download');
  const simulated = await installFfmpeg({
    platform: 'win32', dataDir, download: fakeDownload(zip),
    fetchImpl: fakeFetch(zip, counter), runner: okRunner,
    ignoreSystemFfmpeg: true,
    checkSystemFfmpeg: async () => ({ found: true, path: 'C:\\ffmpeg\\bin\\ffmpeg.exe' }),
  });
  assert.equal(simulated.state, 'done');
  assert.equal(counter.count, 1);
  // Non-Windows gets manual guidance, no download.
  await assert.rejects(
    installFfmpeg({
      platform: 'darwin', dataDir, download: fakeDownload(zip),
      fetchImpl: fakeFetch(zip, counter), runner: okRunner,
    }),
    /brew install ffmpeg/,
  );
  assert.equal(counter.count, 1);
});

await test('ffmpeg discovery: explicit > system/PATH > bundled-download; simulate hides system', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-discover-'));
  const env = {
    DSH_MEDIA_CONVERT_DATA_DIR: dataDir,
    LOCALAPPDATA: path.join(dataDir, 'local'),
    USERPROFILE: path.join(dataDir, 'home'),
    ProgramFiles: path.join(dataDir, 'pf'),
  };
  const entries = ffmpegCandidateEntries('ffmpeg', { env, platform: 'win32' });
  const sources = entries.map((e) => e.source);
  assert.equal(sources[sources.length - 1], 'bundled-download');
  assert.ok(sources.indexOf('system') < sources.lastIndexOf('bundled-download'));
  const explicit = ffmpegCandidateEntries('ffmpeg', {
    env, platform: 'win32', explicitPath: 'D:\\tools\\ffmpeg.exe',
  });
  assert.deepEqual(explicit[0], { path: 'D:\\tools\\ffmpeg.exe', source: 'explicit' });
  const simulated = ffmpegCandidateEntries('ffmpeg', {
    env, platform: 'win32', ignoreSystemFfmpeg: true,
  });
  assert.equal(simulated.length, 1);
  assert.equal(simulated[0].source, 'bundled-download');
  assert.equal(simulated[0].path, downloadedBinaryPath('ffmpeg', env, 'win32'));
  // findBinary reports the source of the first working candidate.
  const binDir = path.join(dataDir, 'ffmpeg', 'bin');
  await fs.mkdir(binDir, { recursive: true });
  await fs.writeFile(path.join(binDir, 'ffmpeg.exe'), 'fake');
  const found = await findBinary('ffmpeg', {
    env, platform: 'win32', ignoreSystemFfmpeg: true, runner: okRunner,
  });
  assert.equal(found.source, 'bundled-download');
  const envCheck = await checkEnvironment({
    env, platform: 'win32', ignoreSystemFfmpeg: true, runner: async (cmd, argv) => {
      if (argv.includes('-encoders')) return { code: 0, stdout: ' V..... libx264\n', stderr: '' };
      if (argv.includes('-filters')) return { code: 0, stdout: '', stderr: '' };
      return okRunner(cmd);
    },
  });
  assert.equal(envCheck.ffmpegSource, 'bundled-download');
  assert.equal(envCheck.ffmpegInstallAvailable, false);
  // Zip reader round-trip + CRC guard.
  const zip = fakeFfmpegZip();
  const listed = listZipEntries(zip);
  assert.equal(listed.length, 4);
  assert.equal(extractZipEntry(zip, listed[0]).toString(), 'FAKE-FFMPEG-BINARY');
  const corrupted = Buffer.from(zip);
  corrupted[75] ^= 0xff;
  assert.throws(() => extractZipEntry(corrupted, listed[0]), /校验未通过|不完整/);
});

await test('panel API install-ffmpeg requires panel header and reports status', async () => {
  let installArgs = null;
  const handler = createPanelRouteHandler({
    checkEnvironment: async (opts) => ({
      ffmpegFound: !(opts && opts.ignoreSystemFfmpeg),
      ffmpegPath: 'C:\\ffmpeg\\bin\\ffmpeg.exe',
      ffmpegVersion: 'ffmpeg version 6.0',
      ffmpegSource: 'system',
    }),
    planConversion: async () => ({}),
    installFfmpeg: async (args) => {
      installArgs = args;
      return { state: 'done' };
    },
    getFfmpegInstallStatus: () => ({ state: 'downloading', percent: 42 }),
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}${PANEL_API_PREFIX}`;
  try {
    const noHeader = await fetch(`${base}/install-ffmpeg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(noHeader.status, 403);
    const ok = await fetch(`${base}/install-ffmpeg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
      body: JSON.stringify({ simulateMissing: true }),
    });
    assert.equal(ok.status, 202);
    assert.equal(installArgs.ignoreSystemFfmpeg, true);
    const system = await installArgs.checkSystemFfmpeg();
    assert.equal(system.found, true);
    const statusNoHeader = await fetch(`${base}/install-ffmpeg/status`);
    assert.equal(statusNoHeader.status, 403);
    const status = await fetch(`${base}/install-ffmpeg/status`, {
      headers: { 'X-DSH-Media-Convert-Panel': '1' },
    });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).data.install.percent, 42);
    const simulatedCheck = await fetch(`${base}/check?simulateMissing=1`);
    const simulatedBody = await simulatedCheck.json();
    assert.equal(simulatedBody.data.simulateMissing, true);
    assert.equal(simulatedBody.data.environment.ffmpegFound, false);
  } finally {
    server.close();
  }
});

await test('client bundle has one-click install and simulate-missing UI strings', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = await fs.readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
  for (const text of ['一键安装 ffmpeg', '重新安装', '模拟未安装（测试用）',
    '正在下载 ffmpeg', '插件下载版', '系统版',
    'Install ffmpeg in one click', '/install-ffmpeg', 'simulateMissing']) {
    assert.ok(source.includes(text), `client missing ${text}`);
  }
});



// ---------- v0.10.2 segmented download acceleration + cancel (mock fetch) ----------
const bigFakeFfmpegZip = () => buildFakeZip([
  { name: 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe', data: Buffer.alloc(6000, 65) },
  { name: 'ffmpeg-9.1-essentials_build/bin/ffprobe.exe', data: Buffer.alloc(4000, 66) },
  { name: 'ffmpeg-9.1-essentials_build/LICENSE', data: Buffer.from('GPLv3 text') },
]);

// Fake fetch honoring Range with 206 + Content-Range. hooks.onRange(start,
// end, attemptForRange) may return 'fail' (HTTP 500) or 'throw'.
function rangeFetch(zipBuffer, requests, hooks = {}) {
  const attempts = new Map();
  return async (url, opts = {}) => {
    const range = opts.headers && opts.headers.Range;
    if (!range) {
      requests.push({ range: null });
      if (hooks.onSingle) return hooks.onSingle();
      return {
        ok: true, status: 200,
        body: (async function* () { yield zipBuffer; })(),
      };
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(range);
    const start = Number(match[1]); const end = Number(match[2]);
    const key = `${start}-${end}`;
    const attempt = (attempts.get(key) || 0) + 1;
    attempts.set(key, attempt);
    requests.push({ range, start, end, attempt });
    const action = hooks.onRange ? hooks.onRange(start, end, attempt) : null;
    if (action === 'fail') return { ok: false, status: 500, body: null };
    if (action === 'throw') throw new Error('mock network drop');
    if (action === 'ignore-range') {
      return { ok: true, status: 200, body: (async function* () { yield zipBuffer; })() };
    }
    const slice = zipBuffer.subarray(start, end + 1);
    const badRange = action === 'bad-content-range';
    return {
      ok: true, status: 206,
      headers: {
        get: (name) => (String(name).toLowerCase() === 'content-range'
          ? `bytes ${badRange ? start + 1 : start}-${end}/${zipBuffer.length}` : ''),
      },
      body: (async function* () {
        const mid = Math.floor(slice.length / 2);
        yield slice.subarray(0, mid);
        yield slice.subarray(mid);
      })(),
    };
  };
}
const segmentedOpts = (dataDir, zip, fetchImpl, extra = {}) => ({
  platform: 'win32', dataDir, download: fakeDownload(zip), fetchImpl,
  runner: okRunner, checkSystemFfmpeg: async () => ({ found: false }),
  segmentCount: 4, segmentThresholdBytes: 0, retryBackoffMs: 1, takeoverBackoffMs: 1, ...extra,
});
const partLeftovers = async (dataDir) => (await fs.readdir(path.join(dataDir, 'ffmpeg')))
  .filter((n) => n.endsWith('.part') || n.endsWith('.part.json') || n.endsWith('.single'));

await test('download segments: plan splits with remainder; content-range parse; speed/eta window', () => {
  const plan = planDownloadSegments(119467219, 8);
  assert.equal(plan.length, 8);
  assert.equal(plan[0].start, 0);
  assert.equal(plan[7].end, 119467218);
  assert.equal(plan.reduce((n, seg) => n + seg.size, 0), 119467219);
  for (let i = 1; i < plan.length; i += 1) assert.equal(plan[i].start, plan[i - 1].end + 1);
  assert.ok(plan[7].size <= plan[0].size);
  assert.deepEqual(planDownloadSegments(10, 4).map((seg) => seg.size), [3, 3, 3, 1]);
  assert.deepEqual(parseContentRange('bytes 0-1023/119467219'),
    { start: 0, end: 1023, total: 119467219 });
  assert.equal(parseContentRange('bytes 0-1023/*'), null);
  assert.equal(parseContentRange('garbage'), null);
  // 10 MB in 5 s window -> 2 MB/s; 90 MB left -> 45 s.
  const samples = [{ t: 0, bytes: 0 }, { t: 5000, bytes: 10 * 1024 * 1024 }];
  const eta = computeSpeedEta(samples, 10 * 1024 * 1024, 100 * 1024 * 1024, 5000);
  assert.equal(eta.speedBytesPerSec, 2 * 1024 * 1024);
  assert.equal(eta.etaSeconds, 45);
  assert.equal(computeSpeedEta([{ t: 0, bytes: 0 }], 0, 100, 0).etaSeconds, -1);
  assert.equal(computeSpeedEta(samples, 100, 100, 5000).etaSeconds, 0);
});

await test('ffmpeg install: 4 parallel Range segments assemble the package', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-'));
  const zip = bigFakeFfmpegZip();
  const requests = [];
  const status = await installFfmpeg(segmentedOpts(dataDir, zip, rangeFetch(zip, requests)));
  assert.equal(status.state, 'done');
  assert.equal(requests.length, 4);
  assert.ok(requests.every((r) => r.range));
  const covered = requests.map((r) => [r.start, r.end]).sort((a, b) => a[0] - b[0]);
  assert.equal(covered[0][0], 0);
  assert.equal(covered[3][1], zip.length - 1);
  assert.ok(status.source.includes('4连接并行'), status.source);
  assert.equal(status.segmentsTotal, 4);
  assert.equal(status.segmentsDone, 4);
  assert.equal(status.etaSeconds, 0);
  assert.equal(typeof status.speedBytesPerSec, 'number');
  assert.deepEqual(await partLeftovers(dataDir), []);
  const binDir = path.join(dataDir, 'ffmpeg', 'bin');
  assert.equal((await fs.readFile(path.join(binDir, 'ffmpeg.exe'))).length, 6000);
});

await test('ffmpeg install: failed segment retries, bad Content-Range is not written', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-retry-'));
  const zip = bigFakeFfmpegZip();
  const plan = planDownloadSegments(zip.length, 4);
  const requests = [];
  const fetchImpl = rangeFetch(zip, requests, {
    onRange: (start, end, attempt) => {
      if (start === plan[1].start && attempt === 1) return 'throw';
      if (start === plan[2].start && attempt === 1) return 'bad-content-range';
      return null;
    },
  });
  const status = await installFfmpeg(segmentedOpts(dataDir, zip, fetchImpl));
  assert.equal(status.state, 'done');
  assert.equal(requests.filter((r) => r.start === plan[1].start).length, 2);
  assert.equal(requests.filter((r) => r.start === plan[2].start).length, 2);
});

await test('ffmpeg install: server ignoring Range falls back to single connection', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-norange-'));
  const zip = bigFakeFfmpegZip();
  const requests = [];
  const fetchImpl = rangeFetch(zip, requests, { onRange: () => 'ignore-range' });
  const status = await installFfmpeg(segmentedOpts(dataDir, zip, fetchImpl));
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('单连接'), status.source);
  assert.equal(requests.filter((r) => !r.range).length, 1, 'one single-connection fallback');
  assert.deepEqual(await partLeftovers(dataDir), []);
});

await test('ffmpeg install: interrupted segmented download resumes only missing segment', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-resume-'));
  const zip = bigFakeFfmpegZip();
  const plan = planDownloadSegments(zip.length, 4);
  const failing = rangeFetch(zip, [], {
    onRange: (start) => (start === plan[2].start ? 'fail' : null),
    onSingle: () => { throw new Error('mock offline'); },
  });
  await assert.rejects(
    installFfmpeg(segmentedOpts(dataDir, zip, failing)),
    /断点续传/,
  );
  const { partPath, sidecarPath } = downloadPartPaths(dataDir, fakeDownload(zip));
  assert.ok(partPath.endsWith('ffmpeg-test.zip.part'), partPath);
  const sidecar = JSON.parse(await fs.readFile(sidecarPath, 'utf8'));
  assert.equal(sidecar.segments.filter((seg) => seg.done).length, 3);
  assert.equal((await fs.stat(partPath)).size, zip.length);
  // Second run: only the missing segment is requested.
  const requests = [];
  const status = await installFfmpeg(segmentedOpts(dataDir, zip, rangeFetch(zip, requests)));
  assert.equal(status.state, 'done');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].start, plan[2].start);
  assert.ok(status.resumedBytes > 0);
  assert.ok(status.source.includes('断点续传'), status.source);
  assert.deepEqual(await partLeftovers(dataDir), []);
});

await test('ffmpeg install: segmented SHA256 mismatch deletes .part and sidecar', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-badsha-'));
  const zip = bigFakeFfmpegZip();
  await assert.rejects(
    installFfmpeg(segmentedOpts(dataDir, zip, rangeFetch(zip, []), {
      download: fakeDownload(zip, { sha256: '0'.repeat(64) }),
    })),
    /校验未通过.*SHA256/,
  );
  assert.deepEqual(await partLeftovers(dataDir), []);
  await assert.rejects(fs.access(path.join(dataDir, 'ffmpeg', 'bin', 'ffmpeg.exe')));
});

await test('ffmpeg install: cancel aborts download, cleans partial, reinstall works', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-seg-cancel-'));
  const zip = bigFakeFfmpegZip();
  let fetchCount = 0;
  const hangingFetch = async (url, opts = {}) => {
    fetchCount += 1;
    const match = /^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range);
    const start = Number(match[1]); const end = Number(match[2]);
    return {
      ok: true, status: 206,
      headers: { get: () => `bytes ${start}-${end}/${zip.length}` },
      body: (async function* () {
        yield zip.subarray(start, start + 10);
        await new Promise((resolve, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
        yield zip.subarray(start + 10, end + 1);
      })(),
    };
  };
  const running = installFfmpeg(segmentedOpts(dataDir, zip, hangingFetch));
  for (let i = 0; i < 200 && fetchCount === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(fetchCount > 0);
  assert.equal(getFfmpegInstallStatus().state, 'downloading');
  assert.equal(cancelFfmpegInstall(), true);
  await assert.rejects(running, /已取消下载/);
  const cancelled = getFfmpegInstallStatus();
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.message.includes('未完成产物已清理'));
  assert.deepEqual(await partLeftovers(dataDir), []);
  assert.equal(cancelFfmpegInstall(), false, 'nothing to cancel when idle');
  // Immediately reinstallable.
  const status = await installFfmpeg(segmentedOpts(dataDir, zip, rangeFetch(zip, [])));
  assert.equal(status.state, 'done');
});

await test('panel API install-ffmpeg/cancel requires panel header', async () => {
  let cancelCalls = 0;
  const handler = createPanelRouteHandler({
    checkEnvironment: async () => ({ ffmpegFound: false }),
    planConversion: async () => ({}),
    installFfmpeg: async () => ({ state: 'downloading' }),
    cancelFfmpegInstall: () => { cancelCalls += 1; return true; },
    getFfmpegInstallStatus: () => ({ state: 'downloading', source: 'gyan.dev 官方源·8连接并行', speedBytesPerSec: 1048576, etaSeconds: 60 }),
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}${PANEL_API_PREFIX}`;
  try {
    const noHeader = await fetch(`${base}/install-ffmpeg/cancel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(noHeader.status, 403);
    assert.equal(cancelCalls, 0);
    const ok = await fetch(`${base}/install-ffmpeg/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
      body: '{}',
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.data.cancelled, true);
    assert.equal(body.data.install.etaSeconds, 60);
    assert.equal(cancelCalls, 1);
    assert.equal(PANEL_VERSION, '0.15.2');
  } finally {
    server.close();
  }
});

await test('client bundle has speed/source/eta/cancel UI and muted palette', async () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = await fs.readFile(path.join(here, '..', 'lib', 'client.js'), 'utf8');
  for (const text of ['取消下载', 'Cancel download', '下载源', 'MB/s', '预计剩余',
    '断点续传', '/install-ffmpeg/cancel', 'v0.15.2 面板', 'v0.15.2 panel', '自动（推荐）', 'Automatic (recommended)', '备份源（插件仓库 Release 镜像）', 'sourceChoice', '自动选择：{source}', 'Automatically selected: {source}', '速度下降，已切换至{source}继续下载', 'slowed down; switched to {source}', 'sourceReasonKind',
    '#438FEA', '#3178CC', '#090D13', '#202E3E']) {
    assert.ok(source.includes(text), `client missing ${text}`);
  }
  for (const bright of ['#2563eb', '#7c3aed', '#059669', '#d97706', '#db2777', '#ea580c', '#f59e0b', '#60a5fa']) {
    assert.ok(!source.includes(bright), `client still has bright ${bright}`);
  }
  // Panel copy shows results only, never measurement details.
  for (const detail of ['测速', '256 KB', '2 MB 测', '阈值']) {
    assert.ok(!source.includes(detail), `client exposes detail ${detail}`);
  }
});


// ---------- v0.10.2 multi-source mirrors + speed probe (mock fetch) ----------
await test('download candidates: auto/official/backup grouping with official fallback', () => {
  const auto = downloadCandidates(FFMPEG_DOWNLOAD, 'auto');
  assert.equal(auto.length, FFMPEG_DOWNLOAD.sources.length);
  assert.ok(auto.every((src) => src.url.startsWith('https://')));
  const official = downloadCandidates(FFMPEG_DOWNLOAD, 'official');
  assert.ok(official.length >= 2 && official.every((src) => src.group === 'official'));
  const backup = downloadCandidates(FFMPEG_DOWNLOAD, 'backup');
  assert.equal(backup[0].group, 'backup');
  assert.ok(backup.some((src) => src.group === 'mirror'));
  assert.equal(backup[backup.length - 1].group, 'official',
    'backup choice must fall back to official when the Release is not uploaded yet');
  // Same pinned package everywhere: identical asset filename.
  assert.ok(auto.every((src) => src.url.endsWith('ffmpeg-9.1-essentials_build.zip')));
});

await test('probe sources: fastest valid wins, wrong-size and 404 sort last', async () => {
  const zip = bigFakeFfmpegZip();
  let clock = 0;
  const delays = { 'https://slow.example/pkg.zip': 100, 'https://fast.example/pkg.zip': 10 };
  const fetchImpl = async (url, opts = {}) => {
    clock += delays[url] || 1;
    if (url.includes('missing')) return { ok: false, status: 404, body: null };
    const range = /^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range);
    const start = Number(range[1]); const end = Number(range[2]);
    const total = url.includes('wrong') ? zip.length + 1 : zip.length;
    return {
      ok: true, status: 206,
      headers: { get: (n) => (String(n).toLowerCase() === 'content-range'
        ? `bytes ${start}-${end}/${total}` : '') },
      body: (async function* () { yield zip.subarray(start, end + 1); })(),
    };
  };
  const candidates = [
    { id: 'slow', group: 'official', name: 'slow', url: 'https://slow.example/pkg.zip' },
    { id: 'missing', group: 'backup', name: 'missing', url: 'https://missing.example/pkg.zip' },
    { id: 'fast', group: 'mirror', name: 'fast', url: 'https://fast.example/pkg.zip' },
    { id: 'wrong', group: 'mirror', name: 'wrong', url: 'https://wrong.example/pkg.zip' },
  ];
  // Sequential clock: probe in parallel but nowImpl is shared; use per-call
  // delay accumulation only as ordering signal via injected now.
  const ranked = await probeDownloadSources(fetchImpl, candidates, {
    sizeBytes: zip.length, probeBytes: 512, nowImpl: () => clock,
  });
  assert.equal(ranked.filter((r) => r.ok).length, 2);
  assert.ok(ranked[0].ok && ranked[1].ok);
  assert.ok(!ranked[2].ok && !ranked[3].ok);
});

await test('ffmpeg install: backup 404 falls back to official source', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-multisrc-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'backup', group: 'backup', name: '备份源', url: 'https://backup.example/pkg.zip' },
      { id: 'official', group: 'official', name: '官方源', url: 'https://official.example/pkg.zip' },
    ],
  });
  const range = rangeFetch(zip, []);
  const fetchImpl = async (url, opts = {}) => {
    if (url.includes('backup')) return { ok: false, status: 404, body: null };
    return range(url, opts);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'backup', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('官方源'), status.source);
});

await test('ffmpeg install: cross-source resume reuses .part bytes', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-xresume-'));
  const zip = bigFakeFfmpegZip();
  const plan = planDownloadSegments(zip.length, 4);
  const download = fakeDownload(zip, {
    sources: [
      { id: 'a', group: 'mirror', name: '镜像A', url: 'https://a.example/pkg.zip' },
      { id: 'b', group: 'official', name: '官方源', url: 'https://b.example/pkg.zip' },
    ],
  });
  // Source A serves only segment 0, then fails everything; source B works.
  const rangeB = rangeFetch(zip, []);
  const fetchImpl = async (url, opts = {}) => {
    const range = opts.headers && opts.headers.Range;
    const m = range && /^bytes=(\d+)-(\d+)$/.exec(range);
    const isProbe = m && Number(m[1]) === 0 && Number(m[2]) === 255;
    if (url.includes('a.example') && !isProbe) {
      if (m && Number(m[1]) === plan[0].start && Number(m[2]) === plan[0].end) {
        return rangeB(url, opts);
      }
      return { ok: false, status: 500, body: null };
    }
    return rangeB(url, opts);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, segmentRetries: 0,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('官方源'), status.source);
  assert.ok(status.resumedBytes >= plan[0].size,
    `resumed ${status.resumedBytes} should reuse segment 0 (${plan[0].size})`);
});



// ---------- v0.11.0 anti-throttling: routes, watchdog, takeover ----------
const slowWatchdogOpts = {
  watchdogIntervalMs: 20, speedWindowMs: 200,
  slowMinElapsedMs: 150, slowSustainMs: 150, slowSpeedBytesPerSec: 5000,
  retryBackoffMs: 1, takeoverBackoffMs: 1,
};
// Body that yields `prefixBytes` of the requested range, then hangs
// until the request is aborted (watchdog / takeover / cancel).
function hangingRangeBody(zip, start, end, prefixBytes, signal) {
  return (async function* () {
    yield zip.subarray(start, Math.min(end + 1, start + prefixBytes));
    await new Promise((resolve, reject) => {
      if (signal && signal.aborted) { reject(new Error('aborted')); return; }
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    yield zip.subarray(start + prefixBytes, end + 1);
  })();
}
function rangeResponse(zip, start, end, body) {
  return {
    ok: true, status: 206,
    headers: { get: (n) => (String(n).toLowerCase() === 'content-range'
      ? `bytes ${start}-${end}/${zip.length}` : '') },
    body: body || (async function* () { yield zip.subarray(start, end + 1); })(),
  };
}
const parseRange = (opts) => {
  const m = opts.headers && /^bytes=(\d+)-(\d+)$/.exec(opts.headers.Range || '');
  return m ? { start: Number(m[1]), end: Number(m[2]) } : null;
};
const isProbeRange = (range, probeBytes = 256) => range && range.start === 0
  && range.end - range.start + 1 === probeBytes;

await test('probe precision: sustained speed excludes first-byte latency and burst', async () => {
  assert.equal(PROBE_BYTES, 2 * 1024 * 1024);
  assert.equal(PROBE_TIMEOUT_MS, 15000);
  // 1s first-byte latency, then 100KB in 100ms: sustained ~1MB/s,
  // not the ~91KB/s overall average.
  const latency = computeProbeSpeed(
    [{ t: 1000, bytes: 1000 }, { t: 1100, bytes: 101000 }], 0, 1100);
  assert.ok(latency > 900000, `latency-excluded speed ${latency}`);
  // Burst 100KB in 20ms, then throttled to 10KB over the next second:
  // sustained speed must reflect the tail, not the burst.
  const burst = computeProbeSpeed(
    [{ t: 10, bytes: 50000 }, { t: 20, bytes: 100000 }, { t: 1020, bytes: 110000 }],
    0, 1020);
  assert.ok(burst < 70000, `burst-throttled speed ${burst}`);
  // Decision deadline: one proven URL is enough to start; a hanging
  // probe is deferred, not waited on and not counted as a failure.
  const zip = bigFakeFfmpegZip();
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    if (url.includes('hang')) {
      await new Promise((resolve, reject) => {
        opts.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return rangeResponse(zip, range.start, range.end);
  };
  const started = Date.now();
  const ranked = await probeDownloadSources(fetchImpl, [
    { id: 'fast', group: 'mirror', name: 'fast', url: 'https://fast.example/pkg.zip' },
    { id: 'hang', group: 'mirror', name: 'hang', url: 'https://hang.example/pkg.zip' },
  ], { sizeBytes: zip.length, probeBytes: 256, timeoutMs: 5000, decisionMs: 80 });
  assert.ok(Date.now() - started < 2000, 'probe decision must not wait for hanging source');
  assert.equal(ranked.find((r) => r.id === 'fast').ok, true);
  assert.equal(ranked.find((r) => r.id === 'hang').probeDeferred, true);
});

await test('routes: auto leads with eligible mirror even if official probed faster', () => {
  const probed = [
    { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip', ok: true, speedBytesPerSec: 5 * 1024 * 1024 },
    { id: 'mir', group: 'mirror', name: '镜像源', url: 'https://mir.example/pkg.zip', ok: true, speedBytesPerSec: 1024 * 1024 },
  ];
  const auto = buildDownloadRoutes(probed, 'auto');
  assert.equal(auto[0].id, 'backup');
  assert.equal(auto[1].id, 'official');
  assert.deepEqual(buildDownloadRoutes(probed, 'official').map((r) => r.id), ['official']);
  assert.equal(buildDownloadRoutes(probed, 'backup')[0].id, 'backup');
  // Extremely slow mirror does not lead in auto, but manual backup is respected.
  const extreme = [
    probed[0],
    { ...probed[1], speedBytesPerSec: 50 * 1024 },
  ];
  assert.equal(buildDownloadRoutes(extreme, 'auto')[0].id, 'official');
  assert.equal(buildDownloadRoutes(extreme, 'backup')[0].id, 'backup');
  // Segment assignment spreads across pool URLs.
  const assignment = assignSegmentUrls(4, [
    { ok: true, speedBytesPerSec: 1000000 }, { ok: true, speedBytesPerSec: 1000000 },
  ]);
  assert.equal(assignment.filter((i) => i === 0).length, 2);
  assert.equal(assignment.filter((i) => i === 1).length, 2);
});

await test('ffmpeg install: auto picks mirror first, mirror collapse switches to official', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-slow-switch-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'mir', group: 'mirror', name: '镜像源', url: 'https://mir.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    if (url.includes('mir.example') && !isProbeRange(range)) {
      return rangeResponse(zip, range.start, range.end,
        hangingRangeBody(zip, range.start, range.end, 100, opts.signal));
    }
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, ...slowWatchdogOpts,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('官方源'), status.source);
  assert.equal(status.sourceSwitches, 1);
  assert.equal(status.sourceReasonKind, 'switched');
  assert.ok(status.sourceReason.includes('已切换至官方源继续下载'), status.sourceReason);
  assert.ok(status.resumedBytes >= 400,
    `bytes downloaded before switch must be reused, resumed ${status.resumedBytes}`);
});

await test('ffmpeg install: healthy mirror does not false-switch', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-no-switch-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'mir', group: 'mirror', name: '镜像源', url: 'https://mir.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, ...slowWatchdogOpts,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('镜像源'), status.source);
  assert.equal(status.sourceSwitches, 0);
  assert.equal(status.sourceReason, '自动选择：镜像源');
});

await test('ffmpeg install: all routes slow, final round picks fastest and finishes', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-all-slow-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'mir', group: 'mirror', name: '镜像源', url: 'https://mir.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  // First round on each route hangs after a prefix (mirror delivers
  // more, so its measured average is faster); later requests complete.
  const segmentRequests = { mir: 0, off: 0 };
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    const key = url.includes('mir.example') ? 'mir' : 'off';
    if (isProbeRange(range)) return rangeResponse(zip, range.start, range.end);
    segmentRequests[key] += 1;
    if (segmentRequests[key] <= 4) {
      return rangeResponse(zip, range.start, range.end,
        hangingRangeBody(zip, range.start, range.end, key === 'mir' ? 200 : 50, opts.signal));
    }
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, ...slowWatchdogOpts,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('镜像源'),
    `final round should pick fastest measured route, got ${status.source}`);
  assert.equal(status.sourceReasonKind, 'final');
  assert.ok(status.sourceSwitches >= 1 && status.sourceSwitches <= 3,
    `switches must be bounded, got ${status.sourceSwitches}`);
});

await test('ffmpeg install: backup pool spreads segments across mirrors', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-pool-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'm1', group: 'mirror', name: '镜像一', url: 'https://m1.example/pkg.zip' },
      { id: 'm2', group: 'mirror', name: '镜像二', url: 'https://m2.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  const segmentUrls = [];
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    if (!isProbeRange(range)) segmentUrls.push(url);
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, retryBackoffMs: 1, takeoverBackoffMs: 1,
  });
  assert.equal(status.state, 'done');
  assert.ok(segmentUrls.some((u) => u.includes('m1.example')), segmentUrls.join(','));
  assert.ok(segmentUrls.some((u) => u.includes('m2.example')), segmentUrls.join(','));
  assert.ok(!segmentUrls.some((u) => u.includes('off.example')),
    'official fallback must not be used while mirrors are healthy');
  assert.ok(status.source.includes('备份源（多镜像）'), status.source);
  assert.equal(status.sourceReason, '自动选择：备份源（多镜像）');
  assert.equal(status.sourceSwitches, 0);
});

await test('ffmpeg install: stalled segment is taken over by another mirror', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-takeover-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'm1', group: 'mirror', name: '镜像一', url: 'https://m1.example/pkg.zip' },
      { id: 'm2', group: 'mirror', name: '镜像二', url: 'https://m2.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  const requests = [];
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    requests.push({ url, ...range, probe: isProbeRange(range) });
    if (url.includes('m1.example') && !isProbeRange(range)) {
      return rangeResponse(zip, range.start, range.end,
        hangingRangeBody(zip, range.start, range.end, 100, opts.signal));
    }
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, watchdogIntervalMs: 20, segmentStallMs: 120,
    slowMinElapsedMs: 60000, retryBackoffMs: 1, takeoverBackoffMs: 1,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.segmentTakeovers >= 1, `takeovers ${status.segmentTakeovers}`);
  assert.equal(status.sourceSwitches, 0, 'takeover stays inside the route');
  const plan = planDownloadSegments(zip.length, 4);
  const takeoverRequest = requests.find((r) => r.url.includes('m2.example') && !r.probe
    && plan.some((seg) => r.start === seg.start + 100 && r.end === seg.end));
  assert.ok(takeoverRequest,
    `mirror two should continue a stalled segment remainder: ${JSON.stringify(requests)}`);
});

await test('ffmpeg install: one mirror failing segments is covered by the other', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-mirror-fail-'));
  const zip = bigFakeFfmpegZip();
  const download = fakeDownload(zip, {
    sources: [
      { id: 'm1', group: 'mirror', name: '镜像一', url: 'https://m1.example/pkg.zip' },
      { id: 'm2', group: 'mirror', name: '镜像二', url: 'https://m2.example/pkg.zip' },
      { id: 'off', group: 'official', name: '官方源', url: 'https://off.example/pkg.zip' },
    ],
  });
  const fetchImpl = async (url, opts = {}) => {
    const range = parseRange(opts);
    if (url.includes('m1.example') && !isProbeRange(range)) {
      return { ok: false, status: 500, body: null };
    }
    return rangeResponse(zip, range.start, range.end);
  };
  const status = await installFfmpeg({
    platform: 'win32', dataDir, download, fetchImpl, runner: okRunner,
    checkSystemFfmpeg: async () => ({ found: false }),
    sourceChoice: 'auto', segmentCount: 4, segmentThresholdBytes: 0,
    probeBytes: 256, retryBackoffMs: 1, takeoverBackoffMs: 1,
  });
  assert.equal(status.state, 'done');
  assert.ok(status.source.includes('备份源（多镜像）'), status.source);
  assert.equal(status.sourceSwitches, 0);
});

await test('v0.11.0 adaptive concurrency: weights, auto capacity, manual cap', () => {
  assert.equal(itemConcurrencyWeight({ kind: 'image', method: 'reencode', target: 'webp' }), 1);
  assert.equal(itemConcurrencyWeight({ kind: 'audio', method: 'reencode', target: 'mp3' }), 1);
  assert.equal(itemConcurrencyWeight({ kind: 'video', method: 'copy', target: 'mp4' }), 1);
  assert.equal(itemConcurrencyWeight({ kind: 'video', method: 'reencode', target: 'mp4', hardwareAcceleration: 'off' }, ['h264_qsv']), 2);
  assert.equal(itemConcurrencyWeight({ kind: 'video', method: 'reencode', target: 'mp4', hardwareAcceleration: 'auto' }, ['h264_qsv']), 1);
  const auto = resolveConcurrency({}, [], { cpuCount: 8, totalMemBytes: 16 * 1024 ** 3 });
  assert.deepEqual([auto.mode, auto.maxFiles, auto.capacity], ['auto', 8, 8]);
  const lowMem = resolveConcurrency({ concurrency: 'auto' }, [], { cpuCount: 16, totalMemBytes: 3 * 1024 ** 3 });
  assert.equal(lowMem.capacity, 2);
  const manual = resolveConcurrency({ concurrency: 2 }, [], { cpuCount: 8, totalMemBytes: 16 * 1024 ** 3 });
  assert.deepEqual([manual.mode, manual.maxFiles, manual.capacity], ['manual', 2, 4]);
  assert.equal(validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp', concurrency: 'auto',
  }).concurrency, 'auto');
  assert.equal(validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp', concurrency: 4,
  }).concurrency, 4);
  // v0.13.2: typed numbers are valid now (see dedicated test below).
  assert.equal(validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp', concurrency: 3,
  }).concurrency, 3);
});

await test('v0.11.0 plan pre-probe is parallel and order-preserving', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-plan-par-'));
  const files = [];
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, `v${i}.mp4`);
    await fs.writeFile(f, 'x');
    files.push(f);
  }
  let running = 0; let maxRunning = 0;
  const runner = async (cmd, args) => {
    running += 1; maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, 30));
    running -= 1;
    return { code: 0, stdout: JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '30/1' },
        { codec_type: 'audio', codec_name: 'aac' },
      ],
      format: { duration: '5' },
    }), stderr: '' };
  };
  const plan = await planConversion(
    { inputs: files, videoTo: 'webm', outputDir: path.join(dir, 'out') },
    { runner, ffprobePath: 'ffprobe' },
  );
  assert.ok(maxRunning > 1, `maxRunning ${maxRunning}`);
  assert.deepEqual(plan.items.map((i) => i.input), files);
  assert.ok(plan.items.every((i) => i.status === 'ready'));
});

await test('v0.11.0 hardware probe persistent cache + env TTL cache', async () => {
  clearEnvironmentCacheForTests();
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-hwcache-'));
  const fakeFfmpeg = path.join(cacheDir, 'ffmpeg');
  await fs.writeFile(fakeFfmpeg, 'fake');
  let calls = 0;
  const runner = async () => { calls += 1; return { code: 0, stdout: '', stderr: '' }; };
  const encoders = new Set(['h264_qsv']);
  const first = await probeHardwareEncoders(fakeFfmpeg, encoders, runner, 'win32', { cacheDir });
  assert.deepEqual(first, ['h264_qsv']);
  assert.equal(calls, 1);
  clearEnvironmentCacheForTests();
  const second = await probeHardwareEncoders(fakeFfmpeg, encoders, runner, 'win32', { cacheDir });
  assert.deepEqual(second, ['h264_qsv']);
  assert.equal(calls, 1, 'second probe should hit persistent cache');
  // ffmpeg file changed -> stamp changes -> re-probe
  await fs.writeFile(fakeFfmpeg, 'fake-v2-longer');
  clearEnvironmentCacheForTests();
  await probeHardwareEncoders(fakeFfmpeg, encoders, runner, 'win32', { cacheDir });
  assert.equal(calls, 2);
});

await test('v0.11.0 quality spot-check warns on solid frame only', async () => {
  const solidRunner = async () => ({ code: 0, stdout: '', stderr: 'lavfi.signalstats.YMIN=16\nlavfi.signalstats.YMAX=16' });
  const warn = await qualitySpotCheckWarning('ffmpeg', 'x.mp4', 'video', 10, solidRunner);
  assert.ok(warn.includes('纯色'), warn);
  const normalRunner = async () => ({ code: 0, stdout: '', stderr: 'lavfi.signalstats.YMIN=16\nlavfi.signalstats.YMAX=235' });
  assert.equal(await qualitySpotCheckWarning('ffmpeg', 'x.mp4', 'video', 10, normalRunner), '');
  assert.equal(await qualitySpotCheckWarning('ffmpeg', 'x.mp3', 'audio', 10, solidRunner), '');
});

await test('v0.11.0 benchmark-tuned presets: tier gaps and encoder args', () => {
  assert.ok(PRESETS.high.crf < PRESETS.balanced.crf && PRESETS.balanced.crf < PRESETS.small.crf);
  assert.ok(PRESETS.high.opusKbps > PRESETS.balanced.opusKbps && PRESETS.balanced.opusKbps > PRESETS.small.opusKbps);
  assert.ok(PRESETS.high.videoAudioKbps > PRESETS.balanced.videoAudioKbps);
  const webm = buildFfmpegArgs({ input: 'a.mp4', output: 'b.webm', kind: 'video', target: 'webm', quality: 'balanced' }).join(' ');
  assert.ok(webm.includes('-deadline good') && webm.includes('-cpu-used 3') && webm.includes('-vbr constrained'), webm);
  const mp3 = buildFfmpegArgs({ input: 'a.wav', output: 'b.mp3', kind: 'audio', target: 'mp3', quality: 'balanced' }).join(' ');
  assert.ok(mp3.includes('-q:a 2'), mp3);
  const mp3Manual = buildFfmpegArgs({ input: 'a.wav', output: 'b.mp3', kind: 'audio', target: 'mp3', quality: 'balanced', audioBitrateKbps: 320 }).join(' ');
  assert.ok(mp3Manual.includes('-b:a 320k'), mp3Manual);
  const avif = buildFfmpegArgs({ input: 'a.png', output: 'b.avif', kind: 'image', target: 'avif', quality: 'balanced' }).join(' ');
  assert.ok(avif.includes('-cpu-used 6'), avif);
  const webp = buildFfmpegArgs({ input: 'a.png', output: 'b.webp', kind: 'image', target: 'webp', quality: 'small' }).join(' ');
  assert.ok(webp.includes('-quality 60') && webp.includes('-method 4'), webp);
});

await test('v0.14.0 client: five screens, pager only, no step bar', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'renderScreenAdd', 'renderScreenInfo', 'renderScreenSettings',
    'renderScreenConfirm', 'renderScreenResults',
    'dmc-pager', 'dmc-pageno', "'{page} / 5'", '上一步', '下一步',
    'v0.15.2 面板', 'v0.15.2 panel',
    'schedulePoll(2000)',
  ]) assert.ok(client.includes(needle), needle);
  // no top step bar, no numbered step titles, no old one-screen layout
  for (const gone of ['sectionHead(', 'dmc-layout',
    'dmc-format-groups', 'toggleFormatGroup', '1 文件添加', 'dmc-steps']) {
    assert.ok(!client.includes(gone), `removed: ${gone}`);
  }
});

await test('v0.14.0 screen 1: env + feedback top row, drop area below', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'dmc-toprow', "tt('envTitle')", "tt('feedbackTitle')",
    '.dmc-toprow{display:grid;grid-template-columns:1fr 1fr',
    'dmc-drop-big', 'manualPath', 'recursive',
    'ffmpegMissing ? renderInstall()', 'simulateMissing', 'feedbackOpen',
  ]) assert.ok(client.includes(needle), needle);
  // env/feedback row renders before the drop area in source
  assert.ok(client.indexOf("className: 'dmc-toprow'") < client.indexOf('dmc-drop${dragOver'));
});

await test('v0.14.2 screen 2: left file column, horizontal info bars, no folding', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'dmc-info-rows', 'dmc-info-row', 'dmc-info-file', 'dmc-info-bar',
    '.dmc-info-rows{display:flex;flex-direction:column',
    '.dmc-info-file{box-sizing:border-box;flex:0 0 190px',
    '.dmc-info-bar{box-sizing:border-box;flex:1;min-width:0;display:flex;flex-wrap:wrap;align-content:center;align-items:center;gap:8px',
    '.dmc-info-cell{flex:0 1 auto;max-width:100%;overflow-wrap:anywhere;white-space:normal',
    '继续添加文件',
    'probePaths', "apiRequest('/probe'",
    '不能转', '暂不支持', 'removeFile',
  ]) assert.ok(client.includes(needle), needle);
  // no downward-expanding collapsible cards, no fold buttons
  for (const gone of ['dmc-info-grid', 'dmc-info-cells', 'openInfo',
    '全部展开', '全部折叠', 'expandAll', 'collapseAll', 'dmc-arrow']) {
    assert.ok(!client.includes(gone), `removed: ${gone}`);
  }
});

await test('v0.14.2/v0.14.3 screens 4-5 pager: 回到第一页 replaces disabled next', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "backToFirst: '回到第一页'", "backToFirst: 'Back to first page'",
    "screen >= 3", "tt('backToFirst')", 'clearFiles();',
    'dmc-pager', "'{page} / 5'",
  ]) assert.ok(client.includes(needle), needle);
});

await test('v0.14.3 unify only on screen 3 with cancel, info wraps, screen 4 back to first', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    '取消统一处理', 'Undo unify', 'unifySnapshot', 'setUnifySnapshot(cloneSettings(settingsRef.current))',
    'const cancelUnify = () => {', 'cloneSettings(unifySnapshot)', "tt('unifyCancelled')",
    'flex-wrap:wrap;align-content:center', 'screen >= 3', "tt('backToFirst')",
  ]) assert.ok(client.includes(needle), needle);
  // no sideways sliding for long info, no unify on screen 2
  assert.ok(!client.includes('overflow-x:auto'), 'info bar must wrap, not scroll');
  assert.ok(!client.includes('unifyByKind'), 'screen 2 unify removed');
  assert.ok(!client.includes('unifyDoneKinds'), 'screen 2 unify notice removed');
  const infoScreen = client.slice(client.indexOf('const renderScreenInfo'),
    client.indexOf('const pathPicker'));
  assert.ok(!infoScreen.includes('unify'), 'screen 2 is information only');
  const settingsScreen = client.slice(client.indexOf('const renderScreenSettings'),
    client.indexOf('const renderScreenConfirm'));
  assert.ok(settingsScreen.includes("tt('unify')"), 'unify lives on screen 3');
  assert.ok(settingsScreen.includes("tt('unifyCancel')"), 'cancel unify lives on screen 3');
});

await test('v0.14.5 no leftover fold setter, per-file probe errors, interactive guided tour', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  // regression: setOpenInfo survived the fold-state removal and showed
  // 文件识别失败：setOpenInfo is not defined on a real device
  assert.ok(!/openInfo/i.test(client), 'no openInfo reference in any case');
  // static audit: every setX(...) call is a declared useState setter
  // (whitelist DOM/timer/storage methods)
  const declared = new Set([...client.matchAll(/const \[\w+,\s*(set\w+)\]/g)].map((m) => m[1]));
  const called = new Set([...client.matchAll(/\b(set[A-Z]\w*)\s*\(/g)].map((m) => m[1]));
  for (const name of called) {
    assert.ok(declared.has(name) || ['setAttribute', 'setTimeout', 'setItem'].includes(name),
      `undeclared setter called: ${name}`);
  }
  // per-file probe errors: placeholder entry with human reason, summary
  // count only, no raw error text in the probe notice
  for (const needle of [
    "status: 'probe-error'", "tt('probeErrorReason')", "tt('probeErrorSummary'",
    'dmc-selected-reason', '`${file.name}：${file.reason}`',
  ]) assert.ok(client.includes(needle), needle);
  assert.ok(!client.includes("tt('probeFailed', { message: error.message"),
    'raw JS error must not reach the user');
  // interactive guided tour: coach marks on real controls, walks all
  // five screens, sample rows when empty, skip/replay/localStorage
  for (const needle of [
    '新手引导', '跳过引导', '开始使用', 'dmc-guide-tour-done-v2',
    'const GUIDE_STEPS', 'const renderGuide', 'renderGuide()', 'onClick: openGuide',
    'guideTour1', 'guideTour25', 'mode-switch', 'guidePriorModeRef', 'dmc-tour-hole', 'dmc-tour-tip',
    'getBoundingClientRect', 'guideSampleFiles', 'guideSampleJob',
    'guidePriorScreenRef',
  ]) assert.ok(client.includes(needle), needle);
  assert.ok(!client.includes('dmc-guide-body') && !client.includes('guide1Body'),
    'static guide card removed');
  const steps = [...client.matchAll(/\{ mode: '(\w+)', screen: (\d), target: '([\w-]+)' \}/g)]
    .map((m) => ({ mode: m[1], screen: Number(m[2]), target: m[3] }));
  assert.equal(steps.length, 25, 'dual-mode tour has 25 steps');
  assert.equal(steps[0].target, 'mode-switch', 'tour starts with the mode switch');
  assert.equal(steps[0].mode, 'current', 'tour starts in the current mode');
  assert.deepEqual(steps.slice(1, 9).map((x) => x.target),
    ['env', 'quick-drop', 'quick-file', 'quick-quality', 'quick-output',
      'quick-advanced', 'feedback', 'quick-bottom'],
    'tour walks quick-page modules in layout order');
  assert.ok(steps.slice(1, 9).every((x) => x.mode === 'quick'),
    'quick steps run in quick mode');
  assert.ok(steps.slice(9).every((x) => x.mode === 'full'),
    'remaining steps run in full mode');
  assert.deepEqual([...new Set(steps.slice(9).map((x) => x.screen))], [0, 1, 2, 3, 4],
    'tour covers all five screens in order');
  assert.ok(!client.includes('dmc-guide-tour-done-v1'),
    'new tour key so existing users see the dual-mode guide once');
  for (const step of steps) {
    assert.ok(client.includes(`'data-guide': '${step.target}'`),
      `highlight target exists: ${step.target}`);
  }
});


await test('v0.15.0 dual mode: quick single page + full five screens, shared state', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  // mode state: default quick, persisted, switch in header
  for (const needle of [
    "dmc-mode-v1", "['quick', 'full'].includes(saved) ? saved : 'quick'",
    'const chooseMode', 'dmc-mode-switch', "'data-guide': 'mode-switch'",
    "'modeQuick'", "'modeFull'", '快速转换', '完整流程',
    "mode === 'quick' ? renderQuick() : screens[screen]()",
  ]) assert.ok(client.includes(needle), needle);
  // quick page: left cards with selected+recommended chips and
  // 更多格式 expansion, right quality/output/advanced entry,
  // env + feedback reachable, fixed bottom action bar
  for (const needle of [
    'const renderQuick', 'dmc-quick-grid', 'dmc-quick-file', 'dmc-quick-bottom',
    'RECOMMENDED_TARGET', "image: 'jpg', audio: 'mp3', video: 'webm'",
    'quickMoreOpen', "tt('quickMore')", "tt('quickLess')", "tt('quickRecommended')",
    "tt('quickReady')", "tt('quickIdentified'", "tt('quickQuality')",
    'applyQuickQuality', 'applyQuickOutputDir', "tt('quickAdvancedGo')",
    "chooseMode('full'); setScreen(2);",
    "tt('quickAdded'", "tt('quickAllReady')", "tt('quickSomeSkipped'",
    "tt('quickStartAll')", '开始全部转换', "tt('quickIndependent')",
    '每个文件使用独立的转换设置', 'renderEnvCard()', 'renderFeedbackCard()',
    'position:sticky;bottom:12px',
  ]) assert.ok(client.includes(needle), needle);
  const quick = client.slice(client.indexOf('const renderQuick'),
    client.indexOf('const goNext'));
  assert.ok(quick.includes('renderScreenResults()'),
    'quick page shows progress/results on the same page');
  assert.ok(quick.includes('startQuick'), 'bottom bar starts quick conversion');
  // shared state: switching modes touches neither files/settings/jobs;
  // quick start runs plan (precheck) before the same start pipeline
  const chooseMode = client.slice(client.indexOf('const chooseMode'),
    client.indexOf('const [quickMoreOpen'));
  assert.ok(!/setFiles|setSettings|setJob|jobAction/.test(chooseMode),
    'mode switch must not reset files/settings/jobs');
  const startQuick = client.slice(client.indexOf('const startQuick'),
    client.indexOf('const jobAction'));
  assert.ok(startQuick.indexOf("apiRequest('/plan'") < startQuick.indexOf('startConversion()'),
    'quick start prechecks before starting');
  assert.ok(startQuick.includes('quickPlanNone'), 'quick start refuses when nothing convertible');
  assert.ok(client.includes("if (mode === 'full') setScreen(4);"),
    'quick start stays on the quick page');
  // per-file settings honored: quick chips write the same settings map
  assert.ok(quick.includes('updateSettings(file.input, { target })'),
    'quick format chips write per-file settings');
  // v0.15.1: env card above the drop area (top-left), feedback card
  // below the drop area/file cards, both in the left column, not in
  // the right column; guide targets stay on the cards
  const envAt = quick.indexOf('renderEnvCard()');
  const dropAt = quick.indexOf("'data-guide': 'quick-drop'");
  const feedbackAt = quick.indexOf('renderFeedbackCard()');
  const rightCol = quick.indexOf("tt('quickQuality')");
  assert.ok(envAt > -1 && envAt < dropAt,
    'env card is above the drop area in the left column');
  assert.ok(feedbackAt > dropAt && feedbackAt < rightCol,
    'feedback card is below the files in the left column');
  assert.equal(quick.split('renderEnvCard()').length - 1, 1,
    'env card renders once on the quick page');
  assert.equal(quick.split('renderFeedbackCard()').length - 1, 1,
    'feedback card renders once on the quick page');
  assert.ok(client.includes("'data-guide': 'env'")
    && client.includes("'data-guide': 'feedback'"),
    'guide highlights still locate env/feedback cards');
});

await test('v0.12.0 quality tiers normalize: subset, dedupe, canonical order, Chinese errors', async () => {
  assert.equal(normalizeQualityTiers({}), null);
  assert.deepEqual(normalizeQualityTiers({ qualityTiers: ['small', 'high', 'high'] }), ['high', 'small']);
  assert.deepEqual(resolveQualityTiers({ quality: 'small' }), ['small']);
  assert.deepEqual(resolveQualityTiers({ quality: 'small', qualityTiers: ['high', 'balanced'] }), ['high', 'balanced']);
  assert.throws(() => normalizeQualityTiers({ qualityTiers: [] }), /至少要选一档/);
  assert.throws(() => normalizeQualityTiers({ qualityTiers: ['ultra'] }), /无法识别的档位/);
  assert.throws(() => normalizeQualityTiers({ qualityTiers: 3 }), /要是一个数组/);
  assert.equal(qualityTierSuffix('high', 'zh'), '画质优先');
  assert.equal(qualityTierSuffix('small', 'en'), 'smallest-size');
});

await test('v0.12.0 multi-tier plan: image/audio/video each expand, suffix names, counts', async () => {
  const dir = path.join(tmp, 'tiers-plan');
  await fs.mkdir(dir, { recursive: true });
  const video = path.join(dir, '测试 视频.mp4');
  const image = path.join(dir, '图.png');
  const audio = path.join(dir, '歌.wav');
  for (const f of [video, image, audio]) await fs.writeFile(f, 'x');
  const out = path.join(dir, 'out');
  // Same-format video multi-tier must plan re-encodes, not skip.
  const plan = await planConversion({
    inputs: [video, image, audio], videoTo: 'mp4', imageTo: 'jpg', audioTo: 'mp3',
    qualityTiers: ['small', 'balanced', 'high'], outputDir: out,
  });
  assert.equal(plan.inputCount, 3);
  assert.equal(plan.expectedOutputs, 9);
  assert.equal(plan.ready, 9);
  assert.deepEqual(plan.qualityTiers, ['high', 'balanced', 'small']);
  assert.match(plan.edits, /一次转多档/);
  const names = plan.items.map((i) => path.basename(i.output));
  for (const name of ['测试 视频-画质优先.mp4', '测试 视频-均衡.mp4', '测试 视频-体积优先.mp4',
    '图-画质优先.jpg', '歌-体积优先.mp3']) assert.ok(names.includes(name), name);
  assert.ok(plan.items.every((i) => i.method === 'reencode' && i.qualityTier === i.quality));
  // Existing product -> next name gets (1), never overwritten.
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, '图-均衡.jpg'), 'old');
  const again = await planConversion({
    inputs: [image], imageTo: 'jpg', qualityTiers: ['high', 'balanced'], outputDir: out,
  });
  assert.ok(again.items.some((i) => i.output.endsWith('图-均衡 (1).jpg')), JSON.stringify(again.items));
  // Single tier keeps the old unsuffixed name; English locale suffixes.
  const single = await planConversion({ inputs: [image], imageTo: 'webp', outputDir: out });
  assert.ok(single.items[0].output.endsWith('图.webp'));
  const en = await planConversion({
    inputs: [image], imageTo: 'webp', qualityTiers: ['high', 'small'], locale: 'en', outputDir: out,
  });
  assert.deepEqual(en.items.map((i) => path.basename(i.output)),
    ['图-best-quality.webp', '图-smallest-size.webp']);
});

await test('v0.12.0 per-file tiers override batch; per-file single quality cancels batch tiers', async () => {
  const dir = path.join(tmp, 'tiers-perfile');
  await fs.mkdir(dir, { recursive: true });
  const a = path.join(dir, 'a.png');
  const b = path.join(dir, 'b.png');
  const c = path.join(dir, 'c.png');
  for (const f of [a, b, c]) await fs.writeFile(f, 'x');
  const plan = await planConversion({
    inputs: [a, b, c], imageTo: 'jpg', qualityTiers: ['high', 'balanced', 'small'],
    outputDir: path.join(dir, 'out'),
    perFile: { [a]: { qualityTiers: ['small'] }, [b]: { quality: 'high' } },
  });
  const byInput = (f) => plan.items.filter((i) => i.input === f);
  assert.equal(byInput(a).length, 1);
  assert.ok(byInput(a)[0].output.endsWith('a.jpg'), 'single per-file tier: no suffix');
  assert.equal(byInput(a)[0].qualityTier, 'small');
  assert.equal(byInput(b).length, 1);
  assert.equal(byInput(b)[0].qualityTier, 'high');
  assert.equal(byInput(c).length, 3);
  // Illegal per-file tiers fail only that file.
  const bad = await planConversion({
    inputs: [a, c], imageTo: 'jpg', outputDir: path.join(dir, 'out2'),
    perFile: { [a]: { qualityTiers: ['ultra'] } },
  });
  assert.equal(bad.items.find((i) => i.input === a).status, 'failed');
  assert.match(bad.items.find((i) => i.input === a).reason, /档位/);
  assert.equal(bad.items.find((i) => i.input === c).status, 'ready');
});

await test('v0.12.0 copy-eligible multi-tier re-encodes; subtitle extract stays one output', async () => {
  const dir = path.join(tmp, 'tiers-copy');
  await fs.mkdir(dir, { recursive: true });
  const clip = path.join(dir, 'clip.mkv');
  await fs.writeFile(clip, 'x');
  const probeRunner = async (_cmd, argv) => {
    if (argv.includes('-show_streams')) {
      return {
        code: 0,
        stdout: JSON.stringify({
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 128, height: 96 },
            { codec_type: 'audio', codec_name: 'aac' },
            { codec_type: 'subtitle', codec_name: 'subrip' },
          ],
          format: { duration: '2' },
        }),
        stderr: '',
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const deps = { ffprobePath: 'ffprobe', runner: probeRunner };
  const copyPlan = await planConversion(
    { inputs: [clip], videoTo: 'mp4', outputDir: path.join(dir, 'o1') }, deps,
  );
  assert.equal(copyPlan.items[0].method, 'copy');
  const tierPlan = await planConversion(
    { inputs: [clip], videoTo: 'mp4', qualityTiers: ['high', 'small'], outputDir: path.join(dir, 'o2') }, deps,
  );
  assert.equal(tierPlan.items.length, 2);
  assert.ok(tierPlan.items.every((i) => i.method === 'reencode'));
  assert.match(tierPlan.items[0].edits, /直接拷贝.*重新编码|重新编码/);
  const srtPlan = await planConversion(
    { inputs: [clip], videoTo: 'srt', qualityTiers: ['high', 'balanced', 'small'], outputDir: path.join(dir, 'o3') }, deps,
  );
  assert.equal(srtPlan.items.length, 1);
  assert.equal(srtPlan.items[0].method, 'extract');
  assert.ok(srtPlan.items[0].output.endsWith('clip.srt'));
  assert.match(srtPlan.items[0].edits, /只出一份/);
});

await test('v0.12.0 one tier failing does not drag down other tiers or files', async () => {
  const dir = path.join(tmp, 'tiers-isolation');
  await fs.mkdir(dir, { recursive: true });
  const clip = path.join(dir, 'clip.mkv');
  const pic = path.join(dir, 'pic.png');
  await fs.writeFile(clip, 'x');
  await fs.writeFile(pic, 'x');
  const runner = async (_cmd, argv) => {
    // Fail only the high tier (x264 CRF 17); everything else succeeds.
    if (argv.includes('-crf') && argv[argv.indexOf('-crf') + 1] === '17') {
      return { code: 1, stdout: '', stderr: 'simulated tier failure' };
    }
    await fs.writeFile(argv[argv.length - 1], 'converted');
    return { code: 0, stdout: '', stderr: '' };
  };
  const r = await convertBatch({
    inputs: [clip, pic], videoTo: 'mp4', imageTo: 'jpg',
    qualityTiers: ['high', 'balanced', 'small'], hardwareAcceleration: 'off',
    outputDir: path.join(dir, 'out'),
  }, { ffmpegPath: 'ffmpeg', ffprobePath: '', runner, hardwareEncoders: [] });
  assert.equal(r.total, 6, JSON.stringify(r.results));
  assert.equal(r.failed, 1, JSON.stringify(r.results));
  assert.equal(r.converted, 5);
  const failed = r.results.find((x) => x.status === 'failed');
  assert.equal(failed.qualityTier, 'high');
  assert.ok(r.results.filter((x) => x.input === clip && x.status === 'converted').length === 2);
  // bytesIn counts each input once, not once per tier.
  assert.equal(r.bytesIn, 2);
});

await test('v0.12.0 panel API whitelists qualityTiers/locale and rejects empty tiers', async () => {
  const ok = validatePanelPlanRequest({
    inputs: ['a.mp4'], videoTo: 'mp4', qualityTiers: ['small', 'high'], locale: 'en',
    perFile: { 'a.mp4': { qualityTiers: ['balanced', 'small'] } },
  });
  assert.deepEqual(ok.qualityTiers, ['high', 'small']);
  assert.equal(ok.locale, 'en');
  assert.deepEqual(ok.perFile['a.mp4'].qualityTiers, ['balanced', 'small']);
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', qualityTiers: [] }),
    /至少要选一档/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', qualityTiers: ['ultra'] }),
    /画质优先/,
  );
  assert.throws(
    () => validatePanelPlanRequest({ inputs: ['a.mp4'], videoTo: 'mp4', locale: 'fr' }),
    /界面语言/,
  );
});

await test('v0.14.0 screen 3: left file list, right fixed settings', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'dmc-settings-grid', 'grid-template-columns:minmax(240px,.85fr) minmax(0,1.5fr)',
    "tt('settingsOf'", '的设置', 'dmc-pick', 'is-on',
    'qualityAtLeastOne', 'outputName', 'outputDir',
    'unifyFrom', 'v0.15.2 面板', 'v0.15.2 panel',
    '@media (max-width:820px)',
  ]) assert.ok(client.includes(needle), needle);
});

await test('v0.13.2 concurrency three choices: auto / all capped / typed 1-32', async () => {
  const items = (n) => Array.from({ length: n }, (_, i) => ({ kind: 'image', method: 'reencode', target: 'webp', input: `a${i}.png` }));
  const bigMem = { cpuCount: 8, totalMemBytes: 32 * 1024 ** 3 };
  // all: every ready product at once under the cap (multi-tier outputs
  // are separate items, so they count individually).
  const allSmall = resolveConcurrency({ concurrency: 'all' }, items(6), bigMem);
  assert.deepEqual([allSmall.mode, allSmall.maxFiles, allSmall.cap, allSmall.capped], ['all', 6, 16, false]);
  const allBig = resolveConcurrency({ concurrency: 'all' }, items(40), bigMem);
  assert.deepEqual([allBig.mode, allBig.maxFiles, allBig.cap, allBig.capped, allBig.requested], ['all', 16, 16, true, 40]);
  // safety cap drops with memory so a huge batch cannot freeze the box.
  const allLowMem = resolveConcurrency({ concurrency: 'all' }, items(40), { cpuCount: 8, totalMemBytes: 3 * 1024 ** 3 });
  assert.deepEqual([allLowMem.maxFiles, allLowMem.cap, allLowMem.capped], [4, 4, true]);
  const allMidMem = resolveConcurrency({ concurrencyMode: 'all' }, items(40), { cpuCount: 8, totalMemBytes: 12 * 1024 ** 3 });
  assert.equal(allMidMem.cap, 12);
  // typed manual numbers, panel string or tool integer, clamp in core.
  assert.deepEqual(
    (() => { const m = resolveConcurrency({ concurrencyMode: 'manual', concurrency: 12 }, items(40), bigMem); return [m.mode, m.maxFiles, m.cap]; })(),
    ['manual', 12, 32]);
  assert.equal(resolveConcurrency({ concurrency: 32 }, [], bigMem).maxFiles, 32);
  assert.equal(resolveConcurrency({ concurrency: 99 }, [], bigMem).maxFiles, 32);
  assert.equal(resolveConcurrency({ concurrencyMode: 'auto', concurrency: 12 }, [], bigMem).mode, 'auto');
  // panel whitelist: auto / all / 1-32 only, Chinese error otherwise.
  const panel = (concurrency) => validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp', concurrency,
  }).concurrency;
  assert.equal(panel('auto'), 'auto');
  assert.equal(panel('all'), 'all');
  assert.equal(panel(1), 1);
  assert.equal(panel(32), 32);
  assert.equal(panel('12'), 12);
  for (const bad of [0, 33, 2.5, 'abc', '1.5', -3, true]) {
    assert.throws(() => panel(bad), /同时转换只能选/, String(bad));
  }
  // client: three buttons + number input + cap note + invalid guard.
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    "['auto', 'concurrencyAuto']", "['all', 'concurrencyAll']",
    "['custom', 'concurrencyCustom']",
    'concurrencyInput', 'concurrencyInvalid',
    '安全上限为 16 个', 'safety cap 16',
    'dmc-concurrency-input', 'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), needle);
});

await test('v0.14.0 screen 4: confirm table + precheck + start', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'dmc-table', "tt('confirmSkipped')", 'runPlan', 'planSummary',
    "tt('startHere')", '开始转换', 'skippedFiles',
  ]) assert.ok(client.includes(needle), needle);
});

await test('v0.14.0 screen 5: blue progress, queue, retry, copy path', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'dmc-progress-fill', 'linear-gradient(90deg,#3178CC,#438FEA)',
    'overallProgress', '整体进度', 'retryFailed', '只重试失败项',
    'copyPath', '复制输出路径', 'queueTitleJobs',
  ]) assert.ok(client.includes(needle), needle);
  // progress is blue, never the old deep green
  assert.ok(!client.includes('dmc-progress-fill{background:#4f7565'), 'no deep green progress');
});

await test('v0.14.0 whole-block blue palette, light + dark readable', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    '.dmc-block-a{background:var(--dmc-block-a)}', '--dmc-block-a:#dce7f0',
    '#438FEA', '#3178CC', '#090D13', '#151F2B', '#202E3E', '#293B4E', '#46607C',
    'prefers-color-scheme:dark', 'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), needle);
  for (const neon of ['#7c3aed', '#8b5cf6', '#a855f7', '#2563eb', '#059669']) {
    assert.ok(!client.includes(neon), `no neon: ${neon}`);
  }
  // whole-block color, not a colored top strip
  assert.ok(!client.includes('border-top:4px'), 'no top strip');
});

await test('v0.14.0 notices near controls, no module intros', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'showNotice', 'clearNotice', 'noticeAt',
    "showNotice(tt('qualityAtLeastOne'), 'quality')", "noticeAt('quality')",
    "showNotice(tt('concurrencyInvalid'), 'concurrency')", "noticeAt('concurrency')",
    "noticeAt('advanced')", 'setAdvancedOpen(true)', 'open: advancedOpen',
    "showNotice(tt('feedbackEmpty'), 'feedback')", "noticeAt('feedback')",
    "noticeAt('pager')", 'dmc-field-notice',
  ]) assert.ok(client.includes(needle), needle);
  for (const gone of ["stepSettingsTitle: '转换设置'", 'Conversion settings', 'stepSettingsTitle',
    'stepAddDesc', 'planEmpty', 'jobEmpty', 'perFileNote']) {
    assert.ok(!client.includes(gone), `removed: ${gone}`);
  }
});

await test('v0.14.1 screen 1 accumulates without auto-advance, exact night palette', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    'selectedFiles', 'dmc-selected-item', 'keepAdding',
    "onClick: () => setScreen(0)",
    '#090D13', '#151F2B', '#202E3E', '#293B4E', '#46607C',
    '#F0F5FC', '#C6D2DF', '#91A1B3', '#637487', '#438FEA', '#3178CC',
    '.dmc-pick.is-on{border:2px solid var(--dmc-accent)',
    '.dmc-format-chip.is-on{background:#438FEA',
    'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), needle);
  assert.ok(!client.includes('goNext &&'), 'adding files must not auto-advance');
  assert.ok(!client.includes('dropHandlers(true)'), 'drop must not auto-advance');
  assert.ok(!client.includes('#0d1420'), 'old grayish night bg gone');
});

if (hasFfmpeg) {
  await test('v0.12.0 integration: one video/image/audio, three tiers each, sizes differ', async () => {
    const dir = path.join(tmp, 'tiers-real');
    await fs.mkdir(dir, { recursive: true });
    const gen = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    const clip = path.join(dir, '素材.mp4');
    gen(['-f', 'lavfi', '-i', 'testsrc2=duration=2:size=320x240:rate=15',
      '-f', 'lavfi', '-i', 'sine=frequency=660:duration=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip]);
    const pic = path.join(dir, '素材.png');
    gen(['-f', 'lavfi', '-i', 'testsrc2=size=320x240', '-frames:v', '1', pic]);
    const song = path.join(dir, '素材.wav');
    gen(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', song]);
    const out = path.join(dir, 'out');
    const r = await convertBatch({
      inputs: [clip, pic, song], videoTo: 'mp4', imageTo: 'jpg', audioTo: 'mp3',
      qualityTiers: ['high', 'balanced', 'small'], hardwareAcceleration: 'off', outputDir: out,
    });
    assert.equal(r.failed, 0, JSON.stringify(r.results, null, 2));
    assert.equal(r.total, 9);
    assert.equal(r.converted, 9);
    for (const name of ['素材-画质优先.mp4', '素材-均衡.mp4', '素材-体积优先.mp4',
      '素材-画质优先.jpg', '素材-均衡.jpg', '素材-体积优先.jpg',
      '素材-画质优先.mp3', '素材-均衡.mp3', '素材-体积优先.mp3']) {
      assert.ok((await fs.stat(path.join(out, name))).size > 0, name);
    }
    const sizeOf = async (name) => (await fs.stat(path.join(out, name))).size;
    assert.ok(await sizeOf('素材-画质优先.mp4') > await sizeOf('素材-体积优先.mp4'),
      'video high tier should be larger than small tier');
    assert.ok(await sizeOf('素材-画质优先.jpg') > await sizeOf('素材-体积优先.jpg'),
      'image high tier should be larger than small tier');
    assert.ok(await sizeOf('素材-画质优先.mp3') > await sizeOf('素材-体积优先.mp3'),
      'audio high tier should be larger than small tier');
  });
}


// ---------- v0.14.0 probe + per-file output name/location ----------
await test('v0.14.0 normalizeOutputName: stem only, rejects paths/illegal', () => {
  assert.equal(normalizeOutputName(''), '');
  assert.equal(normalizeOutputName('  我的视频  '), '我的视频');
  assert.equal(normalizeOutputName('clip.mp4'), 'clip');
  assert.equal(normalizeOutputName('clip.final.mkv'), 'clip.final');
  for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', '..', '.', 'x'.repeat(201)]) {
    assert.throws(() => normalizeOutputName(bad), /输出文件名/, bad);
  }
});

await test('v0.14.0 per-file outputName/outputDir in plan, rename not overwrite', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-outname-'));
  const src = path.join(dir, '原图.png');
  await fs.writeFile(src, 'x');
  const outDir = path.join(dir, '指定位置');
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, '新名字.webp'), 'old');
  const plan = await planConversion({
    inputs: [src], imageTo: 'webp',
    perFile: { [src]: { targetFormat: 'webp', outputName: '新名字', outputDir: outDir } },
  }, {});
  assert.equal(plan.items.length, 1);
  assert.equal(plan.items[0].status, 'ready');
  assert.equal(path.basename(plan.items[0].output), '新名字 (1).webp');
  assert.equal(path.dirname(plan.items[0].output), outDir);
  // multi-tier: tier suffix after custom name
  const plan2 = await planConversion({
    inputs: [src], imageTo: 'webp',
    perFile: { [src]: { targetFormat: 'webp', outputName: '新名字', outputDir: outDir, qualityTiers: ['high', 'small'] } },
  }, {});
  assert.deepEqual(plan2.items.map((i) => path.basename(i.output)),
    ['新名字-画质优先.webp', '新名字-体积优先.webp']);
  // illegal output name fails only that file in plan
  const plan3 = await planConversion({
    inputs: [src], imageTo: 'webp',
    perFile: { [src]: { targetFormat: 'webp', outputName: 'a/b' } },
  }, {});
  assert.equal(plan3.items[0].status, 'failed');
  assert.match(plan3.items[0].reason, /输出文件名/);
});

await test('v0.14.0 probeInputs: document/damaged/unsupported/degraded', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-probe-'));
  const doc = path.join(dir, '说明.pdf');
  const bad = path.join(dir, '坏了.mp4');
  const weird = path.join(dir, '东西.xyz');
  const pic = path.join(dir, '图.png');
  await fs.writeFile(doc, '%PDF');
  await fs.writeFile(bad, 'not a video');
  await fs.writeFile(weird, '???');
  await fs.writeFile(pic, 'png');
  // no ffprobe: extension fallback, degraded flag; documents still marked
  const r2 = await probeInputs({ inputs: [doc, weird, pic] }, { ffprobePath: '' });
  const byName2 = Object.fromEntries(r2.files.map((f) => [f.name, f]));
  assert.equal(byName2['说明.pdf'].status, 'document');
  assert.equal(byName2['说明.pdf'].canConvert, false);
  assert.match(byName2['说明.pdf'].reason, /暂不支持/);
  assert.equal(byName2['东西.xyz'].status, 'unsupported');
  assert.equal(byName2['图.png'].canConvert, true);
  assert.equal(byName2['图.png'].degraded, true);
  assert.ok(byName2['图.png'].targets.includes('webp'));
  // real ffprobe: damaged media is caught by actual streams, not extension
  const found = await findBinary('ffprobe', {});
  if (found && found.path) {
    const r = await probeInputs({ inputs: [bad, doc] }, { ffprobePath: found.path });
    const byName = Object.fromEntries(r.files.map((f) => [f.name, f]));
    assert.equal(byName['坏了.mp4'].status, 'damaged');
    assert.equal(byName['坏了.mp4'].canConvert, false);
    assert.equal(byName['说明.pdf'].status, 'document');
  }
});

await test('v0.14.0 panel probe request validation + perFile output fields', () => {
  assert.deepEqual(validatePanelProbeRequest({ inputs: ['D:\\a.mp4'] }),
    { inputs: ['D:\\a.mp4'], recursive: false });
  assert.throws(() => validatePanelProbeRequest({ inputs: [] }), /至少/);
  assert.throws(() => validatePanelProbeRequest({ inputs: ['a'], shell: 'x' }), /不支持/);
  const body = validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp',
    perFile: { 'D:\\a.png': { targetFormat: 'jpg', outputName: '新名', outputDir: 'D:\\out' } },
  });
  assert.equal(body.perFile['D:\\a.png'].outputName, '新名');
  assert.equal(body.perFile['D:\\a.png'].outputDir, 'D:\\out');
  assert.throws(() => validatePanelConversionRequest({
    inputs: ['D:\\a.png'], imageTo: 'webp',
    perFile: { 'D:\\a.png': { outputName: 'a/b' } },
  }), /输出文件名/);
});

await test('v0.14.0 panel /probe route requires panel header, returns files', async () => {
  const handler = createPanelRouteHandler({
    checkEnvironment: async () => ({}),
    planConversion: async () => ({}),
    findBinary: async () => ({ path: '/fake/ffprobe' }),
    probeInputs: async (args) => ({
      files: args.inputs.map((input) => ({ input, name: 'a.mp4', kind: 'video', canConvert: true, status: 'ready', targets: ['mp4'] })),
      degraded: false,
    }),
  });
  const call = (headers, body) => new Promise((resolve) => {
    const req = {
      method: 'POST', url: `${PANEL_API_PREFIX}/probe`, headers,
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); },
    };
    const res = {
      status: 0, payload: '',
      writeHead(status) { this.status = status; },
      end(text) { this.payload = text || ''; resolve(this); },
    };
    handler(req, res);
  });
  const denied = await call({}, { inputs: ['D:\\a.mp4'] });
  assert.equal(denied.status, 403);
  const ok = await call({ 'x-dsh-media-convert-panel': '1', 'content-type': 'application/json' }, { inputs: ['D:\\a.mp4'] });
  assert.equal(ok.status, 200);
  const parsed = JSON.parse(ok.payload);
  assert.equal(parsed.data.probe.files[0].canConvert, true);
  assert.equal(parsed.data.panelVersion, '0.15.2');
});



await test('v0.14.6 thicker brighter borders, consistent radius, theme switch, formal copy', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    // borders: 2px modules, brighter dark divider, clearer light border
    '--dmc-border:#46607C', '--dmc-border:#9FB8CC',
    '.dmc-card{box-sizing:border-box;color:var(--dmc-body);padding:16px;border:2px solid var(--dmc-border)',
    'border:2px solid var(--dmc-accent);border-right:0;border-radius:16px 0 0 16px',
    'border:2px solid var(--dmc-border);border-left:0;border-radius:0 16px 16px 0',
    // radius scale: outer larger, inner smaller, joined corners match
    '--dmc-radius-lg:18px', '--dmc-radius-md:14px', '--dmc-radius-sm:10px',
    'border-radius:var(--dmc-radius-lg)', 'border-radius:var(--dmc-radius-md)',
    'border-radius:var(--dmc-radius-sm)', 'border-radius:22px',
    // theme switch beside title, persisted, default system
    'dmc-theme-switch', 'dmc-theme-dark', 'dmc-theme-light', 'dmc-theme-mode-v1',
    "'system', 'light', 'dark'", '跟随系统', '白天', '夜间', '显示模式',
    'themeSystem', 'themeLight', 'themeDark',
    // formal copy samples
    '添加完成后，请点击右下角「下一步」进入下一界面。',
    '新手引导到此结束。', '具体原因已标注于各文件下方',
    'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), `client missing ${needle}`);
  // theme switch sits beside the title in the header tools group
  const headTools = client.indexOf('dmc-head-tools');
  assert.ok(headTools > 0
    && client.indexOf("tt('title')", headTools) < client.indexOf('dmc-theme-switch', headTools),
  'theme switch beside title');
  for (const casual of ['后悔了', '一眼看清', '开始用吧', '选够了', '没问题点', '不用就不管它', '漏了文件']) {
    assert.ok(!client.includes(casual), `casual copy remains: ${casual}`);
  }
  assert.equal(PANEL_VERSION, '0.15.2');
});

await test('v0.14.7 readable info labels, label/value hierarchy', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  for (const needle of [
    '--dmc-label:#40586e', '--dmc-label:#B9C9DA',
    '.dmc-info-cell span{color:var(--dmc-label);font-size:12.5px;font-weight:600',
    'color:var(--dmc-text);font-size:14px;font-weight:700}',
    '.dmc-field>label{display:block;margin-bottom:5px;color:var(--dmc-label);font-size:13px;font-weight:600}',
    '.dmc-tag{flex:0 0 auto;font-size:12px',
    '.dmc-table{width:100%;border-collapse:collapse;font-size:13.5px}',
    'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), `client missing ${needle}`);
  assert.ok(!client.includes('.dmc-info-cell span{color:var(--dmc-muted);font-size:11px'), 'old tiny thin label gone');
});

await test('v0.14.7 probe fields only for the kind (image has no duration/fps)', async () => {
  const shaped = shapeProbeForKind({ durationSec: 0.04, fps: 25, videoCodec: 'mjpeg', audioCodec: 'aac', width: 1600, height: 1000, sampleRate: 44100, channels: 2, subtitleCount: 1 }, 'image');
  assert.equal(shaped.durationSec, 0); assert.equal(shaped.fps, 0);
  assert.equal(shaped.audioCodec, ''); assert.equal(shaped.sampleRate, 0);
  assert.equal(shaped.channels, 0); assert.equal(shaped.width, 1600);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dmc-kind-'));
  const pic = path.join(dir, '图.jpg'); const song = path.join(dir, '歌.mp3');
  await fs.writeFile(pic, 'x'); await fs.writeFile(song, 'x');
  const runner = async (bin, args) => {
    const file = args[args.length - 1];
    const payload = file.endsWith('.jpg')
      ? { streams: [{ codec_type: 'video', codec_name: 'mjpeg', width: 1600, height: 1000, avg_frame_rate: '25/1' }], format: { duration: '0.040000', format_name: 'image2', size: '100' } }
      : { streams: [{ codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 }], format: { duration: '8.0', format_name: 'mp3', size: '100' } };
    return { code: 0, stdout: JSON.stringify(payload), stderr: '' };
  };
  const r = await probeInputs({ inputs: [pic, song] }, { ffprobePath: 'ffprobe', runner });
  const byName = Object.fromEntries(r.files.map((f) => [f.name, f]));
  assert.equal(byName['图.jpg'].kind, 'image');
  assert.equal(byName['图.jpg'].probe.durationSec, 0);
  assert.equal(byName['图.jpg'].probe.fps, 0);
  assert.equal(byName['歌.mp3'].kind, 'audio');
  assert.equal(byName['歌.mp3'].probe.width, 0);
  assert.equal(byName['歌.mp3'].probe.fps, 0);
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  assert.ok(client.includes("if (!isImage && probe.durationSec)"), 'client gates duration for images');
  assert.ok(client.includes("tt(isImage ? 'infoCodec' : 'infoVideoCodec')"), 'image codec label generic');
});


await test('v0.15.2 advanced groups collapse in place, independently', async () => {
  const client = await fs.readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  // Independent controlled state for all four groups.
  for (const needle of [
    'advancedGroupsOpen', 'setAdvancedGroupsOpen',
    'edit: false, watermark: false, subtitle: false, metadata: false',
    "toggleAdvancedGroup('edit')", "toggleAdvancedGroup('watermark')",
    "toggleAdvancedGroup('subtitle')", "toggleAdvancedGroup('metadata')",
    'open: advancedGroupsOpen.edit', 'open: advancedGroupsOpen.watermark',
    'open: advancedGroupsOpen.subtitle', 'open: advancedGroupsOpen.metadata',
    "'data-advanced-group': 'edit'", "'data-advanced-group': 'metadata'",
    // Toggling one group merges into previous state, preserving others.
    'setAdvancedGroupsOpen((previous) => ({ ...previous, [group]: open }))',
    // Collapse anchors scroll to that group's own header.
    "summary.scrollIntoView({ block: 'nearest' })",
    'v0.15.2 面板', 'v0.15.2 panel',
  ]) assert.ok(client.includes(needle), needle);
  // Root cause: native details toggle bubbles. Both the group handler
  // and the outer 高级设置 handler must stop it / ignore bubbled
  // events, otherwise collapsing a group closed the whole section.
  const toggleFn = client.slice(client.indexOf('const toggleAdvancedGroup'),
    client.indexOf('const renderAdvanced'));
  assert.ok(toggleFn.includes('event.stopPropagation()'), 'group toggle stops bubbling');
  assert.ok(toggleFn.includes('event.target !== event.currentTarget'),
    'group handler ignores bubbled toggles');
  assert.ok(!client.includes('setAdvancedOpen(event.target.open)'),
    'outer handler must not trust bubbled event.target');
  assert.ok(client.includes('event.target === event.currentTarget'),
    'outer handler only reacts to its own toggle');
  // No uncontrolled advanced group remains.
  assert.ok(!client.includes("h('details', { className: 'dmc-advanced-group' }"),
    'all advanced groups are controlled');
  assert.equal(client.split("'data-advanced-group'").length - 1, 4,
    'exactly four advanced groups');
  // Audit of the same pattern elsewhere: env/feedback are independent
  // button toggles (no nested details), quick 更多格式 is per-file
  // state, and the plan fold has no parent toggle handler.
  for (const needle of [
    'onClick: () => setEnvOpen(!envOpen)',
    'onClick: () => setFeedbackOpen(!feedbackOpen)',
    'quickMoreOpen[file.input]',
    "h('details', { className: 'dmc-details' },",
  ]) assert.ok(client.includes(needle), needle);
  assert.equal(client.split('onToggle:').length - 1, 5,
    'only outer advanced + four groups handle toggle');
  // 回到第一页 (screens 4-5) is navigation only: files, per-file
  // settings and running jobs preserved; clearing only via explicit
  // 清空/移除 controls.
  const backFn = client.slice(client.indexOf('const backToFirstPage'),
    client.indexOf('// ---- per-file settings ----'));
  assert.ok(backFn.includes('setScreen(0)'), 'back to first page navigates');
  assert.ok(!/setFiles|setSettings|clearFiles|jobAction|setJob/.test(backFn),
    'back to first page must not clear files/settings or touch jobs');
  const pager = client.slice(client.lastIndexOf('dmc-pager'));
  assert.ok(pager.includes('onClick: backToFirstPage'),
    'screens 4-5 pager uses navigation-only handler');
  assert.ok(!pager.includes('clearFiles'), 'pager must not clear files');
  assert.ok(client.includes("onClick: clearFiles }, tt('clear'))"),
    'explicit 清空 still clears');
  assert.ok(client.includes('已选文件与逐文件设置将完整保留'),
    'guide says files/settings are preserved');
  assert.ok(client.includes('请使用「清空」或逐个「移除」'),
    'guide points clearing to explicit controls');
  assert.ok(!client.includes('如需放弃本批文件'), 'old discard copy gone');
});

console.log(`\n${passed} passed, ${failed} failed`);

process.exit(failed ? 1 : 0);
