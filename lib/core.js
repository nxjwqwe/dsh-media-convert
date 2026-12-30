// dsh-media-convert core logic. No DSH host dependency: everything here is
// plain Node (>=22) so it can be unit/integration tested outside the harness.
import { spawn } from 'node:child_process';
import { promises as fs, constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { downloadedBinaryPath, downloadedFfmpegDir, pluginDataDir, FFMPEG_DOWNLOAD } from './ffmpeg-install.js';

export { FFMPEG_DOWNLOAD };

export const IMAGE_TARGETS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'avif'];
export const AUDIO_TARGETS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff'];
export const VIDEO_TARGETS = ['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'gif', 'srt'];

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
  srt: ['srt'], // extract embedded subtitle track to an .srt file
};

// Hardware video encoders by platform, in preference order. Listing an
// encoder in `ffmpeg -encoders` does not prove a usable GPU/driver, so
// checkEnvironment probes each candidate with a one-frame encode before
// auto mode is allowed to use it.
const HARDWARE_ENCODERS = {
  win32: ['h264_nvenc', 'h264_qsv', 'h264_amf', 'vp9_qsv'],
  darwin: ['h264_videotoolbox'],
  linux: ['h264_nvenc', 'h264_qsv', 'vp9_qsv'],
};
const HARDWARE_H264_TARGETS = new Set(['mp4', 'mov', 'mkv', 'flv', 'ts']);

export function normalizeHardwareAcceleration(args = {}) {
  const raw = args.hardwareAcceleration ?? args.hardware ?? args.gpu;
  if (raw === undefined || raw === null || raw === '') return 'auto';
  if (raw === true) return 'on';
  if (raw === false) return 'off';
  const value = String(raw).trim().toLowerCase();
  if (['auto', 'automatic'].includes(value)) return 'auto';
  if (['off', 'none', 'software', 'cpu', 'false', 'no'].includes(value)) return 'off';
  if (['on', 'force', 'hardware', 'gpu', 'true', 'yes'].includes(value)) return 'on';
  throw new Error('硬件加速 hardwareAcceleration 只能填 auto（自动：存在可用显卡编码器时优先使用，失败时退回软件编码）、off（关闭）或 on（强制硬件：无可用编码器时报错）。');
}

export function hardwareEncoderForTarget(verifiedEncoders, target) {
  const verified = verifiedEncoders instanceof Set ? verifiedEncoders : new Set(verifiedEncoders || []);
  if (HARDWARE_H264_TARGETS.has(target)) {
    return ['h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_videotoolbox']
      .find((encoder) => verified.has(encoder)) || '';
  }
  if (target === 'webm' && verified.has('vp9_qsv')) return 'vp9_qsv';
  return '';
}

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

export function normalizeQuality(args = {}) {
  const raw = args.quality;
  if (raw === undefined || raw === null || raw === '') return 'balanced';
  const value = String(raw).trim().toLowerCase();
  if (['high', 'balanced', 'small'].includes(value)) return value;
  throw new Error('质量档位 quality 只能填 high（画质优先）、balanced（均衡）或 small（体积优先）。');
}

// ---------- one input, several quality tiers (v0.12.0) ----------
// qualityTiers is a subset of ['high','balanced','small']; each input
// then produces one output per selected tier in a single run (images,
// audio and video alike), named with a tier suffix when more than one
// tier is selected. A single tier keeps the old unsuffixed name, so the
// default (balanced only) behaves exactly as before. qualityTiers wins
// over the single quality when both are given at the same level; a
// per-file quality override cancels batch tiers for that file and vice
// versa (see resolveFileArgs).
export const QUALITY_TIERS = ['high', 'balanced', 'small'];
export const QUALITY_TIER_LABELS = {
  zh: { high: '画质优先', balanced: '均衡', small: '体积优先' },
  en: { high: 'Best quality', balanced: 'Balanced', small: 'Smallest size' },
};
const QUALITY_TIER_SUFFIXES = {
  zh: { high: '画质优先', balanced: '均衡', small: '体积优先' },
  en: { high: 'best-quality', balanced: 'balanced', small: 'smallest-size' },
};
export function qualityTierLocale(args = {}) {
  const raw = String(args.locale || '').trim().toLowerCase();
  return raw.startsWith('en') ? 'en' : 'zh';
}
export function qualityTierLabel(tier, locale = 'zh') {
  const table = QUALITY_TIER_LABELS[locale] || QUALITY_TIER_LABELS.zh;
  return table[tier] || tier || '';
}
export function qualityTierSuffix(tier, locale = 'zh') {
  const table = QUALITY_TIER_SUFFIXES[locale] || QUALITY_TIER_SUFFIXES.zh;
  return table[tier] || tier || '';
}
export function normalizeQualityTiers(args = {}) {
  const raw = args.qualityTiers;
  if (raw === undefined || raw === null || raw === '') return null;
  const list = typeof raw === 'string'
    ? raw.split(/[\s,，、/]+/).filter(Boolean)
    : raw;
  if (!Array.isArray(list)) {
    throw new Error('一次转多档 qualityTiers 要是一个数组，如 ["high", "balanced", "small"]（画质优先/均衡/体积优先，可只选其中几档）。');
  }
  if (!list.length) {
    throw new Error('一次转多档 qualityTiers 至少要选一档：请自 high（画质优先）、balanced（均衡）、small（体积优先）中选择一至三档。');
  }
  const picked = new Set();
  for (const entry of list) {
    const value = String(entry == null ? '' : entry).trim().toLowerCase();
    if (!QUALITY_TIERS.includes(value)) {
      throw new Error(`一次转多档 qualityTiers 里有无法识别的档位「${entry}」：只能选 high（画质优先）、balanced（均衡）、small（体积优先）。`);
    }
    picked.add(value);
  }
  // Canonical order keeps plans, names and results deterministic.
  return QUALITY_TIERS.filter((tier) => picked.has(tier));
}
export function resolveQualityTiers(args = {}) {
  return normalizeQualityTiers(args) || [normalizeQuality(args)];
}

// ---------- per-file overrides (v0.8.0) ----------
// perFile is an object keyed by input file path; each value overrides
// batch settings for that one file only. Unset fields inherit the batch
// value; null or '' clears an inherited field for that file. Keys are
// matched after path.resolve (case-insensitively on Windows), so files
// expanded from a folder input can be overridden by their full path.
export const PER_FILE_FIELDS = new Set([
  'targetFormat', 'target', 'quality', 'qualityTiers', 'hardwareAcceleration', 'hardware', 'gpu',
  'imageQuality', 'audioBitrateKbps', 'videoCrf', 'gifFps', 'gifWidth',
  'trimStart', 'trimEnd', 'trimDuration', 'start', 'end', 'duration',
  'width', 'height', 'scale', 'rotate', 'fps',
  'watermarkText', 'watermarkImage', 'watermarkPosition', 'watermarkOpacity',
  'watermarkFontSize', 'watermarkColor', 'watermarkScale', 'fontFile',
  'subtitleFile', 'subtitleTrack', 'metadata', 'metadataTitle', 'metadataArtist',
  'outputName', 'outputDir',
  'metadataAlbum', 'metadataComment', 'metadataDate', 'metadataAuthor', 'clearMetadata',
]);
const PER_FILE_LABELS = {
  targetFormat: '目标格式', target: '目标格式', quality: '质量', qualityTiers: '质量档位（一次转多档）',
  hardwareAcceleration: '硬件加速', hardware: '硬件加速', gpu: '硬件加速',
  outputName: '输出文件名', outputDir: '输出位置',
};

export function validatePerFile(args = {}) {
  const map = new Map();
  if (args.perFile === undefined || args.perFile === null) return map;
  if (typeof args.perFile !== 'object' || Array.isArray(args.perFile)) {
    throw new Error('逐文件设置 perFile 要是一个对象：以文件完整路径为键、单独设置为值，例如 { "D:\\照片\\a.png": { "targetFormat": "jpg", "quality": "high" } }。');
  }
  const entries = Object.entries(args.perFile);
  if (entries.length > 500) throw new Error('逐文件设置 perFile 最多 500 个文件，请分批处理。');
  for (const [key, override] of entries) {
    if (!String(key).trim()) throw new Error('逐文件设置 perFile 的键不能为空：请使用文件的完整路径作为键。');
    if (!override || typeof override !== 'object' || Array.isArray(override)) {
      throw new Error(`逐文件设置 perFile「${key}」的值要是一个对象，例如 { "targetFormat": "jpg" }。`);
    }
    for (const field of Object.keys(override)) {
      if (!PER_FILE_FIELDS.has(field)) {
        throw new Error(`逐文件设置 perFile「${key}」里有不支持的字段「${field}」：可覆盖目标格式 targetFormat、质量 quality、一次转多档 qualityTiers、硬件加速 hardwareAcceleration，以及编辑/水印/字幕/元数据等高级参数；覆盖策略等整批设置不能逐文件改；输出文件名 outputName 与输出位置 outputDir 可以逐文件给。`);
      }
    }
    const resolved = path.resolve(String(key));
    map.set(process.platform === 'win32' ? resolved.toLowerCase() : resolved, { key: resolved, override });
  }
  return map;
}

export function resolveFileArgs(args, file, perFileMap) {
  const map = perFileMap || validatePerFile(args);
  const resolved = path.resolve(String(file));
  const hit = map.get(process.platform === 'win32' ? resolved.toLowerCase() : resolved);
  const effective = { ...args };
  delete effective.perFile;
  if (!hit || !Object.keys(hit.override).length) {
    return { args: effective, override: null, source: 'batch', overriddenFields: [] };
  }
  const overriddenFields = [];
  for (const [field, value] of Object.entries(hit.override)) {
    overriddenFields.push(PER_FILE_LABELS[field] || field);
    if (field === 'targetFormat' || field === 'target') {
      if (value === null || value === '') { delete effective.target; }
      else {
        effective.target = value;
        delete effective.imageTo; delete effective.audioTo; delete effective.videoTo;
      }
      continue;
    }
    if (field === 'qualityTiers') {
      // Per-file tiers replace the batch quality selection for this file;
      // null/''/[] cancels inherited batch tiers (single quality then
      // applies, defaulting to balanced).
      if (value === null || value === '' || (Array.isArray(value) && !value.length)) {
        delete effective.qualityTiers;
      } else {
        effective.qualityTiers = value;
        delete effective.quality;
      }
      continue;
    }
    if (field === 'quality' && value !== null && value !== '') {
      // A per-file single quality means "just this one tier for this
      // file", so inherited batch tiers no longer apply to it.
      effective.quality = value;
      delete effective.qualityTiers;
      continue;
    }
    if (field === 'metadata' && value && typeof value === 'object' && !Array.isArray(value)) {
      effective.metadata = { ...(effective.metadata || {}), ...value };
      continue;
    }
    if (value === null || value === '') delete effective[field];
    else effective[field] = value;
  }
  return { args: effective, override: hit.override, source: 'per-file', overriddenFields };
}

