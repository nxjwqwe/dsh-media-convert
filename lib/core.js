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
    child.stdout.on('data', (d) => {
      stdout += d;
      if (stdout.length > 4_000_000) stdout = stdout.slice(-4_000_000);
      if (opts.onStdout) { try { opts.onStdout(d); } catch { /* progress must never break conversion */ } }
    });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 4_000_000) stderr = stderr.slice(-4_000_000); });
    child.on('error', (err) => { stderr += String(err && err.message || err); finish(-1); });
    child.on('close', (code) => finish(code ?? -1));
  });
}

// ---------- friendly error messages ----------
// Turn raw ffmpeg/ffprobe stderr into a Chinese explanation a normal user
// can act on. A short technical tail is kept in parentheses only when it
// helps diagnosis; the raw multi-line dump is never shown as-is.
export function explainFfmpegError(stderr, context = {}) {
  const raw = String(stderr || '');
  const s = raw.toLowerCase();
  const target = context.target ? ` ${context.target}` : '';
  const tail = () => {
    const lines = raw.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const last = lines.length ? lines[lines.length - 1].slice(0, 120) : '';
    return last ? `（技术细节：${last}）` : '';
  };
  if (context.cancelled || /已取消|aborted|cancelled|canceled/.test(s) && context.cancelled) {
    return '已取消转换，半成品已清理，原文件没有动。';
  }
  if (context.timeout || s.includes('[timeout]')) {
    return '转换超时了，可能是文件太大或电脑太忙。可以只转这一个文件重试，或调大单文件超时时间。';
  }
  if (/no space left|disk full|not enough space/.test(s)) {
    return '磁盘空间不足，写不下转换结果。清出一些空间，或把输出目录换到空间充足的磁盘再重试。';
  }
  if (/being used by another process|sharing violation|resource busy|device or resource busy|file is locked|locked by/.test(s)) {
    return '文件正被其他程序占用（比如播放器或编辑软件还开着）。关掉占用它的程序再重试。';
  }
  if (/permission denied|operation not permitted|access is denied|eacces|eperm/.test(s)) {
    return '没有权限写入输出位置。确认输出文件夹可写、文件没有被占用或设为只读，换一个输出目录也可以。';
  }
  if (/unknown encoder|encoder .* not found|codec .* not found.*encod/.test(s)) {
    return `本机这个 ffmpeg 缺少转${target || '目标格式'}需要的编码器，所以转不了。可以换一个目标格式，或装编码器更全的 ffmpeg（如 gyan.dev 的 full 版）后重启 DSH。${tail()}`;
  }
  if (/encrypted|drm|decryption|protected content|content protection/.test(s)) {
    return '这个文件带加密/DRM 保护，ffmpeg 无法读取，也就无法转换。这类文件只能用它原本的播放器打开。';
  }
  if (/unknown decoder|decoder .* not found|unsupported codec|codec not currently supported|could not find codec parameters|no decoder found/.test(s)) {
    return '无法识别这个文件里的编码，本机 ffmpeg 解不了它。可以先确认文件能正常播放，或换一个 ffmpeg 构建再试。' + tail();
  }
  if (/no such file or directory|does not exist|enoent/.test(s)) {
    return '找不到输入文件，它可能已被移动或删除。确认路径正确后再重试。';
  }
  if (/moov atom not found|invalid data found|invalid argument|error opening input|invalid input|header damaged|corrupt/.test(s)) {
    return `这个文件读不出来，可能已经损坏，或者它其实不是真正的${target || '媒体'}文件（只是改了扩展名）。换一个能正常打开的源文件再试。`;
  }
  if (/输出文件为空|output.*empty/.test(s)) {
    return '转换没有生成内容，源文件可能已损坏。半成品已清理，换一个能正常打开的源文件再试。';
  }
  if (/无法被 ffprobe 读取|验收没通过.*无法读取/.test(s)) {
    return '产物验收没通过：转出来的文件无法读取，已清理不交付。源文件可能已损坏，换一个源文件再试。';
  }
  if (/输出时长异常|时长.*差太多/.test(s)) {
    return `产物验收没通过：转出来的时长和源文件差太多${context.detail ? `（${context.detail}）` : ''}，可能源文件损坏或中途被截断。半成品已清理。`;
  }
  if (!raw.trim()) {
    return context.code != null && context.code !== 0
      ? `转换失败（ffmpeg 退出码 ${context.code}），没有更多信息。可以先用预检确认这个文件，或换一个目标格式重试。`
      : '转换失败，没有更多信息。可以先用预检确认这个文件，或换一个目标格式重试。';
  }
  return `转换失败。先确认源文件能正常打开，或换一个目标格式重试。${tail()}`;
}

