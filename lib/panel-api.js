// HTTP API for the dsh-media-convert sidebar panel.
//
// The route itself is registered by lib/index.js with auth: 'required'.
// This handler exposes environment check, dry-run planning, and the same
// in-memory background job engine used by the agent tools. Requests are
// whitelist-validated: the panel cannot choose an ffmpeg binary, force an
// overwrite, or pass arbitrary conversion parameters through this API.
export const PANEL_API_PREFIX = '/media-convert/api';
export const PANEL_VERSION = '0.15.2';

// 512 KB (was 256 KB before v0.8.0): per-file overrides add one small
// object per file on top of the path list; 500 paths plus overrides
// still fit comfortably, and the cap keeps the route bounded.
const MAX_BODY_BYTES = 512 * 1024;
const MAX_INPUTS = 500;
const MAX_PATH_CHARS = 4096;
const MAX_TRACKED_PANEL_JOBS = 20;
const PANEL_HEADER = 'x-dsh-media-convert-panel';

const IMAGE_TARGETS = new Set(['png', 'jpg', 'webp', 'gif', 'bmp', 'tiff', 'avif']);
const AUDIO_TARGETS = new Set(['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff']);
const VIDEO_TARGETS = new Set([
  'mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'gif',
  'mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff', 'srt',
]);
const QUALITIES = new Set(['high', 'balanced', 'small']);
const HARDWARE_MODES = new Set(['auto', 'off', 'on']);
const WATERMARK_POSITIONS = new Set([
  'top-left', 'top', 'top-right', 'left', 'center', 'right',
  'bottom-left', 'bottom', 'bottom-right',
]);
const WATERMARK_IMAGE_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'avif', 'heic', 'heif',
]);
const SUBTITLE_EXTS = new Set(['srt', 'ass', 'ssa']);

class PanelApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    Object.assign(this, extra);
  }
}

function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(text);
}

function sendError(res, error) {
  const status = error instanceof PanelApiError ? error.status : 500;
  const code = error instanceof PanelApiError ? error.code : 'internal_error';
  const message = error instanceof PanelApiError
    ? error.message
    : '面板接口发生内部错误，请重启 DSH 后重试；对话工具不受影响。';
  const headers = error && error.allow ? { Allow: error.allow } : {};
  const errorBody = { code, message };
  if (error && error.jobId) errorBody.jobId = error.jobId;
  sendJson(res, status, { ok: false, error: errorBody }, headers);
}

function cleanPath(value, field) {
  if (typeof value !== 'string') {
    throw new PanelApiError(400, 'invalid_path', `${field} 必须是文本路径。`);
  }
  const text = value.trim();
  if (!text) throw new PanelApiError(400, 'invalid_path', `${field} 不能为空。`);
  if (text.length > MAX_PATH_CHARS) {
    throw new PanelApiError(400, 'invalid_path', `${field} 长度超出限制，请确认粘贴内容为单个文件或文件夹路径。`);
  }
  if (text.includes('\0')) {
    throw new PanelApiError(400, 'invalid_path', `${field} 包含无效字符，请重新复制路径。`);
  }
  return text;
}

function cleanTarget(value, field, allowed) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new PanelApiError(400, 'invalid_target', `${field} 必须是格式名称。`);
  }
  const target = value.trim().toLowerCase().replace(/^\./, '');
  const normalized = target === 'jpeg' ? 'jpg' : target;
  if (!allowed.has(normalized)) {
    throw new PanelApiError(
      400,
      'invalid_target',
      `${field} 不支持「${value}」，可选：${[...allowed].join('/')}`,
    );
  }
  return normalized;
}

function cleanHardwareAcceleration(value) {
  if (value === undefined || value === null || value === '') return 'auto';
  if (typeof value !== 'string' || !HARDWARE_MODES.has(value)) {
    throw new PanelApiError(400, 'invalid_hardware', '硬件加速只能选自动、关闭或强制硬件。');
  }
  return value;
}

function cleanQuality(value) {
  if (value === undefined || value === null || value === '') return 'balanced';
  if (typeof value !== 'string' || !QUALITIES.has(value)) {
    throw new PanelApiError(400, 'invalid_quality', '质量档位只能选画质优先、均衡或体积优先。');
  }
  return value;
}