// ---------- edit options (v0.3.0: trim / resize / rotate / fps) ----------
// All optional and combinable. Any applied edit forces re-encoding
// (stream copy cannot trim, scale, rotate or change frame rate).
// Canonical parameter names are trimStart/trimEnd/trimDuration/width/
// height/scale/rotate/fps; start/end/duration are accepted as aliases.
export function normalizeEdit(args = {}) {
  const raw = {
    trimStart: args.trimStart ?? args.start,
    trimEnd: args.trimEnd ?? args.end,
    trimDuration: args.trimDuration ?? args.duration,
    width: args.width,
    height: args.height,
    scale: args.scale,
    rotate: args.rotate,
    fps: args.fps,
  };
  const edit = {};
  const num = (key, label) => {
    if (raw[key] == null) return undefined;
    const n = Number(raw[key]);
    if (!Number.isFinite(n)) throw new Error(`${label}必须是数字，当前值为「${raw[key]}」，请修改为数字后重试。`);
    return n;
  };
  const trimStart = num('trimStart', '裁剪起点 trimStart（秒）');
  const trimEnd = num('trimEnd', '裁剪终点 trimEnd（秒）');
  const trimDuration = num('trimDuration', '裁剪时长 trimDuration（秒）');
  if (trimStart != null) {
    if (trimStart < 0) throw new Error('裁剪起点 trimStart 不能是负数：该参数表示自第几秒开始保留，例如自 5 秒处开始时填写 5。');
    edit.trimStart = trimStart;
  }
  if (trimEnd != null && trimDuration != null) {
    throw new Error('裁剪终点 trimEnd 和裁剪时长 trimDuration 只能给一个：请在「截取至第几秒」与「截取时长」之间选择其一，两者同时提供将产生冲突。');
  }
  if (trimEnd != null) {
    if (trimEnd <= 0) throw new Error('裁剪终点 trimEnd 必须大于 0：该参数表示截取至第几秒为止。');
    if (trimEnd <= (edit.trimStart || 0)) {
      throw new Error(`裁剪终点 trimEnd（${trimEnd} 秒）必须晚于起点 trimStart（${edit.trimStart || 0} 秒），否则截取的片段为空。`);
    }
    edit.trimEnd = trimEnd;
  }
  if (trimDuration != null) {
    if (trimDuration <= 0) throw new Error('裁剪时长 trimDuration 必须大于 0：该参数表示截取时长（秒），例如截取 10 秒时填写 10。');
    edit.trimDuration = trimDuration;
  }
  for (const [key, label] of [['width', '宽度 width'], ['height', '高度 height']]) {
    const n = num(key, `${label}（像素）`);
    if (n == null) continue;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${label}必须是正整数像素，例如 1280；当前值为「${raw[key]}」。`);
    if (n > 16384) throw new Error(`${label} ${n} 超出上限，最大支持 16384 像素。`);
    edit[key] = n;
  }
  const scale = num('scale', '缩放倍数 scale');
  if (scale != null) {
    if (scale <= 0) throw new Error('缩放倍数 scale 必须大于 0：缩小至一半时填写 0.5，放大一倍时填写 2。');
    if (scale > 8) throw new Error(`缩放倍数 scale ${scale} 超出上限，最大为 8 倍；请注意该参数为倍数而非百分比，缩小至一半时填写 0.5，请勿填写 50。`);
    if (edit.width || edit.height) {
      throw new Error('缩放倍数 scale 和宽度/高度 width/height 只能给一种：请在按倍数缩放与指定目标宽高之间选择其一。');
    }
    edit.scale = scale;
  }
  const rotate = num('rotate', '旋转角度 rotate');
  if (rotate != null) {
    const norm = ((rotate % 360) + 360) % 360;
    if (![0, 90, 180, 270].includes(norm)) {
      throw new Error(`旋转角度 rotate 只支持 90、180、270 度（顺时针），当前值为「${raw.rotate}」。任意角度旋转暂不支持。`);
    }
    if (norm !== 0) edit.rotate = norm;
  }
  const fps = num('fps', '帧率 fps');
  if (fps != null) {
    if (fps <= 0) throw new Error('帧率 fps 必须大于 0：例如设置为每秒 24 帧时填写 24。');
    if (fps > 240) throw new Error(`帧率 fps ${fps} 超出上限，最大支持 240。`);
    edit.fps = fps;
  }
  return Object.keys(edit).length ? edit : null;
}

export function hasEdit(edit) {
  return Boolean(edit && Object.keys(edit).length);
}

// Which edits actually apply to one file? Inapplicable ones (e.g. trim
// on a still image, resize when extracting audio) are dropped for that
// file but reported, never silently swallowed.
export function applicableEdit(edit, kind, target) {
  if (!hasEdit(edit)) return { applied: null, ignored: [] };
  const applied = {};
  const ignored = [];
  const toAudio = AUDIO_TARGETS.includes(target);
  const hasTrim = edit.trimStart != null || edit.trimEnd != null || edit.trimDuration != null;
  if (hasTrim) {
    if (kind === 'audio' || kind === 'video') {
      if (edit.trimStart != null) applied.trimStart = edit.trimStart;
      if (edit.trimEnd != null) applied.trimEnd = edit.trimEnd;
      if (edit.trimDuration != null) applied.trimDuration = edit.trimDuration;
    } else {
      ignored.push('裁剪对图片无效，已忽略');
    }
  }
  const visual = (kind === 'image' || kind === 'video') && !toAudio;
  if (edit.width || edit.height || edit.scale) {
    if (visual) {
      if (edit.width) applied.width = edit.width;
      if (edit.height) applied.height = edit.height;
      if (edit.scale) applied.scale = edit.scale;
    } else {
      ignored.push('调尺寸对音频无效，已忽略');
    }
  }
  if (edit.rotate) {
    if (visual) applied.rotate = edit.rotate;
    else ignored.push('旋转对音频无效，已忽略');
  }
  if (edit.fps) {
    if (kind === 'video' && !toAudio || target === 'gif' || (kind === 'image' && VIDEO_TARGETS.includes(target))) {
      applied.fps = edit.fps;
    } else {
      ignored.push(kind === 'audio' || toAudio ? '调帧率对音频无效，已忽略' : '调帧率对图片无效，已忽略');
    }
  }
  return { applied: hasEdit(applied) ? applied : null, ignored };
}

const fmtSec = (n) => `${Math.round(n * 100) / 100}s`;

export function describeEdit(edit, ignored = []) {
  const parts = [];
  if (hasEdit(edit)) {
    const start = edit.trimStart || 0;
    if (edit.trimEnd != null) parts.push(`裁剪 ${fmtSec(start)}–${fmtSec(edit.trimEnd)}`);
    else if (edit.trimDuration != null) parts.push(`裁剪 ${fmtSec(start)} 起 ${fmtSec(edit.trimDuration)}`);
    else if (edit.trimStart) parts.push(`裁剪 ${fmtSec(start)} 起至结尾`);
    if (edit.width && edit.height) parts.push(`尺寸适配至 ${edit.width}×${edit.height} 范围内（保持宽高比）`);
    else if (edit.width) parts.push(`宽度 ${edit.width}px（保持宽高比）`);
    else if (edit.height) parts.push(`高度 ${edit.height}px（保持宽高比）`);
    if (edit.scale) parts.push(`缩放 ${edit.scale}×`);
    if (edit.rotate) parts.push(`旋转 ${edit.rotate}°`);
    if (edit.fps) parts.push(`帧率 ${edit.fps}fps`);
  }
  if (ignored.length) parts.push(`（${ignored.join('；')}）`);
  return parts.join('，');
}

// Expected output duration after trimming, given the source duration
// (0/unknown when ffprobe is missing). Returns 0 when not predictable.
export function expectedTrimDuration(edit, sourceDurationSec) {
  if (!hasEdit(edit)) return 0;
  const start = edit.trimStart || 0;
  if (edit.trimDuration != null) {
    return sourceDurationSec > 0
      ? Math.max(0, Math.min(edit.trimDuration, sourceDurationSec - start))
      : edit.trimDuration;
  }
  if (edit.trimEnd != null) {
    const end = sourceDurationSec > 0 ? Math.min(edit.trimEnd, sourceDurationSec) : edit.trimEnd;
    return Math.max(0, end - start);
  }
  if (edit.trimStart) return sourceDurationSec > 0 ? Math.max(0, sourceDurationSec - start) : 0;
  return 0;
}

// Expected output dimensions after rotate+resize, from probed source
// dimensions. Returns null when not predictable (no probe / no resize
// and no rotate). Mirrors the ffmpeg scale expressions below.
export function expectedDimensions(edit, probe, { even = true } = {}) {
  if (!probe || !probe.width || !probe.height) return null;
  let w = probe.width, h = probe.height;
  if (edit && (edit.rotate === 90 || edit.rotate === 270)) [w, h] = [h, w];
  if (!hasEdit(edit) || (!edit.width && !edit.height && !edit.scale)) {
    return edit && edit.rotate ? { width: even ? Math.floor(w / 2) * 2 : w, height: even ? Math.floor(h / 2) * 2 : h } : null;
  }
  const roundDim = (n) => Math.max(2, even ? Math.round(n / 2) * 2 : Math.round(n));
  if (edit.scale) return { width: roundDim(w * edit.scale), height: roundDim(h * edit.scale) };
  if (edit.width && edit.height) {
    const f = Math.min(1, edit.width / w, edit.height / h);
    return { width: Math.max(2, even ? Math.floor((w * f) / 2) * 2 : Math.round(w * f)), height: Math.max(2, even ? Math.floor((h * f) / 2) * 2 : Math.round(h * f)) };
  }
  if (edit.width) return { width: even ? Math.floor(edit.width / 2) * 2 : edit.width, height: roundDim((h * edit.width) / w) };
  return { width: roundDim((w * edit.height) / h), height: even ? Math.floor(edit.height / 2) * 2 : edit.height };
}

// ---------- extras (v0.4.0: watermark / subtitles / metadata) ----------
// All optional and combinable with the v0.3.0 edits. Watermark and
// burned subtitles force re-encoding; metadata-only changes stream-copy
// whenever the container allows it. Extracting an embedded subtitle
// track is target format `srt` on a video input (subtitleTrack picks
// which track, 0-based among subtitle streams).
export const WATERMARK_POSITIONS = [
  'top-left', 'top', 'top-right', 'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
];
const POSITION_ALIASES = {
  '左上': 'top-left', '上': 'top', '顶部': 'top', '右上': 'top-right',
  '左': 'left', '左侧': 'left', '居中': 'center', '中心': 'center', '中间': 'center',
  '右': 'right', '右侧': 'right', '左下': 'bottom-left', '下': 'bottom',
  '底部': 'bottom', '右下': 'bottom-right',
  tl: 'top-left', tr: 'top-right', bl: 'bottom-left', br: 'bottom-right',
};
const METADATA_FIELDS = ['title', 'artist', 'album', 'comment', 'date'];
const METADATA_LABELS = { title: '标题', artist: '作者/歌手', album: '专辑', comment: '备注', date: '日期' };

export function normalizeExtras(args = {}) {
  const extras = {};
  const str = (v) => (v == null ? '' : String(v).trim());
  const watermarkText = str(args.watermarkText);
  if (watermarkText) {
    if (watermarkText.length > 200) throw new Error('水印文字长度超出限制，上限为 200 个字符。');
    extras.watermarkText = watermarkText;
  }
  const watermarkImage = str(args.watermarkImage);
  if (watermarkImage) {
    if (!IMAGE_INPUTS.has(extOf(watermarkImage))) {
      throw new Error(`水印图「${watermarkImage}」不是图片文件：请给 png/jpg/webp 等图片的完整路径。`);
    }
    extras.watermarkImage = watermarkImage;
  }
  if (extras.watermarkText || extras.watermarkImage) {
    const posRaw = str(args.watermarkPosition) || 'bottom-right';
    const pos = POSITION_ALIASES[posRaw] || posRaw.toLowerCase().replace(/_/g, '-');
    if (!WATERMARK_POSITIONS.includes(pos)) {
      throw new Error(`水印位置 watermarkPosition 只支持九宫格：${WATERMARK_POSITIONS.join('/')}（也可以写中文，如 右下、居中），你给的是「${posRaw}」。`);
    }
    extras.watermarkPosition = pos;
    if (args.watermarkOpacity != null) {
      const o = Number(args.watermarkOpacity);
      if (!Number.isFinite(o) || o <= 0 || o > 1) {
        throw new Error('水印透明度 watermarkOpacity 要填 0 到 1 之间的小数：0.5 是半透明，1 是完全不透明（不是百分比，不要填 50）。');
      }
      extras.watermarkOpacity = o;
    }
    if (extras.watermarkText) {
      if (args.watermarkFontSize != null) {
        const n = Number(args.watermarkFontSize);
        if (!Number.isFinite(n) || n < 8 || n > 512) {
          throw new Error('水印字号 watermarkFontSize 要填 8 到 512 之间的像素数，如 36；不填则按画面高度自动缩放。');
        }
        extras.watermarkFontSize = Math.round(n);
      }
      const color = str(args.watermarkColor);
      if (color) {
        if (/^#[0-9a-fA-F]{6}$/.test(color)) extras.watermarkColor = `0x${color.slice(1)}`;
        else if (/^[a-zA-Z]+$/.test(color) || /^0x[0-9a-fA-F]{6}$/.test(color)) extras.watermarkColor = color;
        else throw new Error(`水印颜色 watermarkColor「${color}」看不懂：可以写英文颜色名（如 white、yellow）或十六进制（如 #FFCC00）。`);
      }
      const fontFile = str(args.fontFile);
      if (fontFile) extras.fontFile = fontFile;
    }
    if (extras.watermarkImage && args.watermarkScale != null) {
      const s = Number(args.watermarkScale);
      if (!Number.isFinite(s) || s <= 0 || s > 1) {
        throw new Error('水印图大小 watermarkScale 要填 0 到 1 之间的小数，表示水印图宽度占主画面宽度的比例：0.2 是五分之一宽（不是百分比，不要填 20）。');
      }
      extras.watermarkScale = s;
    }
  } else if (args.watermarkPosition != null || args.watermarkOpacity != null
    || args.watermarkFontSize != null || args.watermarkColor != null || args.watermarkScale != null) {
    throw new Error('已提供水印位置、透明度等参数，但未提供水印内容：请同时提供 watermarkText（文字水印）或 watermarkImage（图片水印路径）。');
  }
  const subtitleFile = str(args.subtitleFile);
  if (subtitleFile) {
    if (!['srt', 'ass', 'ssa'].includes(extOf(subtitleFile))) {
      throw new Error(`字幕文件「${subtitleFile}」格式无效：烧录字幕仅支持 .srt 或 .ass 字幕文件。`);
    }
    extras.subtitleFile = subtitleFile;
  }
  if (args.subtitleTrack != null) {
    const n = Number(args.subtitleTrack);
    if (!Number.isInteger(n) || n < 0 || n > 31) {
      throw new Error('字幕轨序号 subtitleTrack 要填 0 或正整数：0 是第一条字幕轨，1 是第二条。');
    }
    extras.subtitleTrack = n;
  }
  const metaIn = {};
  if (args.metadata != null) {
    if (typeof args.metadata !== 'object' || Array.isArray(args.metadata)) {
      throw new Error('metadata 要是一个对象，如 { title: "标题", artist: "作者" }；也可以用 metadataTitle 等单独参数。');
    }
    for (const [k, v] of Object.entries(args.metadata)) {
      const key = k === 'author' ? 'artist' : k;
      if (!METADATA_FIELDS.includes(key)) {
        throw new Error(`元数据字段「${k}」不支持：只支持 ${METADATA_FIELDS.join('/')}（author 会按 artist 处理）。`);
      }
      metaIn[key] = v;
    }
  }
  for (const f of METADATA_FIELDS) {
    const flat = args[`metadata${f[0].toUpperCase()}${f.slice(1)}`];
    if (flat != null) metaIn[f] = flat;
  }
  if (args.metadataAuthor != null) metaIn.artist = args.metadataAuthor;
  const metadata = {};
  for (const f of METADATA_FIELDS) {
    if (metaIn[f] == null) continue;
    const v = String(metaIn[f]).trim();
    if (!v) continue;
    if (v.length > 500) throw new Error(`元数据${METADATA_LABELS[f]}长度超出限制，上限为 500 个字符。`);
    if (f === 'date' && !/^\d{4}(-\d{2}(-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?)?)?$/.test(v)) {
      throw new Error(`元数据日期 date「${v}」格式无效：请填写年份（例如 2026）或日期（例如 2026-12-28）。`);
    }
    metadata[f] = v;
  }
  if (Object.keys(metadata).length) extras.metadata = metadata;
  if (args.clearMetadata) extras.clearMetadata = true;
  return Object.keys(extras).length ? extras : null;
}

export function hasExtras(extras) {
  return Boolean(extras && Object.keys(extras).length);
}

export function isExtractSubtitle(kind, target) {
  return kind === 'video' && target === 'srt';
}

// Which extras actually apply to one file? Inapplicable ones are
// dropped for that file but reported, never silently swallowed.
export function applicableExtras(extras, kind, target) {
  const applied = {};
  const ignored = [];
  const toAudio = AUDIO_TARGETS.includes(target);
  if (isExtractSubtitle(kind, target)) {
    extras = extras || {};
    applied.extractSubtitle = true;
    applied.subtitleTrack = extras.subtitleTrack || 0;
    if (extras.watermarkText || extras.watermarkImage) ignored.push('抽字幕时水印无效，已忽略');
    if (extras.subtitleFile) ignored.push('抽字幕和烧字幕不能同时做，已忽略烧字幕');
    if (extras.metadata || extras.clearMetadata) ignored.push('抽字幕时元数据无效，已忽略');
    return { applied, ignored };
  }
  if (!hasExtras(extras)) return { applied: null, ignored: [] };
  if (extras.subtitleTrack != null && !extras.subtitleFile) {
    ignored.push('subtitleTrack 只在抽字幕（目标格式 srt）时有效，已忽略');
  }
  if (extras.watermarkText || extras.watermarkImage) {
    if ((kind === 'image' || kind === 'video') && !toAudio) {
      for (const k of ['watermarkText', 'watermarkImage', 'watermarkPosition', 'watermarkOpacity',
        'watermarkFontSize', 'watermarkColor', 'watermarkScale', 'fontFile']) {
        if (extras[k] != null) applied[k] = extras[k];
      }
    } else {
      ignored.push('水印对音频无效，已忽略');
    }
  }
  if (extras.subtitleFile) {
    if (kind === 'video' && !toAudio) applied.subtitleFile = extras.subtitleFile;
    else ignored.push(kind === 'image' ? '烧字幕对图片无效，已忽略' : '烧字幕对音频无效，已忽略');
  }
  if (extras.metadata || extras.clearMetadata) {
    const imageContainer = kind === 'image' && VIDEO_TARGETS.includes(target);
    const imageFile = kind === 'image' && ['png', 'jpg'].includes(target);
    if (kind === 'audio' || kind === 'video' || imageContainer || imageFile) {
      if (extras.metadata) applied.metadata = extras.metadata;
      if (extras.clearMetadata) applied.clearMetadata = true;
    } else {
      ignored.push(`元数据写入 ${target} 图片时 ffmpeg 不会保存，已忽略（png/jpg 图片、音频、视频可写）`);
    }
  }
  return { applied: hasExtras(applied) ? applied : null, ignored };
}

export function describeExtras(extras, ignored = []) {
  const parts = [];
  if (hasExtras(extras)) {
    const pos = extras.watermarkPosition || 'bottom-right';
    if (extras.watermarkText) {
      parts.push(`文字水印「${extras.watermarkText}」@${pos}${extras.watermarkOpacity != null ? ` 透明度${extras.watermarkOpacity}` : ''}`);
    }
    if (extras.watermarkImage) {
      parts.push(`图片水印 ${String(extras.watermarkImage).split(/[\\/]/).pop()}@${pos} 宽占${Math.round((extras.watermarkScale || 0.2) * 100)}%${extras.watermarkOpacity != null ? ` 透明度${extras.watermarkOpacity}` : ''}`);
    }
    if (extras.subtitleFile) parts.push(`烧字幕 ${String(extras.subtitleFile).split(/[\\/]/).pop()}`);
    if (extras.extractSubtitle) parts.push(`抽第 ${extras.subtitleTrack || 0} 条字幕轨为 srt`);
    if (extras.clearMetadata) parts.push('清除原有元数据');
    if (extras.metadata) {
      parts.push('写元数据 ' + Object.entries(extras.metadata)
        .map(([k, v]) => `${METADATA_LABELS[k]}=${v}`).join('、'));
    }
  }
  if (ignored.length) parts.push(`（${ignored.join('；')}）`);
  return parts.join('，');
}

// Extras that force re-encoding (metadata alone can stream-copy).
export function extrasForceReencode(extras) {
  return Boolean(extras && (extras.watermarkText || extras.watermarkImage || extras.subtitleFile));
}

// ffmpeg -metadata arguments. clearMetadata drops inherited tags first,
// then any new fields are written on top.
export function metadataArgs(extras) {
  const args = ['-map_metadata', extras && extras.clearMetadata ? '-1' : '0'];
  if (extras && extras.metadata) {
    for (const f of METADATA_FIELDS) {
      if (extras.metadata[f] != null) args.push('-metadata', `${f}=${extras.metadata[f]}`);
    }
  }
  return args;
}

// ---------- font discovery for drawtext ----------
// Chinese text needs a font file with CJK glyphs; drawtext without an
// explicit fontfile often fails or renders boxes on Windows.
export function fontCandidates(platform = process.platform, env = process.env) {
  const list = [];
  const push = (p) => { if (p && !list.includes(p)) list.push(p); };
  if (env.DSH_FONT_FILE) push(env.DSH_FONT_FILE);
  if (platform === 'win32') {
    const win = env.SystemRoot || env.WINDIR || 'C:\\Windows';
    for (const f of ['simhei.ttf', 'msyh.ttc', 'deng.ttf', 'simsun.ttc', 'msyhbd.ttc', 'msyh.ttf']) {
      push(path.join(win, 'Fonts', f));
    }
  } else if (platform === 'darwin') {
    for (const f of [
      '/System/Library/Fonts/PingFang.ttc',
      '/System/Library/Fonts/STHeiti Medium.ttc',
      '/System/Library/Fonts/Hiragino Sans GB.ttc',
      '/Library/Fonts/Arial Unicode.ttf',
      '/System/Library/Fonts/Supplemental/Arial.ttf',
    ]) push(f);
  } else {
    for (const f of [
      '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
      '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
    ]) push(f);
  }
  return list;
}

export async function findFontFile(opts = {}) {
  if (opts.explicitPath) {
    return (await exists(opts.explicitPath))
      ? { path: opts.explicitPath, explicitMissing: false }
      : { path: '', explicitMissing: true };
  }
  for (const cand of fontCandidates(opts.platform, opts.env)) {
    if (await exists(cand)) return { path: cand, explicitMissing: false };
  }
  return { path: '', explicitMissing: false };
}

export function fontMissingReason(explicitPath) {
  return explicitPath
    ? `指定的字体文件 fontFile「${explicitPath}」不存在，无法绘制文字水印。请确认字体文件路径正确（例如 C:\\Windows\\Fonts\\msyh.ttc 为微软雅黑）后重试。`
    : '未找到可用的字体文件，无法绘制文字水印（中文水印需要包含中文字形的字体）。请通过 fontFile 参数指定字体文件，例如 Windows 的 C:\\Windows\\Fonts\\msyh.ttc（微软雅黑）或 simhei.ttf（黑体）。';
}

// ---------- filter-string escaping ----------
// Filter arguments are parsed by ffmpeg's filter parser even though we
// pass argv without a shell, so : ' \ [ ] ; , = inside values must be
// escaped. Paths additionally get backslashes turned into slashes
// (Windows drive colon becomes C\:).
export function escapeFilterPath(p) {
  return String(p)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/([\[\];,=])/g, '\\$1');
}

export function escapeDrawtextText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:')
    .replace(/([\[\];,=])/g, '\\$1')
    .replace(/\r?\n/g, '\\n');
}

const WATERMARK_MARGIN = 16;
function watermarkXY(position, wVar, hVar, owVar, ohVar) {
  const m = WATERMARK_MARGIN;
  const x = position.endsWith('left') ? String(m)
    : position.endsWith('right') ? `${wVar}-${owVar}-${m}`
      : `(${wVar}-${owVar})/2`;
  const y = position.startsWith('top') ? String(m)
    : position.startsWith('bottom') ? `${hVar}-${ohVar}-${m}`
      : `(${hVar}-${ohVar})/2`;
  return { x, y };
}

export function drawtextFilter(extras) {
  const pos = extras.watermarkPosition || 'bottom-right';
  const { x, y } = watermarkXY(pos, 'w', 'h', 'text_w', 'text_h');
  const opacity = extras.watermarkOpacity != null ? extras.watermarkOpacity : 0.85;
  const color = extras.watermarkColor || 'white';
  const size = extras.watermarkFontSize
    ? String(extras.watermarkFontSize)
    : "'max(16,h/18)'";
  const parts = [];
  if (extras.fontFile) parts.push(`fontfile='${escapeFilterPath(extras.fontFile)}'`);
  parts.push(
    `text='${escapeDrawtextText(extras.watermarkText)}'`,
    'expansion=none',
    `fontsize=${size}`,
    `fontcolor=${color}@${opacity}`,
    'shadowcolor=black@0.45',
    'shadowx=2',
    'shadowy=2',
    `x=${x}`,
    `y=${y}`,
  );
  return `drawtext=${parts.join(':')}`;
}

