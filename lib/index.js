// dsh-media-convert — DeepSeek Harness plugin with agent tools and a
// sidebar conversion panel. The panel route uses the DSH 0.4 webServer
// auth declaration; it does not use the removed
// connection.requestRejection API.
import { defineTool } from '@deepseek-ai/dsh-tools';
import {
  checkEnvironment, planConversion, probeInputs, convertBatch, fmtBytes, findBinary,
  startConversionJob, getConversionJob, pauseConversionJob, resumeConversionJob, cancelConversionJob,
} from './core.js';
import { PANEL_API_PREFIX, createPanelRouteHandler } from './panel-api.js';
import { installFfmpeg, cancelFfmpegInstall, getFfmpegInstallStatus } from './ffmpeg-install.js';

export const name = 'dsh-media-convert';
export const inject = ['tools'];

const INPUTS_PARAM = {
  type: 'array', required: true, items: { type: 'string' },
  description: '要处理的文件或文件夹的本机绝对路径数组。文件夹会展开其中的媒体文件。',
};
const TARGET_PARAMS = {
  target: { type: 'string', description: '统一目标格式，如 mp4、mp3、webp（不带点）。与按类型目标二选一，按类型优先。' },
  imageTo: { type: 'string', description: '图片目标格式：png/jpg/webp/gif/bmp/tiff/avif' },
  audioTo: { type: 'string', description: '音频目标格式：mp3/m4a/aac/wav/flac/ogg/opus/aiff' },
  videoTo: { type: 'string', description: '视频目标格式：mp4/mov/mkv/webm/avi/flv/wmv/ts/gif，或 mp3/m4a/wav 表示抽音频，或 srt 表示抽内嵌字幕轨' },
  outputDir: { type: 'string', description: '输出文件夹（绝对路径）。不填则输出到每个源文件旁边的 converted 文件夹。' },
  recursive: { type: 'boolean', description: '输入是文件夹时是否递归子文件夹，默认 false' },
  overwrite: {
    type: 'string', enum: ['rename', 'skip', 'overwrite'],
    description: '输出已存在时的策略，默认 rename（自动加 (1) 后缀，绝不覆盖）；overwrite 必须由用户明确要求时才用',
  },
};

// v0.3.0 edit options: all optional, combinable, apply to the whole
// batch. Any applied edit forces re-encoding. Inapplicable edits for a
// file (e.g. trim on an image) are ignored for that file and reported.
const EDIT_PARAMS = {
  trimStart: { type: 'number', description: '可选编辑：裁剪起点（秒），如从 5 秒处开始保留填 5。视频/音频有效，图片忽略。只编辑不换格式时目标格式填与源文件相同即可' },
  trimEnd: { type: 'number', description: '可选编辑：裁剪终点（秒），截到第几秒为止。与 trimDuration 只能给一个' },
  trimDuration: { type: 'number', description: '可选编辑：裁剪时长（秒），如截 10 秒填 10。与 trimEnd 只能给一个' },
  width: { type: 'integer', description: '可选编辑：目标宽度像素，保持宽高比不拉伸，如 1280。图片/视频有效；与 height 同给时适配至该范围内且不放大超过原图' },
  height: { type: 'integer', description: '可选编辑：目标高度像素，保持宽高比，如压到 720p 填 height=720。视频尺寸自动取偶数' },
  scale: { type: 'number', description: '可选编辑：缩放倍数，缩到一半填 0.5、放大一倍填 2。与 width/height 只能给一种' },
  rotate: { type: 'integer', enum: [90, 180, 270], description: '可选编辑：顺时针旋转角度，只支持 90/180/270。图片/视频有效' },
  fps: { type: 'number', description: '可选编辑：目标帧率，如 24。视频/GIF 有效；转 GIF 时优先于 gifFps' },
};