// One input, several quality tiers (v0.12.0): a non-empty subset of
// high/balanced/small, returned in canonical order without duplicates.
function cleanQualityTiers(value) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new PanelApiError(400, 'invalid_quality', '一次转多档的档位格式无效，请刷新面板后再选。');
  }
  if (!value.length) {
    throw new PanelApiError(400, 'invalid_quality', '质量档位至少要选一档：画质优先、均衡、体积优先里选一到三档。');
  }
  const picked = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string' || !QUALITIES.has(entry)) {
      throw new PanelApiError(400, 'invalid_quality', '质量档位只能选画质优先、均衡或体积优先，请刷新面板后再选。');
    }
    picked.add(entry);
  }
  return ['high', 'balanced', 'small'].filter((tier) => picked.has(tier));
}

function cleanLocale(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (value !== 'zh' && value !== 'en') {
    throw new PanelApiError(400, 'invalid_locale', '界面语言无效，请刷新面板后重试。');
  }
  return value;
}

// v0.13.2: auto / all / a typed number 1-32.
function cleanConcurrency(value) {
  if (value === undefined || value === null || value === '' || value === 'auto') return 'auto';
  if (value === 'all') return 'all';
  const n = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value.trim()))
    ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > 32) {
    throw new PanelApiError(400, 'invalid_concurrency', '同时转换只能选「自动」「全部」，或输入 1 到 32 之间的整数。');
  }
  return n;
}


function extensionOf(pathText) {
  const name = String(pathText || '').split(/[\\/]/).pop() || '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function cleanOptionalText(value, field, maxChars) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 必须是文本。`);
  }
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > maxChars) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 长度超出限制，上限为 ${maxChars} 个字符。`);
  }
  if (text.includes('\0')) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 里有无效字符，请重新输入。`);
  }
  return text;
}

function cleanOptionalPath(value, field) {
  const text = cleanOptionalText(value, field, MAX_PATH_CHARS);
  return text ? cleanPath(text, field) : undefined;
}