export function subtitlesFilter(extras) {
  return `subtitles=filename='${escapeFilterPath(extras.subtitleFile)}':charenc=UTF-8`;
}

// ---------- image metadata (PNG text chunks / JPEG EXIF) ----------
// ffmpeg's image muxers silently drop -metadata, so png/jpg metadata
// is written directly: PNG tEXt/iTXt chunks and a JPEG EXIF APP1
// segment. Other image formats report metadata as ignored instead of
// pretending it was saved.
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const PNG_TEXT_KEYS = { title: 'Title', artist: 'Author', album: 'Album', comment: 'Description', date: 'Creation Time' };
const PNG_KEY_FIELDS = Object.fromEntries(Object.entries(PNG_TEXT_KEYS).map(([f, k]) => [k.toLowerCase(), f]));

function pngChunks(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  const chunks = [];
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (off + 12 + len > buf.length) return null;
    chunks.push({ type, data: buf.subarray(off + 8, off + 8 + len), raw: buf.subarray(off, off + 12 + len) });
    off += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function parsePngMetadata(buf) {
  const chunks = pngChunks(buf);
  if (!chunks) return {};
  const tags = {};
  for (const c of chunks) {
    if (c.type === 'tEXt' || c.type === 'iTXt') {
      const zero = c.data.indexOf(0);
      if (zero < 0) continue;
      const key = c.data.toString('latin1', 0, zero).toLowerCase();
      const field = PNG_KEY_FIELDS[key];
      if (!field) continue;
      if (c.type === 'tEXt') {
        tags[field] = c.data.toString('utf8', zero + 1);
      } else {
        // iTXt: keyword\0 compFlag compMethod language\0 translated\0 text
        let p = zero + 3;
        const langEnd = c.data.indexOf(0, p);
        if (langEnd < 0) continue;
        const transEnd = c.data.indexOf(0, langEnd + 1);
        if (transEnd < 0) continue;
        tags[field] = c.data.toString('utf8', transEnd + 1);
      }
    }
  }
  return tags;
}
function writePngMetadata(buf, metadata, clear) {
  const chunks = pngChunks(buf);
  if (!chunks) throw new Error('产物不是有效的 PNG，无法写入元数据。');
  const replaceKeys = new Set(Object.keys(metadata || {}).map((f) => PNG_TEXT_KEYS[f].toLowerCase()));
  const kept = chunks.filter((c) => {
    if (c.type === 'eXIf') return !clear;
    if (c.type !== 'tEXt' && c.type !== 'iTXt' && c.type !== 'zTXt') return true;
    if (clear) return false;
    const zero = c.data.indexOf(0);
    const key = zero >= 0 ? c.data.toString('latin1', 0, zero).toLowerCase() : '';
    return !replaceKeys.has(key);
  });
  const additions = [];
  for (const f of METADATA_FIELDS) {
    if (!metadata || metadata[f] == null) continue;
    const key = PNG_TEXT_KEYS[f];
    const value = Buffer.from(metadata[f], 'utf8');
    if (/^[\x00-\x7f]*$/.test(metadata[f])) {
      additions.push(pngChunk('tEXt', Buffer.concat([Buffer.from(`${key}\0`, 'latin1'), value])));
    } else {
      additions.push(pngChunk('iTXt', Buffer.concat([
        Buffer.from(`${key}\0`, 'latin1'), Buffer.from([0, 0, 0, 0]), value,
      ])));
    }
  }
  const iend = kept.findIndex((c) => c.type === 'IEND');
  const before = iend >= 0 ? kept.slice(0, iend) : kept;
  const after = iend >= 0 ? kept.slice(iend) : [];
  return Buffer.concat([
    buf.subarray(0, 8),
    ...before.map((c) => c.raw),
    ...additions,
    ...after.map((c) => c.raw),
  ]);
}

// JPEG segments: [marker, payload-without-length] until SOS.
function jpegSegments(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  const segs = [];
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) return null;
    const marker = buf[off + 1];
    if (marker === 0xda) { // SOS: rest is image data
      segs.push({ marker, raw: buf.subarray(off), data: null });
      return segs;
    }
    const len = buf.readUInt16BE(off + 2);
    if (len < 2 || off + 2 + len > buf.length) return null;
    segs.push({ marker, raw: buf.subarray(off, off + 2 + len), data: buf.subarray(off + 4, off + 2 + len) });
    off += 2 + len;
  }
  return segs;
}
const EXIF_TAGS = { title: 0x9c9b, comment: 0x9c9c, artist: 0x9c9d, album: 0x9c9f };
function buildExifSegment(metadata) {
  const entries = [];
  const ascii = (tag, value) => entries.push({ tag, type: 2, data: Buffer.from(`${value}\0`, 'latin1') });
  const xp = (tag, value) => entries.push({ tag, type: 1, data: Buffer.from(`${value}\0`, 'ucs2') });
  if (metadata.title) { ascii(0x010e, metadata.title.replace(/[^\x20-\x7e]/g, '?')); xp(EXIF_TAGS.title, metadata.title); }
  if (metadata.artist) { ascii(0x013b, metadata.artist.replace(/[^\x20-\x7e]/g, '?')); xp(EXIF_TAGS.artist, metadata.artist); }
  if (metadata.comment) xp(EXIF_TAGS.comment, metadata.comment);
  if (metadata.album) xp(EXIF_TAGS.album, metadata.album);
  if (metadata.date) {
    const m = metadata.date.match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
    const dt = m ? `${m[1]}:${m[2] || '01'}:${m[3] || '01'} 00:00:00` : metadata.date;
    ascii(0x0132, dt);
  }
  entries.sort((a, b) => a.tag - b.tag);
  const headerLen = 8;
  const ifdLen = 2 + entries.length * 12 + 4;
  let dataOff = headerLen + ifdLen;
  const dataParts = [];
  const ifd = Buffer.alloc(ifdLen);
  ifd.writeUInt16LE(entries.length, 0);
  entries.forEach((e, i) => {
    const o = 2 + i * 12;
    ifd.writeUInt16LE(e.tag, o);
    ifd.writeUInt16LE(e.type, o + 2);
    ifd.writeUInt32LE(e.data.length, o + 4);
    if (e.data.length <= 4) {
      e.data.copy(ifd, o + 8);
    } else {
      if (dataOff % 2) { dataParts.push(Buffer.from([0])); dataOff += 1; }
      ifd.writeUInt32LE(dataOff, o + 8);
      dataParts.push(e.data);
      dataOff += e.data.length;
    }
  });
  const tiff = Buffer.concat([
    Buffer.from('II*\0', 'latin1'),
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(headerLen, 0); return b; })(),
    ifd,
    ...dataParts,
  ]);
  const payload = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const seg = Buffer.alloc(4 + payload.length);
  seg[0] = 0xff; seg[1] = 0xe1;
  seg.writeUInt16BE(payload.length + 2, 2);
  payload.copy(seg, 4);
  return seg;
}
function parseJpegMetadata(buf) {
  const segs = jpegSegments(buf);
  if (!segs) return {};
  const tags = {};
  for (const s of segs) {
    if (s.marker !== 0xe1 || !s.data || s.data.toString('latin1', 0, 6) !== 'Exif\0\0') continue;
    const tiff = s.data.subarray(6);
    if (tiff.length < 8) continue;
    const le = tiff.toString('latin1', 0, 2) === 'II';
    const u16 = (o) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
    const u32 = (o) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
    const ifdOff = u32(4);
    if (ifdOff + 2 > tiff.length) continue;
    const count = u16(ifdOff);
    for (let i = 0; i < count; i++) {
      const o = ifdOff + 2 + i * 12;
      if (o + 12 > tiff.length) break;
      const tag = u16(o);
      const type = u16(o + 2);
      const n = u32(o + 4);
      const valueOff = n <= 4 ? o + 8 : u32(o + 8);
      if (valueOff + n > tiff.length) continue;
      const raw = tiff.subarray(valueOff, valueOff + n);
      const field = Object.entries(EXIF_TAGS).find(([, t]) => t === tag)?.[0];
      if (field) tags[field] = raw.toString('ucs2').replace(/\0+$/, '');
      else if (tag === 0x0132) tags.date = raw.toString('latin1').replace(/\0+$/, '');
      else if (tag === 0x010e && !tags.title) tags.title = raw.toString('latin1').replace(/\0+$/, '');
      else if (tag === 0x013b && !tags.artist) tags.artist = raw.toString('latin1').replace(/\0+$/, '');
      void type;
    }
  }
  return tags;
}
function writeJpegMetadata(buf, metadata, clear) {
  const segs = jpegSegments(buf);
  if (!segs) throw new Error('产物不是有效的 JPG，无法写入元数据。');
  const kept = segs.filter((s) => {
    if (s.marker === 0xfe) return !clear; // COM
    if (s.marker === 0xe1 && s.data && s.data.toString('latin1', 0, 6) === 'Exif\0\0') return false;
    return true;
  });
  const parts = [buf.subarray(0, 2)];
  let inserted = false;
  const exif = metadata && Object.keys(metadata).length ? buildExifSegment(metadata) : null;
  for (const s of kept) {
    // EXIF goes right after the JFIF APP0 segment when present.
    if (exif && !inserted && s.marker !== 0xe0) { parts.push(exif); inserted = true; }
    parts.push(s.raw);
  }
  if (exif && !inserted) parts.splice(1, 0, exif);
  return Buffer.concat(parts);
}

export async function parseImageMetadata(file) {
  const buf = await fs.readFile(file);
  const ext = extOf(file);
  if (ext === 'png') return parsePngMetadata(buf);
  if (ext === 'jpg' || ext === 'jpeg') return parseJpegMetadata(buf);
  return {};
}

export async function writeImageMetadata(file, metadata, clear) {
  const buf = await fs.readFile(file);
  const ext = extOf(file);
  let out;
  if (ext === 'png') out = writePngMetadata(buf, metadata, clear);
  else if (ext === 'jpg' || ext === 'jpeg') out = writeJpegMetadata(buf, metadata, clear);
  else return false;
  await fs.writeFile(file, out);
  return true;
}

// Compare expected metadata against probed/parsed tags. Date compares
// by its date part so EXIF "2026:12:28 00:00:00" matches "2026-12-28".
export function metadataMismatches(expected, actualTags) {
  const bad = [];
  const norm = (f, v) => {
    const s = String(v == null ? '' : v).trim();
    if (f === 'date') return s.replace(/[:]/g, '-').slice(0, 10);
    return s;
  };
  for (const f of METADATA_FIELDS) {
    if (!expected || expected[f] == null) continue;
    if (norm(f, actualTags && actualTags[f]) !== norm(f, expected[f])) bad.push(f);
  }
  return bad;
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
    return '转换已取消，未完成产物已清理，源文件未作任何修改。';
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
    return '无权限写入输出位置。请确认输出文件夹可写，且文件未被占用或设置为只读；亦可更换输出目录。';
  }
  if (/matches no streams|stream map .* matches no/.test(s)) {
    return '该视频不包含字幕轨（或指定的字幕轨序号不存在），无法抽取字幕。请确认源文件包含内嵌字幕，或更换 subtitleTrack 序号后重试。';
  }
  if (/no such filter|filter .* not found/.test(s) && /drawtext|subtitles|ass/.test(s)) {
    return '本机这个 ffmpeg 缺少水印/字幕需要的滤镜（drawtext/subtitles，依赖 libfreetype/libass），所以做不了。可以装功能更全的 ffmpeg（如 gyan.dev 的 full 版）后重启 DSH。' + tail();
  }
  if (/cannot find a valid font|fontfile|error loading.*font|no font/.test(s)) {
    return '文字水印找不到可用字体。请用 fontFile 参数指定字体文件，如 Windows 的 C:\\Windows\\Fonts\\msyh.ttc（微软雅黑）。' + tail();
  }
  if (/unable to open.*\.(srt|ass)|error opening.*subtitle|failed to load.*subtitle|could not open.*subtitle/.test(s)) {
    return '字幕文件打不开：确认 subtitleFile 路径正确、文件是有效的 .srt/.ass 字幕，再重试。' + tail();
  }
  if (/unknown encoder|encoder .* not found|codec .* not found.*encod/.test(s)) {
    return `本机这个 ffmpeg 缺少转${target || '目标格式'}需要的编码器，所以转不了。可以换一个目标格式，或装编码器更全的 ffmpeg（如 gyan.dev 的 full 版）后重启 DSH。${tail()}`;
  }
  if (/encrypted|drm|decryption|protected content|content protection/.test(s)) {
    return '这个文件带加密/DRM 保护，ffmpeg 无法读取，也就无法转换。这类文件只能用它原本的播放器打开。';
  }
  if (/unknown decoder|decoder .* not found|unsupported codec|codec not currently supported|could not find codec parameters|no decoder found/.test(s)) {
    return '无法识别该文件中的编码，本机 ffmpeg 无法解码。建议先确认文件可正常播放，或更换 ffmpeg 构建后重试。' + tail();
  }
  if (/no such file or directory|does not exist|enoent/.test(s)) {
    return '找不到输入文件，它可能已被移动或删除。确认路径正确后再重试。';
  }
  if (/moov atom not found|invalid data found|invalid argument|error opening input|invalid input|header damaged|corrupt/.test(s)) {
    return `这个文件无法读取，可能已经损坏，或者它其实不是真正的${target || '媒体'}文件（只是改了扩展名）。请更换可正常打开的源文件后重试。`;
  }
  if (/输出文件为空|output.*empty/.test(s)) {
    return '转换未生成任何内容，源文件可能已损坏。未完成产物已清理，请更换可正常打开的源文件后重试。';
  }
  if (/无法被 ffprobe 读取|验收(?:没|未)通过.*无法读取/.test(s)) {
    return '产物验收未通过：转换生成的文件无法读取，已清理且不予交付。源文件可能已损坏，请更换源文件后重试。';
  }
  if (/输出时长异常|时长.*差太多/.test(s)) {
    return `产物验收未通过：产物时长与源文件相差过大${context.detail ? `（${context.detail}）` : ''}，源文件可能已损坏或在转换中途被截断。未完成产物已清理。`;
  }
  if (!raw.trim()) {
    return context.code != null && context.code !== 0
      ? `转换失败（ffmpeg 退出码 ${context.code}），无更多信息。建议先通过预检确认该文件，或更换目标格式后重试。`
      : '转换失败，无更多信息。建议先通过预检确认该文件，或更换目标格式后重试。';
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
// Priority (v0.10.0): explicit user path > explicit env vars > system
// locations + PATH > the plugin's own downloaded copy. A working system
// ffmpeg therefore always wins and the panel never offers a duplicate
// download. Each candidate carries its source so check can report it:
// explicit | environment | system | bundled-download.
export function ffmpegCandidateEntries(kind /* 'ffmpeg' | 'ffprobe' */, opts = {}) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const exe = platform === 'win32' ? `${kind}.exe` : kind;
  const list = [];
  const push = (p, source) => {
    if (p && !list.some((e) => e.path === p)) list.push({ path: p, source });
  };
  if (opts.explicitPath) {
    // explicitPath may point at ffmpeg; derive the sibling for ffprobe.
    if (kind === 'ffmpeg') push(opts.explicitPath, 'explicit');
    else push(path.join(path.dirname(opts.explicitPath), exe), 'explicit');
  }
  if (opts.ignoreSystemFfmpeg) {
    // Panel "模拟未安装" test switch: pretend no system ffmpeg exists so
    // the one-click install flow can be tested without touching the real
    // install. Only the downloaded copy (if any) is visible.
    push(downloadedBinaryPath(kind, env, platform), 'bundled-download');
    return list;
  }
  const envVar = kind === 'ffmpeg' ? env.FFMPEG_PATH : env.FFPROBE_PATH;
  if (envVar) push(envVar, 'environment');
  if (env.DSH_FFMPEG_PATH && kind === 'ffmpeg') push(env.DSH_FFMPEG_PATH, 'environment');
  if (env.DSH_FFMPEG_DIR) push(path.join(env.DSH_FFMPEG_DIR, exe), 'environment');
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (home) {
    // DSH desktop bundled locations (documented for sibling plugins; probed, not assumed).
    push(path.join(home, '.dsh', 'tools', 'ffmpeg', 'bin', exe), 'system');
    push(path.join(home, '.dsh', 'bin', exe), 'system');
  }
  if (platform === 'win32') {
    push(path.join('C:\\ffmpeg\\bin', exe), 'system');
    if (env.LOCALAPPDATA) push(path.join(env.LOCALAPPDATA, 'imageio_ffmpeg', 'binaries', exe), 'system');
    if (env.ProgramFiles) push(path.join(env.ProgramFiles, 'ffmpeg', 'bin', exe), 'system');
  } else {
    push(path.join('/opt/homebrew/bin', exe), 'system');
    push(path.join('/usr/local/bin', exe), 'system');
    push(path.join('/usr/bin', exe), 'system');
  }
  push(exe, 'system'); // PATH lookup
  // Plugin-downloaded copy last: system installs always win.
  push(downloadedBinaryPath(kind, env, platform), 'bundled-download');
  return list;
}