// ---------- ffmpeg progress parsing ----------
// With `-progress pipe:1`, ffmpeg writes key=value blocks to stdout, each
// block ending with progress=continue|end. Note: out_time_ms is, despite
// its name, in microseconds.
export function parseFfmpegProgress(text) {
  const out = { outTimeSec: -1, frame: -1, fps: -1, speed: '', totalSize: -1, done: false };
  for (const line of String(text || '').split('\n')) {
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    const val = line.slice(i + 1).trim();
    if (key === 'out_time_ms' || key === 'out_time_us') {
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) out.outTimeSec = n / 1e6;
    } else if (key === 'out_time' && out.outTimeSec < 0) {
      const m = val.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
      if (m) out.outTimeSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
    } else if (key === 'frame') out.frame = Number(val);
    else if (key === 'fps') out.fps = Number(val);
    else if (key === 'speed') out.speed = val;
    else if (key === 'total_size') out.totalSize = Number(val);
    else if (key === 'progress') out.done = val === 'end';
  }
  return out;
}

// Stateful tracker: feed stdout chunks, get throttled percent callbacks.
// percent is -1 when the source duration is unknown (no ffprobe), in
// which case callers report file counts instead of a fake percentage.
export function createProgressTracker({ durationSec = 0, onPercent } = {}) {
  let buffer = '';
  let lastPercent = -2;
  let lastEmitAt = 0;
  const emit = (p, force = false) => {
    if (!onPercent) return;
    const now = Date.now();
    if (!force && p.percent >= 0 && Math.abs(p.percent - lastPercent) < 1 && now - lastEmitAt < 500) return;
    if (!force && p.percent < 0 && now - lastEmitAt < 500) return;
    lastPercent = p.percent;
    lastEmitAt = now;
    onPercent(p);
  };
  return {
    push(chunk) {
      buffer += String(chunk || '');
      let idx;
      while ((idx = buffer.indexOf('progress=')) >= 0) {
        const end = buffer.indexOf('\n', idx);
        if (end < 0) break;
        const block = buffer.slice(0, end + 1);
        buffer = buffer.slice(end + 1);
        const p = parseFfmpegProgress(block);
        const percent = durationSec > 0 && p.outTimeSec >= 0
          ? Math.max(0, Math.min(100, Math.floor((p.outTimeSec / durationSec) * 100)))
          : -1;
        emit({ percent, outTimeSec: p.outTimeSec, done: p.done }, p.done);
      }
      if (buffer.length > 65536) buffer = buffer.slice(-65536);
    },
  };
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
  const args = ['-hide_banner', '-nostdin', '-nostats', '-progress', 'pipe:1', '-y', '-i', input];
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
      problems.push({ input: p, status: 'missing', reason: '文件或文件夹不存在，请确认路径是否正确' });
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
      items.push({ input: file, kind: '', target: '', output: '', status: 'skipped', method: '', reason: `不支持的输入格式 .${extOf(file)}（这不是图片、音频或视频文件）` });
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
            reason: `文件已损坏或不是有效的 ${target} 文件，无法读取，换一个能正常打开的源文件再试`,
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
  } catch { base.reason = '输入文件不存在或已被移动，请确认路径正确后再重试。'; return base; }
  await fs.mkdir(path.dirname(item.output), { recursive: true });
  const probe = ffprobePath ? await probeFile(ffprobePath, item.input, runner, signal) : null;
  const tryCopy = probe ? canStreamCopy(item.kind, item.target, probe) : false;
  const timeoutMs = (args.timeoutSec || 1800) * 1000;
  const attempts = tryCopy ? [true, false] : [false];
  let lastError = '';
  for (const copy of attempts) {
    if (signal && signal.aborted) { base.reason = explainFfmpegError('', { cancelled: true }); base.elapsedMs = Date.now() - started; return base; }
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
    const tracker = ctx.onProgress
      ? createProgressTracker({
        durationSec: probe ? probe.durationSec : 0,
        onPercent: (p) => ctx.onProgress({
          type: 'item-progress', input: item.input, output: item.output,
          kind: item.kind, target: item.target, percent: p.percent, outTimeSec: p.outTimeSec,
        }),
      })
      : null;
    const r = await runner(ffmpegPath, argv, {
      timeoutMs, signal,
      ...(tracker ? { onStdout: (chunk) => tracker.push(chunk) } : {}),
    });
    if (r.code === 0 && await exists(tmpOut)) {
      // Verify before publishing the result.
      let outProbe = null;
      let verifyOk = true;
      let verifyReason = '';
      const ost = await fs.stat(tmpOut).catch(() => null);
      if (!ost || ost.size === 0) { verifyOk = false; verifyReason = explainFfmpegError('输出文件为空', { target: item.target }); }
      if (verifyOk && args.verify !== false && ffprobePath) {
        outProbe = await probeFile(ffprobePath, tmpOut, runner, signal);
        if (!outProbe || (!outProbe.hasVideo && !outProbe.hasAudio)) {
          verifyOk = false; verifyReason = explainFfmpegError('输出文件无法被 ffprobe 读取', { target: item.target });
        } else if (item.kind !== 'image' && probe && probe.durationSec > 1 && outProbe.durationSec > 0
          && Math.abs(outProbe.durationSec - probe.durationSec) > Math.max(2, probe.durationSec * 0.1)) {
          verifyOk = false; verifyReason = explainFfmpegError('输出时长异常', { target: item.target, detail: `源 ${probe.durationSec.toFixed(1)}s，输出 ${outProbe.durationSec.toFixed(1)}s` });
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
      lastError = explainFfmpegError(r.stderr || '', {
        target: item.target, kind: item.kind, code: r.code,
        timeout: (r.stderr || '').includes('[timeout]'),
        cancelled: Boolean(signal && signal.aborted),
      });
      await fs.unlink(tmpOut).catch(() => {});
      if (signal && signal.aborted) { base.reason = explainFfmpegError('', { cancelled: true }); base.elapsedMs = Date.now() - started; return base; }
    }
    // copy attempt failed -> fall through to re-encode attempt
  }
  base.reason = lastError || '转换失败';
  base.elapsedMs = Date.now() - started;
  return base;
}

// Resolve ffmpeg/ffprobe and build the plan. Shared by the synchronous
// convertBatch and the background job model so both behave identically.
async function prepareBatch(args, deps = {}) {
  const runner = deps.runner || defaultRunner;
  let ffmpegPath = deps.ffmpegPath || '';
  let ffprobePath = deps.ffprobePath || '';
  if (!ffmpegPath) {
    const env = await checkEnvironment({ runner, explicitPath: args.ffmpegPath });
    ffmpegPath = env.ffmpegPath;
    ffprobePath = env.ffprobePath;
    if (!ffmpegPath) throw new Error(env.installHint || '未找到 ffmpeg，无法转换。');
  }
  const plan = await planConversion(args, { runner, ffprobePath, signal: deps.signal });
  return { runner, ffmpegPath, ffprobePath, plan };
}

async function runPreparedBatch(prepared, args, deps = {}) {
  const { runner, ffmpegPath, ffprobePath, plan } = prepared;
  const signal = deps.signal;
  const onProgress = typeof deps.onProgress === 'function' ? deps.onProgress : null;
  const started = Date.now();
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
      let result;
      if (signal && signal.aborted) {
        // Cancelled before this file started: don't touch it at all.
        result = {
          input: item.input, output: item.output, kind: item.kind, target: item.target,
          status: 'failed', method: '', reason: '已取消，未开始转换，原文件没有动。',
          verify: '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, elapsedMs: 0,
        };
      } else {
        if (onProgress) onProgress({ type: 'item-start', input: item.input, output: item.output, kind: item.kind, target: item.target });
        try {
          result = await convertOne(item, { ffmpegPath, ffprobePath, runner, signal, args, reserved, onProgress });
        } catch (err) {
          // One file blowing up (mkdir/publish/...) must not fail the batch.
          result = {
            input: item.input, output: item.output, kind: item.kind, target: item.target,
            status: 'failed', method: '',
            reason: explainFfmpegError(err && err.message ? err.message : String(err), { target: item.target }),
            verify: '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, elapsedMs: 0,
          };
        }
      }
      results.push(result);
      if (onProgress) onProgress({ type: 'item-done', input: result.input, output: result.output, result });
    }
  });
  await Promise.all(workers);
  // Deterministic order: as planned. A result whose output was renamed at
  // publish time is matched by input as a fallback.
  const order = new Map(plan.items.map((it, i) => [it.input + '|' + it.output, i]));
  const inputOrder = new Map(plan.items.map((it, i) => [it.input, i]));
  const rank = (r) => order.get(r.input + '|' + r.output) ?? inputOrder.get(r.input) ?? 0;
  results.sort((a, b) => rank(a) - rank(b));
  const count = (st) => results.filter((r) => r.status === st).length;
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

