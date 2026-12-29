// dsh-media-convert core logic. No DSH host dependency: everything here is
// plain Node (>=22) so it can be unit/integration tested outside the harness.
import { spawn } from 'node:child_process';
import { promises as fs, constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
  throw new Error('硬件加速 hardwareAcceleration 只能填 auto（自动，有可用显卡编码器就用、失败退回软件）、off（关闭）或 on（强制硬件，没有可用编码器就报错）。');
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
    if (!Number.isFinite(n)) throw new Error(`${label}必须是数字，你给的是「${raw[key]}」，请改成数字再试。`);
    return n;
  };
  const trimStart = num('trimStart', '裁剪起点 trimStart（秒）');
  const trimEnd = num('trimEnd', '裁剪终点 trimEnd（秒）');
  const trimDuration = num('trimDuration', '裁剪时长 trimDuration（秒）');
  if (trimStart != null) {
    if (trimStart < 0) throw new Error('裁剪起点 trimStart 不能是负数：它表示从第几秒开始保留，如从 5 秒处开始就填 5。');
    edit.trimStart = trimStart;
  }
  if (trimEnd != null && trimDuration != null) {
    throw new Error('裁剪终点 trimEnd 和裁剪时长 trimDuration 只能给一个：要么说「截到第几秒」，要么说「截多长」，两个都给会对不上。');
  }
  if (trimEnd != null) {
    if (trimEnd <= 0) throw new Error('裁剪终点 trimEnd 必须大于 0：它表示截到第几秒为止。');
    if (trimEnd <= (edit.trimStart || 0)) {
      throw new Error(`裁剪终点 trimEnd（${trimEnd} 秒）必须晚于起点 trimStart（${edit.trimStart || 0} 秒），不然截出来的片段是空的。`);
    }
    edit.trimEnd = trimEnd;
  }
  if (trimDuration != null) {
    if (trimDuration <= 0) throw new Error('裁剪时长 trimDuration 必须大于 0：它表示截取多少秒，如截 10 秒就填 10。');
    edit.trimDuration = trimDuration;
  }
  for (const [key, label] of [['width', '宽度 width'], ['height', '高度 height']]) {
    const n = num(key, `${label}（像素）`);
    if (n == null) continue;
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${label}必须是正整数像素，如 1280；你给的是「${raw[key]}」。`);
    if (n > 16384) throw new Error(`${label} ${n} 太大了，最大支持 16384 像素。`);
    edit[key] = n;
  }
  const scale = num('scale', '缩放倍数 scale');
  if (scale != null) {
    if (scale <= 0) throw new Error('缩放倍数 scale 必须大于 0：缩到一半填 0.5，放大一倍填 2。');
    if (scale > 8) throw new Error(`缩放倍数 scale ${scale} 太大了，最大 8 倍；注意它是倍数不是百分比，缩到一半填 0.5 不要填 50。`);
    if (edit.width || edit.height) {
      throw new Error('缩放倍数 scale 和宽度/高度 width/height 只能给一种：要么按倍数缩放，要么指定目标宽高。');
    }
    edit.scale = scale;
  }
  const rotate = num('rotate', '旋转角度 rotate');
  if (rotate != null) {
    const norm = ((rotate % 360) + 360) % 360;
    if (![0, 90, 180, 270].includes(norm)) {
      throw new Error(`旋转角度 rotate 只支持 90、180、270 度（顺时针），你给的是「${raw.rotate}」。斜着转任意角度暂不支持。`);
    }
    if (norm !== 0) edit.rotate = norm;
  }
  const fps = num('fps', '帧率 fps');
  if (fps != null) {
    if (fps <= 0) throw new Error('帧率 fps 必须大于 0：如改成每秒 24 帧就填 24。');
    if (fps > 240) throw new Error(`帧率 fps ${fps} 太高了，最大支持 240。`);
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
    else if (edit.trimStart) parts.push(`裁剪 ${fmtSec(start)} 起到结尾`);
    if (edit.width && edit.height) parts.push(`尺寸装进 ${edit.width}×${edit.height} 框内（保持宽高比）`);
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
    if (watermarkText.length > 200) throw new Error('水印文字太长了，最多 200 个字。');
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
    throw new Error('给了水印的位置/透明度等参数，但没有给水印内容：请同时给 watermarkText（文字水印）或 watermarkImage（图片水印的路径）。');
  }
  const subtitleFile = str(args.subtitleFile);
  if (subtitleFile) {
    if (!['srt', 'ass', 'ssa'].includes(extOf(subtitleFile))) {
      throw new Error(`字幕文件「${subtitleFile}」格式不对：烧字幕只支持 .srt 或 .ass 字幕文件。`);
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
    if (v.length > 500) throw new Error(`元数据${METADATA_LABELS[f]}太长了，最多 500 个字。`);
    if (f === 'date' && !/^\d{4}(-\d{2}(-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?)?)?$/.test(v)) {
      throw new Error(`元数据日期 date「${v}」格式不对：请写年份（如 2026）或日期（如 2026-12-28）。`);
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
    ? `指定的字体文件 fontFile「${explicitPath}」不存在，文字水印没法画。请确认字体文件路径正确（如 C:\\Windows\\Fonts\\msyh.ttc 是微软雅黑）再试。`
    : '找不到可用的字体文件，文字水印没法画（中文水印需要带中文字形的字体）。请用 fontFile 参数指定一个字体文件，如 Windows 的 C:\\Windows\\Fonts\\msyh.ttc（微软雅黑）或 simhei.ttf（黑体）。';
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
  if (!chunks) throw new Error('产物不是有效的 PNG，元数据没法写入。');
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
  if (!segs) throw new Error('产物不是有效的 JPG，元数据没法写入。');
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
  if (/matches no streams|stream map .* matches no/.test(s)) {
    return '这个视频里没有字幕轨（或指定的字幕轨序号不存在），抽不出字幕。确认源文件带内嵌字幕，或换一条 subtitleTrack 序号再试。';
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

export async function probeHardwareEncoders(ffmpegPath, encoders, runner = defaultRunner, platform = process.platform) {
  if (!ffmpegPath) return [];
  const candidates = (HARDWARE_ENCODERS[platform] || HARDWARE_ENCODERS.linux)
    .filter((encoder) => encoders.has(encoder));
  const verified = [];
  for (const encoder of candidates) {
    const key = `${ffmpegPath}|${encoder}`;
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
    if (await hardwareProbeCache.get(key)) verified.push(encoder);
  }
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

export async function checkEnvironment(opts = {}) {
  const runner = opts.runner || defaultRunner;
  const ff = await findBinary('ffmpeg', { ...opts, runner });
  const fp = await findBinary('ffprobe', { ...opts, runner });
  const encoders = ff.path ? await listEncoders(ff.path, runner) : new Set();
  const filters = ff.path ? await listFilters(ff.path, runner) : new Set();
  const platformForHardware = opts.platform || process.platform;
  const hardwareEncoders = ff.path
    ? await probeHardwareEncoders(ff.path, encoders, runner, platformForHardware)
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
      tags,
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
        args.push('-frames:v', '1', '-c:v', 'libwebp', '-quality', String(o.imageQuality ?? preset.webpQ));
      } else if (target === 'avif') {
        args.push('-frames:v', '1', '-c:v', 'libaom-av1', '-crf', String(preset.avifCrf), '-b:v', '0', '-still-picture', '1');
      } else if (target === 'png') {
        args.push('-frames:v', '1', '-compression_level', '6');
      } else {
        args.push('-frames:v', '1');
      }
    }
    args.push(...metadataArgs(extras), output);
    return args;
  }
  if (kind === 'audio' || (kind === 'video' && AUDIO_TARGETS.includes(target))) {
    args.push('-vn', ...metadataArgs(extras));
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
      ? `${pipe.graph};[v]split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`
      : `[0:v]${pipe.chain.join(',')},split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`;
    args.push('-filter_complex', graph, '-loop', '0', output);
    return args;
  }
  const crf = o.videoCrf ?? preset.crf;
  const kbps = o.audioBitrateKbps || Math.min(preset.audioKbps, 192);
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
          '-c:a', 'libopus', '-b:a', `${Math.min(kbps, 160)}k`);
      } else {
        args.push('-c:v', 'libvpx-vp9', '-crf', String(preset.vp9Crf), '-b:v', '0', '-row-mt', '1',
          '-c:a', 'libopus', '-b:a', `${Math.min(kbps, 160)}k`);
      }
      break;
    case 'avi':
      args.push('-c:v', 'mpeg4', '-q:v', '4', '-c:a', 'libmp3lame', '-b:a', `${kbps}k`);
      break;
    case 'wmv':
      args.push('-c:v', 'wmv2', '-b:v', '2M', '-c:a', 'wmav2', '-b:a', `${kbps}k`);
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
  if (!args.target && !args.imageTo && !args.audioTo && !args.videoTo) {
    throw new Error('请指定目标格式：target（统一）或 imageTo/audioTo/videoTo（按类型）。只编辑不换格式时，把目标格式填成和源文件一样的即可，如 mp4 裁剪后还是 mp4。');
  }
  const edit = normalizeEdit(args); // throws Chinese, actionable errors
  const extras = normalizeExtras(args); // watermark/subtitle/metadata, same
  // Resolve shared extras prerequisites once: font for text watermark,
  // existence of the watermark image / subtitle file. Missing pieces
  // fail only the items that need them, with guidance.
  const font = extras && extras.watermarkText
    ? await findFontFile({ explicitPath: extras.fontFile, platform: deps.platform, env: deps.env })
    : null;
  const watermarkImageOk = extras && extras.watermarkImage ? await exists(extras.watermarkImage) : true;
  const subtitleFileOk = extras && extras.subtitleFile ? await exists(extras.subtitleFile) : true;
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
    input: p.input, kind: '', target: '', output: '', status: p.status, method: '', reason: p.reason, edits: '',
  }));
  const taken = new Set();
  // Reserve names that already exist on disk when policy is rename/skip.
  const policy = args.overwrite || 'rename';
  for (const file of files) {
    const kind = classifyByExtension(file);
    if (!kind) {
      items.push({ input: file, kind: '', target: '', output: '', status: 'skipped', method: '', edits: '', reason: `不支持的输入格式 .${extOf(file)}（这不是图片、音频或视频文件）` });
      continue;
    }
    const target = resolveTarget(kind, args);
    if (!target) {
      items.push({ input: file, kind, target: '', output: '', status: 'skipped', method: '', edits: '', reason: `没有给${kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频'}指定目标格式` });
      continue;
    }
    if (!allowedTargets(kind).includes(target)) {
      items.push({ input: file, kind, target, output: '', status: 'skipped', method: '', edits: '', reason: `${kind} 不能转成 ${target}；可选：${allowedTargets(kind).join('/')}` });
      continue;
    }
    const { applied, ignored } = applicableEdit(edit, kind, target);
    const { applied: appliedExtras, ignored: ignoredExtras } = applicableExtras(extras, kind, target);
    const editsText = [describeEdit(applied, ignored), describeExtras(appliedExtras, ignoredExtras)]
      .filter(Boolean).join('；');
    const allIgnored = [...ignored, ...ignoredExtras];
    if (appliedExtras && appliedExtras.watermarkText && font && !font.path) {
      items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, reason: fontMissingReason(extras.fontFile) });
      continue;
    }
    if (appliedExtras && appliedExtras.watermarkImage && !watermarkImageOk) {
      items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, reason: `水印图「${extras.watermarkImage}」不存在，请确认 watermarkImage 路径正确再试。` });
      continue;
    }
    if (appliedExtras && appliedExtras.subtitleFile && !subtitleFileOk) {
      items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, reason: `字幕文件「${extras.subtitleFile}」不存在，请确认 subtitleFile 路径正确再试。` });
      continue;
    }
    if (normalizeTarget(extOf(file)) === target && !applied && !appliedExtras) {
      // Same format and nothing to edit: nothing to do. With an applied
      // edit (e.g. trim an mp4 into a shorter mp4) it falls through and
      // is really processed below.
      const sameReason = allIgnored.length
        ? `已经是目标格式，且${allIgnored.join('；')}，没有可执行的操作`
        : '已经是目标格式';
      if (deps.ffprobePath) {
        // Same extension is not proof of a valid file: probe it so a
        // corrupt file is reported as failed instead of silently skipped.
        const probe = await probeFile(deps.ffprobePath, file, runner, deps.signal);
        if (!probe || (!probe.hasVideo && !probe.hasAudio)) {
          items.push({
            input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText,
            reason: `文件已损坏或不是有效的 ${target} 文件，无法读取，换一个能正常打开的源文件再试`,
          });
          continue;
        }
        items.push({ input: file, kind, target, output: '', status: 'skipped', method: '', edits: editsText, reason: sameReason });
      } else {
        items.push({
          input: file, kind, target, output: '', status: 'skipped', method: '', edits: editsText,
          reason: `${sameReason}（未装 ffprobe，未验证文件是否损坏）`,
        });
      }
      continue;
    }
    const outDir = args.outputDir ? path.resolve(String(args.outputDir)) : path.join(path.dirname(file), 'converted');
    const desired = path.join(outDir, `${path.basename(file, path.extname(file))}.${target}`);
    const output = await resolveOutputPath(desired, taken, policy);
    if (!output) {
      items.push({ input: file, kind, target, output: desired, status: 'skipped', method: '', edits: editsText, reason: '输出文件已存在，按 skip 策略跳过' });
      continue;
    }
    let method = 'reencode';
    if (appliedExtras && appliedExtras.extractSubtitle) {
      method = 'extract';
      if (deps.ffprobePath) {
        const probe = await probeFile(deps.ffprobePath, file, runner, deps.signal);
        if (!probe || !probe.subtitleCount) {
          items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, reason: '这个视频没有内嵌字幕轨，抽不出字幕。确认源文件带内嵌字幕（外挂 .srt 文件不算）再试。' });
          continue;
        }
        if ((appliedExtras.subtitleTrack || 0) >= probe.subtitleCount) {
          items.push({ input: file, kind, target, output: '', status: 'failed', method: '', edits: editsText, reason: `这个视频只有 ${probe.subtitleCount} 条字幕轨，subtitleTrack 要填 0 到 ${probe.subtitleCount - 1}（0 是第一条）。` });
          continue;
        }
      }
    } else if (!applied && !extrasForceReencode(appliedExtras)) {
      // No edit/watermark/burn: stream copy when the container allows
      // it (metadata-only changes copy too). Same-format png/jpg
      // metadata is a byte copy plus chunk/EXIF rewrite.
      if (kind === 'image' && ['png', 'jpg'].includes(target) && normalizeTarget(extOf(file)) === target) {
        method = 'copy';
      } else if (deps.ffprobePath) {
        const probe = await probeFile(deps.ffprobePath, file, runner, deps.signal);
        if (probe && canStreamCopy(kind, target, probe)) method = 'copy';
      }
    }
    items.push({ input: file, kind, target, output, status: 'ready', method, edits: editsText, reason: '' });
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
    edits: [
      describeEdit(edit),
      describeExtras(extras),
      `硬件加速 ${normalizeHardwareAcceleration(args)}`,
    ].filter(Boolean).join('；'),
    note: ffprobeAvailable
      ? ''
      : '未找到 ffprobe，已降级：本次预检按文件扩展名分类出计划，编辑/水印/字幕/元数据参数照常会应用；但无法预测直接拷贝、无法验证同格式文件是否损坏、无法预先确认视频有没有字幕轨，转换后产物也无法验收核对尺寸/时长/帧率/元数据。装上 ffprobe（与 ffmpeg 同目录即可）后重启 DSH 可恢复完整功能。',
    items,
  };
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
  const { ffmpegPath, ffprobePath, runner, signal, args } = ctx;
  const started = Date.now();
  const { applied: edit, ignored } = applicableEdit(normalizeEdit(args), item.kind, item.target);
  const { applied: extras, ignored: ignoredExtras } = applicableExtras(normalizeExtras(args), item.kind, item.target);
  const base = {
    input: item.input, output: item.output, kind: item.kind, target: item.target,
    status: 'failed', method: '', encoder: '', reason: '', verify: '',
    edits: [describeEdit(edit, ignored), describeExtras(extras, ignoredExtras)].filter(Boolean).join('；'),
    bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
  };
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
    base.reason = `水印图「${extras.watermarkImage}」不存在，请确认 watermarkImage 路径正确再试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  if (extras && extras.subtitleFile && !(await exists(extras.subtitleFile))) {
    base.reason = `字幕文件「${extras.subtitleFile}」不存在，请确认 subtitleFile 路径正确再试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  const probe = ffprobePath ? await probeFile(ffprobePath, item.input, runner, signal) : null;
  if (extras && extras.extractSubtitle && probe && !probe.subtitleCount) {
    base.reason = '这个视频没有内嵌字幕轨，抽不出字幕。确认源文件带内嵌字幕（外挂 .srt 文件不算）再试。';
    base.elapsedMs = Date.now() - started;
    return base;
  }
  if (edit && edit.trimStart && probe && probe.durationSec > 0 && edit.trimStart >= probe.durationSec) {
    base.reason = `裁剪起点 ${edit.trimStart} 秒已经超过这个文件的总时长（${probe.durationSec.toFixed(1)} 秒），截不到任何内容。把 trimStart 改小一点再试。`;
    base.elapsedMs = Date.now() - started;
    return base;
  }
  // Edits/watermark/burned subtitles force re-encoding. Metadata-only
  // changes stream-copy when possible; same-format png/jpg metadata is
  // a byte copy plus PNG chunk / JPEG EXIF rewrite (no quality loss).
  const imageMetadataCopy = item.kind === 'image' && ['png', 'jpg'].includes(item.target)
    && normalizeTarget(extOf(item.input)) === item.target
    && !edit && extras && (extras.metadata || extras.clearMetadata)
    && !extras.watermarkText && !extras.watermarkImage;
  const tryCopy = imageMetadataCopy
    || (!edit && !extrasForceReencode(extras) && !(extras && extras.extractSubtitle)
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
          kind: item.kind, target: item.target, percent: p.percent, outTimeSec: p.outTimeSec,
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
          verifyReason = `元数据写入失败：${err && err.message ? err.message : err}半成品已清理。`;
        }
      }
      let subtitleCues = 0;
      if (verifyOk && extras && extras.extractSubtitle) {
        const text = await fs.readFile(tmpOut, 'utf8').catch(() => '');
        subtitleCues = (text.match(/-->/g) || []).length;
        if (!text.trim() || subtitleCues === 0) {
          verifyOk = false;
          verifyReason = '抽出的字幕是空的：这条字幕轨可能没有内容，或选错了轨。换一条 subtitleTrack 序号再试，半成品已清理。';
        }
      }
      // Image metadata can be read back without ffprobe.
      if (verifyOk && args.verify !== false && !ffprobePath && imageMetadata) {
        const actualTags = await parseImageMetadata(tmpOut).catch(() => ({}));
        if (extras.metadata && metadataMismatches(extras.metadata, actualTags).length) {
          verifyOk = false;
          verifyReason = '产物验收没通过：图片元数据没有写进去，半成品已清理。';
        } else if (extras.clearMetadata && !extras.metadata
          && METADATA_FIELDS.some((f) => actualTags[f])) {
          verifyOk = false;
          verifyReason = '产物验收没通过：图片元数据没有清掉，半成品已清理。';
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
            ? '裁剪后没有生成可播放的内容，裁剪范围可能超出了文件本身的时长。把 trimStart/trimEnd 改到文件时长以内再试，半成品已清理。'
            : explainFfmpegError('输出文件无法被 ffprobe 读取', { target: item.target });
        } else {
          // Duration: compare against the post-trim expectation when
          // trimming, otherwise against the source duration.
          const expectedDur = expectedTrimDuration(edit, probe ? probe.durationSec : 0);
          if (item.kind !== 'image' && outProbe.durationSec > 0 && expectedDur > 0
            && Math.abs(outProbe.durationSec - expectedDur) > Math.max(1, expectedDur * 0.15)) {
            verifyOk = false; verifyReason = `产物验收没通过：裁剪后时长应约 ${expectedDur.toFixed(1)}s，实际 ${outProbe.durationSec.toFixed(1)}s，半成品已清理。源文件可能已损坏，换一个源文件再试。`;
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
              verifyOk = false; verifyReason = `产物验收没通过：编辑后尺寸应约 ${exp.width}×${exp.height}，实际 ${outProbe.width}×${outProbe.height}，半成品已清理。`;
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
              verifyOk = false; verifyReason = `产物验收没通过：加水印/字幕后尺寸应约 ${expW}×${expH}，实际 ${outProbe.width}×${outProbe.height}，半成品已清理。`;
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
                verifyReason = `产物验收没通过：元数据${bad.map((f) => METADATA_LABELS[f]).join('、')}没有写进去（这个格式可能不保存该字段），半成品已清理。`;
              }
            }
            if (verifyOk && extras.clearMetadata && !extras.metadata) {
              const left = METADATA_FIELDS.filter((f) => actualTags[f]);
              if (left.length) {
                verifyOk = false;
                verifyReason = `产物验收没通过：元数据${left.map((f) => METADATA_LABELS[f]).join('、')}没有清掉，半成品已清理。`;
              }
            }
          }
          // Frame rate after fps edit (GIF probe reports the gif rate).
          if (verifyOk && edit && edit.fps && outProbe.fps > 0
            && Math.abs(outProbe.fps - edit.fps) > Math.max(1, edit.fps * 0.1)) {
            verifyOk = false; verifyReason = `产物验收没通过：帧率应约 ${edit.fps}fps，实际 ${outProbe.fps}fps，半成品已清理。`;
          }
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
              + (extras && extras.clearMetadata && !extras.metadata ? ' · 元数据已清除' : '');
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
    ? '已选择强制硬件加速，但没有检测到可用的硬件编码器（NVIDIA NVENC / Intel Quick Sync / AMD AMF / Apple VideoToolbox）。把硬件加速改成自动或关闭再试，或检查显卡驱动。'
    : lastError || '转换失败';
  base.elapsedMs = Date.now() - started;
  return base;
}