export function ffmpegCandidates(kind, opts = {}) {
  return ffmpegCandidateEntries(kind, opts).map((e) => e.path);
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function findBinary(kind, opts = {}) {
  const runner = opts.runner || defaultRunner;
  for (const cand of ffmpegCandidateEntries(kind, opts)) {
    const isBareName = !cand.path.includes('/') && !cand.path.includes('\\');
    if (!isBareName && !(await exists(cand.path))) continue;
    const r = await runner(cand.path, ['-version'], { timeoutMs: 10000 });
    if (r.code === 0) {
      const firstLine = (r.stdout || r.stderr).split('\n')[0].trim();
      return { path: cand.path, version: firstLine, source: cand.source };
    }
  }
  return { path: '', version: '', source: 'none' };
}

export async function listFilters(ffmpegPath, runner = defaultRunner) {
  if (!ffmpegPath) return new Set();
  const r = await runner(ffmpegPath, ['-hide_banner', '-filters'], { timeoutMs: 15000 });
  const set = new Set();
  for (const line of (r.stdout || '').split('\n')) {
    const m = line.match(/^\s[TSC.]{2,3}\s+(\S+)\s+\S+->/);
    if (m) set.add(m[1]);
  }
  return set;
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

const hardwareProbeCache = new Map();
// Persistent hardware-probe cache (v0.11.0): probing each candidate with a
// one-frame encode on every panel open is wasteful. Results are stored in
// the plugin data dir keyed by ffmpeg path + file mtime/size + encoder, so
// replacing/upgrading ffmpeg invalidates automatically. Any cache failure
// is silent and falls back to probing.
let hardwareProbeFileCache = null;
async function loadHardwareProbeFileCache(opts = {}) {
  if (hardwareProbeFileCache) return hardwareProbeFileCache;
  hardwareProbeFileCache = {};
  try {
    const dir = opts.cacheDir || pluginDataDir(opts.env || process.env, opts.platform || process.platform);
    const raw = await fs.readFile(path.join(dir, 'hardware-probe-cache.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') hardwareProbeFileCache = parsed;
  } catch { /* no cache yet */ }
  return hardwareProbeFileCache;
}
async function saveHardwareProbeFileCache(opts = {}) {
  try {
    const dir = opts.cacheDir || pluginDataDir(opts.env || process.env, opts.platform || process.platform);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, 'hardware-probe-cache.json'),
      JSON.stringify(hardwareProbeFileCache || {}, null, 2));
  } catch { /* cache is best-effort */ }
}
export function clearEnvironmentCacheForTests() {
  hardwareProbeCache.clear();
  hardwareProbeFileCache = null;
  environmentCache.clear();
}

export async function probeHardwareEncoders(ffmpegPath, encoders, runner = defaultRunner, platform = process.platform, cacheOpts = {}) {
  if (!ffmpegPath) return [];
  const candidates = (HARDWARE_ENCODERS[platform] || HARDWARE_ENCODERS.linux)
    .filter((encoder) => encoders.has(encoder));
  const verified = [];
  let stamp = '';
  try { const st = await fs.stat(ffmpegPath); stamp = `${st.mtimeMs}|${st.size}`; } catch { /* bare name */ }
  const fileCache = cacheOpts.noCache ? {} : await loadHardwareProbeFileCache({ ...cacheOpts, platform });
  let fileCacheDirty = false;
  for (const encoder of candidates) {
    const key = `${ffmpegPath}|${stamp}|${encoder}`;
    if (!hardwareProbeCache.has(key) && typeof fileCache[key] === 'boolean') {
      hardwareProbeCache.set(key, Promise.resolve(fileCache[key]));
    }
    if (!hardwareProbeCache.has(key)) {
      hardwareProbeCache.set(key, (async () => {
        try {
          const pixFmt = encoder.endsWith('_qsv') ? 'nv12' : 'yuv420p';
          const r = await runner(ffmpegPath, [
            '-hide_banner', '-nostdin', '-loglevel', 'error',
            '-f', 'lavfi', '-i', 'color=black:s=128x72:r=1',
            '-frames:v', '1', '-c:v', encoder, '-pix_fmt', pixFmt,
            '-f', 'null', '-',
          ], { timeoutMs: 15000 });
          return r.code === 0;
        } catch {
          return false;
        }
      })());
    }
    const ok = await hardwareProbeCache.get(key);
    if (!cacheOpts.noCache && fileCache[key] !== ok) { fileCache[key] = ok; fileCacheDirty = true; }
    if (ok) verified.push(encoder);
  }
  if (fileCacheDirty) await saveHardwareProbeFileCache({ ...cacheOpts, platform });
  return verified;
}

export function supportedTargets(encoders) {
  const pick = (targets) => targets.filter((t) => (TARGET_ENCODERS[t] || []).some((e) => encoders.has(e)));
  return {
    image: pick(IMAGE_TARGETS),
    audio: pick(AUDIO_TARGETS),
    video: [...pick(VIDEO_TARGETS).map((t) => (t === 'srt' ? 'srt（抽字幕）' : t)),
      ...pick(AUDIO_TARGETS).map((t) => `${t}（抽音频）`)],
  };
}

const environmentCache = new Map();
const ENVIRONMENT_CACHE_TTL_MS = 60_000;
export async function checkEnvironment(opts = {}) {
  const runner = opts.runner || defaultRunner;
  const cacheable = !opts.noCache && runner === defaultRunner;
  const cacheKey = JSON.stringify({
    explicitPath: opts.explicitPath || '', platform: opts.platform || process.platform,
    ignoreSystemFfmpeg: Boolean(opts.ignoreSystemFfmpeg),
    path: (opts.env || process.env).PATH || (opts.env || process.env).Path || '',
  });
  if (cacheable) {
    const hit = environmentCache.get(cacheKey);
    if (hit && Date.now() - hit.at < ENVIRONMENT_CACHE_TTL_MS) return hit.value;
  }
  const result = await checkEnvironmentUncached(opts, runner);
  if (cacheable) environmentCache.set(cacheKey, { at: Date.now(), value: result });
  return result;
}
async function checkEnvironmentUncached(opts, runner) {
  const ff = await findBinary('ffmpeg', { ...opts, runner });
  const fp = await findBinary('ffprobe', { ...opts, runner });
  const encoders = ff.path ? await listEncoders(ff.path, runner) : new Set();
  const filters = ff.path ? await listFilters(ff.path, runner) : new Set();
  const platformForHardware = opts.platform || process.platform;
  const hardwareEncoders = ff.path
    ? await probeHardwareEncoders(ff.path, encoders, runner, platformForHardware, opts)
    : [];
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
      ? `未找到 ffmpeg。可以在格式转换面板环境区点「一键安装 ffmpeg」，插件会下载官方构建（约 ${Math.round(FFMPEG_DOWNLOAD.sizeBytes / 1024 / 1024)} MB，校验后装到插件自己的数据目录，不改系统 PATH、不用管理员权限）；也可以手动用 winget install Gyan.FFmpeg 安装，或从 gyan.dev 下载后把 bin 目录加入 PATH，装好后重启 DSH 再检查。`
      : platform === 'darwin'
        ? '未找到 ffmpeg。macOS 可用 brew install ffmpeg 安装，装好后重启 DSH 再检查。'
        : '未找到 ffmpeg。请用系统包管理器安装 ffmpeg（如 apt install ffmpeg），装好后重启 DSH 再检查。';
  return {
    ffmpegFound: Boolean(ff.path),
    ffmpegPath: ff.path,
    ffmpegVersion: ff.version,
    ffmpegSource: ff.source || 'none',
    ffprobeFound: Boolean(fp.path),
    ffprobePath: fp.path,
    ffprobeVersion: fp.version,
    ffprobeSource: fp.source || 'none',
    // One-click install is offered only on Windows when no ffmpeg was
    // found at all (a system ffmpeg never triggers a duplicate download).
    ffmpegInstallAvailable: platform === 'win32' && !ff.path,
    ffmpegDownloadDir: downloadedFfmpegDir(opts.env || process.env, platform),
    ffmpegDownloadVersion: FFMPEG_DOWNLOAD.version,
    ffmpegDownloadSizeMb: Math.round(FFMPEG_DOWNLOAD.sizeBytes / 1024 / 1024),
    platform,
    supportedImage: supported.image,
    supportedAudio: supported.audio,
    supportedVideo: supported.video,
    missingTargets: ff.path ? missing : [],
    hardwareAccelerationSupported: hardwareEncoders.length > 0,
    hardwareEncoders,
    hardwareEncoder: hardwareEncoderForTarget(hardwareEncoders, 'mp4')
      || hardwareEncoderForTarget(hardwareEncoders, 'webm'),
    watermarkSupported: filters.has('drawtext') && filters.has('overlay'),
    watermarkFont: (await findFontFile({ platform, env: opts.env })).path,
    burnSubtitleSupported: filters.has('subtitles'),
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
    const attachedPic = streams.find((s) => s.codec_type === 'video' && s.disposition && s.disposition.attached_pic);
    const a = streams.find((s) => s.codec_type === 'audio');
    const subs = streams.filter((s) => s.codec_type === 'subtitle');
    const tags = {};
    const mergeTags = (t) => {
      for (const [k, val] of Object.entries(t || {})) tags[k.toLowerCase()] = String(val);
    };
    for (const s of streams) mergeTags(s.tags);
    mergeTags(j.format && j.format.tags);
    const parseRate = (s) => {
      const m = String(s || '').match(/^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/);
      if (!m || Number(m[2]) === 0) return 0;
      const n = Number(m[1]) / Number(m[2]);
      return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
    };
    return {
      durationSec: Number(j.format && j.format.duration) || 0,
      videoCodec: v ? v.codec_name : '',
      audioCodec: a ? a.codec_name : '',
      width: v ? Number(v.width) || 0 : 0,
      height: v ? Number(v.height) || 0 : 0,
      fps: v ? (parseRate(v.avg_frame_rate) || parseRate(v.r_frame_rate)) : 0,
      hasVideo: Boolean(v),
      hasAudio: Boolean(a),
      subtitleCount: subs.length,
      subtitleCodecs: subs.map((s) => s.codec_name || ''),
      formatName: (j.format && j.format.format_name) || '',
      sizeBytes: Number(j.format && j.format.size) || 0,
      bitRate: Number(j.format && j.format.bit_rate) || 0,
      sampleRate: a ? Number(a.sample_rate) || 0 : 0,
      channels: a ? Number(a.channels) || 0 : 0,
      attachedPic: Boolean(attachedPic),
      tags,
    };
  } catch { return null; }
}


// Per-file output filename (v0.14.0): a plain file name, never a path.
// A trailing extension is stripped (the target format decides it), so
// "旅行-均衡" and "旅行-均衡.webm" mean the same stem. Multi-tier runs
// append the tier suffix after this stem; rename-on-collision still
// applies, so a custom name can never overwrite an existing file.
export function normalizeOutputName(value) {
  if (value === undefined || value === null || value === '') return '';
  const raw = String(value).trim();
  if (!raw) return '';
  if (/[\\/]/.test(raw) || raw.includes('\0')) {
    throw new Error('输出文件名 outputName 只能填文件名、不能带文件夹路径，如填「旅行-均衡」；放哪个文件夹请用 outputDir。');
  }
  if (/[:*?"<>|]/.test(raw) || /[\x00-\x1f]/.test(raw)) {
    throw new Error('输出文件名 outputName 里有 Windows 不允许的字符（: * ? " < > |），请改个名字。');
  }
  const stem = raw.replace(/\.[^.]+$/, '').trim();
  if (!stem || stem === '.' || stem === '..') {
    throw new Error('输出文件名 outputName 不能为空，也不能只有扩展名，请填一个名字，如「旅行-均衡」。');
  }
  if (stem.length > 200) throw new Error('输出文件名 outputName 长度超出限制，上限为 200 个字符。');
  return stem;
}

const DOCUMENT_INPUTS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'rtf', 'txt', 'md', 'csv', 'epub', 'mobi', 'pages', 'numbers', 'key',
]);

// Probe every added file's actual contents (v0.14.0): folders expand,
// then each file is stat'ed and ffprobed so the panel can show real
// type/codecs/resolution/duration/size and mark damaged, unsupported
// and document files before any settings are chosen. Extension alone
// never decides canConvert when ffprobe is available; without ffprobe
// it degrades to extension classification and says so (degraded:true).
// Only fields that actually apply to the kind are reported (v0.14.7):
// ffprobe describes a JPEG as a video stream with fps/duration, but an
// image has no duration or frame rate to show the user.
export function shapeProbeForKind(probe, kind) {
  if (!probe) return null;
  const shaped = { ...probe };
  if (kind === 'image') {
    shaped.durationSec = 0; shaped.fps = 0; shaped.audioCodec = '';
    shaped.sampleRate = 0; shaped.channels = 0; shaped.subtitleCount = 0;
  } else if (kind === 'audio') {
    shaped.videoCodec = ''; shaped.width = 0; shaped.height = 0;
    shaped.fps = 0; shaped.subtitleCount = 0;
  }
  return shaped;
}