export async function convertBatch(args, deps = {}) {
  const prepared = await prepareBatch(args, deps);
  return runPreparedBatch(prepared, args, deps);
}

// ---------- background jobs (progress + cancel) ----------
// The DSH host gives a tool call no live progress callback, so long
// conversions run as in-memory jobs: start returns immediately, the
// agent polls status and relays progress, and cancel aborts the job's
// AbortController (which kills the running ffmpeg child).
const jobs = new Map();
let jobSeq = 0;
const MAX_FINISHED_JOBS = 20;

function pruneJobs() {
  const finished = [...jobs.values()].filter((j) => j.state !== 'running');
  finished.sort((a, b) => a.finishedAtMs - b.finishedAtMs);
  while (finished.length > MAX_FINISHED_JOBS) {
    jobs.delete(finished.shift().jobId);
  }
}

function jobSnapshot(job) {
  const entries = job.entries.map((e) => ({ ...e }));
  const countState = (st) => entries.filter((e) => e.state === st).length;
  const done = countState('converted') + countState('copied');
  const failed = countState('failed');
  const skipped = countState('skipped');
  const cancelled = countState('cancelled');
  const total = entries.length;
  let percent;
  if (total === 0 || job.state === 'done' || job.state === 'cancelled' || job.state === 'failed') {
    percent = total === 0 ? 100 : Math.round(entries.reduce((n, e) => n + (e.percent >= 0 ? e.percent : 0), 0) / total);
    if (job.state === 'done') percent = 100;
  } else {
    percent = Math.floor(entries.reduce((n, e) => n + (e.percent > 0 ? e.percent : 0), 0) / total);
  }
  return {
    jobId: job.jobId,
    state: job.state,
    total,
    done,
    converted: countState('converted'),
    copied: countState('copied'),
    failed,
    skipped,
    cancelled,
    running: countState('running'),
    queued: countState('queued'),
    percent,
    elapsedMs: (job.finishedAtMs || Date.now()) - job.startedAtMs,
    startedAt: new Date(job.startedAtMs).toISOString(),
    finishedAt: job.finishedAtMs ? new Date(job.finishedAtMs).toISOString() : '',
    outputDir: job.outputDir,
    message: job.message || '',
    entries,
  };
}

