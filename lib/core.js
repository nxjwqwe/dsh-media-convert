// dsh-media-convert core logic. No DSH host dependency: everything here is
// plain Node (>=22) so it can be unit/integration tested outside the harness.
import { spawn } from 'node:child_process';
import { promises as fs, constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const IMAGE_TARGETS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'avif'];
export const AUDIO_TARGETS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff'];
export const VIDEO_TARGETS = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'gif'];

const IMAGE_INPUTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'avif', 'heic', 'heif', 'jfif', 'ppm', 'pgm', 'tga', 'ico', 'jp2', 'jxl']);
const AUDIO_INPUTS = new Set(['mp3', 'm4a', 'aac', 'wav', 'wave', 'flac', 'ogg', 'oga', 'opus', 'aiff', 'aif', 'wma', 'amr', 'ape', 'mka', 'mid', 'midi', 'caf', 'ac3', 'dts']);
const VIDEO_INPUTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'm2ts', 'mts', 'm4v', '3gp', '3g2', 'mpg', 'mpeg', 'vob', 'ogv', 'rm', 'rmvb', 'asf', 'f4v', 'divx']);

// Target format -> encoder names, any one of which makes the target usable.
const TARGET_ENCODERS = {
  png: ['png'], jpg: ['mjpeg'], jpeg: ['mjpeg'], webp: ['libwebp'], gif: ['gif'],
  bmp: ['bmp'], tiff: ['tiff'], avif: ['libaom-av1', 'libsvtav1'],
  mp3: ['libmp3lame'], m4a: ['aac'], aac: ['aac'], wav: ['pcm_s16le'],
  flac: ['flac'], ogg: ['libvorbis'], opus: ['libopus'], aiff: ['pcm_s16be'],
  mp4: ['libx264'], mov: ['libx264'], mkv: ['libx264'], webm: ['libvpx-vp9'],
  avi: ['mpeg4', 'libx264'], flv: ['libx264'], wmv: ['wmv2'], ts: ['libx264'],
};

export function extOf(p) {
  const e = path.extname(String(p)).slice(1).toLowerCase();
  return e;
}

export function classifyByExtension(p) {
  const e = extOf(p);
  if (IMAGE_INPUTS.has(e)) return 'image';
  if (AUDIO_INPUTS.has(e)) return 'audio';
  if (VIDEO_INPUTS.has(e)) return 'video';
  return null;
}

export function normalizeTarget(t) {
  if (!t) return '';
  let s = String(t).trim().toLowerCase().replace(/^\./, '');
  if (s === 'jpeg') s = 'jpg';
  if (s === 'tif') s = 'tiff';
  return s;
}

export function allowedTargets(kind) {
  if (kind === 'image') return [...IMAGE_TARGETS, 'mp4', 'webm'];
  if (kind === 'audio') return [...AUDIO_TARGETS];
  if (kind === 'video') return [...VIDEO_TARGETS, ...AUDIO_TARGETS];
  return [];
}

export function resolveTarget(kind, args) {
  const perType = kind === 'image' ? args.imageTo : kind === 'audio' ? args.audioTo : args.videoTo;
  return normalizeTarget(perType || args.target || '');
}

// ---------- process runner (argv array only, never a shell string) ----------
export function defaultRunner(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, argv, { windowsHide: true, shell: false });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err && err.message || err) });
      return;
    }
    let stdout = '', stderr = '', settled = false;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ code, stdout, stderr });
    };
    const onAbort = () => { try { child.kill('SIGKILL'); } catch {} };
    const timer = opts.timeoutMs
      ? setTimeout(() => { stderr += '\n[timeout]'; onAbort(); }, opts.timeoutMs)
      : null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    // Decode as UTF-8 with a streaming decoder so multi-byte characters
    // (e.g. Chinese paths in ffmpeg output) split across chunks stay intact.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 4_000_000) stdout = stdout.slice(-4_000_000); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 4_000_000) stderr = stderr.slice(-4_000_000); });
    child.on('error', (err) => { stderr += String(err && err.message || err); finish(-1); });
    child.on('close', (code) => finish(code ?? -1));
  });
}