function cleanOptionalNumber(value, field, { min, max, integer = false, hint = '' } = {}) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 必须是数字${hint ? `，${hint}` : ''}。`);
  }
  if (integer && !Number.isInteger(value)) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 必须是整数${hint ? `，${hint}` : ''}。`);
  }
  if (min !== undefined && value < min) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 不能小于 ${min}${hint ? `，${hint}` : ''}。`);
  }
  if (max !== undefined && value > max) {
    throw new PanelApiError(400, 'invalid_advanced', `${field} 不能大于 ${max}${hint ? `，${hint}` : ''}。`);
  }
  return value;
}

function validateAdvancedOptions(body) {
  const advanced = {};
  const put = (key, value) => {
    if (value !== undefined) advanced[key] = value;
  };

  put('trimStart', cleanOptionalNumber(body.trimStart, '裁剪起点', {
    min: 0, hint: '表示从第几秒开始保留，如从 5 秒处开始填 5',
  }));
  put('trimEnd', cleanOptionalNumber(body.trimEnd, '裁剪终点', {
    min: 0, hint: '表示截到第几秒为止',
  }));
  put('trimDuration', cleanOptionalNumber(body.trimDuration, '裁剪时长', {
    min: 0, hint: '表示截取多少秒，如截 10 秒填 10',
  }));
  if (advanced.trimEnd !== undefined && advanced.trimDuration !== undefined) {
    throw new PanelApiError(400, 'invalid_advanced', '裁剪终点和裁剪时长只能选一个：要么截到第几秒，要么截多长。');
  }
  if (advanced.trimEnd !== undefined && advanced.trimEnd <= (advanced.trimStart || 0)) {
    throw new PanelApiError(400, 'invalid_advanced', '裁剪终点必须晚于裁剪起点，不然截出来的片段是空的。');
  }
  if (advanced.trimDuration !== undefined && advanced.trimDuration <= 0) {
    throw new PanelApiError(400, 'invalid_advanced', '裁剪时长必须大于 0 秒。');
  }

  put('width', cleanOptionalNumber(body.width, '目标宽度', {
    min: 1, max: 16384, integer: true, hint: '单位是像素，如 1280',
  }));
  put('height', cleanOptionalNumber(body.height, '目标高度', {
    min: 1, max: 16384, integer: true, hint: '单位是像素，如压到 720p 填 720',
  }));
  put('scale', cleanOptionalNumber(body.scale, '缩放倍数', {
    min: 0, max: 8, hint: '缩到一半填 0.5，放大一倍填 2，不是百分比',
  }));
  if (advanced.scale !== undefined && advanced.scale <= 0) {
    throw new PanelApiError(400, 'invalid_advanced', '缩放倍数必须大于 0，缩到一半填 0.5。');
  }
  if (advanced.scale !== undefined && (advanced.width !== undefined || advanced.height !== undefined)) {
    throw new PanelApiError(400, 'invalid_advanced', '缩放倍数和目标宽高只能选一种。');
  }

  const rotate = cleanOptionalNumber(body.rotate, '旋转角度', { integer: true });
  if (rotate !== undefined) {
    if (![0, 90, 180, 270].includes(rotate)) {
      throw new PanelApiError(400, 'invalid_advanced', '旋转只支持不旋转、顺时针 90、180、270 度。');
    }
    if (rotate !== 0) advanced.rotate = rotate;
  }
  put('fps', cleanOptionalNumber(body.fps, '目标帧率', {
    min: 0, max: 240, hint: '如改成每秒 24 帧填 24',
  }));
  if (advanced.fps !== undefined && advanced.fps <= 0) {
    throw new PanelApiError(400, 'invalid_advanced', '目标帧率必须大于 0，如 24。');
  }

  put('watermarkText', cleanOptionalText(body.watermarkText, '文字水印', 200));
  put('watermarkImage', cleanOptionalPath(body.watermarkImage, '图片水印路径'));
  if (advanced.watermarkImage && !WATERMARK_IMAGE_EXTS.has(extensionOf(advanced.watermarkImage))) {
    throw new PanelApiError(400, 'invalid_advanced', '图片水印必须是 png/jpg/webp 等图片文件的完整路径。');
  }
  const hasWatermark = Boolean(advanced.watermarkText || advanced.watermarkImage);
  const watermarkPosition = cleanOptionalText(body.watermarkPosition, '水印位置', 32);
  if (watermarkPosition !== undefined) {
    if (!WATERMARK_POSITIONS.has(watermarkPosition)) {
      throw new PanelApiError(400, 'invalid_advanced', '水印位置只能选九宫格位置。');
    }
    advanced.watermarkPosition = watermarkPosition;
  }
  put('watermarkOpacity', cleanOptionalNumber(body.watermarkOpacity, '水印透明度', {
    min: 0, max: 1, hint: '0.5 是半透明，1 是完全不透明，不是百分比',
  }));
  if (advanced.watermarkOpacity !== undefined && advanced.watermarkOpacity <= 0) {
    throw new PanelApiError(400, 'invalid_advanced', '水印透明度必须大于 0，0.5 是半透明。');
  }
  put('watermarkFontSize', cleanOptionalNumber(body.watermarkFontSize, '水印字号', {
    min: 8, max: 512, integer: true, hint: '单位是像素，不填按画面高度自动缩放',
  }));
  const watermarkColor = cleanOptionalText(body.watermarkColor, '水印颜色', 32);
  if (watermarkColor !== undefined) {
    if (!/^#[0-9a-fA-F]{6}$/.test(watermarkColor) && !/^[a-zA-Z]+$/.test(watermarkColor)) {
      throw new PanelApiError(400, 'invalid_advanced', '水印颜色可以写 white、yellow，或 #FFCC00 这样的十六进制颜色。');
    }
    advanced.watermarkColor = watermarkColor;
  }
  put('watermarkScale', cleanOptionalNumber(body.watermarkScale, '图片水印大小', {
    min: 0, max: 1, hint: '表示占主画面宽度的比例，0.2 是五分之一宽，不是百分比',
  }));
  if (advanced.watermarkScale !== undefined && advanced.watermarkScale <= 0) {
    throw new PanelApiError(400, 'invalid_advanced', '图片水印大小必须大于 0，0.2 是占主画面五分之一宽。');
  }
  put('fontFile', cleanOptionalPath(body.fontFile, '水印字体文件路径'));
  if (!hasWatermark && (
    advanced.watermarkPosition !== undefined
    || advanced.watermarkOpacity !== undefined
    || advanced.watermarkFontSize !== undefined
    || advanced.watermarkColor !== undefined
    || advanced.watermarkScale !== undefined
    || advanced.fontFile !== undefined
  )) {
    throw new PanelApiError(400, 'invalid_advanced', '请先填写文字水印或图片水印路径，再设置水印位置、透明度等选项。');
  }
  if (advanced.fontFile && !advanced.watermarkText) {
    throw new PanelApiError(400, 'invalid_advanced', '字体文件仅对文字水印有效，请先填写文字水印。');
  }

  put('subtitleFile', cleanOptionalPath(body.subtitleFile, '字幕文件路径'));
  if (advanced.subtitleFile && !SUBTITLE_EXTS.has(extensionOf(advanced.subtitleFile))) {
    throw new PanelApiError(400, 'invalid_advanced', '烧录字幕仅支持 .srt 或 .ass 字幕文件。');
  }
  put('subtitleTrack', cleanOptionalNumber(body.subtitleTrack, '字幕轨序号', {
    min: 0, max: 31, integer: true, hint: '0 是第一条字幕轨，1 是第二条',
  }));

  put('metadataTitle', cleanOptionalText(body.metadataTitle, '元数据标题', 500));
  put('metadataArtist', cleanOptionalText(body.metadataArtist, '元数据作者', 500));
  put('metadataAlbum', cleanOptionalText(body.metadataAlbum, '元数据专辑', 500));
  put('metadataComment', cleanOptionalText(body.metadataComment, '元数据备注', 500));
  const metadataDate = cleanOptionalText(body.metadataDate, '元数据日期', 32);
  if (metadataDate !== undefined) {
    if (!/^\d{4}(-\d{2}(-\d{2}([ T]\d{2}:\d{2}(:\d{2})?)?)?)?$/.test(metadataDate)) {
      throw new PanelApiError(400, 'invalid_advanced', '元数据日期请填写年份（例如 2026）或日期（例如 2026-12-28）。');
    }
    advanced.metadataDate = metadataDate;
  }
  if (body.clearMetadata === true) advanced.clearMetadata = true;

  return advanced;
}

const ALL_TARGETS = new Set([...IMAGE_TARGETS, ...AUDIO_TARGETS, ...VIDEO_TARGETS]);

// Per-file overrides from the panel: keyed by an input path already in
// the request. Only whitelisted fields survive; the panel UI sends
// targetFormat/quality/qualityTiers/hardwareAcceleration, advanced fields are also
// accepted here (validated like batch advanced options) for API users.
function validatePanelPerFile(body, inputs) {
  if (body.perFile === undefined || body.perFile === null) return undefined;
  if (typeof body.perFile !== 'object' || Array.isArray(body.perFile)) {
    throw new PanelApiError(400, 'invalid_per_file', '逐文件单独设置格式无效，请刷新面板后重试。');
  }
  const inputSet = new Set(inputs);
  const entries = Object.entries(body.perFile);
  if (entries.length > MAX_INPUTS) {
    throw new PanelApiError(400, 'invalid_per_file', `逐文件单独设置最多 ${MAX_INPUTS} 个文件，请分批处理。`);
  }
  const perFile = {};
  for (const [rawKey, override] of entries) {
    const key = cleanPath(rawKey, '单独设置的文件路径');
    if (!inputSet.has(key)) {
      throw new PanelApiError(400, 'invalid_per_file', `单独设置里的路径「${key}」不在待转换列表里，请刷新面板后重新设置。`);
    }
    if (!override || typeof override !== 'object' || Array.isArray(override)) {
      throw new PanelApiError(400, 'invalid_per_file', '某个文件的单独设置格式无效，请刷新面板后重试。');
    }
    const clean = {};
    const targetFormat = cleanTarget(override.targetFormat ?? override.target, '单独目标格式', ALL_TARGETS);
    if (targetFormat !== undefined) clean.targetFormat = targetFormat;
    if (override.quality !== undefined && override.quality !== null && override.quality !== '') {
      clean.quality = cleanQuality(override.quality);
    }
    const overrideTiers = cleanQualityTiers(override.qualityTiers);
    if (overrideTiers !== undefined) clean.qualityTiers = overrideTiers;
    if (override.hardwareAcceleration !== undefined && override.hardwareAcceleration !== null && override.hardwareAcceleration !== '') {
      clean.hardwareAcceleration = cleanHardwareAcceleration(override.hardwareAcceleration);
    }
    const outputName = cleanOptionalText(override.outputName, '输出文件名', 220);
    if (outputName !== undefined) {
      if (/[\\/]/.test(outputName) || /[:*?"<>|]/.test(outputName)) {
        throw new PanelApiError(400, 'invalid_per_file', '输出文件名只能填文件名、不能带文件夹路径，也不能有 : * ? " < > | 这些字符。');
      }
      clean.outputName = outputName;
    }
    const outputDir = cleanOptionalPath(override.outputDir, '输出位置');
    if (outputDir !== undefined) clean.outputDir = outputDir;
    Object.assign(clean, validateAdvancedOptions(override));
    if (Object.keys(clean).length) perFile[key] = clean;
  }
  return Object.keys(perFile).length ? perFile : undefined;
}

export function validatePanelPlanRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PanelApiError(400, 'invalid_body', '面板请求格式无效，请刷新面板后重试。');
  }
  if (!Array.isArray(body.inputs) || body.inputs.length === 0) {
    throw new PanelApiError(400, 'missing_inputs', '请先拖入至少一个文件，或粘贴一个本机路径。');
  }
  if (body.inputs.length > MAX_INPUTS) {
    throw new PanelApiError(400, 'too_many_inputs', `一次最多处理 ${MAX_INPUTS} 个路径，请分批拖入。`);
  }

  const inputs = [];
  const seen = new Set();
  for (const raw of body.inputs) {
    const input = cleanPath(raw, '文件路径');
    if (!seen.has(input)) {
      seen.add(input);
      inputs.push(input);
    }
  }

  const qualityTiers = cleanQualityTiers(body.qualityTiers);
  const args = {
    inputs,
    imageTo: cleanTarget(body.imageTo, '图片目标格式', IMAGE_TARGETS),
    audioTo: cleanTarget(body.audioTo, '音频目标格式', AUDIO_TARGETS),
    videoTo: cleanTarget(body.videoTo, '视频目标格式', VIDEO_TARGETS),
    quality: cleanQuality(body.quality),
    ...(qualityTiers ? { qualityTiers } : {}),
    ...(cleanLocale(body.locale) ? { locale: cleanLocale(body.locale) } : {}),
    hardwareAcceleration: cleanHardwareAcceleration(body.hardwareAcceleration),
    concurrency: cleanConcurrency(body.concurrency),
    recursive: body.recursive === true,
    // The panel never overwrites an existing output. A repeated run gets
    // the next free (1), (2), ... name from the conversion engine.
    overwrite: 'rename',
  };
  if (body.outputDir !== undefined && body.outputDir !== null && String(body.outputDir).trim() !== '') {
    args.outputDir = cleanPath(body.outputDir, '输出文件夹');
  }
  if (!args.imageTo && !args.audioTo && !args.videoTo) {
    throw new PanelApiError(400, 'missing_target', '请至少选择一种目标格式。');
  }
  const result = { ...args, ...validateAdvancedOptions(body) };
  const perFile = validatePanelPerFile(body, inputs);
  if (perFile) result.perFile = perFile;
  return result;
}

// Planning and starting deliberately accept exactly the same whitelist.
export const validatePanelConversionRequest = validatePanelPlanRequest;


// Probe request (v0.14.0): paths + recursive only, same caps as plan.
export function validatePanelProbeRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new PanelApiError(400, 'invalid_body', '面板请求格式无效，请刷新面板后重试。');
  }
  for (const key of Object.keys(body)) {
    if (key !== 'inputs' && key !== 'recursive') {
      throw new PanelApiError(400, 'invalid_body', `文件识别不支持「${key}」这个参数，请刷新面板后重试。`);
    }
  }
  if (!Array.isArray(body.inputs) || body.inputs.length === 0) {
    throw new PanelApiError(400, 'missing_inputs', '请先拖入至少一个文件，或粘贴一个本机路径。');
  }
  if (body.inputs.length > MAX_INPUTS) {
    throw new PanelApiError(400, 'too_many_inputs', `一次最多处理 ${MAX_INPUTS} 个路径，请分批拖入。`);
  }
  const inputs = [];
  const seen = new Set();
  for (const raw of body.inputs) {
    const input = cleanPath(raw, '文件路径');
    if (!seen.has(input)) { seen.add(input); inputs.push(input); }
  }
  return { inputs, recursive: body.recursive === true };
}

export function validatePanelJobId(value) {
  if (typeof value !== 'string' || !/^job-[a-z0-9]+-[0-9]+$/i.test(value.trim())) {
    throw new PanelApiError(400, 'invalid_job_id', '任务编号无效，请刷新面板后重试。');
  }
  return value.trim();
}

async function readJsonBody(req, maxBodyBytes, actionLabel) {
  const contentType = String((req.headers && req.headers['content-type']) || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    throw new PanelApiError(415, 'unsupported_media_type', `${actionLabel}请求必须使用 JSON，请刷新面板后重试。`);
  }

  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBodyBytes) {
      throw new PanelApiError(413, 'body_too_large', '拖入的路径太多了，请分批处理。');
    }
    chunks.push(buffer);
  }
  if (total === 0) {
    throw new PanelApiError(400, 'invalid_json', `${actionLabel}请求内容为空，请重新拖入文件后重试。`);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PanelApiError(400, 'invalid_json', `${actionLabel}请求内容无法解析，请刷新面板后重试。`);
  }
}

function parsedUrl(req) {
  try {
    return new URL(req.url || '/', 'http://127.0.0.1');
  } catch {
    return new URL('/', 'http://127.0.0.1');
  }
}

function methodError(actionLabel, allow) {
  return new PanelApiError(
    405,
    'method_not_allowed',
    `${actionLabel}只支持 ${allow}。`,
    { allow },
  );
}

function requirePanelHeader(req) {
  // Mutating routes require a custom header in addition to host auth and
  // JSON. A cross-site simple form cannot add it, and a cross-site fetch
  // that tries would need a CORS preflight this API never grants.
  const value = req.headers && req.headers[PANEL_HEADER];
  if (String(value || '') !== '1') {
    throw new PanelApiError(403, 'panel_header_required', '这个请求不是从格式转换面板发出的，已拦下。');
  }
}

function conversionError(error, actionLabel) {
  const message = error && error.message ? String(error.message) : '';
  if (/未找到 ffmpeg|ffmpeg.*未找到|无法转换|不存在|没有权限|磁盘|目标格式|路径|裁剪|宽度|高度|缩放|旋转|帧率|水印|字幕|元数据|字体|逐文件|单独设置|质量档位|硬件加速/.test(message)) {
    return new PanelApiError(422, 'conversion_failed', `${actionLabel}失败：${message.slice(0, 800)}`);
  }
  return error;
}

export function createPanelRouteHandler(deps = {}) {
  const checkEnvironment = deps.checkEnvironment;
  const planConversion = deps.planConversion;
  const probeInputs = deps.probeInputs;
  const findBinary = deps.findBinary;
  const startConversionJob = deps.startConversionJob;
  const getConversionJob = deps.getConversionJob;
  const pauseConversionJob = deps.pauseConversionJob;
  const resumeConversionJob = deps.resumeConversionJob;
  const cancelConversionJob = deps.cancelConversionJob;
  const installFfmpeg = deps.installFfmpeg;
  const cancelFfmpegInstall = deps.cancelFfmpegInstall;
  const getFfmpegInstallStatus = deps.getFfmpegInstallStatus;
  const maxBodyBytes = deps.maxBodyBytes || MAX_BODY_BYTES;
  if (typeof checkEnvironment !== 'function' || typeof planConversion !== 'function') {
    throw new TypeError('panel API requires checkEnvironment and planConversion');
  }

  // Jobs started from this panel, newest last. This lets a reopened panel
  // recover the queue. The core job engine runs one batch at a time and
  // queues the rest; agent-tool jobs share that same queue.
  const panelJobIds = [];
  const rememberJob = (jobId) => {
    const existing = panelJobIds.indexOf(jobId);
    if (existing >= 0) panelJobIds.splice(existing, 1);
    panelJobIds.push(jobId);
    while (panelJobIds.length > MAX_TRACKED_PANEL_JOBS) panelJobIds.shift();
  };
  const snapshotFor = (jobId) => (
    typeof getConversionJob === 'function' ? getConversionJob(jobId) : null
  );
  const panelJobs = () => panelJobIds
    .map((jobId) => snapshotFor(jobId))
    .filter(Boolean)
    .reverse();
  const latestPanelJob = () => {
    for (let i = panelJobIds.length - 1; i >= 0; i -= 1) {
      const job = snapshotFor(panelJobIds[i]);
      if (job) return job;
    }
    return null;
  };
  const requireJobEngine = () => {
    if (
      typeof startConversionJob !== 'function'
      || typeof getConversionJob !== 'function'
      || typeof pauseConversionJob !== 'function'
      || typeof resumeConversionJob !== 'function'
      || typeof cancelConversionJob !== 'function'
    ) {
      throw new PanelApiError(501, 'panel_job_unavailable', '面板转换引擎未挂载，请完全退出并重新启动 DSH 后重试。');
    }
  };

  return async function panelRouteHandler(req, res) {
    try {
      const url = parsedUrl(req);
      const pathname = url.pathname;
      const method = String(req.method || 'GET').toUpperCase();

      if (pathname === `${PANEL_API_PREFIX}/check`) {
        if (method !== 'GET') throw methodError('环境检查', 'GET');
        // 模拟未安装 test switch: pretend no system ffmpeg exists so the
        // one-click install flow can be tested on a machine that already
        // has ffmpeg, without touching the real install.
        const simulateMissing = url.searchParams.get('simulateMissing') === '1';
        const environment = await checkEnvironment(
          simulateMissing ? { ignoreSystemFfmpeg: true } : {},
        );
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: true,
            simulateMissing,
            environment,
            install: typeof getFfmpegInstallStatus === 'function'
              ? getFfmpegInstallStatus() : null,
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/install-ffmpeg`) {
        if (method !== 'POST') throw methodError('一键安装 ffmpeg', 'POST');
        requirePanelHeader(req);
        if (typeof installFfmpeg !== 'function') {
          throw new PanelApiError(501, 'install_unavailable', '一键安装未挂载，请完全退出并重新启动 DSH 后重试。');
        }
        const body = await readJsonBody(req, maxBodyBytes, '一键安装 ffmpeg');
        const simulateMissing = Boolean(body && body.simulateMissing === true);
        const sourceChoice = ['auto', 'official', 'backup'].includes(body && body.sourceChoice)
          ? body.sourceChoice : 'auto';
        // Fire and poll: downloading ~114 MB must not hold the request.
        // installFfmpeg itself refuses duplicates (already-downloaded copy,
        // working system ffmpeg, or an install already in flight).
        const running = installFfmpeg({
          sourceChoice,
          ignoreSystemFfmpeg: simulateMissing,
          checkSystemFfmpeg: async () => {
            const environment = await checkEnvironment({});
            return {
              found: Boolean(environment.ffmpegFound
                && environment.ffmpegSource !== 'bundled-download'),
              path: environment.ffmpegPath,
              version: environment.ffmpegVersion,
            };
          },
        });
        if (running && typeof running.catch === 'function') running.catch(() => {});
        sendJson(res, 202, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: false,
            install: typeof getFfmpegInstallStatus === 'function'
              ? getFfmpegInstallStatus() : { state: 'downloading' },
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/install-ffmpeg/cancel`) {
        if (method !== 'POST') throw methodError('取消下载 ffmpeg', 'POST');
        requirePanelHeader(req);
        if (typeof cancelFfmpegInstall !== 'function') {
          throw new PanelApiError(501, 'install_cancel_unavailable', '取消下载未挂载，请完全退出并重新启动 DSH 后重试。');
        }
        const body = await readJsonBody(req, maxBodyBytes, '取消下载 ffmpeg');
        void body;
        // Aborts every download connection host-side; the installer then
        // deletes the .part + sidecar and reports state 'cancelled' via
        // the status route the panel already polls.
        const cancelled = cancelFfmpegInstall();
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: false,
            cancelled: Boolean(cancelled),
            install: typeof getFfmpegInstallStatus === 'function'
              ? getFfmpegInstallStatus() : { state: 'idle' },
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/install-ffmpeg/status`) {
        if (method !== 'GET') throw methodError('查询 ffmpeg 安装进度', 'GET');
        requirePanelHeader(req);
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: true,
            install: typeof getFfmpegInstallStatus === 'function'
              ? getFfmpegInstallStatus() : { state: 'idle' },
          },
        });
        return;
      }


      if (pathname === `${PANEL_API_PREFIX}/probe`) {
        if (method !== 'POST') throw methodError('文件识别', 'POST');
        requirePanelHeader(req);
        if (typeof probeInputs !== 'function') {
          throw new PanelApiError(501, 'probe_unavailable', '文件识别未挂载，请完全退出并重新启动 DSH 后重试。');
        }
        const body = await readJsonBody(req, maxBodyBytes, '文件识别');
        const args = validatePanelProbeRequest(body);
        let ffprobePath = '';
        if (typeof findBinary === 'function') {
          const found = await findBinary('ffprobe', {});
          ffprobePath = found && found.path ? found.path : '';
        }
        let probe;
        try {
          probe = await probeInputs(args, { ffprobePath });
        } catch (error) {
          throw conversionError(error, '文件识别');
        }
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: true,
            probe,
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/plan`) {
        if (method !== 'POST') throw methodError('预检', 'POST');
        const body = await readJsonBody(req, maxBodyBytes, '预检');
        const args = validatePanelPlanRequest(body);
        let ffprobePath = '';
        if (typeof findBinary === 'function') {
          const found = await findBinary('ffprobe', {});
          ffprobePath = found && found.path ? found.path : '';
        }
        let plan;
        try {
          plan = await planConversion(args, { ffprobePath });
        } catch (error) {
          throw conversionError(error, '预检');
        }
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: true,
            plan,
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/start`) {
        if (method !== 'POST') throw methodError('开始转换', 'POST');
        requirePanelHeader(req);
        requireJobEngine();
        const body = await readJsonBody(req, maxBodyBytes, '开始转换');
        const args = validatePanelConversionRequest(body);
        let job;
        try {
          job = await startConversionJob(args);
        } catch (error) {
          throw conversionError(error, '开始转换');
        }
        rememberJob(job.jobId);
        sendJson(res, 202, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: false,
            job,
            jobs: panelJobs(),
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/status`) {
        if (method !== 'GET') throw methodError('查询进度', 'GET');
        requireJobEngine();
        const rawJobId = url.searchParams.get('jobId');
        const job = rawJobId ? snapshotFor(validatePanelJobId(rawJobId)) : latestPanelJob();
        if (!job) {
          throw new PanelApiError(
            404,
            'job_not_found',
            rawJobId
              ? '找不到这个转换任务。任务只保存在内存里，DSH 重启后进度记录会消失；已经转好的文件还在输出文件夹里。'
              : '面板里还没有转换任务。',
          );
        }
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: true,
            job,
            jobs: panelJobs(),
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/pause` || pathname === `${PANEL_API_PREFIX}/resume`) {
        const action = pathname.endsWith('/pause') ? 'pause' : 'resume';
        const actionLabel = action === 'pause' ? '暂停转换' : '续转';
        if (method !== 'POST') throw methodError(actionLabel, 'POST');
        requirePanelHeader(req);
        requireJobEngine();
        const body = await readJsonBody(req, maxBodyBytes, actionLabel);
        const jobId = validatePanelJobId(body && body.jobId);
        const job = action === 'pause'
          ? await pauseConversionJob(jobId)
          : await resumeConversionJob(jobId);
        if (!job) {
          throw new PanelApiError(
            404,
            'job_not_found',
            '找不到这个转换任务。任务只保存在内存里，DSH 重启后进度记录会消失；已经转好的文件还在输出文件夹里。',
          );
        }
        rememberJob(job.jobId);
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: false,
            job,
            jobs: panelJobs(),
          },
        });
        return;
      }

      if (pathname === `${PANEL_API_PREFIX}/cancel`) {
        if (method !== 'POST') throw methodError('取消转换', 'POST');
        requirePanelHeader(req);
        requireJobEngine();
        const body = await readJsonBody(req, maxBodyBytes, '取消转换');
        const jobId = validatePanelJobId(body && body.jobId);
        const job = await cancelConversionJob(jobId);
        if (!job) {
          throw new PanelApiError(
            404,
            'job_not_found',
            '找不到这个转换任务。任务只保存在内存里，DSH 重启后进度记录会消失；已经转好的文件还在输出文件夹里。',
          );
        }
        rememberJob(job.jobId);
        sendJson(res, 200, {
          ok: true,
          data: {
            panelVersion: PANEL_VERSION,
            mode: 'panel',
            readOnly: false,
            job,
            jobs: panelJobs(),
          },
        });
        return;
      }

      throw new PanelApiError(404, 'not_found', '面板接口不存在，请确认插件已更新并完全重启 DSH。');
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else if (!res.writableEnded) res.end();
    }
  };
}