// Resolve ffmpeg/ffprobe and build the plan. Shared by the synchronous
// convertBatch and the background job model so both behave identically.
async function prepareBatch(args, deps = {}) {
  normalizeEdit(args); // illegal edit params error before any other work
  normalizeExtras(args); // illegal watermark/subtitle/metadata params too
  const hardwareMode = normalizeHardwareAcceleration(args);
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
  if (hardwareMode !== 'off' && hardwareEncoders === null) {
    const encoders = await listEncoders(ffmpegPath, runner);
    hardwareEncoders = await probeHardwareEncoders(
      ffmpegPath, encoders, runner, deps.platform || process.platform,
    );
  }
  const plan = await planConversion(args, { runner, ffprobePath, signal: deps.signal });
  return { runner, ffmpegPath, ffprobePath, plan, hardwareMode, hardwareEncoders: hardwareEncoders || [] };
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
        reason: item.reason, verify: '', edits: item.edits || '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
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
          status: 'failed', method: '', encoder: '', reason: '已取消，未开始转换，原文件没有动。',
          verify: '', edits: item.edits || '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
        };
      } else {
        const itemProgress = onProgress ? (ev) => onProgress({ ...ev, jobIndex: item._jobIndex }) : null;
        if (itemProgress) itemProgress({ type: 'item-start', input: item.input, output: item.output, kind: item.kind, target: item.target });
        try {
          result = await convertOne(item, {
            ffmpegPath, ffprobePath, runner, signal, args, reserved, onProgress: itemProgress, hardwareEncoders,
          });
        } catch (err) {
          // One file blowing up (mkdir/publish/...) must not fail the batch.
          result = {
            input: item.input, output: item.output, kind: item.kind, target: item.target,
            status: 'failed', method: '', encoder: '',
            reason: explainFfmpegError(err && err.message ? err.message : String(err), { target: item.target }),
            verify: '', edits: item.edits || '', bytesIn: 0, bytesOut: 0, durationSec: 0, width: 0, height: 0, fps: 0, elapsedMs: 0,
          };
        }
      }
      results.push(result);
      if (onProgress) onProgress({ type: 'item-done', input: result.input, output: result.output, jobIndex: item._jobIndex, result });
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