// v0.4.0 extras: watermark / subtitles / metadata. All optional,
// combinable with edits. Watermark and burned subtitles force
// re-encoding; metadata-only changes stream-copy when possible.
// Extracting an embedded subtitle track is target format srt.
const EXTRA_PARAMS = {
  watermarkText: { type: 'string', description: '可选水印：文字水印内容，如「梦轩出品」。图片/视频有效，音频忽略。中文水印需要带中文字形的字体，找不到字体会人话报错并说明怎么用 fontFile 指定' },
  watermarkImage: { type: 'string', description: '可选水印：图片水印的文件路径（png/jpg/webp 等，带透明通道的 png 最好）。图片/视频有效' },
  watermarkPosition: {
    type: 'string',
    enum: ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'],
    description: '可选水印：九宫格位置，默认 bottom-right（右下角）',
  },
  watermarkOpacity: { type: 'number', description: '可选水印：透明度 0-1 小数，0.5 半透明、1 不透明，默认文字 0.85、图片 0.9' },
  watermarkFontSize: { type: 'integer', description: '可选水印：文字字号像素 8-512，不填按画面高度自动缩放' },
  watermarkColor: { type: 'string', description: '可选水印：文字颜色，英文名如 white/yellow 或十六进制如 #FFCC00，默认 white' },
  watermarkScale: { type: 'number', description: '可选水印：图片水印宽度占主画面宽度的比例 0-1 小数，默认 0.2（五分之一宽）' },
  fontFile: { type: 'string', description: '可选水印：文字水印的字体文件路径，如 C:\\Windows\\Fonts\\msyh.ttc（微软雅黑）。不填自动找系统字体' },
  subtitleFile: { type: 'string', description: '可选字幕：把外部 .srt/.ass 字幕文件烧进视频画面（硬字幕）。只对视频有效，强制重新编码' },
  subtitleTrack: { type: 'integer', description: '可选字幕：抽字幕时选第几条内嵌字幕轨，0 是第一条，默认 0。抽字幕的目标格式填 srt' },
  metadataTitle: { type: 'string', description: '可选元数据：写入标题 title。图片(png/jpg)/音频/视频有效；只改元数据时尽量直接拷贝不重编码' },
  metadataArtist: { type: 'string', description: '可选元数据：写入作者/歌手 artist' },
  metadataAlbum: { type: 'string', description: '可选元数据：写入专辑 album' },
  metadataComment: { type: 'string', description: '可选元数据：写入备注 comment' },
  metadataDate: { type: 'string', description: '可选元数据：写入日期 date，如 2026 或 2026-12-28' },
  clearMetadata: { type: 'boolean', description: '可选元数据：清除原有元数据（标题/作者/专辑/备注/日期等）。可与写入新字段同时用，先清后写' },
};

// v0.8.0 per-file overrides: keyed by input file path, each value
// overrides batch settings for that file only; unset fields inherit.
// DSH 0.4 schema validation requires additionalProperties to be an
// explicit boolean (v0.8.0 omitted it and the plugin failed to enable
// on device: "must be explicitly true or false"). The per-file value
// objects are validated at runtime in lib/core.js (validatePerFile)
// with Chinese error messages, so the schema stays open (true).
const PER_FILE_PARAM = {
  type: 'object', additionalProperties: true,
  description: '可选逐文件单独设置：以文件完整路径为键、单独设置为值的对象，如 { "D:\\照片\\a.png": { "targetFormat": "jpg", "quality": "high" }, "D:\\视频\\b.mp4": { "targetFormat": "webm", "hardwareAcceleration": "off", "height": 720 } }。每文件可覆盖 targetFormat（目标格式）、quality（high/balanced/small 单档）、qualityTiers（一次转多档数组，如 ["high","small"]，覆盖整批档位；只给 quality 则该文件只出一档）、hardwareAcceleration（auto/off/on），以及编辑/水印/字幕/元数据等高级参数（字段名与整批参数相同，如 trimStart/height/rotate/watermarkText/metadataTitle）；未填写的字段继承整批设置，填 null 或空字符串表示取消该文件的整批设置。键须与 inputs 中的文件完整路径一致（文件夹内文件填写其自身完整路径）；无法匹配的键将在预检与结果中逐项报错。单个文件的单独设置非法时，仅导致该文件失败，不影响整批处理。预检/结果/任务条目的 settingsSource 标明该文件用的是整批（batch）还是单独（per-file）设置，quality/qualityTier 为该产物实际档位、qualityTiers 为该文件选的全部档位、hardwareAcceleration 为实际生效值。',
};