export async function startConversionJob(args, deps = {}) {
  const controller = new AbortController();
  const prepared = await prepareBatch(args, { ...deps, signal: controller.signal });
  const jobId = `job-${Date.now().toString(36)}-${++jobSeq}`;
  const job = {
    jobId,
    state: 'running',
    startedAtMs: Date.now(),
    finishedAtMs: 0,
    outputDir: args.outputDir ? path.resolve(String(args.outputDir)) : '',
    message: '',
    controller,
    entries: prepared.plan.items.map((item) => ({
      input: item.input, output: item.output, kind: item.kind, target: item.target,
      state: item.status === 'ready' ? 'queued'
        : (item.status === 'missing' || item.status === 'failed') ? 'failed' : 'skipped',
      percent: item.status === 'ready' ? 0 : 100,
      reason: item.status === 'ready' ? '' : item.reason,
      verify: '', method: '', bytesOut: 0,
    })),
    promise: null,
  };
  const entryFor = (input, output) =>
    job.entries.find((e) => e.input === input && e.output === output)
    || job.entries.find((e) => e.input === input && (e.state === 'queued' || e.state === 'running'));
  const onProgress = (ev) => {
    const entry = entryFor(ev.input, ev.output);
    if (!entry) return;
    if (ev.type === 'item-start') {
      entry.state = 'running';
      if (entry.percent < 0) entry.percent = 0;
    } else if (ev.type === 'item-progress') {
      entry.state = 'running';
      entry.percent = ev.percent; // may be -1: duration unknown
    } else if (ev.type === 'item-done') {
      const r = ev.result;
      entry.output = r.output;
      entry.method = r.method || '';
      entry.verify = r.verify || '';
      entry.bytesOut = r.bytesOut || 0;
      if (r.status === 'converted' || r.status === 'copied') {
        entry.state = r.status;
        entry.percent = 100;
        entry.reason = '';
      } else if (controller.signal.aborted && /已取消/.test(r.reason || '')) {
        entry.state = 'cancelled';
        entry.reason = r.reason;
        // Keep the last known percent; unfinished work stays unfinished.
        if (entry.percent < 0) entry.percent = 0;
      } else {
        entry.state = r.status === 'skipped' ? 'skipped' : 'failed';
        entry.percent = 100;
        entry.reason = r.reason || '';
      }
    }
  };
  jobs.set(jobId, job);
  pruneJobs();
  job.promise = (async () => {
    try {
      const summary = await runPreparedBatch(prepared, args, {
        ...deps, signal: controller.signal, onProgress,
      });
      job.summary = summary;
      if (controller.signal.aborted) {
        job.state = 'cancelled';
        job.message = '已取消，正在跑的 ffmpeg 已停下，半成品已清理，原文件没有动。';
      } else if (summary.total > 0 && summary.failed === summary.total) {
        job.state = 'failed';
        job.message = '全部文件都转换失败，逐项原因见 entries。';
      } else {
        job.state = 'done';
        job.message = summary.failed
          ? `转换完成，其中 ${summary.failed} 项失败，逐项原因见 entries。`
          : '全部转换完成。';
      }
    } catch (err) {
      job.state = controller.signal.aborted ? 'cancelled' : 'failed';
      job.message = explainFfmpegError(err && err.message ? err.message : String(err), {});
    } finally {
      job.finishedAtMs = Date.now();
      for (const e of job.entries) {
        if (e.state === 'queued' || e.state === 'running') {
          e.state = job.state === 'cancelled' ? 'cancelled' : 'failed';
          e.reason = e.reason || (job.state === 'cancelled' ? '已取消，未开始转换，原文件没有动。' : job.message);
          if (e.percent < 0) e.percent = 0;
        }
      }
      pruneJobs();
    }
    return jobSnapshot(job);
  })();
  return jobSnapshot(job);
}

export function getConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  return job ? jobSnapshot(job) : null;
}

export async function cancelConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  if (!job) return null;
  if (job.state === 'running') {
    job.controller.abort();
    // Aborting kills the running ffmpeg child; wait for workers to settle
    // so the returned state is final, not "cancelling".
    await job.promise.catch(() => {});
  }
  return jobSnapshot(job);
}

export function fmtBytes(n) {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}