// ---------- ffmpeg discovery ----------
export function ffmpegCandidates(kind /* 'ffmpeg' | 'ffprobe' */, opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const exe = platform === 'win32' ? `${kind}.exe` : kind;
  const list = [];
  const push = (p) => { if (p && !list.includes(p)) list.push(p); };
  if (opts.explicitPath) {
    // explicitPath may point at ffmpeg; derive the sibling for ffprobe.
    if (kind === 'ffmpeg') push(opts.explicitPath);
    else push(path.join(path.dirname(opts.explicitPath), exe));
  }
  const envVar = kind === 'ffmpeg' ? env.FFMPEG_PATH : env.FFPROBE_PATH;
  if (envVar) push(envVar);
  if (env.DSH_FFMPEG_PATH && kind === 'ffmpeg') push(env.DSH_FFMPEG_PATH);
  if (env.DSH_FFMPEG_DIR) push(path.join(env.DSH_FFMPEG_DIR, exe));
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (home) {
    // DSH desktop bundled locations (documented for sibling plugins; probed, not assumed).
    push(path.join(home, '.dsh', 'tools', 'ffmpeg', 'bin', exe));
    push(path.join(home, '.dsh', 'bin', exe));
  }
  if (platform === 'win32') {
    push(path.join('C:\\ffmpeg\\bin', exe));
    if (env.LOCALAPPDATA) push(path.join(env.LOCALAPPDATA, 'imageio_ffmpeg', 'binaries', exe));
    if (env.ProgramFiles) push(path.join(env.ProgramFiles, 'ffmpeg', 'bin', exe));
  } else {
    push(path.join('/opt/homebrew/bin', exe));
    push(path.join('/usr/local/bin', exe));
    push(path.join('/usr/bin', exe));
  }
  push(exe); // PATH lookup last
  return list;
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function findBinary(kind, opts = {}) {
  const runner = opts.runner || defaultRunner;
  for (const cand of ffmpegCandidates(kind, opts)) {
    const isBareName = !cand.includes('/') && !cand.includes('\\');
    if (!isBareName && !(await exists(cand))) continue;
    const r = await runner(cand, ['-version'], { timeoutMs: 10000 });
    if (r.code === 0) {
      const firstLine = (r.stdout || r.stderr).split('\n')[0].trim();
      return { path: cand, version: firstLine };
    }
  }
  return { path: '', version: '' };
}

export async function listEncoders(ffmpegPath, runner = defaultRunner) {
  if (!ffmpegPath) return new Set();
  const r = await runner(ffmpegPath, ['-hide_banner', '-encoders'], { timeoutMs: 15000 });
  const set = new Set();
  for (const line of (r.stdout || '').split('\n')) {
    const m = line.match(/^\s*[VAS.][A-Z.]{5}\s+(\S+)\s/);
    if (m) set.add(m[1]);
  }
  return set;
}

export function supportedTargets(encoders) {
  const pick = (targets) => targets.filter((t) => (TARGET_ENCODERS[t] || []).some((e) => encoders.has(e)));
  return {
    image: pick(IMAGE_TARGETS),
    audio: pick(AUDIO_TARGETS),
    video: [...pick(VIDEO_TARGETS), ...pick(AUDIO_TARGETS).map((t) => `${t}（抽音频）`)],
  };
}

export async function checkEnvironment(opts = {}) {
  const runner = opts.runner || defaultRunner;
  const ff = await findBinary('ffmpeg', { ...opts, runner });
  const fp = await findBinary('ffprobe', { ...opts, runner });
  const encoders = ff.path ? await listEncoders(ff.path, runner) : new Set();
  const supported = supportedTargets(encoders);
  const missing = [];
  for (const t of [...IMAGE_TARGETS, ...AUDIO_TARGETS, ...VIDEO_TARGETS]) {
    const nt = normalizeTarget(t);
    if (!(TARGET_ENCODERS[nt] || []).some((e) => encoders.has(e)) && !missing.includes(nt)) missing.push(nt);
  }
  const platform = opts.platform || process.platform;
  const installHint = ff.path
    ? ''
    : platform === 'win32'
      ? '未找到 ffmpeg。Windows 可用 winget install Gyan.FFmpeg 安装，或从 gyan.dev 下载后把 bin 目录加入 PATH，或把 ffmpeg.exe 放到 C:\\ffmpeg\\bin。装好后重启 DSH 再检查。'
      : platform === 'darwin'
        ? '未找到 ffmpeg。macOS 可用 brew install ffmpeg 安装，装好后重启 DSH 再检查。'
        : '未找到 ffmpeg。请用系统包管理器安装 ffmpeg（如 apt install ffmpeg），装好后重启 DSH 再检查。';
  return {
    ffmpegFound: Boolean(ff.path),
    ffmpegPath: ff.path,
    ffmpegVersion: ff.version,
    ffprobeFound: Boolean(fp.path),
    ffprobePath: fp.path,
    ffprobeVersion: fp.version,
    platform,
    supportedImage: supported.image,
    supportedAudio: supported.audio,
    supportedVideo: supported.video,
    missingTargets: ff.path ? missing : [],
    installHint,
  };
}

// ---------- probing ----------
export async function probeFile(ffprobePath, file, runner = defaultRunner, signal) {
  if (!ffprobePath) return null;
  const r = await runner(ffprobePath, [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', file,
  ], { timeoutMs: 30000, signal });
  if (r.code !== 0) return null;
  try {
    const j = JSON.parse(r.stdout);
    const streams = j.streams || [];
    const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    const a = streams.find((s) => s.codec_type === 'audio');
    return {
      durationSec: Number(j.format && j.format.duration) || 0,
      videoCodec: v ? v.codec_name : '',
      audioCodec: a ? a.codec_name : '',
      width: v ? Number(v.width) || 0 : 0,
      height: v ? Number(v.height) || 0 : 0,
      hasVideo: Boolean(v),
      hasAudio: Boolean(a),
    };
  } catch { return null; }
}

// Can we stream-copy into this container without re-encoding?
export function canStreamCopy(kind, target, probe) {
  if (!probe) return false;
  const v = probe.videoCodec, a = probe.audioCodec;
  if (kind === 'audio') {
    const map = { mp3: 'mp3', m4a: 'aac', aac: 'aac', flac: 'flac', ogg: 'vorbis', opus: 'opus', wav: 'pcm_s16le', aiff: 'pcm_s16be' };
    return map[target] === a;
  }
  if (kind !== 'video') return false;
  if (AUDIO_TARGETS.includes(target)) {
    const map = { mp3: 'mp3', m4a: 'aac', aac: 'aac', flac: 'flac', ogg: 'vorbis', opus: 'opus' };
    return map[target] === a;
  }
  const vOk = {
    mp4: ['h264', 'hevc', 'mpeg4', 'av1'],
    mov: ['h264', 'hevc', 'mpeg4'],
    mkv: null, // matroska accepts nearly anything
    webm: ['vp8', 'vp9', 'av1'],
    ts: ['h264', 'hevc', 'mpeg2video'],
    flv: ['h264'],
    avi: ['mpeg4', 'h264'],
    wmv: ['wmv3', 'vc1'],
    gif: [],
  }[target];
  if (vOk === undefined) return false;
  if (vOk !== null && !vOk.includes(v)) return false;
  const aOk = {
    mp4: ['aac', 'mp3', 'ac3', 'eac3', 'alac', ''],
    mov: ['aac', 'mp3', 'alac', 'pcm_s16le', ''],
    mkv: null,
    webm: ['opus', 'vorbis', ''],
    ts: ['aac', 'mp2', 'mp3', 'ac3', ''],
    flv: ['aac', 'mp3', ''],
    avi: ['mp3', 'aac', 'pcm_s16le', 'ac3', ''],
    wmv: ['wmav2', 'wma', ''],
    gif: [],
  }[target];
  if (aOk !== null && aOk !== undefined && !aOk.includes(a)) return false;
  return true;
}

// ---------- ffmpeg argument construction ----------
const PRESETS = {
  high: { crf: 18, x264Preset: 'slow', audioKbps: 256, jpgQ: 2, webpQ: 95, avifCrf: 18, vp9Crf: 24 },
  balanced: { crf: 21, x264Preset: 'medium', audioKbps: 192, jpgQ: 4, webpQ: 82, avifCrf: 28, vp9Crf: 32 },
  small: { crf: 26, x264Preset: 'fast', audioKbps: 128, jpgQ: 8, webpQ: 65, avifCrf: 38, vp9Crf: 40 },
};

export function buildFfmpegArgs(o) {
  const { input, output, kind, target, copy } = o;
  const preset = PRESETS[o.quality] || PRESETS.balanced;
  const args = ['-hide_banner', '-nostdin', '-y', '-i', input];
  if (copy) {
    args.push('-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-map_metadata', '0');
    if (target === 'mp4' || target === 'mov') args.push('-movflags', '+faststart');
    args.push(output);
    return args;
  }
  if (kind === 'image' && !VIDEO_TARGETS.includes(target)) {
    if (target === 'jpg') {
      // Flatten transparency onto white instead of black.
      args.push('-filter_complex', '[0:v]split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay,format=yuvj420p',
        '-frames:v', '1', '-q:v', String(o.imageQuality != null ? Math.max(2, Math.round(31 - o.imageQuality * 0.29)) : preset.jpgQ));
    } else if (target === 'webp') {
      args.push('-frames:v', '1', '-c:v', 'libwebp', '-quality', String(o.imageQuality ?? preset.webpQ));
    } else if (target === 'avif') {
      args.push('-frames:v', '1', '-c:v', 'libaom-av1', '-crf', String(preset.avifCrf), '-b:v', '0', '-still-picture', '1');
    } else if (target === 'png') {
      args.push('-frames:v', '1', '-compression_level', '6');
    } else {
      args.push('-frames:v', '1');
    }
    args.push(output);
    return args;
  }
  if (kind === 'audio' || (kind === 'video' && AUDIO_TARGETS.includes(target))) {
    args.push('-vn', '-map_metadata', '0');
    const kbps = o.audioBitrateKbps || preset.audioKbps;
    switch (target) {
      case 'mp3': args.push('-c:a', 'libmp3lame', '-b:a', `${kbps}k`); break;
      case 'm4a': case 'aac': args.push('-c:a', 'aac', '-b:a', `${kbps}k`); break;
      case 'ogg': args.push('-c:a', 'libvorbis', '-b:a', `${kbps}k`); break;
      case 'opus': args.push('-c:a', 'libopus', '-b:a', `${Math.min(kbps, 192)}k`); break;
      case 'flac': args.push('-c:a', 'flac'); break;
      case 'wav': args.push('-c:a', 'pcm_s16le'); break;
      case 'aiff': args.push('-c:a', 'pcm_s16be'); break;
      default: args.push('-c:a', 'aac', '-b:a', `${kbps}k`);
    }
    args.push(output);
    return args;
  }
  // video (or animated image -> video)
  if (target === 'gif') {
    const fps = o.gifFps || 12;
    const width = o.gifWidth || 640;
    args.push('-filter_complex',
      `[0:v]fps=${fps},scale='min(${width},iw)':-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      '-loop', '0', output);
    return args;
  }
  const crf = o.videoCrf ?? preset.crf;
  const kbps = o.audioBitrateKbps || Math.min(preset.audioKbps, 192);
  args.push('-map_metadata', '0', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
  switch (target) {
    case 'webm':
      args.push('-c:v', 'libvpx-vp9', '-crf', String(preset.vp9Crf), '-b:v', '0', '-row-mt', '1',
        '-c:a', 'libopus', '-b:a', `${Math.min(kbps, 160)}k`);
      break;
    case 'avi':
      args.push('-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`);
      break;
    case 'wmv':
      args.push('-c:v', 'wmv2', '-b:v', '2M', '-c:a', 'wmav2', '-b:a', `${kbps}k`);
      break;
    default: // mp4 mov mkv flv ts
      args.push('-c:v', 'libx264', '-preset', preset.x264Preset, '-crf', String(crf),
        '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${kbps}k`);
      if (target === 'mp4' || target === 'mov') args.push('-movflags', '+faststart');
  }
  args.push(output);
  return args;
}

// ---------- planning ----------
// Is `child` equal to or inside `parent`? Windows paths compare
// case-insensitively and ignore trailing separators / slash direction.
export function isPathWithin(child, parent, platform = process.platform) {
  const norm = (p) => {
    let s = path.resolve(String(p));
    if (platform === 'win32') s = s.replace(/\//g, '\\').toLowerCase();
    return s.replace(/[\\/]+$/, '');
  };
  const c = norm(child), par = norm(parent);
  if (c === par) return true;
  const sep = platform === 'win32' ? '\\' : '/';
  return c.startsWith(par + sep);
}

async function expandInputs(inputs, recursive, excludeDirs = []) {
  const files = [];
  const problems = [];
  const explicitDirs = new Set();
  for (const raw of inputs) {
    const p = path.resolve(String(raw));
    try {
      if ((await fs.stat(p)).isDirectory()) {
        explicitDirs.add(process.platform === 'win32' ? p.toLowerCase() : p);
      }
    } catch { /* reported in main loop */ }
  }
  for (const raw of inputs) {
    const p = path.resolve(String(raw));
    let st;
    try { st = await fs.stat(p); } catch {
      problems.push({ input: p, status: 'missing', reason: '文件或文件夹不存在' });
      continue;
    }
    if (st.isDirectory()) {
      explicitDirs.add(process.platform === 'win32' ? p.toLowerCase() : p);
      const found = [];
      const walk = async (dir, depth) => {
        let entries;
        try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) {
            if (!recursive) continue;
            // Never rescan our own output subtree (previous products),
            // unless that folder was itself passed as an explicit input.
            // That covers the current outputDir plus any previous default
            // output folders (converted, converted2, ...) at the input root.
            const key = process.platform === 'win32' ? full.toLowerCase() : full;
            if (!explicitDirs.has(key) && excludeDirs.some((d) => isPathWithin(full, d))) continue;
            if (!explicitDirs.has(key) && depth === 0 && /^converted\d*$/i.test(e.name)) continue;
            await walk(full, depth + 1);
          }
          else if (e.isFile()) found.push(full);
        }
      };
      await walk(p, 0);
      if (!found.length) problems.push({ input: p, status: 'skipped', reason: '文件夹里没有文件' });
      files.push(...found);
    } else if (st.isFile()) {
      files.push(p);
    }
  }
  const seen = new Set();
  const deduped = [];
  for (const f of files) {
    const key = process.platform === 'win32' ? f.toLowerCase() : f;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(f);
  }
  return { files: deduped, problems };
}

const pathKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

export function uniqueOutputPath(desired, taken, overwritePolicy) {
  if (overwritePolicy === 'overwrite') { taken.add(pathKey(desired)); return desired; }
  if (!taken.has(pathKey(desired))) { taken.add(pathKey(desired)); return desired; }
  if (overwritePolicy === 'skip') return '';
  const dir = path.dirname(desired);
  const ext = path.extname(desired);
  const base = path.basename(desired, ext);
  for (let i = 1; i < 10000; i++) {
    const cand = path.join(dir, `${base} (${i})${ext}`);
    if (!taken.has(pathKey(cand))) { taken.add(pathKey(cand)); return cand; }
  }
  return '';
}

// Like uniqueOutputPath, but also checks the disk: `name.ext` and
// `name (1).ext` both existing must yield `name (2).ext`, never a
// name that would overwrite an earlier product.
export async function resolveOutputPath(desired, taken, overwritePolicy) {
  if (overwritePolicy === 'overwrite') { taken.add(pathKey(desired)); return desired; }
  const dir = path.dirname(desired);
  const ext = path.extname(desired);
  const base = path.basename(desired, ext);
  for (let i = 0; i < 10000; i++) {
    const cand = i === 0 ? desired : path.join(dir, `${base} (${i})${ext}`);
    if (taken.has(pathKey(cand))) {
      if (overwritePolicy === 'skip') return '';
      continue;
    }
    if (await exists(cand)) {
      if (overwritePolicy === 'skip') return '';
      taken.add(pathKey(cand));
      continue;
    }
    taken.add(pathKey(cand));
    return cand;
  }
  return '';
}

// Next rename candidate after `p`: `a.ext` -> `a (1).ext`,
// `a (1).ext` -> `a (2).ext`. Used when a file appears between
// planning and publishing.
export function nextRenameCandidate(p) {
  const dir = path.dirname(p);
  const ext = path.extname(p);
  const base = path.basename(p, ext);
  const m = base.match(/^(.*) \((\d+)\)$/);
  if (m) return path.join(dir, `${m[1]} (${Number(m[2]) + 1})${ext}`);
  return path.join(dir, `${base} (1)${ext}`);
}

export async function planConversion(args, deps = {}) {
  const runner = deps.runner || defaultRunner;
  const inputs = Array.isArray(args.inputs) ? args.inputs : [];
  if (!inputs.length) throw new Error('inputs 不能为空：请给至少一个文件或文件夹路径。');
  if (!args.target && !args.imageTo && !args.audioTo && !args.videoTo) {
    throw new Error('请指定目标格式：target（统一）或 imageTo/audioTo/videoTo（按类型）。');
  }
  // Exclude the output subtree from folder expansion so reruns do not
  // rescan previous products. Direct file inputs are never excluded.
  const excludeDirs = [];
  if (args.outputDir) {
    excludeDirs.push(path.resolve(String(args.outputDir)));
  } else if (args.recursive) {
    // Default outputs land in <input>/converted; exclude those too.
    for (const raw of inputs) excludeDirs.push(path.join(path.resolve(String(raw)), 'converted'));
  }
  const { files, problems } = await expandInputs(inputs, Boolean(args.recursive), excludeDirs);
  const items = problems.map((p) => ({
    input: p.input, kind: '', target: '', output: '', status: p.status, method: '', reason: p.reason,
  }));
  const taken = new Set();
  // Reserve names that already exist on disk when policy is rename/skip.
  const policy = args.overwrite || 'rename';
  for (const file of files) {
    const kind = classifyByExtension(file);
    if (!kind) {
      items.push({ input: file, kind: '', target: '', output: '', status: 'skipped', method: '', reason: `不支持的输入格式 .${extOf(file)}` });
      continue;
    }
    const target = resolveTarget(kind, args);
    if (!target) {
      items.push({ input: file, kind, target: '', output: '', status: 'skipped', method: '', reason: `没有给${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}指定目标格式` });
      continue;
    }
    if (!allowedTargets(kind).includes(target)) {
      items.push({ input: file, kind, target, output: '', status: 'skipped', method: '', reason: `${kind} 不能转成 ${target}；可选：${allowedTargets(kind).join('/')}` });
      continue;
    }
    if (normalizeTarget(extOf(file)) === target) {
      if (deps.ffprobePath) {
        // Same extension is not proof of a valid file: probe it so a
        // corrupt file is reported as failed instead of silently skipped.
        const probe = await probeFile(deps.ffprobePath, file, runner, deps.signal);
        if (!probe || (!probe.hasVideo && !probe.hasAudio)) {
          items.push({
            input: file, kind, target, output: '', status: 'failed', method: '',
            reason: `文件已损坏或不是有效的 ${target} 文件，无法读取`,
          });
          continue;
        }
        items.push({ input: file, kind, target, output: '', status: 'skipped', method: '', reason: '已经是目标格式' });
      } else {
        items.push({
          input: file, kind, target, output: '', status: 'skipped', method: '',
          reason: '已经是目标格式（未装 ffprobe，未验证文件是否损坏）',
        });
      }
      continue;
    }
    const outDir = args.outputDir ? path.resolve(String(args.outputDir)) : path.join(path.dirname(file), 'converted');
    const desired = path.join(outDir, `${path.basename(file, path.extname(file))}.${target}`);
    const output = await resolveOutputPath(desired, taken, policy);
    if (!output) {
      items.push({ input: file, kind, target, output: desired, status: 'skipped', method: '', reason: '输出文件已存在，按 skip 策略跳过' });
      continue;
    }
    let method = 'reencode';
    if (deps.ffprobePath) {
      const probe = await probeFile(deps.ffprobePath, file, runner, deps.signal);
      if (probe && canStreamCopy(kind, target, probe)) method = 'copy';
    }
    items.push({ input: file, kind, target, output, status: 'ready', method, reason: '' });
  }
  const ready = items.filter((i) => i.status === 'ready').length;
  const ffprobeAvailable = Boolean(deps.ffprobePath);
  return {
    ok: ready > 0,
    total: items.length,
    ready,
    skipped: items.filter((i) => i.status === 'skipped').length,
    missing: items.filter((i) => i.status === 'missing').length,
    failed: items.filter((i) => i.status === 'failed').length,
    ffprobeAvailable,
    note: ffprobeAvailable
      ? ''
      : '未找到 ffprobe：本次预检按文件扩展名分类，无法预测直接拷贝，也无法验证同格式文件是否损坏；转换仍可进行，但产物无法验收。安装 ffprobe 后可恢复完整功能。',
    items,
  };
}

// ---------- conversion ----------
export function formatVerify(kind, probe, degradedReason = '') {
  if (!probe) return degradedReason;
  const parts = ['验收通过'];
  if (kind !== 'image' && probe.durationSec > 0) parts.push(`时长 ${probe.durationSec.toFixed(1)}s`);
  if (probe.width > 0 && probe.height > 0) parts.push(`${probe.width}×${probe.height}`);
  const codecs = [probe.videoCodec, probe.audioCodec].filter(Boolean).join('+');
  if (codecs) parts.push(codecs);
  return parts.join(' · ');
}

async function convertOne(item, ctx) {
  const { ffmpegPath, ffprobePath, runner, signal, args } = ctx;
  const started = Date.now();
  const base = {
    input: item.input, output: item.output, kind: item.kind, target: item.target,
    status: 'failed', method: '', reason: '', verify: '', bytesIn: 0, bytesOut: 0,
    durationSec: 0, width: 0, height: 0, elapsedMs: 0,
  };
  try {
    const st = await fs.stat(item.input);
    base.bytesIn = st.size;
  } catch { base.reason = '输入文件不存在'; return base; }
  await fs.mkdir(path.dirname(item.output), { recursive: true });
  const probe = ffprobePath ? await probeFile(ffprobePath, item.input, runner, signal) : null;
  const tryCopy = probe ? canStreamCopy(item.kind, item.target, probe) : false;
  const timeoutMs = (args.timeoutSec || 1800) * 1000;
  const attempts = tryCopy ? [true, false] : [false];
  let lastError = '';
  for (const copy of attempts) {
    if (signal && signal.aborted) { base.reason = '已取消'; base.elapsedMs = Date.now() - started; return base; }
    const tmpOut = path.join(
      path.dirname(item.output),
      `.${path.basename(item.output, path.extname(item.output))}.part-${process.pid}-${Math.random().toString(36).slice(2, 8)}${path.extname(item.output)}`,
    );
    const argv = buildFfmpegArgs({
      input: item.input, output: tmpOut, kind: item.kind, target: item.target, copy,
      quality: args.quality || 'balanced',
      imageQuality: args.imageQuality, audioBitrateKbps: args.audioBitrateKbps,
      videoCrf: args.videoCrf, gifFps: args.gifFps, gifWidth: args.gifWidth,
    });
    const r = await runner(ffmpegPath, argv, { timeoutMs, signal });
    if (r.code === 0 && await exists(tmpOut)) {
      // Verify before publishing the result.
      let outProbe = null;
      let verifyOk = true;
      let verifyReason = '';
      const ost = await fs.stat(tmpOut).catch(() => null);
      if (!ost || ost.size === 0) { verifyOk = false; verifyReason = '输出文件为空'; }
      if (verifyOk && args.verify !== false && ffprobePath) {
        outProbe = await probeFile(ffprobePath, tmpOut, runner, signal);
        if (!outProbe || (!outProbe.hasVideo && !outProbe.hasAudio)) {
          verifyOk = false; verifyReason = '输出文件无法被 ffprobe 读取';
        } else if (item.kind !== 'image' && probe && probe.durationSec > 1 && outProbe.durationSec > 0
          && Math.abs(outProbe.durationSec - probe.durationSec) > Math.max(2, probe.durationSec * 0.1)) {
          verifyOk = false; verifyReason = `输出时长异常（源 ${probe.durationSec.toFixed(1)}s，输出 ${outProbe.durationSec.toFixed(1)}s）`;
        }
      }
      if (verifyOk) {
        // Publish without ever overwriting under rename/skip policy:
        // exclusive link/copy, and if the planned name was taken after
        // planning (race or a file appeared meanwhile), move to the
        // next free suffix instead of clobbering it.
        const policy = args.overwrite || 'rename';
        if (policy === 'overwrite') {
          await fs.rename(tmpOut, item.output).catch(async () => {
            await fs.copyFile(tmpOut, item.output);
            await fs.unlink(tmpOut).catch(() => {});
          });
        } else {
          let candidate = item.output;
          for (let guard = 0; guard < 10000; guard++) {
            if (candidate !== item.output && ctx.reserved && ctx.reserved.has(pathKey(candidate))) {
              candidate = nextRenameCandidate(candidate);
              continue;
            }
            try {
              await fs.link(tmpOut, candidate);
              break;
            } catch (err) {
              if (err && err.code === 'EEXIST') {
                candidate = nextRenameCandidate(candidate);
                continue;
              }
              // Filesystem without hard links: exclusive copy instead.
              try {
                await fs.copyFile(tmpOut, candidate, fsConstants.COPYFILE_EXCL);
                break;
              } catch (err2) {
                if (err2 && err2.code === 'EEXIST') {
                  candidate = nextRenameCandidate(candidate);
                  continue;
                }
                throw err2;
              }
            }
          }
          await fs.unlink(tmpOut).catch(() => {});
          if (candidate !== item.output) {
            item.output = candidate;
            base.output = candidate;
          }
          if (ctx.reserved) ctx.reserved.add(pathKey(candidate));
        }
        const fst = await fs.stat(item.output).catch(() => null);
        base.status = copy ? 'copied' : 'converted';
        base.method = copy ? 'copy（直接拷贝，不重编码）' : 'reencode（重新编码）';
        base.bytesOut = fst ? fst.size : 0;
        if (outProbe) {
          base.durationSec = Math.round(outProbe.durationSec * 100) / 100;
          base.width = outProbe.width;
          base.height = outProbe.height;
          base.verify = formatVerify(item.kind, outProbe);
        } else if (!ffprobePath) {
          base.verify = '未验收（未装 ffprobe，无法验证产物）';
        } else if (args.verify === false) {
          base.verify = '未验收（已关闭验收）';
        }
        base.elapsedMs = Date.now() - started;
        return base;
      }
      lastError = verifyReason;
      await fs.unlink(tmpOut).catch(() => {});
    } else {
      lastError = (r.stderr || '').trim().split('\n').slice(-3).join(' ').slice(0, 400) || `ffmpeg 退出码 ${r.code}`;
      await fs.unlink(tmpOut).catch(() => {});
      if (signal && signal.aborted) { base.reason = '已取消'; base.elapsedMs = Date.now() - started; return base; }
    }
    // copy attempt failed -> fall through to re-encode attempt
  }
  base.reason = lastError || '转换失败';
  base.elapsedMs = Date.now() - started;
  return base;
}

export async function convertBatch(args, deps = {}) {
  const runner = deps.runner || defaultRunner;
  const signal = deps.signal;
  const started = Date.now();
  let ffmpegPath = deps.ffmpegPath || '';
  let ffprobePath = deps.ffprobePath || '';
  if (!ffmpegPath) {
    const env = await checkEnvironment({ runner, explicitPath: args.ffmpegPath });
    ffmpegPath = env.ffmpegPath;
    ffprobePath = env.ffprobePath;
    if (!ffmpegPath) throw new Error(env.installHint || '未找到 ffmpeg，无法转换。');
  }
  const plan = await planConversion(args, { runner, ffprobePath, signal });
  const results = [];
  const readyItems = [];
  for (const item of plan.items) {
    if (item.status === 'ready') readyItems.push(item);
    else {
      results.push({
        input: item.input, output: item.output, kind: item.kind, target: item.target,
        status: (item.status === 'missing' || item.status === 'failed') ? 'failed' : 'skipped', method: '',
        reason: item.reason, verify: '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, elapsedMs: 0,
      });
    }
  }
  const concurrency = Math.max(1, Math.min(4, Number(args.concurrency) || 2));
  const reserved = new Set(readyItems.map((i) => pathKey(i.output)));
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, readyItems.length) }, async () => {
    while (idx < readyItems.length) {
      const item = readyItems[idx++];
      results.push(await convertOne(item, { ffmpegPath, ffprobePath, runner, signal, args, reserved }));
    }
  });
  await Promise.all(workers);
  // Deterministic order: as planned.
  const order = new Map(plan.items.map((it, i) => [it.input + '|' + it.output, i]));
  results.sort((a, b) => (order.get(a.input + '|' + a.output) ?? 0) - (order.get(b.input + '|' + b.output) ?? 0));
  const count = (s) => results.filter((r) => r.status === s).length;
  return {
    ok: count('failed') === 0,
    total: results.length,
    converted: count('converted'),
    copied: count('copied'),
    skipped: count('skipped'),
    failed: count('failed'),
    bytesIn: results.reduce((n, r) => n + r.bytesIn, 0),
    bytesOut: results.reduce((n, r) => n + r.bytesOut, 0),
    elapsedMs: Date.now() - started,
    outputDir: args.outputDir ? path.resolve(String(args.outputDir)) : '',
    results,
  };
}

export function fmtBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}