const CONVERT_PARAMS = {
  inputs: INPUTS_PARAM,
  ...TARGET_PARAMS,
  ...EDIT_PARAMS,
  ...EXTRA_PARAMS,
  quality: {
    type: 'string', enum: ['high', 'balanced', 'small'],
    description: '单档质量：high 画质优先，balanced 默认均衡，small 体积优先。想一次出多档改用 qualityTiers（同时给时 qualityTiers 优先）',
  },
  qualityTiers: {
    type: 'array', items: { type: 'string', enum: ['high', 'balanced', 'small'] },
    description: '一次转多档品质（v0.12.0，图片/音频/视频都支持）：档位数组，如 ["high","balanced","small"] 表示同一份材料一次转出画质优先/均衡/体积优先三个产物，不用分三次；可只选两档。选多于一档时文件名带档位后缀（名字-画质优先.mp4 / 名字-均衡.mp4 / 名字-体积优先.mp4，locale=en 时为 -best-quality/-balanced/-smallest-size），重名自动加 (1) 不覆盖；只选一档时不带后缀、与单档 quality 相同。同格式多档也会逐档重新编码（如 mp4 转 mp4 三档）；本来可直接拷贝的，多档时改逐档重新编码才能拉开品质；抽字幕 srt 没有品质差别，多档也只出一份。某一档失败不影响其他档和文件。perFile 里也可逐文件给 qualityTiers 覆盖整批档位。预检/结果/任务按产物逐项列出，每项带 qualityTier 档位标记',
  },
  locale: {
    type: 'string', enum: ['zh', 'en'],
    description: '多档产物文件名后缀语言：zh 默认（-画质优先/-均衡/-体积优先），en 英文（-best-quality/-balanced/-smallest-size）',
  },
  hardwareAcceleration: {
    type: 'string', enum: ['auto', 'off', 'on'],
    description: '硬件加速：auto 默认自动，检测到可用显卡编码器（NVIDIA NVENC/Intel Quick Sync/AMD AMF/Apple VideoToolbox）就用，失败自动退回软件编码；off 关闭；on 强制硬件，没有可用编码器就报错。只影响需要重编码的视频，直接拷贝/图片/音频/GIF 不受影响',
  },
  imageQuality: { type: 'integer', description: '可选：图片质量 1-100，覆盖档位' },
  audioBitrateKbps: { type: 'integer', description: '可选：音频码率 kbps，如 128/192/320' },
  videoCrf: { type: 'integer', description: '可选：视频 CRF 0-51，越小画质越好体积越大' },
  gifFps: { type: 'integer', description: '视频转 GIF 的帧率，默认 12' },
  gifWidth: { type: 'integer', description: '视频转 GIF 的宽度像素，默认 640（不放大）' },
  concurrencyMode: {
    type: 'string', enum: ['auto', 'all', 'manual'],
    description: '可选：同时转换方式。auto 默认自动（按 CPU 核数、内存和文件类型自适应：图片/音频多并发，软件视频少并发）；all 全部一起转（待转换产物有多少同时转多少，多档按产物数，安全上限 16、内存小自动更低，超过上限的排队）；manual 按 concurrency 输入的数字同时转',
  },
  concurrency: { type: 'integer', description: '可选：concurrencyMode 为 manual 时同时转换的文件数 1-32；不填 concurrencyMode 时填数字也按手动处理，不填则自动' },
  verify: { type: 'boolean', description: '是否用 ffprobe 验收输出，默认 true' },
  timeoutSec: { type: 'integer', description: '单文件超时秒数，默认 1800' },
  ffmpegPath: { type: 'string', description: '可选：手动指定 ffmpeg 可执行文件路径' },
  perFile: PER_FILE_PARAM,
};
const JOB_ID_PARAM = {
  jobId: { type: 'string', required: true, description: 'media_convert_start 返回的任务 ID' },
};