export async function probeInputs(args = {}, deps = {}) {
  const runner = deps.runner || defaultRunner;
  const inputs = Array.isArray(args.inputs) ? args.inputs : [];
  if (!inputs.length) throw new Error('inputs 不能为空：请给至少一个文件或文件夹路径。');
  const { files, problems } = await expandInputs(inputs, Boolean(args.recursive), []);
  const ffprobePath = deps.ffprobePath || '';
  const probes = new Map();
  if (ffprobePath && files.length) {
    let idx = 0;
    const workers = Array.from({ length: Math.min(8, files.length) }, async () => {
      while (idx < files.length) {
        const f = files[idx++];
        probes.set(f, await probeFile(ffprobePath, f, runner, deps.signal));
      }
    });
    await Promise.all(workers);
  }
  const entries = [];
  for (const prob of problems) {
    entries.push({
      input: prob.input, name: path.basename(prob.input), kind: '', ext: extOf(prob.input),
      sizeBytes: -1, canConvert: false,
      status: prob.status === 'missing' ? 'missing' : 'unsupported',
      reason: prob.reason, targets: [], probe: null, degraded: !ffprobePath,
    });
  }
  for (const file of files) {
    let sizeBytes = -1;
    try { sizeBytes = (await fs.stat(file)).size; } catch { /* missing handled below */ }
    const ext = extOf(file);
    const extKind = classifyByExtension(file);
    const probe = ffprobePath ? (probes.get(file) || null) : null;
    const base = {
      input: file, name: path.basename(file), ext, sizeBytes,
      probe: probe ? {
        durationSec: probe.durationSec, videoCodec: probe.videoCodec,
        audioCodec: probe.audioCodec, width: probe.width, height: probe.height,
        fps: probe.fps, sampleRate: probe.sampleRate || 0,
        channels: probe.channels || 0, subtitleCount: probe.subtitleCount,
        formatName: probe.formatName || '', bitRate: probe.bitRate || 0,
      } : null,
      degraded: !ffprobePath,
    };
    if (DOCUMENT_INPUTS.has(ext)) {
      entries.push({ ...base, kind: 'document', canConvert: false, status: 'document', targets: [],
        reason: '文档转换暂不支持，之后会做；该文件将被跳过，不影响其他文件。' });
      continue;
    }
    if (!ffprobePath) {
      entries.push(extKind
        ? { ...base, kind: extKind, canConvert: true, status: 'ready', targets: allowedTargets(extKind), reason: '' }
        : { ...base, kind: '', canConvert: false, status: 'unsupported', targets: [],
            reason: `不支持的输入格式 .${ext}（这不是图片、音频或视频文件）` });
      continue;
    }
    const hasStreams = Boolean(probe && (probe.hasVideo || probe.hasAudio));
    if (!hasStreams) {
      entries.push(extKind
        ? { ...base, kind: extKind, canConvert: false, status: 'damaged', targets: [],
            reason: '文件已损坏或不是有效媒体文件，读不出内容；请更换可正常打开的源文件后重试。该文件将被跳过。' }
        : { ...base, kind: '', canConvert: false, status: 'unsupported', targets: [],
            reason: `不支持的输入格式 .${ext}（这不是图片、音频或视频文件）` });
      continue;
    }
    // Actual streams decide the kind; extension is only a tie-breaker
    // (e.g. an image container with one video stream stays an image).
    let kind = extKind;
    if (!kind) kind = probe.hasVideo && probe.durationSec > 0.5 ? 'video' : probe.hasAudio ? 'audio' : 'image';
    if (kind === 'audio' && probe.hasVideo && !probe.attachedPic && probe.durationSec > 0.5) kind = 'video';
    if (kind === 'video' && !probe.hasVideo && probe.hasAudio) kind = 'audio';
    let targets = allowedTargets(kind);
    if (kind === 'video' && !probe.subtitleCount) targets = targets.filter((t) => t !== 'srt');
    entries.push({ ...base, probe: shapeProbeForKind(base.probe, kind), kind, canConvert: true, status: 'ready', targets, reason: '' });
  }
  return {
    ok: entries.some((e) => e.canConvert),
    total: entries.length,
    ready: entries.filter((e) => e.canConvert).length,
    skipped: entries.filter((e) => !e.canConvert).length,
    ffprobeAvailable: Boolean(ffprobePath),
    files: entries,
  };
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
// Quality presets tuned from the v0.11.0 benchmark (BENCHMARK-v0.11.0.md):
// synthetic image/video/audio, three tiers x main formats, size/time/
// PSNR/SSIM measured before changing anything. Old presets had zero tier
// gap in four places (png identical, opus high=balanced, mp4/webm audio
// high=balanced), vp9 without deadline took 13-19x realtime, avif without
// cpu-used timed out >180s, and opus nominal bitrate overshot badly
// without constrained VBR. Audio-only targets use VBR quality (smaller
// and better SNR than CBR in the benchmark); audio inside video stays
// CBR for seek/player compatibility. A manually specified
// audioBitrateKbps always wins and uses CBR/constrained semantics.
export const PRESETS = {
  high: {
    crf: 17, x264Preset: 'slow', jpgQ: 2, webpQ: 92, webpMethod: 6, pngLevel: 6,
    avifCrf: 22, vp9Crf: 26, vp9CpuUsed: 2,
    mp3Q: 0, aacQ: 2, opusKbps: 160, vorbisQ: 6, audioKbps: 256,
    videoAudioKbps: 160, webmAudioKbps: 128,
    gifColors: 256, aviQ: 2, wmvKbps: 4000, flacLevel: 5,
  },
  balanced: {
    crf: 22, x264Preset: 'medium', jpgQ: 5, webpQ: 80, webpMethod: 6, pngLevel: 6,
    avifCrf: 30, vp9Crf: 33, vp9CpuUsed: 3,
    mp3Q: 2, aacQ: 1, opusKbps: 128, vorbisQ: 4, audioKbps: 192,
    videoAudioKbps: 128, webmAudioKbps: 96,
    gifColors: 192, aviQ: 4, wmvKbps: 2000, flacLevel: 8,
  },
  small: {
    crf: 27, x264Preset: 'veryfast', jpgQ: 10, webpQ: 60, webpMethod: 4, pngLevel: 9,
    avifCrf: 40, vp9Crf: 42, vp9CpuUsed: 4,
    mp3Q: 5, aacQ: 0.5, opusKbps: 64, vorbisQ: 2, audioKbps: 128,
    videoAudioKbps: 96, webmAudioKbps: 64,
    gifColors: 128, aviQ: 8, wmvKbps: 1000, flacLevel: 12,
  },
};

// Visual filter chain for rotate/fps/resize. `even` forces even
// dimensions (required by yuv420 video encoders); still images and GIF
// keep exact dimensions. Order: rotate first so width/height refer to
// the rotated picture, then fps (cheaper before scaling), then scale.
export function visualFilterChain(edit, { even = true, fallbackEvenScale = false } = {}) {
  const chain = [];
  if (!hasEdit(edit)) {
    return fallbackEvenScale ? ['scale=trunc(iw/2)*2:trunc(ih/2)*2'] : chain;
  }
  if (edit.rotate === 90) chain.push('transpose=1');
  else if (edit.rotate === 270) chain.push('transpose=2');
  else if (edit.rotate === 180) chain.push('hflip', 'vflip');
  if (edit.fps) chain.push(`fps=${edit.fps}`);
  const dim = even ? -2 : -1;
  if (edit.scale) {
    chain.push(even
      ? `scale='max(2,round(iw*${edit.scale}/2)*2)':'max(2,round(ih*${edit.scale}/2)*2)':flags=lanczos`
      : `scale='max(2,round(iw*${edit.scale}))':'max(2,round(ih*${edit.scale}))':flags=lanczos`);
  } else if (edit.width && edit.height) {
    // Fit inside the box, keep aspect ratio, never upscale past original.
    chain.push(`scale='min(${edit.width},iw)':'min(${edit.height},ih)':force_original_aspect_ratio=decrease:flags=lanczos`);
    if (even) chain.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  } else if (edit.width) {
    chain.push(`scale=${even ? Math.floor(edit.width / 2) * 2 : edit.width}:${dim}:flags=lanczos`);
  } else if (edit.height) {
    chain.push(`scale=${dim}:${even ? Math.floor(edit.height / 2) * 2 : edit.height}:flags=lanczos`);
  } else if (fallbackEvenScale) {
    chain.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
  }
  return chain;
}

// Visual pipeline: rotate/fps/resize first, then burned subtitles
// (sized to the final frame), then image watermark, then text
// watermark on top. Returns either a simple -vf chain or a
// filter_complex graph ending at label [v] (image watermark needs a
// second input, input index 1).
export function visualPipeline(edit, extras, { even = true, fallbackEvenScale = false, trimStart = 0, baseChain = null } = {}) {
  const chain = baseChain || visualFilterChain(edit, { even, fallbackEvenScale });
  const post = [];
  if (extras && extras.subtitleFile) {
    // Input seeking resets timestamps to 0, but subtitle cues use the
    // original timeline: shift pts up by the trim start for the
    // subtitles filter, then shift back.
    if (trimStart > 0) post.push(`setpts=PTS+${trimStart}/TB`);
    post.push(subtitlesFilter(extras));
    if (trimStart > 0) post.push('setpts=PTS-STARTPTS');
  }
  if (extras && extras.watermarkText) post.push(drawtextFilter(extras));
  if (!extras || !extras.watermarkImage) {
    return { complex: false, chain: [...chain, ...post] };
  }
  const pos = extras.watermarkPosition || 'bottom-right';
  const { x, y } = watermarkXY(pos, 'main_w', 'main_h', 'overlay_w', 'overlay_h');
  const scale = extras.watermarkScale || 0.2;
  const opacity = extras.watermarkOpacity != null ? extras.watermarkOpacity : 0.9;
  // scale2ref naming is counter-intuitive: in_w/in_h are the reference
  // (main picture) size, main_w/main_h are the watermark image itself.
  // Verified on real ffmpeg: w='main_w*0.2' shrinks the logo to 20% of
  // its own width instead of 20% of the picture width.
  const graph = [
    `[0:v]${chain.length ? chain.join(',') : 'null'}[base]`,
    `[1:v][base]scale2ref=w='in_w*${scale}':h='in_w*${scale}*main_h/main_w'[wm][base2]`,
    `[wm]format=rgba,colorchannelmixer=aa=${opacity}[wm2]`,
    `[base2][wm2]overlay=x=${x}:y=${y}${post.length ? `,${post.join(',')}` : ''}[v]`,
  ].join(';');
  return { complex: true, graph };
}

export function buildFfmpegArgs(o) {
  const { input, output, kind, target, copy } = o;
  const edit = hasEdit(o.edit) ? o.edit : null;
  const extras = hasExtras(o.extras) ? o.extras : null;
  const preset = PRESETS[o.quality] || PRESETS.balanced;
  const args = ['-hide_banner', '-nostdin', '-nostats', '-progress', 'pipe:1', '-y'];
  // Trim: fast input seek (frame-accurate because we always re-encode
  // when editing) plus an output duration cap.
  const trimStart = edit && edit.trimStart ? edit.trimStart : 0;
  const trimDur = edit
    ? (edit.trimDuration != null ? edit.trimDuration
      : edit.trimEnd != null ? edit.trimEnd - trimStart : 0)
    : 0;
  if (trimStart > 0) args.push('-ss', String(trimStart));
  args.push('-i', input);
  if (extras && extras.watermarkImage) args.push('-i', extras.watermarkImage);
  if (trimDur > 0) args.push('-t', String(trimDur));
  if (extras && extras.extractSubtitle) {
    args.push('-map', `0:s:${extras.subtitleTrack || 0}`, '-c:s', 'srt', output);
    return args;
  }
  if (copy) {
    args.push('-map', '0:v?', '-map', '0:a?', '-c', 'copy', ...metadataArgs(extras));
    if (target === 'mp4' || target === 'mov') args.push('-movflags', '+faststart');
    args.push(output);
    return args;
  }
  if (kind === 'image' && !VIDEO_TARGETS.includes(target)) {
    const pipe = visualPipeline(edit, extras, { even: false, trimStart });
    if (target === 'jpg') {
      // Flatten transparency onto white instead of black.
      const graph = pipe.complex
        ? `${pipe.graph};[v]split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay,format=yuvj420p`
        : `[0:v]${pipe.chain.length ? `${pipe.chain.join(',')},` : ''}split[a][b];[a]drawbox=c=white:t=fill[bg];[bg][b]overlay,format=yuvj420p`;
      args.push('-filter_complex', graph,
        '-frames:v', '1', '-q:v', String(o.imageQuality != null ? Math.max(2, Math.round(31 - o.imageQuality * 0.29)) : preset.jpgQ));
    } else {
      if (pipe.complex) args.push('-filter_complex', pipe.graph, '-map', '[v]');
      else if (pipe.chain.length) args.push('-vf', pipe.chain.join(','));
      if (target === 'webp') {
        args.push('-frames:v', '1', '-c:v', 'libwebp', '-quality', String(o.imageQuality ?? preset.webpQ), '-method', String(preset.webpMethod));
      } else if (target === 'avif') {
        args.push('-frames:v', '1', '-c:v', 'libaom-av1', '-crf', String(preset.avifCrf), '-b:v', '0', '-cpu-used', '6', '-still-picture', '1');
      } else if (target === 'png') {
        args.push('-frames:v', '1', '-compression_level', String(preset.pngLevel));
      } else {
        args.push('-frames:v', '1');
      }
    }
    args.push(...metadataArgs(extras), output);
    return args;
  }
  if (kind === 'audio' || (kind === 'video' && AUDIO_TARGETS.includes(target))) {
    args.push('-vn', ...metadataArgs(extras));
    const manualKbps = o.audioBitrateKbps || 0;
    const kbps = manualKbps || preset.audioKbps;
    switch (target) {
      case 'mp3':
        if (manualKbps) args.push('-c:a', 'libmp3lame', '-b:a', `${kbps}k`);
        else args.push('-c:a', 'libmp3lame', '-q:a', String(preset.mp3Q));
        break;
      case 'm4a': case 'aac':
        if (manualKbps) args.push('-c:a', 'aac', '-b:a', `${kbps}k`);
        else args.push('-c:a', 'aac', '-q:a', String(preset.aacQ));
        break;
      case 'ogg':
        if (manualKbps) args.push('-c:a', 'libvorbis', '-b:a', `${kbps}k`);
        else args.push('-c:a', 'libvorbis', '-q:a', String(preset.vorbisQ));
        break;
      case 'opus':
        args.push('-c:a', 'libopus', '-vbr', 'constrained',
          '-b:a', `${manualKbps ? Math.min(kbps, 192) : preset.opusKbps}k`);
        break;
      case 'flac': args.push('-c:a', 'flac', '-compression_level', String(preset.flacLevel)); break;
      case 'wav': args.push('-c:a', 'pcm_s16le'); break;
      case 'aiff': args.push('-c:a', 'pcm_s16be'); break;
      default: args.push('-c:a', 'aac', '-b:a', `${kbps}k`);
    }
    args.push(output);
    return args;
  }
  // video (or animated image -> video)
  if (target === 'gif') {
    // Edit fps/width win over the legacy gifFps/gifWidth parameters.
    const gifEdit = { ...(edit || {}) };
    if (!gifEdit.fps) gifEdit.fps = o.gifFps || 12;
    let baseChain;
    if (gifEdit.width || gifEdit.height || gifEdit.scale) {
      baseChain = visualFilterChain(gifEdit, { even: false });
    } else {
      const width = o.gifWidth || 640;
      const rotate = gifEdit.rotate ? visualFilterChain({ rotate: gifEdit.rotate }, { even: false }) : [];
      baseChain = [...rotate, `fps=${gifEdit.fps}`, `scale='min(${width},iw)':-1:flags=lanczos`];
    }
    const pipe = visualPipeline(gifEdit, extras, { even: false, trimStart, baseChain });
    const graph = pipe.complex
      ? `${pipe.graph};[v]split[s0][s1];[s0]palettegen=max_colors=${preset.gifColors}[p];[s1][p]paletteuse`
      : `[0:v]${pipe.chain.join(',')},split[s0][s1];[s0]palettegen=max_colors=${preset.gifColors}[p];[s1][p]paletteuse`;
    args.push('-filter_complex', graph, '-loop', '0', output);
    return args;
  }
  const crf = o.videoCrf ?? preset.crf;
  const kbps = o.audioBitrateKbps || preset.videoAudioKbps;
  const pipe = visualPipeline(edit, extras, { even: true, fallbackEvenScale: true, trimStart });
  args.push(...metadataArgs(extras));
  if (pipe.complex) args.push('-filter_complex', pipe.graph, '-map', '[v]', '-map', '0:a?');
  else args.push('-vf', pipe.chain.join(','));
  const hardwareEncoder = o.hardwareEncoder || '';
  switch (target) {
    case 'webm':
      if (hardwareEncoder === 'vp9_qsv') {
        args.push('-c:v', 'vp9_qsv', '-preset', preset.x264Preset,
          '-global_quality', String(preset.vp9Crf), '-pix_fmt', 'nv12',
          '-c:a', 'libopus', '-vbr', 'constrained', '-b:a', `${o.audioBitrateKbps ? Math.min(kbps, 160) : preset.webmAudioKbps}k`);
      } else {
        args.push('-c:v', 'libvpx-vp9', '-crf', String(preset.vp9Crf), '-b:v', '0',
          '-deadline', 'good', '-cpu-used', String(preset.vp9CpuUsed), '-row-mt', '1',
          '-c:a', 'libopus', '-vbr', 'constrained', '-b:a', `${o.audioBitrateKbps ? Math.min(kbps, 160) : preset.webmAudioKbps}k`);
      }
      break;
    case 'avi':
      args.push('-c:v', 'mpeg4', '-q:v', String(preset.aviQ), '-c:a', 'libmp3lame', '-b:a', `${kbps}k`);
      break;
    case 'wmv':
      args.push('-c:v', 'wmv2', '-b:v', `${preset.wmvKbps}k`, '-c:a', 'wmav2', '-b:a', `${kbps}k`);
      break;
    default: // mp4 mov mkv flv ts
      if (hardwareEncoder === 'h264_nvenc') {
        const nvencPreset = o.quality === 'high' ? 'p6' : o.quality === 'small' ? 'p4' : 'p5';
        args.push('-c:v', 'h264_nvenc', '-preset', nvencPreset,
          '-rc', 'vbr', '-cq', String(crf), '-b:v', '0',
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${kbps}k`);
      } else if (hardwareEncoder === 'h264_qsv') {
        args.push('-c:v', 'h264_qsv', '-preset', preset.x264Preset,
          '-global_quality', String(crf), '-pix_fmt', 'nv12',
          '-c:a', 'aac', '-b:a', `${kbps}k`);
      } else if (hardwareEncoder === 'h264_amf') {
        const amfQuality = o.quality === 'high' ? 'quality' : o.quality === 'small' ? 'speed' : 'balanced';
        args.push('-c:v', 'h264_amf', '-quality', amfQuality,
          '-rc', 'cqp', '-qp_i', String(crf), '-qp_p', String(crf),
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${kbps}k`);
      } else if (hardwareEncoder === 'h264_videotoolbox') {
        const vtQuality = o.quality === 'high' ? 65 : o.quality === 'small' ? 45 : 55;
        args.push('-c:v', 'h264_videotoolbox', '-q:v', String(vtQuality),
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${kbps}k`);
      } else {
        args.push('-c:v', 'libx264', '-preset', preset.x264Preset, '-crf', String(crf),
          '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', `${kbps}k`);
      }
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
  const perFileMap = validatePerFile(args);
  const perFileHasTarget = [...perFileMap.values()].some(({ override }) => override.targetFormat || override.target);
  if (!args.target && !args.imageTo && !args.audioTo && !args.videoTo && !perFileHasTarget) {
    throw new Error('请指定目标格式：target（统一）或 imageTo/audioTo/videoTo（按类型），也可以在 perFile 里逐文件给 targetFormat。只编辑不换格式时，把目标格式填成和源文件一样的即可，如 mp4 裁剪后还是 mp4。');
  }
  const edit = normalizeEdit(args); // batch-level illegal params error out
  const extras = normalizeExtras(args);
  normalizeQuality(args);
  const batchTiers = resolveQualityTiers(args);
  const tierLocale = qualityTierLocale(args);
  normalizeHardwareAcceleration(args);
  // Extras prerequisites (font / watermark image / subtitle file) are
  // resolved per effective settings and cached by path, so a per-file
  // watermark only fails that file.
  const fontCache = new Map();
  const fontFor = async (fileExtras) => {
    const key = fileExtras.fontFile || '';
    if (!fontCache.has(key)) {
      fontCache.set(key, await findFontFile({ explicitPath: fileExtras.fontFile, platform: deps.platform, env: deps.env }));
    }
    return fontCache.get(key);
  };
  const existsCache = new Map();
  const existsCached = async (filePath) => {
    if (!existsCache.has(filePath)) existsCache.set(filePath, await exists(filePath));
    return existsCache.get(filePath);
  };
  const excludeDirs = [];
  if (args.outputDir) {
    excludeDirs.push(path.resolve(String(args.outputDir)));
  } else if (args.recursive) {
    for (const raw of inputs) excludeDirs.push(path.join(path.resolve(String(raw)), 'converted'));
  }
  const { files, problems } = await expandInputs(inputs, Boolean(args.recursive), excludeDirs);
  const matchedPerFile = new Set();
  const settingsOf = (file) => {
    const resolved = resolveFileArgs(args, file, perFileMap);
    if (resolved.source === 'per-file') {
      matchedPerFile.add(process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file));
    }
    let qualityTiers = [];
    let hardwareAcceleration = '';
    try { qualityTiers = resolveQualityTiers(resolved.args); } catch { qualityTiers = []; }
    try { hardwareAcceleration = normalizeHardwareAcceleration(resolved.args); } catch { hardwareAcceleration = String(resolved.args.hardwareAcceleration || ''); }
    const quality = qualityTiers.length === 1
      ? qualityTiers[0]
      : qualityTiers.join('+') || String(resolved.args.quality || '');
    return { ...resolved, quality, qualityTiers, hardwareAcceleration };
  };
  // One plan item = one expected product. Multi-tier files expand to
  // one item per tier, each carrying its own qualityTier.
  const itemSettings = (st, tier = '') => ({
    settingsSource: st.source,
    quality: tier || st.quality,
    qualityTier: tier || (st.qualityTiers.length === 1 ? st.qualityTiers[0] : ''),
    qualityTiers: [...st.qualityTiers],
    hardwareAcceleration: st.hardwareAcceleration,
  });
  const items = problems.map((prob) => ({
    input: prob.input, kind: '', target: '', output: '', status: prob.status, method: '',
    reason: prob.reason, edits: '', ...itemSettings(settingsOf(prob.input)),
  }));
  const taken = new Set();
  const policy = args.overwrite || 'rename';
  // Parallel pre-probe (v0.11.0): ffprobe calls are independent; run them
  // with a small limit and keep result order identical to sequential.
  const probeCache = new Map();
  if (deps.ffprobePath && files.length > 1) {
    let probeIdx = 0;
    const probeWorkers = Array.from({ length: Math.min(8, files.length) }, async () => {
      while (probeIdx < files.length) {
        const f = files[probeIdx++];
        probeCache.set(f, await probeFile(deps.ffprobePath, f, runner, deps.signal));
      }
    });
    await Promise.all(probeWorkers);
  }
  const probeCached = async (file) => (probeCache.has(file)
    ? probeCache.get(file)
    : probeFile(deps.ffprobePath, file, runner, deps.signal));
  for (const file of files) {
    const st = settingsOf(file);
    const eff = st.args;
    const sourceNote = st.source === 'per-file'
      ? `单独设置（覆盖：${[...new Set(st.overriddenFields)].join('、')}）` : '';
    const kind = classifyByExtension(file);
    if (!kind) {
      items.push({ input: file, kind: '', target: '', output: '', status: 'skipped', method: '', edits: sourceNote, ...itemSettings(st), reason: `不支持的输入格式 .${extOf(file)}（这不是图片、音频或视频文件）` });
      continue;
    }
    let fileEdit; let fileExtras;
    try {
      fileEdit = normalizeEdit(eff);
      fileExtras = normalizeExtras(eff);
      normalizeQuality(eff);
      resolveQualityTiers(eff);
      normalizeHardwareAcceleration(eff);
      normalizeOutputName(eff.outputName);
      if (eff.outputDir !== undefined && eff.outputDir !== null && eff.outputDir !== ''
        && typeof eff.outputDir !== 'string') {
        throw new Error('输出位置 outputDir 要是文件夹路径文本，如 D:\\桌面\\产物。');
      }
    } catch (err) {
      items.push({
        input: file, kind, target: resolveTarget(kind, eff), output: '', status: 'failed', method: '',
        edits: sourceNote, ...itemSettings(st),
        reason: `这个文件的${st.source === 'per-file' ? '单独' : ''}设置无效：${err.message}仅影响该文件，其余文件正常处理。`,
      });
      continue;
    }
    const target = resolveTarget(kind, eff);
    if (!target) {
      items.push({ input: file, kind, target: '', output: '', status: 'skipped', method: '', edits: sourceNote, ...itemSettings(st), reason: `没有给${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}指定目标格式` });
      continue;
    }
    if (!allowedTargets(kind).includes(target)) {
      const fromPerFile = st.override && (st.override.targetFormat || st.override.target);
      items.push({
        input: file, kind, target, output: '',
        status: fromPerFile ? 'failed' : 'skipped', method: '', edits: sourceNote, ...itemSettings(st),
        reason: fromPerFile
          ? `这个文件的单独目标格式「${target}」不适用于${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}；可选：${allowedTargets(kind).join('/')}。仅影响该文件，其余文件正常处理。`
          : `${kind} 不能转成 ${target}；可选：${allowedTargets(kind).join('/')}`,
      });
      continue;
    }
    const { applied, ignored } = applicableEdit(fileEdit, kind, target);
    const { applied: appliedExtras, ignored: ignoredExtras } = applicableExtras(fileExtras, kind, target);
    const editsText = [sourceNote, describeEdit(applied, ignored), describeExtras(appliedExtras, ignoredExtras)]
      .filter(Boolean).join('；');
    const allIgnored = [...ignored, ...ignoredExtras];
    if (appliedExtras && appliedExtras.watermarkText) {
      const font = await fontFor(fileExtras);
      if (!font.path) {
        items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st), reason: fontMissingReason(fileExtras.fontFile) });
        continue;
      }
    }
    if (appliedExtras && appliedExtras.watermarkImage && !(await existsCached(fileExtras.watermarkImage))) {
      items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st), reason: `水印图「${fileExtras.watermarkImage}」不存在，请确认 watermarkImage 路径正确后重试。` });
      continue;
    }
    if (appliedExtras && appliedExtras.subtitleFile && !(await existsCached(fileExtras.subtitleFile))) {
      items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st), reason: `字幕文件「${fileExtras.subtitleFile}」不存在，请确认 subtitleFile 路径正确后重试。` });
      continue;
    }
    const tiers = st.qualityTiers;
    const multiTier = tiers.length > 1;
    const tierLabels = tiers.map((tier) => qualityTierLabel(tier, tierLocale)).join('/');
    // Same format with nothing to do is skipped for a single tier (old
    // behaviour). With several tiers the user explicitly wants quality
    // variants of this very format, so each tier re-encodes instead.
    if (normalizeTarget(extOf(file)) === target && !applied && !appliedExtras && !multiTier) {
      const sameReason = allIgnored.length
        ? `已经是目标格式，且${allIgnored.join('；')}，没有可执行的操作`
        : '已经是目标格式';
      if (deps.ffprobePath) {
        const probe = await probeCached(file);
        if (!probe || (!probe.hasVideo && !probe.hasAudio)) {
          items.push({
            input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st),
            reason: `文件已损坏或不是有效的 ${target} 文件，无法读取，请更换可正常打开的源文件后重试`,
          });
          continue;
        }
        items.push({ input: file, kind, target, output: '', status: 'skipped', method: '', edits: editsText, ...itemSettings(st), reason: sameReason });
      } else {
        items.push({
          input: file, kind, target, output: '', status: 'skipped', method: '', edits: editsText, ...itemSettings(st),
          reason: `${sameReason}（未装 ffprobe，未验证文件是否损坏）`,
        });
      }
      continue;
    }
    if (multiTier && normalizeTarget(extOf(file)) === target && !applied && !appliedExtras
      && deps.ffprobePath) {
      const probe = await probeCached(file);
      if (!probe || (!probe.hasVideo && !probe.hasAudio)) {
        items.push({
          input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st),
          reason: `文件已损坏或不是有效的 ${target} 文件，无法读取，请更换可正常打开的源文件后重试`,
        });
        continue;
      }
    }
    let method = 'reencode';
    let tierNote = '';
    if (appliedExtras && appliedExtras.extractSubtitle) {
      method = 'extract';
      if (deps.ffprobePath) {
        const probe = await probeCached(file);
        if (!probe || !probe.subtitleCount) {
          items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st), reason: '该视频不包含内嵌字幕轨，无法抽取字幕。请确认源文件包含内嵌字幕（外挂 .srt 文件不计入）后重试。' });
          continue;
        }
        if ((appliedExtras.subtitleTrack || 0) >= probe.subtitleCount) {
          items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, ...itemSettings(st), reason: `这个视频只有 ${probe.subtitleCount} 条字幕轨，subtitleTrack 要填 0 到 ${probe.subtitleCount - 1}（0 是第一条）。` });
          continue;
        }
      }
      // Subtitle extraction has no quality dimension: one output only,
      // however many tiers were selected.
      if (multiTier) tierNote = `抽字幕没有品质差别，一次转多档（${tierLabels}）对它只出一份`;
    } else if (!applied && !extrasForceReencode(appliedExtras)) {
      if (kind === 'image' && ['png', 'jpg'].includes(target) && normalizeTarget(extOf(file)) === target) {
        method = 'copy';
      } else if (deps.ffprobePath) {
        const probe = await probeCached(file);
        if (probe && canStreamCopy(kind, target, probe)) method = 'copy';
      }
      if (method === 'copy' && multiTier) {
        // Stream copy would make every tier byte-identical. Multi-tier
        // means the tiers must actually differ, so re-encode each tier.
        method = 'reencode';
        tierNote = '本来可以直接拷贝，但一次转多档要让各档品质不同，改为逐档重新编码';
      }
    }
    if (multiTier && method !== 'extract') {
      const manual = eff.imageQuality != null || eff.audioBitrateKbps != null || eff.videoCrf != null;
      const lossless = ['png', 'bmp', 'tiff', 'wav', 'aiff', 'flac'].includes(target);
      tierNote = [
        tierNote,
        manual ? '手动指定了图片质量/音频码率/视频 CRF，会覆盖档位预设，各档差距可能变小或消失' : '',
        lossless ? `${target} 是无损格式，各档画质/音质相同，主要差在压缩程度和体积` : '',
      ].filter(Boolean).join('；');
    }
    const outputTiers = method === 'extract' ? [tiers[0]] : tiers;
    const outDir = eff.outputDir
      ? path.resolve(String(eff.outputDir))
      : args.outputDir ? path.resolve(String(args.outputDir)) : path.join(path.dirname(file), 'converted');
    const baseName = normalizeOutputName(eff.outputName)
      || path.basename(file, path.extname(file));
    for (const tier of outputTiers) {
      const suffix = multiTier && method !== 'extract'
        ? `-${qualityTierSuffix(tier, tierLocale)}` : '';
      const desired = path.join(outDir, `${baseName}${suffix}.${target}`);
      const output = await resolveOutputPath(desired, taken, policy);
      const tierEdits = [
        editsText,
        multiTier ? `一次转多档：${qualityTierLabel(tier, tierLocale)}档（共 ${outputTiers.length} 个产物）` : '',
        tierNote,
      ].filter(Boolean).join('；');
      if (!output) {
        items.push({
          input: file, kind, target, output: desired, status: 'skipped', method: '',
          edits: tierEdits, ...itemSettings(st, tier), reason: '输出文件已存在，按 skip 策略跳过',
        });
        continue;
      }
      items.push({
        input: file, kind, target, output, status: 'ready', method,
        edits: tierEdits, ...itemSettings(st, tier), reason: '',
      });
    }
  }
  // perFile keys that matched no expanded file are almost certainly a
  // typo'd path: report them instead of silently ignoring the override.
  for (const [key, { key: originalKey }] of perFileMap) {
    if (matchedPerFile.has(key)) continue;
    const st = settingsOf(originalKey);
    items.push({
      input: originalKey, kind: classifyByExtension(originalKey) || '', target: '', output: '',
      status: 'failed', method: '', edits: '单独设置', ...itemSettings(st),
      reason: '逐文件设置 perFile 里这个路径没有匹配到本次要处理的文件，请确认路径写对了（要和 inputs 里的文件完整路径一致，文件夹里的文件写它自己的完整路径）。',
    });
  }
  const ready = items.filter((i) => i.status === 'ready').length;
  const ffprobeAvailable = Boolean(deps.ffprobePath);
  const perFileCount = new Set(items.filter((i) => i.settingsSource === 'per-file').map((i) => i.input)).size;
  return {
    ok: ready > 0,
    total: items.length,
    // total/ready count expected products: one input with three tiers
    // is three items. inputCount is the expanded input file count.
    inputCount: files.length + problems.length,
    expectedOutputs: ready,
    qualityTiers: [...batchTiers],
    ready,
    skipped: items.filter((i) => i.status === 'skipped').length,
    missing: items.filter((i) => i.status === 'missing').length,
    failed: items.filter((i) => i.status === 'failed').length,
    ffprobeAvailable,
    edits: [
      describeEdit(edit),
      describeExtras(extras),
      batchTiers.length > 1
        ? `一次转多档 ${batchTiers.map((tier) => qualityTierLabel(tier, tierLocale)).join('/')}（每文件预计 ${batchTiers.length} 个产物，文件名带档位后缀）`
        : `质量 ${batchTiers[0]}`,
      `硬件加速 ${normalizeHardwareAcceleration(args)}`,
      perFileCount ? `其中 ${perFileCount} 个文件有单独设置` : '',
    ].filter(Boolean).join('；'),
    note: ffprobeAvailable
      ? ''
      : '未找到 ffprobe，已降级：本次预检按文件扩展名分类出计划，编辑/水印/字幕/元数据参数照常会应用；但无法预测直接拷贝、无法验证同格式文件是否损坏、无法预先确认视频有没有字幕轨，转换后产物也无法验收核对尺寸/时长/帧率/元数据。装上 ffprobe（与 ffmpeg 同目录即可）后重启 DSH 可恢复完整功能。',
    items,
  };
}

// Quality spot-check (v0.11.0): sample one frame and look at its luma
// range. A near-solid frame in a converted picture/video often means a
// black/solid output from a broken source or filter chain. This only
// produces a warning appended to the verify text, never a failure,
// because a legitimately solid picture is possible.
export async function qualitySpotCheckWarning(ffmpegPath, file, kind, durationSec = 0, runner = defaultRunner, signal) {
  if (!ffmpegPath || (kind !== 'image' && kind !== 'video')) return '';
  try {
    const seek = kind === 'video' && durationSec > 2 ? ['-ss', String(Math.floor(durationSec / 2))] : [];
    const r = await runner(ffmpegPath, [
      '-hide_banner', '-nostdin', ...seek, '-i', file,
      '-frames:v', '1', '-vf', 'signalstats,metadata=print:key=lavfi.signalstats.YMIN,metadata=print:key=lavfi.signalstats.YMAX',
      '-f', 'null', '-',
    ], { timeoutMs: 20000, signal });
    const text = `${r.stdout || ''}\n${r.stderr || ''}`;
    const ymin = text.match(/YMIN=([0-9.]+)/);
    const ymax = text.match(/YMAX=([0-9.]+)/);
    if (ymin && ymax && Number(ymax[1]) - Number(ymin[1]) < 2) {
      return '画质抽查提醒：产物抽样帧接近纯色，可能是黑屏/纯色画面，请打开确认（源文件本身是纯色则忽略）';
    }
  } catch { /* spot-check is best-effort */ }
  return '';
}

// ---------- conversion ----------
export function formatVerify(kind, probe, degradedReason = '') {
  if (!probe) return degradedReason;
  const parts = ['验收通过'];
  if (kind !== 'image' && probe.durationSec > 0) parts.push(`时长 ${probe.durationSec.toFixed(1)}s`);
  if (probe.width > 0 && probe.height > 0) parts.push(`${probe.width}×${probe.height}`);
  if (kind === 'video' && probe.fps > 0) parts.push(`${probe.fps}fps`);
  const codecs = [probe.videoCodec, probe.audioCodec].filter(Boolean).join('+');
  if (codecs) parts.push(codecs);
  return parts.join(' · ');
}

async function convertOne(item, ctx) {
  const { ffmpegPath, ffprobePath, runner, signal } = ctx;
  // Effective settings for this one file: batch settings with any
  // perFile override for its path merged on top.
  const resolved = resolveFileArgs(ctx.args, item.input, ctx.perFileMap);
  // This plan item is one product: run it at its own tier. A single
  // tier failing never touches the other tiers of the same input.
  const itemTiers = Array.isArray(item.qualityTiers) && item.qualityTiers.length
    ? item.qualityTiers : null;
  const tier = item.qualityTier
    || (() => { try { return resolveQualityTiers(resolved.args)[0]; } catch { return 'balanced'; } })();
  const multiTier = Boolean(itemTiers && itemTiers.length > 1);
  const args = { ...resolved.args, quality: tier };
  delete args.qualityTiers;
  const started = Date.now();
  let edit; let extras; let ignored = []; let ignoredExtras = [];
  const base = {
    input: item.input, output: item.output, kind: item.kind, target: item.target,
    status: 'failed', method: '', encoder: '', reason: '', verify: '', edits: '',
    settingsSource: resolved.source,
    quality: tier,
    qualityTier: tier,
    qualityTiers: itemTiers ? [...itemTiers] : [tier],
    hardwareAcceleration: (() => { try { return normalizeHardwareAcceleration(args); } catch { return String(args.hardwareAcceleration || ''); } })(),
    bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
  };
  try {
    ({ applied: edit, ignored } = applicableEdit(normalizeEdit(args), item.kind, item.target));
    ({ applied: extras, ignored: ignoredExtras } = applicableExtras(normalizeExtras(args), item.kind, item.target));
    normalizeQuality(args);
    resolveQualityTiers(resolved.args);
    normalizeHardwareAcceleration(args);
  } catch (err) {
    base.reason = `这个文件的${resolved.source === 'per-file' ? '单独' : ''}设置无效：${err.message}只影响这个文件${multiTier ? '的这一档' : ''}，其余${multiTier ? '档位和' : ''}文件照常。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  base.edits = [
    resolved.source === 'per-file' ? `单独设置（覆盖：${[...new Set(resolved.overriddenFields)].join('、')}）` : '',
    multiTier ? `一次转多档：${qualityTierLabel(tier, qualityTierLocale(ctx.args))}档（共 ${itemTiers.length} 个产物）` : '',
    describeEdit(edit, ignored), describeExtras(extras, ignoredExtras),
  ].filter(Boolean).join('；');
  try {
    const st = await fs.stat(item.input);
    base.bytesIn = st.size;
  } catch { base.reason = '输入文件不存在或已被移动，请确认路径正确后再重试。'; return base; }
  await fs.mkdir(path.dirname(item.output), { recursive: true });
  // Extras prerequisites: font for text watermark, watermark image and
  // subtitle file must exist. Fail this file with guidance, not the batch.
  let resolvedExtras = extras;
  if (extras && extras.watermarkText) {
    const font = await findFontFile({ explicitPath: extras.fontFile, platform: ctx.platform, env: ctx.env });
    if (!font.path) {
      base.reason = fontMissingReason(extras.fontFile);
      base.elapsedMs = Date.now() - started;
      return base;
    }
    resolvedExtras = { ...extras, fontFile: font.path };
  }
  if (extras && extras.watermarkImage && !(await exists(extras.watermarkImage))) {
    base.reason = `水印图「${extras.watermarkImage}」不存在，请确认 watermarkImage 路径正确后重试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  if (extras && extras.subtitleFile && !(await exists(extras.subtitleFile))) {
    base.reason = `字幕文件「${extras.subtitleFile}」不存在，请确认 subtitleFile 路径正确后重试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  const probe = ffprobePath ? await probeFile(ffprobePath, item.input, runner, signal) : null;
  if (extras && extras.extractSubtitle && probe && !probe.subtitleCount) {
    base.reason = '该视频不包含内嵌字幕轨，无法抽取字幕。请确认源文件包含内嵌字幕（外挂 .srt 文件不计入）后重试。';
    base.elapsedMs = Date.now() - started;
    return base;
  }
  if (edit && edit.trimStart && probe && probe.durationSec > 0 && edit.trimStart >= probe.durationSec) {
    base.reason = `裁剪起点 ${edit.trimStart} 秒已超过该文件的总时长（${probe.durationSec.toFixed(1)} 秒），无法截取任何内容。请减小 trimStart 后重试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  // Edits/watermark/burned subtitles force re-encoding. Metadata-only
  // changes stream-copy when possible; same-format png/jpg metadata is
  // a byte copy plus PNG chunk / JPEG EXIF rewrite (no quality loss).
  // Multi-tier products must differ by quality, so stream/metadata copy
  // is off for them (subtitle extraction stays a single output).
  const imageMetadataCopy = !multiTier && item.kind === 'image' && ['png', 'jpg'].includes(item.target)
    && normalizeTarget(extOf(item.input)) === item.target
    && !edit && extras && (extras.metadata || extras.clearMetadata)
    && !extras.watermarkText && !extras.watermarkImage;
  const tryCopy = imageMetadataCopy
    || (!multiTier && !edit && !extrasForceReencode(extras) && !(extras && extras.extractSubtitle)
      && probe ? canStreamCopy(item.kind, item.target, probe) : false);
  const timeoutMs = (args.timeoutSec || 1800) * 1000;
  const hardwareMode = normalizeHardwareAcceleration(args);
  const hardwareEncoder = hardwareMode === 'off'
    ? ''
    : hardwareEncoderForTarget(ctx.hardwareEncoders || [], item.target);
  const hardwareEligible = (item.kind === 'video' || item.kind === 'image')
    && (HARDWARE_H264_TARGETS.has(item.target) || item.target === 'webm')
    && !(extras && extras.extractSubtitle);
  const attempts = [];
  if (tryCopy) attempts.push({ copy: true, hardwareEncoder: '' });
  if (hardwareEligible && hardwareEncoder) {
    attempts.push({ copy: false, hardwareEncoder });
    if (hardwareMode === 'auto') attempts.push({ copy: false, hardwareEncoder: '' });
  } else if (hardwareMode !== 'on' || !hardwareEligible) {
    attempts.push({ copy: false, hardwareEncoder: '' });
  }
  let lastError = '';
  let hardwareFailed = false;
  for (const attempt of attempts) {
    const { copy } = attempt;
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
      edit, extras: resolvedExtras, hardwareEncoder: attempt.hardwareEncoder,
    });
    const tracker = ctx.onProgress
      ? createProgressTracker({
        // Percent is against the expected output duration (post-trim).
        durationSec: expectedTrimDuration(edit, probe ? probe.durationSec : 0)
          || (probe ? probe.durationSec : 0),
        onPercent: (p) => ctx.onProgress({
          type: 'item-progress', input: item.input, output: item.output,
          kind: item.kind, target: item.target, qualityTier: tier,
          percent: p.percent, outTimeSec: p.outTimeSec,
        }),
      })
      : null;
    let r;
    if (copy && imageMetadataCopy) {
      await fs.copyFile(item.input, tmpOut);
      r = { code: 0, stdout: '', stderr: '' };
    } else {
      r = await runner(ffmpegPath, argv, {
        timeoutMs, signal,
        ...(tracker ? { onStdout: (chunk) => tracker.push(chunk) } : {}),
      });
    }
    if (r.code === 0 && await exists(tmpOut)) {
      // Verify before publishing the result.
      let outProbe = null;
      let verifyOk = true;
      let verifyReason = '';
      const ost = await fs.stat(tmpOut).catch(() => null);
      if (!ost || ost.size === 0) { verifyOk = false; verifyReason = explainFfmpegError('输出文件为空', { target: item.target }); }
      // PNG/JPG metadata is written directly (ffmpeg image muxers drop
      // -metadata): PNG text chunks / JPEG EXIF, then read back below.
      const imageMetadata = item.kind === 'image' && ['png', 'jpg'].includes(item.target)
        && extras && (extras.metadata || extras.clearMetadata);
      if (verifyOk && imageMetadata) {
        try {
          await writeImageMetadata(tmpOut, extras.metadata, extras.clearMetadata);
        } catch (err) {
          verifyOk = false;
          verifyReason = `元数据写入失败：${err && err.message ? err.message : err}未完成产物已清理。`;
        }
      }
      let subtitleCues = 0;
      let qualityWarning = '';
      if (verifyOk && extras && extras.extractSubtitle) {
        const text = await fs.readFile(tmpOut, 'utf8').catch(() => '');
        subtitleCues = (text.match(/-->/g) || []).length;
        if (!text.trim() || subtitleCues === 0) {
          verifyOk = false;
          verifyReason = '抽取的字幕内容为空：这条字幕轨可能没有内容，或选择了错误的字幕轨。请更换 subtitleTrack 序号后重试，未完成产物已清理。';
        }
      }
      // Image metadata can be read back without ffprobe.
      if (verifyOk && args.verify !== false && !ffprobePath && imageMetadata) {
        const actualTags = await parseImageMetadata(tmpOut).catch(() => ({}));
        if (extras.metadata && metadataMismatches(extras.metadata, actualTags).length) {
          verifyOk = false;
          verifyReason = '产物验收未通过：图片元数据未成功写入，未完成产物已清理。';
        } else if (extras.clearMetadata && !extras.metadata
          && METADATA_FIELDS.some((f) => actualTags[f])) {
          verifyOk = false;
          verifyReason = '产物验收未通过：图片元数据未成功清除，未完成产物已清理。';
        }
      }
      if (verifyOk && args.verify !== false && ffprobePath) {
        outProbe = await probeFile(ffprobePath, tmpOut, runner, signal);
        if (extras && extras.extractSubtitle) {
          // Already verified non-empty with cue timelines above; an
          // .srt probe has neither video nor audio streams.
          if (!outProbe) outProbe = { durationSec: 0, width: 0, height: 0, fps: 0, tags: {} };
        } else if (!outProbe || (!outProbe.hasVideo && !outProbe.hasAudio)) {
          verifyOk = false;
          verifyReason = edit && (edit.trimStart || edit.trimEnd || edit.trimDuration)
            ? '裁剪后未生成可播放的内容，裁剪范围可能超出了文件本身的时长。请将 trimStart/trimEnd 调整至文件时长范围内后重试，未完成产物已清理。'
            : explainFfmpegError('输出文件无法被 ffprobe 读取', { target: item.target });
        } else {
          // Duration: compare against the post-trim expectation when
          // trimming, otherwise against the source duration.
          const expectedDur = expectedTrimDuration(edit, probe ? probe.durationSec : 0);
          if (item.kind !== 'image' && outProbe.durationSec > 0 && expectedDur > 0
            && Math.abs(outProbe.durationSec - expectedDur) > Math.max(1, expectedDur * 0.15)) {
            verifyOk = false; verifyReason = `产物验收未通过：裁剪后时长应约为 ${expectedDur.toFixed(1)}s，实际 ${outProbe.durationSec.toFixed(1)}s，未完成产物已清理。源文件可能已损坏，请更换源文件后重试。`;
          } else if (!expectedDur && item.kind !== 'image' && probe && probe.durationSec > 1 && outProbe.durationSec > 0
            && Math.abs(outProbe.durationSec - probe.durationSec) > Math.max(2, probe.durationSec * 0.1)) {
            verifyOk = false; verifyReason = explainFfmpegError('输出时长异常', { target: item.target, detail: `源 ${probe.durationSec.toFixed(1)}s，输出 ${outProbe.durationSec.toFixed(1)}s` });
          }
          // Dimensions after rotate/resize (video/GIF even, image exact).
          if (verifyOk && edit && probe) {
            const even = !(item.kind === 'image' && !VIDEO_TARGETS.includes(item.target)) && item.target !== 'gif';
            const exp = expectedDimensions(edit, probe, { even });
            if (exp && outProbe.width > 0
              && (Math.abs(outProbe.width - exp.width) > 2 || Math.abs(outProbe.height - exp.height) > 2)) {
              verifyOk = false; verifyReason = `产物验收未通过：编辑后尺寸应约为 ${exp.width}×${exp.height}，实际 ${outProbe.width}×${outProbe.height}，未完成产物已清理。`;
            }
          }
          // Watermark/burn must not change dimensions (beyond even
          // rounding for video encoders) when no resize/rotate ran.
          if (verifyOk && extrasForceReencode(extras) && probe && probe.width > 0 && outProbe.width > 0
            && !(edit && (edit.width || edit.height || edit.scale || edit.rotate))) {
            const even = item.kind === 'video' && item.target !== 'gif';
            const expW = even ? Math.floor(probe.width / 2) * 2 : probe.width;
            const expH = even ? Math.floor(probe.height / 2) * 2 : probe.height;
            if (Math.abs(outProbe.width - expW) > 2 || Math.abs(outProbe.height - expH) > 2) {
              verifyOk = false; verifyReason = `产物验收未通过：加水印/字幕后尺寸应约为 ${expW}×${expH}，实际 ${outProbe.width}×${outProbe.height}，未完成产物已清理。`;
            }
          }
          // Metadata written / cleared, checked against probed tags
          // (audio/video) or parsed PNG chunks / JPEG EXIF (images).
          if (verifyOk && extras && (extras.metadata || extras.clearMetadata)
            && !(extras.extractSubtitle)) {
            const actualTags = imageMetadata
              ? await parseImageMetadata(tmpOut).catch(() => ({}))
              : (outProbe.tags || {});
            if (extras.metadata) {
              const bad = metadataMismatches(extras.metadata, actualTags);
              if (bad.length) {
                verifyOk = false;
                verifyReason = `产物验收未通过：元数据${bad.map((f) => METADATA_LABELS[f]).join('、')}未成功写入（这个格式可能不保存该字段），未完成产物已清理。`;
              }
            }
            if (verifyOk && extras.clearMetadata && !extras.metadata) {
              const left = METADATA_FIELDS.filter((f) => actualTags[f]);
              if (left.length) {
                verifyOk = false;
                verifyReason = `产物验收未通过：元数据${left.map((f) => METADATA_LABELS[f]).join('、')}未成功清除，未完成产物已清理。`;
              }
            }
          }
          // Frame rate after fps edit (GIF probe reports the gif rate).
          if (verifyOk && edit && edit.fps && outProbe.fps > 0
            && Math.abs(outProbe.fps - edit.fps) > Math.max(1, edit.fps * 0.1)) {
            verifyOk = false; verifyReason = `产物验收未通过：帧率应约为 ${edit.fps}fps，实际 ${outProbe.fps}fps，未完成产物已清理。`;
          }
        }
      }
      if (verifyOk && args.verify !== false && !(extras && extras.extractSubtitle)
        && (item.kind === 'image' || item.kind === 'video')
        && !AUDIO_TARGETS.includes(item.target) && item.target !== 'srt') {
        qualityWarning = await qualitySpotCheckWarning(
          ffmpegPath, tmpOut, item.kind, outProbe ? outProbe.durationSec : 0, runner, signal);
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
        base.encoder = copy
          ? 'copy'
          : attempt.hardwareEncoder || (hardwareEligible ? (item.target === 'webm' ? 'libvpx-vp9' : 'libx264') : '');
        base.method = extras && extras.extractSubtitle
          ? 'extract（抽字幕轨）'
          : copy
            ? 'copy（直接拷贝，不重编码）'
            : attempt.hardwareEncoder
              ? `hardware（硬件编码 ${attempt.hardwareEncoder}）`
              : hardwareFailed
                ? `reencode（硬件编码失败，已退回软件编码 ${base.encoder}）`
                : 'reencode（重新编码）';
        if (attempt.hardwareEncoder || hardwareFailed) {
          base.edits = [base.edits, attempt.hardwareEncoder
            ? `硬件编码 ${attempt.hardwareEncoder}`
            : '硬件编码失败，已退回软件编码'].filter(Boolean).join('；');
        }
        base.bytesOut = fst ? fst.size : 0;
        if (outProbe) {
          base.durationSec = Math.round(outProbe.durationSec * 100) / 100;
          base.width = outProbe.width;
          base.height = outProbe.height;
          base.fps = outProbe.fps || 0;
          base.verify = extras && extras.extractSubtitle
            ? `验收通过 · 字幕 ${subtitleCues} 条${outProbe.durationSec > 0 ? ` · 时长 ${outProbe.durationSec.toFixed(1)}s` : ''}`
            : formatVerify(item.kind, outProbe)
              + (extras && extras.metadata ? ` · 元数据已核对（${Object.keys(extras.metadata).map((f) => METADATA_LABELS[f]).join('、')}）` : '')
              + (extras && extras.clearMetadata && !extras.metadata ? ' · 元数据已清除' : '')
              + (qualityWarning ? ` · ${qualityWarning}` : '');
        } else if (!ffprobePath) {
          base.verify = extras && extras.extractSubtitle
            ? `验收通过 · 字幕 ${subtitleCues} 条（未装 ffprobe，未核对时长）`
            : (edit || extras)
              ? '未验收（未装 ffprobe，编辑/水印/字幕/元数据已应用但产物尺寸/时长/帧率/元数据未核对；装上 ffprobe 后可验收）'
              : '未验收（未装 ffprobe，无法验证产物；装上 ffprobe 后可验收）';
        } else if (args.verify === false) {
          base.verify = '未验收（已关闭验收）';
        }
        base.elapsedMs = Date.now() - started;
        return base;
      }
      lastError = verifyReason;
      if (attempt.hardwareEncoder) hardwareFailed = true;
      await fs.unlink(tmpOut).catch(() => {});
    } else {
      lastError = explainFfmpegError(r.stderr || '', {
        target: item.target, kind: item.kind, code: r.code,
        timeout: (r.stderr || '').includes('[timeout]'),
        cancelled: Boolean(signal && signal.aborted),
      });
      await fs.unlink(tmpOut).catch(() => {});
      if (attempt.hardwareEncoder) hardwareFailed = true;
      if (signal && signal.aborted) { base.reason = explainFfmpegError('', { cancelled: true }); base.elapsedMs = Date.now() - started; return base; }
    }
    // copy/hardware attempt failed -> fall through to the next attempt
  }
  base.reason = hardwareMode === 'on' && hardwareEligible && !hardwareEncoder
    ? '已选择强制硬件加速，但未检测到可用的硬件编码器（NVIDIA NVENC / Intel Quick Sync / AMD AMF / Apple VideoToolbox）。请将硬件加速设置为自动或关闭后重试，或检查显卡驱动。'
    : lastError || '转换失败';
  base.elapsedMs = Date.now() - started;
  return base;
}

// Resolve ffmpeg/ffprobe and build the plan. Shared by the synchronous
// convertBatch and the background job model so both behave identically.
async function prepareBatch(args, deps = {}) {
  normalizeEdit(args); // illegal edit params error before any other work
  normalizeExtras(args); // illegal watermark/subtitle/metadata params too
  normalizeQuality(args);
  resolveQualityTiers(args);
  const perFileMap = validatePerFile(args);
  const hardwareMode = normalizeHardwareAcceleration(args);
  const anyHardware = hardwareMode !== 'off'
    || [...perFileMap.values()].some(({ override }) => {
      try { return normalizeHardwareAcceleration({ ...args, ...override }) !== 'off'; } catch { return false; }
    });
  const runner = deps.runner || defaultRunner;
  let ffmpegPath = deps.ffmpegPath || '';
  let ffprobePath = deps.ffprobePath || '';
  let hardwareEncoders = deps.hardwareEncoders || null;
  if (!ffmpegPath) {
    const env = await checkEnvironment({ runner, explicitPath: args.ffmpegPath });
    ffmpegPath = env.ffmpegPath;
    ffprobePath = env.ffprobePath;
    hardwareEncoders = env.hardwareEncoders || [];
    if (!ffmpegPath) throw new Error(env.installHint || '未找到 ffmpeg，无法转换。');
  }
  if (anyHardware && hardwareEncoders === null) {
    const encoders = await listEncoders(ffmpegPath, runner);
    hardwareEncoders = await probeHardwareEncoders(
      ffmpegPath, encoders, runner, deps.platform || process.platform,
    );
  }
  const plan = await planConversion(args, { runner, ffprobePath, signal: deps.signal });
  return { runner, ffmpegPath, ffprobePath, plan, hardwareMode, hardwareEncoders: hardwareEncoders || [], perFileMap };
}

// ---------- adaptive concurrency (v0.11.0) ----------
// Light work (images, audio, stream copy) can run several at once; a
// software video re-encode already saturates multiple cores, so it costs
// double weight; a hardware video encode mostly runs on the GPU (weight 1).
export function itemConcurrencyWeight(item, hardwareEncoders = []) {
  if (!item || item.method === 'copy' || item.method === 'extract') return 1;
  if (item.kind !== 'video') return 1;
  const hw = item.hardwareAcceleration !== 'off'
    && hardwareEncoderForTarget(hardwareEncoders, item.target);
  return hw ? 1 : 2;
}
// v0.13.2 three choices: auto (adaptive), all (every ready product at
// once, multi-tier outputs counted individually, with a memory-based
// safety cap so a huge batch cannot freeze the machine), manual (the
// user typed 1-32). Tool callers pick all/auto via concurrencyMode and
// give the manual number in concurrency; the panel sends
// concurrency: 'auto' | 'all' | number.
export const CONCURRENCY_MANUAL_MAX = 32;
export const CONCURRENCY_ALL_CAP_MAX = 16;
export function concurrencyAllCap(totalMemBytes) {
  const totalMem = totalMemBytes || os.totalmem();
  return totalMem < 4 * 1024 ** 3 ? 4 : totalMem < 8 * 1024 ** 3 ? 8
    : totalMem < 16 * 1024 ** 3 ? 12 : CONCURRENCY_ALL_CAP_MAX;
}
export function resolveConcurrency(args = {}, items = [], opts = {}) {
  const cpuCount = Math.max(1, opts.cpuCount || os.cpus().length || 2);
  const totalMem = opts.totalMemBytes || os.totalmem();
  const memCap = totalMem < 4 * 1024 ** 3 ? 2 : totalMem < 8 * 1024 ** 3 ? 4
    : totalMem < 16 * 1024 ** 3 ? 6 : 8;
  const raw = args.concurrency;
  const rawText = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const modeText = typeof args.concurrencyMode === 'string'
    ? args.concurrencyMode.trim().toLowerCase() : '';
  const wanted = modeText || rawText;
  if (wanted === 'all') {
    const cap = concurrencyAllCap(totalMem);
    const count = Array.isArray(items) ? items.length : 0;
    const maxFiles = count > 0 ? Math.min(count, cap) : cap;
    // capacity 2x so software-video weight never holds back a slot the
    // user asked to run all at once; maxFiles is the real limit.
    return {
      mode: 'all', maxFiles, capacity: maxFiles * 2, cpuCount, memCap,
      cap, capped: count > cap, requested: count,
    };
  }
  if (wanted === 'manual'
    || (!modeText && raw !== undefined && raw !== null && raw !== '' && rawText !== 'auto')) {
    const n = Math.max(1, Math.min(CONCURRENCY_MANUAL_MAX, Math.floor(Number(raw)) || 1));
    return {
      mode: 'manual', maxFiles: n, capacity: n * 2, cpuCount, memCap,
      cap: CONCURRENCY_MANUAL_MAX, capped: false, requested: n,
    };
  }
  const capacity = Math.max(2, Math.min(cpuCount, memCap, 8));
  return {
    mode: 'auto', maxFiles: capacity, capacity, cpuCount, memCap,
    cap: capacity, capped: false, requested: 0,
  };
}

async function runPreparedBatch(prepared, args, deps = {}) {
  const { runner, ffmpegPath, ffprobePath, plan, hardwareEncoders } = prepared;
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
        status: (item.status === 'missing' || item.status === 'failed') ? 'failed' : 'skipped', method: '', encoder: '',
        reason: item.reason, verify: '', edits: item.edits || '',
        settingsSource: item.settingsSource || 'batch', quality: item.quality || '',
        qualityTier: item.qualityTier || '', qualityTiers: item.qualityTiers || [],
        hardwareAcceleration: item.hardwareAcceleration || '',
        bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
      });
    }
  }
  const concurrencyPlan = resolveConcurrency(args, readyItems, deps);
  const reserved = new Set(readyItems.map((i) => pathKey(i.output)));
  let idx = 0;
  let runningCount = 0;
  let runningWeight = 0;
  await new Promise((resolveAll) => {
    const launch = () => {
      while (idx < readyItems.length && runningCount < concurrencyPlan.maxFiles) {
        const item = readyItems[idx];
        const weight = itemConcurrencyWeight(item, hardwareEncoders);
        if (runningCount > 0 && runningWeight + weight > concurrencyPlan.capacity) break;
        idx += 1;
        runningCount += 1;
        runningWeight += weight;
        (async () => {
          let result;
          if (signal && signal.aborted) {
            result = {
              input: item.input, output: item.output, kind: item.kind, target: item.target,
              status: 'failed', method: '', encoder: '', reason: '已取消，未开始转换，原文件没有动。',
              verify: '', edits: item.edits || '',
              settingsSource: item.settingsSource || 'batch', quality: item.quality || '',
              qualityTier: item.qualityTier || '', qualityTiers: item.qualityTiers || [],
              hardwareAcceleration: item.hardwareAcceleration || '',
              bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
            };
          } else {
            const itemProgress = onProgress ? (ev) => onProgress({ ...ev, jobIndex: item._jobIndex }) : null;
            if (itemProgress) itemProgress({ type: 'item-start', input: item.input, output: item.output, kind: item.kind, target: item.target, qualityTier: item.qualityTier || '' });
            try {
              result = await convertOne(item, {
                ffmpegPath, ffprobePath, runner, signal, args, reserved, onProgress: itemProgress, hardwareEncoders,
                perFileMap: prepared.perFileMap,
              });
            } catch (err) {
              result = {
                input: item.input, output: item.output, kind: item.kind, target: item.target,
                status: 'failed', method: '', encoder: '',
                reason: explainFfmpegError(err && err.message ? err.message : String(err), { target: item.target }),
                verify: '', edits: item.edits || '',
                settingsSource: item.settingsSource || 'batch', quality: item.quality || '',
                qualityTier: item.qualityTier || '', qualityTiers: item.qualityTiers || [],
                hardwareAcceleration: item.hardwareAcceleration || '',
                bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
              };
            }
          }
          results.push(result);
          if (onProgress) onProgress({ type: 'item-done', input: result.input, output: result.output, jobIndex: item._jobIndex, result });
          runningCount -= 1;
          runningWeight -= weight;
          if (idx >= readyItems.length && runningCount === 0) resolveAll();
          else launch();
        })();
      }
      if (readyItems.length === 0) resolveAll();
    };
    launch();
  });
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
    // One input expanded to several tiers counts its size once.
    bytesIn: [...new Map(results.filter((r) => r.bytesIn > 0).map((r) => [r.input, r.bytesIn])).values()]
      .reduce((n, v) => n + v, 0),
    bytesOut: results.reduce((n, r) => n + r.bytesOut, 0),
    elapsedMs: Date.now() - started,
    concurrency: concurrencyPlan.maxFiles,
    concurrencyMode: concurrencyPlan.mode,
    concurrencyCap: concurrencyPlan.cap,
    concurrencyCapped: concurrencyPlan.capped,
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
const jobQueue = [];
let activeJobId = '';
let jobSeq = 0;
const MAX_FINISHED_JOBS = 20;
const FINISHED_JOB_STATES = new Set(['done', 'cancelled', 'failed']);

function pruneJobs() {
  const finished = [...jobs.values()].filter((j) => FINISHED_JOB_STATES.has(j.state));
  finished.sort((a, b) => a.finishedAtMs - b.finishedAtMs);
  while (finished.length > MAX_FINISHED_JOBS) {
    jobs.delete(finished.shift().jobId);
  }
}

function queuePositionFor(job) {
  if (job.state !== 'queued' && job.state !== 'paused') return 0;
  const waiting = jobQueue
    .map((id) => jobs.get(id))
    .filter((j) => j && (j.state === 'queued' || j.state === 'paused'));
  const index = waiting.findIndex((j) => j.jobId === job.jobId);
  return index >= 0 ? index + 1 : 0;
}

// Estimated remaining seconds from elapsed time and completed percent.
// -1 means "unknown" (same convention as percent): too early (<5%),
// percent unknown, or not actively running (queued/paused/finished), so
// the panel never shows a made-up countdown. Done jobs report 0.
export function estimateRemainingSeconds({ state = 'running', percent = -1, elapsedMs = 0, entries = null } = {}) {
  if (state === 'done') return 0;
  if (state !== 'running') return -1;
  if (!Number.isFinite(percent) || percent < 5) return -1;
  if (percent >= 100) return 0;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return -1;
  if (Array.isArray(entries) && entries.some((e) => e.state === 'running' && e.percent < 0)) return -1;
  return Math.max(0, Math.round((elapsedMs / 1000) * (100 - percent) / percent));
}

function jobSnapshot(job) {
  const nowMs = Date.now();
  const entries = job.entries.map((e, index) => ({
    ...e,
    estimatedRemainingSeconds: ['converted', 'copied', 'skipped'].includes(e.state)
      ? 0
      : estimateRemainingSeconds({
        state: e.state === 'running' && job.state === 'running' ? 'running' : e.state,
        percent: e.percent,
        elapsedMs: job.entryStartedAtMs && job.entryStartedAtMs[index]
          ? nowMs - job.entryStartedAtMs[index] : 0,
      }),
  }));
  const countState = (st) => entries.filter((e) => e.state === st).length;
  const done = countState('converted') + countState('copied');
  const failed = countState('failed');
  const skipped = countState('skipped');
  const cancelled = countState('cancelled');
  const total = entries.length;
  let percent = total === 0
    ? 100
    : Math.floor(entries.reduce((n, e) => n + (e.percent > 0 ? e.percent : 0), 0) / total);
  if (job.state === 'done') percent = 100;
  const segmentMs = job.segmentStartedAtMs ? Date.now() - job.segmentStartedAtMs : 0;
  const elapsedMs = job.elapsedBaseMs + segmentMs;
  const readyItems = job.prepared && job.prepared.plan
    ? job.prepared.plan.items.filter((item) => item.status === 'ready') : [];
  const concurrencyPlan = resolveConcurrency(job.args || {}, readyItems, job.deps || {});
  return {
    jobId: job.jobId,
    state: job.state,
    queuePosition: queuePositionFor(job),
    hardwareAcceleration: job.hardwareMode,
    hardwareEncoders: [...job.hardwareEncoders],
    concurrency: concurrencyPlan.maxFiles,
    concurrencyMode: concurrencyPlan.mode,
    concurrencyCap: concurrencyPlan.cap,
    concurrencyCapped: concurrencyPlan.capped,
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
    elapsedMs,
    estimatedRemainingSeconds: estimateRemainingSeconds({
      state: job.state, percent, elapsedMs, entries,
    }),
    startedAt: new Date(job.createdAtMs).toISOString(),
    finishedAt: job.finishedAtMs ? new Date(job.finishedAtMs).toISOString() : '',
    outputDir: job.outputDir,
    message: job.message || '',
    entries,
  };
}

function finalizeJob(job) {
  const entries = job.entries;
  const failed = entries.filter((e) => e.state === 'failed').length;
  if (entries.length > 0 && failed === entries.length) {
    job.state = 'failed';
    job.message = '全部文件都转换失败，逐项原因见 entries。';
  } else {
    job.state = 'done';
    job.message = failed
      ? `转换完成，其中 ${failed} 项失败，逐项原因见 entries。`
      : '全部转换完成。';
  }
  job.finishedAtMs = Date.now();
}

async function runJobSegment(job) {
  job.state = 'running';
  job.message = '';
  job.pauseRequested = false;
  job.cancelRequested = false;
  job.controller = new AbortController();
  job.segmentStartedAtMs = Date.now();
  if (!job.startedAtMs) job.startedAtMs = job.segmentStartedAtMs;
  const controller = job.controller;
  const onProgress = (ev) => {
    const entry = Number.isInteger(ev.jobIndex)
      ? job.entries[ev.jobIndex]
      : job.entries.find((e) => e.input === ev.input && e.output === ev.output);
    if (!entry) return;
    if (ev.type === 'item-start') {
      entry.state = 'running';
      const idx = job.entries.indexOf(entry);
      if (idx >= 0) job.entryStartedAtMs[idx] = Date.now();
      if (entry.percent < 0) entry.percent = 0;
      entry.reason = '';
    } else if (ev.type === 'item-progress') {
      entry.state = 'running';
      entry.percent = ev.percent;
    } else if (ev.type === 'item-done') {
      const r = ev.result;
      entry.output = r.output;
      entry.method = r.method || '';
      entry.encoder = r.encoder || '';
      entry.verify = r.verify || '';
      entry.bytesOut = r.bytesOut || 0;
      entry.edits = r.edits || entry.edits || '';
      entry.settingsSource = r.settingsSource || entry.settingsSource || 'batch';
      entry.quality = r.quality || entry.quality || '';
      entry.qualityTier = r.qualityTier || entry.qualityTier || '';
      entry.qualityTiers = r.qualityTiers || entry.qualityTiers || [];
      entry.hardwareAcceleration = r.hardwareAcceleration || entry.hardwareAcceleration || '';
      if (r.status === 'converted' || r.status === 'copied') {
        entry.state = r.status;
        entry.percent = 100;
        entry.reason = '';
      } else if (job.pauseRequested && /已取消/.test(r.reason || '')) {
        entry.state = 'queued';
        entry.percent = 0;
        entry.reason = '已暂停，续转时会从这个文件重新开始，原文件没有动。';
      } else if (job.cancelRequested || (controller.signal.aborted && /已取消/.test(r.reason || ''))) {
        entry.state = 'cancelled';
        entry.reason = r.reason || '已取消，未开始转换，原文件没有动。';
        if (entry.percent < 0) entry.percent = 0;
      } else {
        entry.state = r.status === 'skipped' ? 'skipped' : 'failed';
        entry.percent = 100;
        entry.reason = r.reason || '';
      }
    }
  };

  try {
    const queuedItems = job.prepared.plan.items.filter((item) => {
      const entry = job.entries[item._jobIndex];
      return entry && entry.state === 'queued';
    });
    if (queuedItems.length) {
      const preparedSegment = {
        ...job.prepared,
        plan: { ...job.prepared.plan, total: queuedItems.length, items: queuedItems },
      };
      await runPreparedBatch(preparedSegment, job.args, {
        ...job.deps, signal: controller.signal, onProgress,
      });
    }
    if (job.cancelRequested) {
      for (const entry of job.entries) {
        if (entry.state === 'queued' || entry.state === 'running') {
          entry.state = 'cancelled';
          entry.reason = entry.reason && /已取消/.test(entry.reason)
            ? entry.reason
            : '已取消，未开始转换，原文件没有动。';
          if (entry.percent < 0) entry.percent = 0;
        }
      }
      job.state = 'cancelled';
      job.message = '已取消，正在跑的 ffmpeg 已停下，未完成产物已清理，原文件没有动。';
      job.finishedAtMs = Date.now();
    } else if (job.pauseRequested) {
      for (const entry of job.entries) {
        if (entry.state === 'running') {
          entry.state = 'queued';
          entry.percent = 0;
          entry.reason = '已暂停，续转时会从这个文件重新开始，原文件没有动。';
        }
      }
      job.state = 'paused';
      job.message = '已暂停。已完成的文件保留，未完成的文件续转时自头开始；排队中的其他任务可以继续。';
      if (!jobQueue.includes(job.jobId)) jobQueue.unshift(job.jobId);
    } else {
      finalizeJob(job);
    }
  } catch (err) {
    if (job.cancelRequested || controller.signal.aborted) {
      job.state = 'cancelled';
      job.message = '已取消，正在跑的 ffmpeg 已停下，未完成产物已清理，原文件没有动。';
      job.finishedAtMs = Date.now();
    } else {
      job.state = 'failed';
      job.message = explainFfmpegError(err && err.message ? err.message : String(err), {});
      job.finishedAtMs = Date.now();
    }
    for (const entry of job.entries) {
      if (entry.state === 'queued' || entry.state === 'running') {
        entry.state = job.state === 'cancelled' ? 'cancelled' : 'failed';
        entry.reason = entry.reason || job.message;
        if (entry.percent < 0) entry.percent = 0;
      }
    }
  } finally {
    job.entryStartedAtMs = job.entries.map(() => 0);
    job.elapsedBaseMs += Date.now() - job.segmentStartedAtMs;
    job.segmentStartedAtMs = 0;
    job.controller = null;
    job.promise = null;
    if (activeJobId === job.jobId) activeJobId = '';
    pruneJobs();
    pumpJobQueue();
  }
  return jobSnapshot(job);
}

function pumpJobQueue() {
  if (activeJobId) return;
  const index = jobQueue.findIndex((id) => {
    const job = jobs.get(id);
    return job && job.state === 'queued';
  });
  if (index < 0) return;
  const [jobId] = jobQueue.splice(index, 1);
  const job = jobs.get(jobId);
  if (!job) {
    pumpJobQueue();
    return;
  }
  activeJobId = jobId;
  job.promise = runJobSegment(job);
}

export async function startConversionJob(args, deps = {}) {
  const prepared = await prepareBatch(args, deps);
  const jobId = `job-${Date.now().toString(36)}-${++jobSeq}`;
  prepared.plan.items.forEach((item, index) => { item._jobIndex = index; });
  const job = {
    jobId,
    state: 'queued',
    createdAtMs: Date.now(),
    startedAtMs: 0,
    segmentStartedAtMs: 0,
    elapsedBaseMs: 0,
    finishedAtMs: 0,
    outputDir: args.outputDir ? path.resolve(String(args.outputDir)) : '',
    message: '已加入任务队列。',
    controller: null,
    pauseRequested: false,
    cancelRequested: false,
    args,
    deps,
    prepared,
    hardwareMode: prepared.hardwareMode,
    hardwareEncoders: prepared.hardwareEncoders || [],
    entryStartedAtMs: prepared.plan.items.map(() => 0),
    entries: prepared.plan.items.map((item) => ({
      input: item.input, output: item.output, kind: item.kind, target: item.target,
      state: item.status === 'ready' ? 'queued'
        : (item.status === 'missing' || item.status === 'failed') ? 'failed' : 'skipped',
      percent: item.status === 'ready' ? 0 : 100,
      reason: item.status === 'ready' ? '' : item.reason,
      verify: '', method: '', encoder: '', edits: item.edits || '', bytesOut: 0,
      settingsSource: item.settingsSource || 'batch', quality: item.quality || '',
      qualityTier: item.qualityTier || '', qualityTiers: item.qualityTiers || [],
      hardwareAcceleration: item.hardwareAcceleration || '',
    })),
    promise: null,
  };
  jobs.set(jobId, job);
  jobQueue.push(jobId);
  pruneJobs();
  pumpJobQueue();
  return jobSnapshot(job);
}

export function getConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  return job ? jobSnapshot(job) : null;
}

export function listConversionJobs() {
  return [...jobs.values()]
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .map((job) => jobSnapshot(job));
}

export async function pauseConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  if (!job) return null;
  if (job.state === 'queued') {
    job.state = 'paused';
    job.message = '已暂停，还没有开始转换；续转后会按队列顺序运行。';
    return jobSnapshot(job);
  }
  if (job.state === 'running' || job.state === 'pausing') {
    job.pauseRequested = true;
    job.state = 'pausing';
    job.message = '正在暂停：正在运行的 ffmpeg 将停止，未完成产物将被清理。';
    if (job.controller) job.controller.abort();
    if (job.promise) await job.promise.catch(() => {});
  }
  return jobSnapshot(job);
}

export async function resumeConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  if (!job) return null;
  if (job.state === 'paused') {
    job.pauseRequested = false;
    job.cancelRequested = false;
    job.state = 'queued';
    job.message = '已续转，等待队列运行。';
    if (!jobQueue.includes(job.jobId)) jobQueue.push(job.jobId);
    pumpJobQueue();
  }
  return jobSnapshot(job);
}

export async function cancelConversionJob(jobId) {
  const job = jobs.get(String(jobId || ''));
  if (!job) return null;
  if (job.state === 'queued' || job.state === 'paused') {
    const index = jobQueue.indexOf(job.jobId);
    if (index >= 0) jobQueue.splice(index, 1);
    job.cancelRequested = true;
    job.pauseRequested = false;
    for (const entry of job.entries) {
      if (entry.state === 'queued' || entry.state === 'running') {
        entry.state = 'cancelled';
        entry.reason = '已取消，未开始转换，原文件没有动。';
        if (entry.percent < 0) entry.percent = 0;
      }
    }
    job.state = 'cancelled';
    job.message = '已取消，未开始转换，原文件没有动。';
    job.finishedAtMs = Date.now();
    pruneJobs();
    pumpJobQueue();
    return jobSnapshot(job);
  }
  if (job.state === 'running' || job.state === 'pausing') {
    job.cancelRequested = true;
    job.pauseRequested = false;
    job.state = 'cancelling';
    job.message = '正在取消：正在运行的 ffmpeg 将停止，未完成产物将被清理。';
    if (job.controller) job.controller.abort();
    if (job.promise) await job.promise.catch(() => {});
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
