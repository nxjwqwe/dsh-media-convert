// dsh-media-convert — tool-only DeepSeek Harness plugin.
// No web UI, no HTTP routes, no connection API: only agent tools, so it is
// unaffected by the DSH 0.4.0-alpha.1 removal of connection.requestRejection.
import { defineTool } from '@deepseek-ai/dsh-tools';
import { checkEnvironment, planConversion, convertBatch, fmtBytes, findBinary } from './core.js';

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
  videoTo: { type: 'string', description: '视频目标格式：mp4/mov/mkv/webm/avi/flv/wmv/ts/gif，或 mp3/m4a/wav 表示抽音频' },
  outputDir: { type: 'string', description: '输出文件夹（绝对路径）。不填则输出到每个源文件旁边的 converted 文件夹。' },
  recursive: { type: 'boolean', description: '输入是文件夹时是否递归子文件夹，默认 false' },
  overwrite: {
    type: 'string', enum: ['rename', 'skip', 'overwrite'],
    description: '输出已存在时的策略，默认 rename（自动加 (1) 后缀，绝不覆盖）；overwrite 必须由用户明确要求时才用',
  },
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
    reason: { type: 'string', required: true },
    verify: { type: 'string', required: true },
    bytesIn: { type: 'integer', required: true },
    bytesOut: { type: 'integer', required: true },
    durationSec: { type: 'number', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    elapsedMs: { type: 'integer', required: true },
  },
};

export function apply(ctx) {
  ctx.tools.register(defineTool({
    name: 'media_convert_check',
    description: '检查本机 ffmpeg/ffprobe 是否可用、版本与支持的目标格式。第一次使用格式转换、或转换报 ffmpeg 相关错误时先调用。只读，不写文件，不下载任何东西。',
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
          ffprobeFound: { type: 'boolean', required: true },
          ffprobePath: { type: 'string', required: true },
          ffprobeVersion: { type: 'string', required: true },
          platform: { type: 'string', required: true },
          supportedImage: { type: 'array', required: true, items: { type: 'string' } },
          supportedAudio: { type: 'array', required: true, items: { type: 'string' } },
          supportedVideo: { type: 'array', required: true, items: { type: 'string' } },
          missingTargets: { type: 'array', required: true, items: { type: 'string' } },
          installHint: { type: 'string', required: true },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: v.ffmpegFound
          ? `ffmpeg 可用：${v.ffmpegVersion}\n路径：${v.ffmpegPath}\nffprobe：${v.ffprobeFound ? `${v.ffprobeVersion}\nffprobe 路径：${v.ffprobePath}` : '未找到（仍可预检和转换，但无法预测直接拷贝、验证同格式文件或验收产物）'}\n图片可转：${v.supportedImage.join('/')}\n音频可转：${v.supportedAudio.join('/')}\n视频可转：${v.supportedVideo.join('/')}${v.missingTargets.length ? `\n本机 ffmpeg 缺编码器、暂不支持：${v.missingTargets.join('/')}` : ''}`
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
    description: '格式转换的预检（dry-run）：展开文件/文件夹、按图片/音频/视频分类、算出每个文件的目标格式与输出路径，报告不支持、缺失、重名冲突和预计走直接拷贝还是重新编码。不写任何文件。批量转换前、或用户想先确认清单时调用。',
    parameters: { inputs: INPUTS_PARAM, ...TARGET_PARAMS },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          total: { type: 'integer', required: true },
          ready: { type: 'integer', required: true },
          skipped: { type: 'integer', required: true },
          missing: { type: 'integer', required: true },
          failed: { type: 'integer', required: true },
          ffprobeAvailable: { type: 'boolean', required: true },
          note: { type: 'string', required: true },
          items: { type: 'array', required: true, items: PLAN_ITEM },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: [
          `预检完成：共 ${v.total} 项，可转换 ${v.ready}，跳过 ${v.skipped}，缺失 ${v.missing}${v.failed ? `，失败 ${v.failed}` : ''}。`,
          ...(v.note ? [v.note] : []),
          ...v.items.map((i) => i.status === 'ready'
            ? `✓ ${i.input} → ${i.output}（${i.method === 'copy' ? '直接拷贝' : '重新编码'}）`
            : `${i.status === 'failed' ? '✗' : '—'} ${i.input}：${i.reason}`),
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
    description: '批量转换图片/音频/视频格式（本机 ffmpeg，文件不出本机）。原文件永不修改或删除；默认不覆盖已有输出（自动改名）；容器兼容时直接拷贝不重编码，否则重新编码；每个输出都会用 ffprobe 验收；单个文件失败不影响整批。用户要求转换、转格式、抽音频、视频转 GIF 时调用。',
    parameters: {
      inputs: INPUTS_PARAM,
      ...TARGET_PARAMS,
      quality: {
        type: 'string', enum: ['high', 'balanced', 'small'],
        description: '质量档位：high 画质优先，balanced 默认均衡，small 体积优先',
      },
      imageQuality: { type: 'integer', description: '可选：图片质量 1-100，覆盖档位' },
      audioBitrateKbps: { type: 'integer', description: '可选：音频码率 kbps，如 128/192/320' },
      videoCrf: { type: 'integer', description: '可选：视频 CRF 0-51，越小画质越好体积越大' },
      gifFps: { type: 'integer', description: '视频转 GIF 的帧率，默认 12' },
      gifWidth: { type: 'integer', description: '视频转 GIF 的宽度像素，默认 640（不放大）' },
      concurrency: { type: 'integer', description: '同时转换的文件数 1-4，默认 2' },
      verify: { type: 'boolean', description: '是否用 ffprobe 验收输出，默认 true' },
      timeoutSec: { type: 'integer', description: '单文件超时秒数，默认 1800' },
      ffmpegPath: { type: 'string', description: '可选：手动指定 ffmpeg 可执行文件路径' },
    },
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
          outputDir: { type: 'string', required: true },
          results: { type: 'array', required: true, items: RESULT_ITEM },
        },
      },
      render: (_args, v) => [{
        type: 'text',
        text: [
          `转换完成：成功 ${v.converted + v.copied}（重编码 ${v.converted}，直接拷贝 ${v.copied}），跳过 ${v.skipped}，失败 ${v.failed}，共 ${v.total} 项，耗时 ${(v.elapsedMs / 1000).toFixed(1)}s，体积 ${fmtBytes(v.bytesIn)} → ${fmtBytes(v.bytesOut)}。`,
          ...v.results.map((r) => (r.status === 'converted' || r.status === 'copied')
            ? `✓ ${r.input} → ${r.output}（${r.method}，${fmtBytes(r.bytesOut)}${r.verify ? `；${r.verify}` : ''}）`
            : `${r.status === 'skipped' ? '—' : '✗'} ${r.input}：${r.reason}`),
        ].join('\n'),
      }],
    },
    timeoutMs: 3600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      return convertBatch(args, { signal: exec && exec.signal });
    },
  }));
}