const PLAN_ITEM = {
  type: 'object', additionalProperties: false,
  properties: {
    input: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    target: { type: 'string', required: true },
    output: { type: 'string', required: true },
    status: { type: 'string', required: true },
    method: { type: 'string', required: true },
    reason: { type: 'string', required: true },
    edits: { type: 'string', required: true },
    settingsSource: { type: 'string', required: true },
    quality: { type: 'string', required: true },
    qualityTier: { type: 'string', required: true, description: '该产物档位 high/balanced/small；未展开多档的跳过/失败项为空' },
    qualityTiers: { type: 'array', required: true, items: { type: 'string' }, description: '该文件选的全部档位' },
    hardwareAcceleration: { type: 'string', required: true },
  },
};
const RESULT_ITEM = {
  type: 'object', additionalProperties: false,
  properties: {
    input: { type: 'string', required: true },
    output: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    target: { type: 'string', required: true },
    status: { type: 'string', required: true },
    method: { type: 'string', required: true },
    encoder: { type: 'string', required: true },
    reason: { type: 'string', required: true },
    verify: { type: 'string', required: true },
    edits: { type: 'string', required: true },
    settingsSource: { type: 'string', required: true },
    quality: { type: 'string', required: true },
    qualityTier: { type: 'string', required: true, description: '该产物档位 high/balanced/small；未展开多档的跳过/失败项为空' },
    qualityTiers: { type: 'array', required: true, items: { type: 'string' }, description: '该文件选的全部档位' },
    hardwareAcceleration: { type: 'string', required: true },
    bytesIn: { type: 'integer', required: true },
    bytesOut: { type: 'integer', required: true },
    durationSec: { type: 'number', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    fps: { type: 'number', required: true },
    elapsedMs: { type: 'integer', required: true },
  },
};

const JOB_ENTRY = {
  type: 'object', additionalProperties: false,
  properties: {
    input: { type: 'string', required: true },
    output: { type: 'string', required: true },
    kind: { type: 'string', required: true },
    target: { type: 'string', required: true },
    state: { type: 'string', required: true },
    percent: { type: 'integer', required: true },
    reason: { type: 'string', required: true },
    verify: { type: 'string', required: true },
    method: { type: 'string', required: true },
    encoder: { type: 'string', required: true },
    edits: { type: 'string', required: true },
    settingsSource: { type: 'string', required: true },
    quality: { type: 'string', required: true },
    qualityTier: { type: 'string', required: true, description: '该产物档位 high/balanced/small；未展开多档的跳过/失败项为空' },
    qualityTiers: { type: 'array', required: true, items: { type: 'string' }, description: '该文件选的全部档位' },
    hardwareAcceleration: { type: 'string', required: true },
    bytesOut: { type: 'integer', required: true },
    estimatedRemainingSeconds: { type: 'integer', required: true, description: '预计剩余秒数；-1 表示未知（刚开始、进度未知或未在运行），0 表示已完成' },
  },
};
const JOB_SNAPSHOT_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    jobId: { type: 'string', required: true },
    state: { type: 'string', required: true },
    queuePosition: { type: 'integer', required: true },
    hardwareAcceleration: { type: 'string', required: true },
    hardwareEncoders: { type: 'array', required: true, items: { type: 'string' } },
    concurrency: { type: 'integer', required: true, description: '同时转换文件数上限（自动/全部/手动输入的实际值）' },
    concurrencyMode: { type: 'string', required: true, description: 'auto 自动自适应 / all 全部一起转（带安全上限）/ manual 手动输入' },
    concurrencyCap: { type: 'integer', required: true, description: '本次同时转换的安全上限（全部模式按内存最高 16，手动最高 32，自动为自适应容量）' },
    concurrencyCapped: { type: 'boolean', required: true, description: '全部模式下产物数是否超过安全上限、超出部分排队' },
    total: { type: 'integer', required: true },
    done: { type: 'integer', required: true },
    converted: { type: 'integer', required: true },
    copied: { type: 'integer', required: true },
    failed: { type: 'integer', required: true },
    skipped: { type: 'integer', required: true },
    cancelled: { type: 'integer', required: true },
    running: { type: 'integer', required: true },
    queued: { type: 'integer', required: true },
    percent: { type: 'integer', required: true },
    elapsedMs: { type: 'integer', required: true },
    estimatedRemainingSeconds: { type: 'integer', required: true, description: '整批预计剩余秒数；-1 表示未知（进度不足 5%、进度未知、排队/暂停/已结束），0 表示已完成。暂停时不倒数' },
    startedAt: { type: 'string', required: true },
    finishedAt: { type: 'string', required: true },
    outputDir: { type: 'string', required: true },
    message: { type: 'string', required: true },
    entries: { type: 'array', required: true, items: JOB_ENTRY },
  },
};
const JOB_STATE_ZH = {
  queued: '排队中', running: '转换中', pausing: '正在暂停', paused: '已暂停',
  cancelling: '正在取消', done: '已完成', cancelled: '已取消', failed: '失败',
};
const ENTRY_STATE_ZH = {
  queued: '排队中', running: '转换中', converted: '已转换', copied: '已拷贝',
  skipped: '已跳过', failed: '失败', cancelled: '已取消',
};
const TIER_ZH = { high: '画质优先', balanced: '均衡', small: '体积优先' };
const tierTag = (item) => (item && item.qualityTiers && item.qualityTiers.length > 1 && item.qualityTier
  ? `【${TIER_ZH[item.qualityTier] || item.qualityTier}档】` : '');
function renderJob(v, headline) {
  return [{
    type: 'text',
    text: [
      headline,
      `任务 ${v.jobId}：${JOB_STATE_ZH[v.state] || v.state}${v.queuePosition ? `（队列第 ${v.queuePosition} 位）` : ''}，进度 ${v.percent}%，共 ${v.total} 项，完成 ${v.done}（重编码 ${v.converted}，直接拷贝 ${v.copied}），失败 ${v.failed}，跳过 ${v.skipped}${v.cancelled ? `，取消 ${v.cancelled}` : ''}，转换中 ${v.running}，排队 ${v.queued}，硬件加速 ${v.hardwareAcceleration}${v.hardwareEncoders && v.hardwareEncoders.length ? `（可用 ${v.hardwareEncoders.join('/')}）` : '（未检测到可用硬件编码器）'}，已用时 ${(v.elapsedMs / 1000).toFixed(1)}s${v.state === 'running' && v.estimatedRemainingSeconds >= 0 ? `，预计剩余约 ${v.estimatedRemainingSeconds} 秒` : ''}。`,
      ...(v.message ? [v.message] : []),
      ...v.entries.map((e) => {
        const pct = e.percent >= 0 ? ` ${e.percent}%` : '（进度未知，按文件数计）';
        if (e.state === 'converted' || e.state === 'copied') {
          return `✓ ${tierTag(e)}${e.input} → ${e.output}（${ENTRY_STATE_ZH[e.state]}${e.edits ? `；${e.edits}` : ''}，${fmtBytes(e.bytesOut)}${e.verify ? `；${e.verify}` : ''}）`;
        }
        if (e.state === 'running' || e.state === 'queued') {
          return `… ${tierTag(e)}${e.input}（${ENTRY_STATE_ZH[e.state]}${e.state === 'running' ? pct : ''}${e.reason ? `；${e.reason}` : ''}）`;
        }
        return `${e.state === 'skipped' ? '—' : '✗'} ${tierTag(e)}${e.input}（${ENTRY_STATE_ZH[e.state] || e.state}）：${e.reason}`;
      }),
    ].join('\n'),
  }];
}