function jobSnapshot(job) {
  const entries = job.entries.map((e) => ({ ...e }));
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
  return {
    jobId: job.jobId,
    state: job.state,
    queuePosition: queuePositionFor(job),
    hardwareAcceleration: job.hardwareMode,
    hardwareEncoders: [...job.hardwareEncoders],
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
    elapsedMs: job.elapsedBaseMs + segmentMs,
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
      job.message = '已取消，正在跑的 ffmpeg 已停下，半成品已清理，原文件没有动。';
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
      job.message = '已暂停。已完成的文件保留，未完成的文件续转时从头开始；排队中的其他任务可以继续。';
      if (!jobQueue.includes(job.jobId)) jobQueue.unshift(job.jobId);
    } else {
      finalizeJob(job);
    }
  } catch (err) {
    if (job.cancelRequested || controller.signal.aborted) {
      job.state = 'cancelled';
      job.message = '已取消，正在跑的 ffmpeg 已停下，半成品已清理，原文件没有动。';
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
    entries: prepared.plan.items.map((item) => ({
      input: item.input, output: item.output, kind: item.kind, target: item.target,
      state: item.status === 'ready' ? 'queued'
        : (item.status === 'missing' || item.status === 'failed') ? 'failed' : 'skipped',
      percent: item.status === 'ready' ? 0 : 100,
      reason: item.status === 'ready' ? '' : item.reason,
      verify: '', method: '', encoder: '', edits: item.edits || '', bytesOut: 0,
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
    job.message = '正在暂停，正在跑的 ffmpeg 会停下，半成品会清理。';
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
    job.message = '正在取消，正在跑的 ffmpeg 会停下，半成品会清理。';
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