function registerPanelApi(ctx) {
  // webServer is optional: headless/TUI compositions keep the agent tools
  // and simply do not mount the panel route.
  if (!ctx || typeof ctx.inject !== 'function') return;
  try {
    ctx.inject(['webServer'], (inner) => {
      const register = () => inner.webServer.register({
        kind: 'prefix',
        path: PANEL_API_PREFIX,
        auth: 'required',
        handler: createPanelRouteHandler({
          checkEnvironment,
          planConversion,
          probeInputs,
          findBinary,
          startConversionJob,
          getConversionJob,
          pauseConversionJob,
          resumeConversionJob,
          cancelConversionJob,
          installFfmpeg,
          cancelFfmpegInstall,
          getFfmpegInstallStatus,
        }),
      });
      try {
        if (inner && typeof inner.effect === 'function') {
          inner.effect(register, 'dsh-media-convert: panel api');
        } else {
          register();
        }
      } catch (error) {
        console.warn(`[dsh-media-convert] panel API route was not mounted: ${error && error.message ? error.message : error}`);
      }
    });
  } catch (error) {
    console.warn(`[dsh-media-convert] panel API unavailable: ${error && error.message ? error.message : error}`);
  }
}

export function apply(ctx) {
  registerPanelApi(ctx);
  ctx.tools.register(defineTool({
    name: 'media_convert_check',
    description: '检查本机 ffmpeg/ffprobe 是否可用、版本、支持的目标格式，以及显卡硬件编码器是否实测可用（NVENC/Quick Sync/AMF/VideoToolbox）。第一次使用格式转换、或转换报 ffmpeg 相关错误时先调用。只读，不写文件，不下载任何东西。结果含 ffmpegSource/ffprobeSource 来源（system 系统安装 / bundled-download 插件一键下载版等）。未检测到 ffmpeg 且 ffmpegInstallAvailable 为 true 时，应先询问用户是否执行一键安装，用户明确同意后方可调用 media_convert_install_ffmpeg，不得自行下载。',
    parameters: {
      ffmpegPath: { type: 'string', description: '可选：手动指定 ffmpeg 可执行文件路径' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ffmpegFound: { type: 'boolean', required: true },
          ffmpegPath: { type: 'string', required: true },
          ffmpegVersion: { type: 'string', required: true },
          ffmpegSource: { type: 'string', required: true, description: 'ffmpeg 来源：explicit 用户显式路径 / environment 环境变量 / system 系统安装或 PATH / bundled-download 插件一键下载版 / none 未找到' },
          ffprobeFound: { type: 'boolean', required: true },
          ffprobePath: { type: 'string', required: true },
          ffprobeVersion: { type: 'string', required: true },
          ffprobeSource: { type: 'string', required: true, description: 'ffprobe 来源：explicit / environment / system / bundled-download / none' },
          ffmpegInstallAvailable: { type: 'boolean', required: true, description: '是否可以一键安装 ffmpeg（Windows 且未找到任何 ffmpeg 时为 true；已有系统 ffmpeg 时为 false，不重复下载）' },
          ffmpegDownloadDir: { type: 'string', required: true, description: '插件下载版 ffmpeg 的安装目录（插件数据目录，不改系统 PATH）' },
          ffmpegDownloadVersion: { type: 'string', required: true },
          ffmpegDownloadSizeMb: { type: 'integer', required: true },
          platform: { type: 'string', required: true },
          supportedImage: { type: 'array', required: true, items: { type: 'string' } },
          supportedAudio: { type: 'array', required: true, items: { type: 'string' } },
          supportedVideo: { type: 'array', required: true, items: { type: 'string' } },
          missingTargets: { type: 'array', required: true, items: { type: 'string' } },
          hardwareAccelerationSupported: { type: 'boolean', required: true },
          hardwareEncoders: { type: 'array', required: true, items: { type: 'string' } },
          hardwareEncoder: { type: 'string', required: true },
          watermarkSupported: { type: 'boolean', required: true },
          watermarkFont: { type: 'string', required: true },
          burnSubtitleSupported: { type: 'boolean', required: true },
          installHint: { type: 'string', required: true },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: v.ffmpegFound
          ? `ffmpeg 可用：${v.ffmpegVersion}（来源：${{ explicit: '用户指定路径', environment: '环境变量', system: '系统安装', 'bundled-download': '插件一键下载版' }[v.ffmpegSource] || v.ffmpegSource}）\n路径：${v.ffmpegPath}\nffprobe：${v.ffprobeFound ? `${v.ffprobeVersion}\nffprobe 路径：${v.ffprobePath}` : '未找到（仍可预检和转换，但无法预测直接拷贝、验证同格式文件或验收产物）'}\n图片可转：${v.supportedImage.join('/')}\n音频可转：${v.supportedAudio.join('/')}\n视频可转：${v.supportedVideo.join('/')}${v.missingTargets.length ? `\n本机 ffmpeg 缺编码器、暂不支持：${v.missingTargets.join('/')}` : ''}\n硬件加速：${v.hardwareAccelerationSupported ? `可用（${v.hardwareEncoders.join('/')}，已用一帧实测）` : '未检测到可用硬件编码器（自动模式会用软件编码）'}\n水印：${v.watermarkSupported ? '支持' : '不支持（ffmpeg 缺 drawtext/overlay 滤镜）'}${v.watermarkFont ? `（文字水印字体：${v.watermarkFont}）` : '（未找到中文字体，文字水印需用 fontFile 指定）'}；烧字幕：${v.burnSubtitleSupported ? '支持' : '不支持（ffmpeg 缺 subtitles 滤镜）'}；抽字幕/元数据：支持`
          : `ffmpeg 不可用。${v.installHint}`,
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      return checkEnvironment({ explicitPath: args.ffmpegPath });
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_plan',
    description: '格式转换与编辑的预检（dry-run），支持 qualityTiers 一次转多档品质（图片/音频/视频同一份材料一次出画质优先/均衡/体积优先多档，预检按产物逐档列出计划与预计产物数 expectedOutputs）和 perFile 逐文件单独设置（目标格式/质量/多档档位/硬件加速/输出文件名 outputName/输出位置 outputDir/高级参数，未覆盖项继承整批）：展开文件/文件夹、按图片/音频/视频分类、算出每个文件的目标格式与输出路径，报告不支持、缺失、重名冲突、预计走直接拷贝还是重新编码，以及将应用的操作（裁剪/尺寸/旋转/帧率、水印、烧字幕/抽字幕、写/清元数据）。水印图、字幕文件、字体缺失会在预检里逐项报出。不写任何文件。批量转换或编辑前、或用户想先确认清单时调用。没装 ffprobe 时按扩展名降级出计划并说明。',
    parameters: {
      inputs: INPUTS_PARAM, ...TARGET_PARAMS, ...EDIT_PARAMS, ...EXTRA_PARAMS,
      quality: CONVERT_PARAMS.quality,
      qualityTiers: CONVERT_PARAMS.qualityTiers,
      locale: CONVERT_PARAMS.locale,
      hardwareAcceleration: CONVERT_PARAMS.hardwareAcceleration,
      perFile: PER_FILE_PARAM,
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          total: { type: 'integer', required: true, description: '计划项数，按预计产物计（一个文件三档 = 3 项）' },
          inputCount: { type: 'integer', required: true, description: '展开后的输入文件数' },
          expectedOutputs: { type: 'integer', required: true, description: '预计产物数（可转换项数）' },
          qualityTiers: { type: 'array', required: true, items: { type: 'string' }, description: '整批选的档位' },
          ready: { type: 'integer', required: true },
          skipped: { type: 'integer', required: true },
          missing: { type: 'integer', required: true },
          failed: { type: 'integer', required: true },
          ffprobeAvailable: { type: 'boolean', required: true },
          edits: { type: 'string', required: true },
          note: { type: 'string', required: true },
          items: { type: 'array', required: true, items: PLAN_ITEM },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: [
          `预检完成：${v.inputCount} 个输入文件，共 ${v.total} 项，预计产物 ${v.expectedOutputs} 个（可转换 ${v.ready}），跳过 ${v.skipped}，缺失 ${v.missing}${v.failed ? `，失败 ${v.failed}` : ''}${v.qualityTiers && v.qualityTiers.length > 1 ? `；一次转多档：${v.qualityTiers.map((t) => TIER_ZH[t] || t).join('/')}` : ''}。`,
          ...(v.note ? [v.note] : []),
          ...v.items.map((i) => i.status === 'ready'
            ? `✓ ${tierTag(i)}${i.input} → ${i.output}（${i.method === 'copy' ? '直接拷贝' : i.method === 'extract' ? '抽字幕轨' : '重新编码'}${i.settingsSource === 'per-file' ? '；单独设置' : ''}；质量 ${i.quality}；硬件加速 ${i.hardwareAcceleration}${i.edits ? `；${i.edits}` : ''}）`
            : `${i.status === 'failed' ? '✗' : '—'} ${tierTag(i)}${i.input}：${i.reason}`),
        ].join('\n'),
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const fp = await findBinary('ffprobe', { explicitPath: args.ffmpegPath });
      return planConversion(args, { ffprobePath: fp.path, signal: exec && exec.signal });
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert',
    description: '批量转换图片/音频/视频格式（本机 ffmpeg，文件不出本机），同步等全部转完才返回。支持 qualityTiers 一次转多档品质：图片/音频/视频同一份材料一次转出多档（如画质优先+均衡+体积优先三个产物，文件名带档位后缀），不用分三次，单档失败不拖垮其他档/文件。支持 perFile 逐文件单独设置：以文件路径为键覆盖该文件的目标格式/质量/多档档位/硬件加速/输出文件名/输出位置/高级参数，未覆盖项继承整批，单个文件设置非法只失败它自己。原文件永不修改或删除；默认不覆盖已有输出（自动改名）；容器兼容时直接拷贝不重编码，否则重新编码；每个输出都会用 ffprobe 验收；单个文件失败不影响整批。文件少、预计很快时用这个；文件多或视频大、预计要等一会儿时，改用 media_convert_start 后台启动，再用 media_convert_status 轮询进度并转告用户。用户要求转换、转格式、一次转多档品质（同一材料出画质优先/均衡/体积优先几份）、抽音频、视频转 GIF，或编辑媒体（裁剪片段 trimStart/trimEnd/trimDuration、调尺寸 width/height/scale 如压到 720p 或图片缩一半、旋转 rotate 90/180/270、调帧率 fps）、加水印（watermarkText 文字水印或 watermarkImage 图片水印，位置/透明度/字号/颜色可调）、烧字幕（subtitleFile 外部 srt/ass 烧进视频）、抽字幕（目标格式填 srt，subtitleTrack 选轨）、改元数据（metadataTitle/Artist/Album/Comment/Date 写入、clearMetadata 清除）时调用，全部可组合；只编辑/加水印/改元数据不换格式时目标格式填与源文件相同。编辑/水印/烧字幕一律重新编码，只改元数据尽量直接拷贝；产物验收会核对时长/尺寸/帧率/元数据字段，抽出的字幕会核对非空且含时间轴。',
    parameters: CONVERT_PARAMS,
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          total: { type: 'integer', required: true },
          converted: { type: 'integer', required: true },
          copied: { type: 'integer', required: true },
          skipped: { type: 'integer', required: true },
          failed: { type: 'integer', required: true },
          bytesIn: { type: 'integer', required: true },
          bytesOut: { type: 'integer', required: true },
          elapsedMs: { type: 'integer', required: true },
          concurrency: { type: 'integer', required: true },
          concurrencyMode: { type: 'string', required: true },
          concurrencyCap: { type: 'integer', required: true },
          concurrencyCapped: { type: 'boolean', required: true },
          outputDir: { type: 'string', required: true },
          results: { type: 'array', required: true, items: RESULT_ITEM },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: [
          `转换完成：成功 ${v.converted + v.copied}（重编码 ${v.converted}，直接拷贝 ${v.copied}），跳过 ${v.skipped}，失败 ${v.failed}，共 ${v.total} 项，耗时 ${(v.elapsedMs / 1000).toFixed(1)}s，体积 ${fmtBytes(v.bytesIn)} → ${fmtBytes(v.bytesOut)}。`,
          ...v.results.map((r) => (r.status === 'converted' || r.status === 'copied')
            ? `✓ ${tierTag(r)}${r.input} → ${r.output}（${r.method}${r.edits ? `；${r.edits}` : ''}，${fmtBytes(r.bytesOut)}${r.verify ? `；${r.verify}` : ''}）`
            : `${r.status === 'skipped' ? '—' : '✗'} ${tierTag(r)}${r.input}：${r.reason}`),
        ].join('\n'),
      }],
    },
    timeoutMs: 3600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      return convertBatch(args, { signal: exec && exec.signal });
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_start',
    description: '把批量格式转换加入后台任务队列，立刻返回 jobId、队列位置和总项数，不等转完。参数与 media_convert 相同。已有任务在跑时新任务会排队，不会抢 CPU。文件多、视频大、预计耗时较长时优先用这个：启动后用 media_convert_status 轮询，把百分比和完成数转告用户，直到状态变成 done/cancelled/failed；用户想暂停用 media_convert_pause，续转用 media_convert_resume，想停用 media_convert_cancel。保证与 media_convert 相同：原文件不动、默认不覆盖、能拷贝就不重编码、产物验收、单个失败不影响整批。',
    parameters: CONVERT_PARAMS,
    output: {
      schema: JOB_SNAPSHOT_SCHEMA,
      render: (_args, v) => renderJob(v, `已加入后台任务队列，共 ${v.total} 项。用 media_convert_status 查询进度（jobId: ${v.jobId}），暂停用 media_convert_pause，续转用 media_convert_resume，想停用 media_convert_cancel。`),
    },
    timeoutMs: 300000,
    isConcurrencySafe: () => false,
    async execute(args) {
      return startConversionJob(args);
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_status',
    description: '查询后台转换任务的进度：整体状态（queued/running/paused/done/cancelled/failed）、队列位置、百分比、完成/失败/跳过计数、硬件加速状态、已用时，以及每个文件的状态、编码器和百分比。media_convert_start 之后轮询这个，把进度转告用户。',
    parameters: JOB_ID_PARAM,
    output: {
      schema: JOB_SNAPSHOT_SCHEMA,
      render: (_args, v) => renderJob(v, ['queued', 'running', 'pausing', 'paused', 'cancelling'].includes(v.state) ? '转换任务还在队列中。' : '转换任务已结束。'),
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const job = getConversionJob(args.jobId);
      if (!job) throw new Error(`找不到转换任务 ${args.jobId}：它可能结束太久已被清理，或 DSH 重启过。需要的话重新用 media_convert_start 启动。`);
      return job;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_pause',
    description: '暂停后台转换任务：排队中的任务将停留在队列中暂不运行；正在转换的任务将停止当前 ffmpeg 并清理未完成产物，已完成文件予以保留，未完成文件续转时自头开始。暂停期间，队列中的其他任务可继续执行。用户要求暂停时调用。',
    parameters: JOB_ID_PARAM,
    output: {
      schema: JOB_SNAPSHOT_SCHEMA,
      render: (_args, v) => renderJob(v, '已暂停这个转换任务。'),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const job = await pauseConversionJob(args.jobId);
      if (!job) throw new Error(`找不到转换任务 ${args.jobId}：它可能结束太久已被清理，或 DSH 重启过。`);
      return job;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_resume',
    description: '续转已暂停的后台转换任务：任务重新进入队列，按顺序运行；已完成文件不重转，未完成文件从头开始。用户说继续、续转、接着转时调用。',
    parameters: JOB_ID_PARAM,
    output: {
      schema: JOB_SNAPSHOT_SCHEMA,
      render: (_args, v) => renderJob(v, '已续转这个转换任务。'),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const job = await resumeConversionJob(args.jobId);
      if (!job) throw new Error(`找不到转换任务 ${args.jobId}：它可能结束太久已被清理，或 DSH 重启过。`);
      return job;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_cancel',
    description: '取消后台转换任务：停止正在运行的 ffmpeg 并清理未完成产物，未开始的文件不再转换，源文件与已完成结果不受影响。用户要求取消时调用。',
    parameters: JOB_ID_PARAM,
    output: {
      schema: JOB_SNAPSHOT_SCHEMA,
      render: (_args, v) => renderJob(v, '已取消这个转换任务。'),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const job = await cancelConversionJob(args.jobId);
      if (!job) throw new Error(`找不到转换任务 ${args.jobId}：它可能结束太久已被清理，或 DSH 重启过。`);
      return job;
    },
  }));

  ctx.tools.register(defineTool({
    name: 'media_convert_install_ffmpeg',
    description: '一键下载并安装 ffmpeg（仅 Windows）：从 gyan.dev 下载固定版本的官方 essentials 构建（约 114 MB，GPLv3，8 连接分段并行下载、支持断点续传，面板下载区可取消），先校验 SHA256 再解压，仅将 ffmpeg.exe/ffprobe.exe 安装至插件数据目录，不修改系统 PATH，无需管理员权限。必须在用户明确确认要安装之后才可调用——先用 media_convert_check 确认未检测到 ffmpeg，再把下载大小和安装位置告诉用户，用户明确同意后方可调用，不得因转换失败自行下载。已有可用 ffmpeg 时不会重复下载。macOS/Linux 不支持一键安装，会返回手动安装指引。下载可能需要几分钟，调用后等待其完成，再报告结果。',
    parameters: {
      confirm: { type: 'boolean', required: true, description: '必须为 true，且只能在用户明确确认要一键安装 ffmpeg 之后传 true。用户没确认就不要调用本工具。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          state: { type: 'string', required: true },
          alreadyInstalled: { type: 'boolean', required: true },
          ffmpegPath: { type: 'string', required: true },
          ffprobePath: { type: 'string', required: true },
          version: { type: 'string', required: true },
          downloadedBytes: { type: 'integer', required: true },
          totalBytes: { type: 'integer', required: true },
          percent: { type: 'integer', required: true },
          message: { type: 'string', required: true },
          error: { type: 'string', required: true },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: v.alreadyInstalled
          ? (v.message || '已经有可用的 ffmpeg，不需要重复下载。')
          : `ffmpeg 已一键安装完成：${v.version}\nffmpeg 路径：${v.ffmpegPath}\nffprobe 路径：${v.ffprobePath}\n不用重启 DSH，现在就可以转换了。`,
      }],
    },
    timeoutMs: 1800000,
    isConcurrencySafe: () => false,
    async execute(args) {
      if (!args || args.confirm !== true) {
        throw new Error('一键安装 ffmpeg 需要用户明确确认：先告诉用户将下载约 114 MB 并装到插件数据目录，用户明确同意后再调用并传 confirm: true。');
      }
      const status = await installFfmpeg({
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
      return {
        state: status.state,
        alreadyInstalled: Boolean(status.alreadyInstalled),
        ffmpegPath: status.ffmpegPath || '',
        ffprobePath: status.ffprobePath || '',
        version: status.version || '',
        downloadedBytes: status.downloadedBytes || 0,
        totalBytes: status.totalBytes || 0,
        percent: status.percent || 0,
        message: status.message || '',
        error: status.error || '',
      };
    },
  }));
}
