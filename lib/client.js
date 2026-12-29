// dsh-media-convert client half — sidebar conversion panel.
//
// This hand-written classic-script bundle registers a sidebar entry and a
// main panel. Dropped files resolve to real local paths through the DSH
// Desktop bridge (zero copy, zero upload); the host API plans and runs
// conversions with the same engine as the agent tools.
window.__ModuleLoader__.load({
  id: 'dsh-media-convert',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useRef, useState } = React;
    const NS = 'media-convert';
    const PANEL_ID = 'media-convert';
    const API_PREFIX = '/media-convert/api';
    const MAX_QUEUE = 500;

    const zh = {
      panel: '格式转换',
      title: '格式转换',
      subtitle: '拖入图片、音频或视频，选好格式就能在本机批量转换。',
      panelBadge: 'v0.7.4 面板',
      safetyNote: '原文件不会被修改，输出重名会自动加 (1)、(2)，不会覆盖已有文件。任务会排队逐批运行，可暂停和续转；硬件加速自动模式失败会退回软件编码。',
      checkTitle: '环境',
      refresh: '重新检查',
      checking: '正在检查 ffmpeg / ffprobe…',
      checkFailed: '环境检查失败：{message}',
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      supported: '可转格式',
      watermark: '水印',
      burnSubtitle: '烧字幕',
      yes: '支持',
      no: '不支持',
      notFound: '未找到',
      envDetails: '环境与路径桥详情',
      bridgeTitle: '桌面拖放路径桥',
      bridgeReady: '已找到，可以读取拖入文件的真实路径。',
      bridgeMissing: '未找到。普通浏览器不能读取真实路径，请改用下方粘贴路径。',
      bridgeName: '桥名称',
      dropTitle: '把文件或文件夹拖到这里',
      dropHint: '支持多选；中文名、空格和盘符路径会原样显示，文件不会被复制或上传。',
      chooseFiles: '点击选择文件',
      manualPlaceholder: '或粘贴本机完整路径，如 D:\\桌面\\测试 视频.mp4',
      addPath: '加入路径',
      clear: '清空待转换',
      queueTitle: '待转换（{count}）',
      queueEmpty: '还没有文件。把图片、音频、视频或整个文件夹拖进来。',
      queueLimit: '队列最多 {count} 个路径，超出的没有加入，请分批转换。',
      unresolved: '没拿到真实路径',
      remove: '移除',
      targetsTitle: '转换设置',
      imageTo: '图片转',
      audioTo: '音频转',
      videoTo: '视频转',
      quality: '质量',
      qualityHigh: '画质优先',
      qualityBalanced: '均衡',
      qualitySmall: '体积优先',
      outputDir: '输出文件夹（可空）',
      outputPlaceholder: '留空 = 源文件旁边的 converted 文件夹',
      recursive: '文件夹包含子文件夹',
      plan: '先预检',
      planning: '预检中…',
      start: '开始转换',
      starting: '正在启动…',
      cancel: '取消转换',
      cancelling: '正在取消…',
      planTitle: '预检结果',
      planEmpty: '可以先预检看每个文件会转成什么、输出到哪里；也可以直接开始转换。',
      planSummary: '共 {total} 项：可转换 {ready}，跳过 {skipped}，缺失 {missing}，失败 {failed}',
      planFailed: '预检失败：{message}',
      excluded: '有 {count} 个文件没拿到真实路径，已排除在本次处理外。',
      methodCopy: '直接拷贝',
      methodReencode: '重新编码',
      methodExtract: '抽字幕轨',
      statusReady: '可转换',
      statusSkipped: '跳过',
      statusMissing: '缺失',
      statusFailed: '失败',
      output: '输出',
      copyPath: '复制路径',
      copied: '已复制',
      copyFailed: '复制失败，请手动选中路径复制。',
      diagnostics: '状态',
      clientLoaded: '面板代码已加载',
      apiReady: '面板接口已连通',
      apiWaiting: '面板接口检查中',
      apiFailed: '面板接口未连通',
      pathResolved: '已拿到真实路径 {count} 个',
      unknownSize: '大小未知',
      requestFailed: '请求失败（HTTP {status}）',
      routeMissing: '面板接口不存在，请完全退出并重开 DSH 后再看。',
      authFailed: '面板接口被宿主鉴权拦下，请完全退出并重开 DSH 后再试。',
      jobTitle: '任务队列与进度',
      jobEmpty: '开始转换后，这里会显示整体进度、每个文件的状态和输出路径。',
      jobStarting: '正在读取文件并启动任务…',
      jobRunning: '转换中',
      jobDone: '转换完成',
      jobCancelled: '已取消',
      jobFailed: '转换失败',
      jobError: '转换任务出错：{message}',
      jobSummary: '共 {total} 项 · 完成 {done} · 重编码 {converted} · 直接拷贝 {copied} · 跳过 {skipped} · 失败 {failed} · 取消 {cancelled} · 转换中 {running} · 排队 {queued}',
      elapsed: '已用时 {seconds} 秒',
      progressUnknown: '进度未知，按文件数计',
      entryQueued: '排队中',
      entryRunning: '转换中',
      entryConverted: '已转换',
      entryCopied: '已拷贝',
      entrySkipped: '已跳过',
      entryFailed: '失败',
      entryCancelled: '已取消',
      retryFailed: '只重试失败项',
      clearResult: '清除结果',
      activeLocked: '已有任务在队列中；你可以继续准备下一批，点加入队列即可。',
      ffmpegMissing: '没有找到 ffmpeg，暂时不能开始转换。展开环境详情看安装提示。',
      pollRetry: '进度查询暂时失败，正在自动重试…',
      hardware: '硬件加速',
      hardwareAuto: '自动',
      hardwareOff: '关闭',
      hardwareOn: '强制硬件',
      hardwareAvailable: '硬件编码可用：{encoders}',
      hardwareUnavailable: '未检测到可用硬件编码器，自动模式会用软件编码',
      addToQueue: '加入队列',
      queueTitleJobs: '任务队列',
      jobQueued: '排队中',
      jobPausing: '正在暂停',
      jobPaused: '已暂停',
      pause: '暂停',
      resume: '续转',
      queuePosition: '队列第 {position} 位',
      selectedJob: '当前查看',
      viewJob: '查看',
      advancedTitle: '高级设置',
      advancedEnabled: '已启用 {count} 组',
      advancedNote: '不用就保持空白。只编辑不换格式时，把目标格式选成和源文件相同即可。',
      clearAdvanced: '清空高级设置',
      editTitle: '编辑：裁剪 / 尺寸 / 旋转 / 帧率',
      trimMode: '裁剪方式',
      trimNone: '不裁剪',
      trimByDuration: '从起点截一段时长',
      trimByEnd: '从起点截到终点',
      trimStart: '裁剪起点（秒，可空=0）',
      trimDuration: '截取时长（秒）',
      trimEnd: '裁剪终点（秒）',
      resizeMode: '调尺寸方式',
      resizeNone: '不调尺寸',
      resizeBox: '按目标宽高',
      resizeScale: '按缩放倍数',
      width: '目标宽度（像素，可空）',
      height: '目标高度（像素，可空）',
      scale: '缩放倍数（0.5=一半）',
      rotate: '旋转（顺时针）',
      rotateNone: '不旋转',
      fps: '目标帧率（可空，如 24）',
      watermarkTitle: '水印：文字 / 图片',
      watermarkText: '文字水印（可空）',
      watermarkImage: '图片水印完整路径（可空）',
      watermarkPosition: '水印位置',
      posTopLeft: '左上',
      posTop: '上',
      posTopRight: '右上',
      posLeft: '左',
      posCenter: '居中',
      posRight: '右',
      posBottomLeft: '左下',
      posBottom: '下',
      posBottomRight: '右下',
      watermarkOpacity: '透明度（可空，0.5=半透明）',
      watermarkFontSize: '文字字号（可空，像素）',
      watermarkColor: '文字颜色（可空，如 white / #FFCC00）',
      watermarkScale: '图片水印大小（可空，0.2=五分之一宽）',
      fontFile: '字体文件完整路径（可空）',
      subtitleTitle: '字幕：烧字幕 / 抽字幕轨',
      subtitleFile: '烧字幕文件完整路径（.srt / .ass，可空）',
      subtitleTrack: '抽字幕轨序号（0=第一条）',
      subtitleHint: '烧字幕填字幕文件路径；抽字幕把上方「视频转」选成 srt，再选第几条字幕轨。',
      metadataTitle: '元数据：标题 / 作者 / 专辑 / 备注 / 日期',
      metadataFieldTitle: '标题（可空）',
      metadataArtist: '作者 / 歌手（可空）',
      metadataAlbum: '专辑（可空）',
      metadataComment: '备注（可空）',
      metadataDate: '日期（可空，如 2026-12-28）',
      clearMetadata: '先清除原有元数据',
      invalidAdvanced: '{field}填得不对，请检查后再试。',
      requiredAdvanced: '请填写{field}。',
      watermarkContentRequired: '先填写文字水印，或图片水印路径，再设置水印位置、透明度等选项。',
      stepAddTitle: '添加文件',
      stepAddDesc: '拖入文件或文件夹，也可以点击选择、粘贴完整路径。',
      stepSettingsTitle: '转换设置',
      stepSettingsDesc: '先选目标格式，再选质量和硬件加速；高级设置不用就保持空白。',
      stepJobsTitle: '开始与进度',
      stepJobsDesc: '可以先预检，也可以直接开始；已有任务时新一批会加入队列。',
      stepPlanTitle: '预检结果',
      stepPlanDesc: '这里只看计划，不会写文件。确认没问题后再开始转换。',
      formatGroup: '目标格式',
      optionGroup: '质量与硬件',
      outputGroup: '输出位置',
      feedbackTitle: '提交反馈',
      feedbackDesc: '遇到问题或有建议，写在这里，提交到 GitHub Issues。截图和材料可以在 GitHub 页面里自愿添加。',
      feedbackType: '反馈类型',
      feedbackBug: '报错 / 不能用',
      feedbackIdea: '功能建议',
      feedbackUi: '界面不好用',
      feedbackOther: '其他',
      feedbackText: '反馈内容',
      feedbackPlaceholder: '请写清：你做了什么、期望什么、实际发生了什么。不要写密码和私人文件内容。',
      feedbackIncludeEnv: '附带环境摘要（版本、ffmpeg、硬件编码；不含文件路径）',
      feedbackSubmit: '去 GitHub 提交',
      feedbackCopy: '复制反馈内容',
      feedbackCopied: '已复制',
      feedbackEmpty: '先写一点反馈内容，再提交。',
      feedbackPrivacy: 'GitHub Issues 是公开的。插件不会自动上传文件；截图和材料只在你自愿添加时才提交。',
      feedbackEnvTitle: '环境摘要',
    };

    const en = {
      panel: 'Media Convert',
      title: 'Media Convert',
      subtitle: 'Drop images, audio, or video, choose formats, and convert locally in batches.',
      panelBadge: 'v0.7.4 panel',
      safetyNote: 'Source files are never modified. Existing outputs are never overwritten; repeats get (1), (2), and so on. Jobs queue and run one batch at a time, with pause and resume; automatic hardware encoding falls back to software on failure.',
      checkTitle: 'Environment',
      refresh: 'Check again',
      checking: 'Checking ffmpeg / ffprobe…',
      checkFailed: 'Environment check failed: {message}',
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      supported: 'Supported targets',
      watermark: 'Watermark',
      burnSubtitle: 'Burn subtitles',
      yes: 'Supported',
      no: 'Not supported',
      notFound: 'Not found',
      envDetails: 'Environment and path bridge details',
      bridgeTitle: 'Desktop drop path bridge',
      bridgeReady: 'Found. Dropped files can resolve to real paths.',
      bridgeMissing: 'Not found. A plain browser cannot expose real paths; paste a path below instead.',
      bridgeName: 'Bridge',
      dropTitle: 'Drop files or folders here',
      dropHint: 'Multiple files are supported. Chinese names, spaces, and drive paths are shown verbatim. Files are not copied or uploaded.',
      chooseFiles: 'Choose files',
      manualPlaceholder: 'Or paste a full local path, e.g. D:\\Desktop\\test video.mp4',
      addPath: 'Add path',
      clear: 'Clear pending',
      queueTitle: 'Queue ({count})',
      queueEmpty: 'No files yet. Drop images, audio, video, or a whole folder.',
      queueLimit: 'The queue holds at most {count} paths. Extra paths were not added; convert in batches.',
      unresolved: 'Real path unavailable',
      remove: 'Remove',
      targetsTitle: 'Conversion settings',
      imageTo: 'Images to',
      audioTo: 'Audio to',
      videoTo: 'Video to',
      quality: 'Quality',
      qualityHigh: 'Best quality',
      qualityBalanced: 'Balanced',
      qualitySmall: 'Smallest size',
      outputDir: 'Output folder (optional)',
      outputPlaceholder: 'Empty = converted folder beside each source file',
      recursive: 'Include subfolders',
      plan: 'Plan first',
      planning: 'Planning…',
      start: 'Start conversion',
      starting: 'Starting…',
      cancel: 'Cancel conversion',
      cancelling: 'Cancelling…',
      planTitle: 'Plan result',
      planEmpty: 'Plan first to preview targets and output paths, or start converting directly.',
      planSummary: '{total} items: {ready} ready, {skipped} skipped, {missing} missing, {failed} failed',
      planFailed: 'Plan failed: {message}',
      excluded: '{count} files had no real path and were excluded.',
      methodCopy: 'Stream copy',
      methodReencode: 'Re-encode',
      methodExtract: 'Extract subtitles',
      statusReady: 'Ready',
      statusSkipped: 'Skipped',
      statusMissing: 'Missing',
      statusFailed: 'Failed',
      output: 'Output',
      copyPath: 'Copy path',
      copied: 'Copied',
      copyFailed: 'Copy failed. Select the path and copy it manually.',
      diagnostics: 'Status',
      clientLoaded: 'Panel code loaded',
      apiReady: 'Panel API connected',
      apiWaiting: 'Panel API checking',
      apiFailed: 'Panel API not connected',
      pathResolved: '{count} real paths resolved',
      unknownSize: 'Unknown size',
      requestFailed: 'Request failed (HTTP {status})',
      routeMissing: 'Panel API route not found. Fully quit and reopen DSH, then check again.',
      authFailed: 'The host rejected the panel API request. Fully quit and reopen DSH, then try again.',
      jobTitle: 'Job queue and progress',
      jobEmpty: 'After conversion starts, overall progress, per-file status, and output paths appear here.',
      jobStarting: 'Reading files and starting the job…',
      jobRunning: 'Converting',
      jobDone: 'Conversion complete',
      jobCancelled: 'Cancelled',
      jobFailed: 'Conversion failed',
      jobError: 'Conversion job error: {message}',
      jobSummary: '{total} items · {done} done · {converted} re-encoded · {copied} copied · {skipped} skipped · {failed} failed · {cancelled} cancelled · {running} running · {queued} queued',
      elapsed: 'Elapsed {seconds}s',
      progressUnknown: 'Progress unknown; counting files',
      entryQueued: 'Queued',
      entryRunning: 'Converting',
      entryConverted: 'Converted',
      entryCopied: 'Copied',
      entrySkipped: 'Skipped',
      entryFailed: 'Failed',
      entryCancelled: 'Cancelled',
      retryFailed: 'Retry failed only',
      clearResult: 'Clear result',
      activeLocked: 'A job is already queued. You can prepare the next batch and add it to the queue.',
      ffmpegMissing: 'ffmpeg was not found, so conversion cannot start yet. Expand environment details for install guidance.',
      pollRetry: 'Progress lookup failed temporarily; retrying automatically…',
      hardware: 'Hardware acceleration',
      hardwareAuto: 'Automatic',
      hardwareOff: 'Off',
      hardwareOn: 'Force hardware',
      hardwareAvailable: 'Hardware encoding available: {encoders}',
      hardwareUnavailable: 'No usable hardware encoder detected; automatic mode will use software encoding',
      addToQueue: 'Add to queue',
      queueTitleJobs: 'Job queue',
      jobQueued: 'Queued',
      jobPausing: 'Pausing',
      jobPaused: 'Paused',
      pause: 'Pause',
      resume: 'Resume',
      queuePosition: 'Queue position {position}',
      selectedJob: 'Viewing',
      viewJob: 'View',
      advancedTitle: 'Advanced settings',
      advancedEnabled: '{count} groups enabled',
      advancedNote: 'Leave fields blank when unused. For edit-only work, choose the same target format as the source.',
      clearAdvanced: 'Clear advanced settings',
      editTitle: 'Edit: trim / size / rotate / frame rate',
      trimMode: 'Trim mode',
      trimNone: 'Do not trim',
      trimByDuration: 'Trim a duration from start',
      trimByEnd: 'Trim from start to end',
      trimStart: 'Trim start (seconds, blank = 0)',
      trimDuration: 'Trim duration (seconds)',
      trimEnd: 'Trim end (seconds)',
      resizeMode: 'Resize mode',
      resizeNone: 'Do not resize',
      resizeBox: 'Target width / height',
      resizeScale: 'Scale factor',
      width: 'Target width (pixels, optional)',
      height: 'Target height (pixels, optional)',
      scale: 'Scale factor (0.5 = half)',
      rotate: 'Rotate (clockwise)',
      rotateNone: 'Do not rotate',
      fps: 'Target frame rate (optional, e.g. 24)',
      watermarkTitle: 'Watermark: text / image',
      watermarkText: 'Text watermark (optional)',
      watermarkImage: 'Image watermark full path (optional)',
      watermarkPosition: 'Watermark position',
      posTopLeft: 'Top left',
      posTop: 'Top',
      posTopRight: 'Top right',
      posLeft: 'Left',
      posCenter: 'Center',
      posRight: 'Right',
      posBottomLeft: 'Bottom left',
      posBottom: 'Bottom',
      posBottomRight: 'Bottom right',
      watermarkOpacity: 'Opacity (optional, 0.5 = half transparent)',
      watermarkFontSize: 'Text size (optional, pixels)',
      watermarkColor: 'Text color (optional, e.g. white / #FFCC00)',
      watermarkScale: 'Image watermark size (optional, 0.2 = one fifth width)',
      fontFile: 'Font file full path (optional)',
      subtitleTitle: 'Subtitles: burn / extract track',
      subtitleFile: 'Burn subtitle file full path (.srt / .ass, optional)',
      subtitleTrack: 'Extract subtitle track (0 = first)',
      subtitleHint: 'To burn subtitles, enter the subtitle file path. To extract, choose srt for Videos to above, then pick the track.',
      metadataTitle: 'Metadata: title / artist / album / comment / date',
      metadataFieldTitle: 'Title (optional)',
      metadataArtist: 'Artist (optional)',
      metadataAlbum: 'Album (optional)',
      metadataComment: 'Comment (optional)',
      metadataDate: 'Date (optional, e.g. 2026-12-28)',
      clearMetadata: 'Clear existing metadata first',
      invalidAdvanced: '{field} is not valid. Check it and try again.',
      requiredAdvanced: 'Enter {field}.',
      watermarkContentRequired: 'Enter a text watermark or image watermark path before setting watermark position, opacity, and related options.',
      stepAddTitle: 'Add files',
      stepAddDesc: 'Drop files or folders, choose files, or paste a full path.',
      stepSettingsTitle: 'Conversion settings',
      stepSettingsDesc: 'Choose target formats first, then quality and hardware acceleration. Leave advanced settings blank when unused.',
      stepJobsTitle: 'Start and progress',
      stepJobsDesc: 'Plan first or start directly. New batches join the queue while a job is running.',
      stepPlanTitle: 'Plan result',
      stepPlanDesc: 'This is only a preview and writes no files. Start when it looks right.',
      formatGroup: 'Target formats',
      optionGroup: 'Quality and hardware',
      outputGroup: 'Output location',
      feedbackTitle: 'Send feedback',
      feedbackDesc: 'Write a problem or suggestion here and submit it to GitHub Issues. Screenshots and materials can be added voluntarily on GitHub.',
      feedbackType: 'Feedback type',
      feedbackBug: 'Bug / not working',
      feedbackIdea: 'Feature idea',
      feedbackUi: 'Interface issue',
      feedbackOther: 'Other',
      feedbackText: 'Feedback',
      feedbackPlaceholder: 'Describe what you did, what you expected, and what happened. Do not include passwords or private file contents.',
      feedbackIncludeEnv: 'Include environment summary (versions, ffmpeg, hardware encoding; no file paths)',
      feedbackSubmit: 'Submit on GitHub',
      feedbackCopy: 'Copy feedback',
      feedbackCopied: 'Copied',
      feedbackEmpty: 'Write some feedback first.',
      feedbackPrivacy: 'GitHub Issues are public. The plugin never uploads files automatically; screenshots and materials are submitted only if you add them voluntarily.',
      feedbackEnvTitle: 'Environment summary',
    };

    const CSS = `
      .dmc-root{box-sizing:border-box;height:100%;overflow:auto;padding:24px;color:var(--dsw-alias-label-primary,#1f2328);background:var(--dsw-alias-bg-base,transparent);font:14px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
      .dmc-wrap{box-sizing:border-box;max-width:980px;margin:0 auto}
      .dmc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:14px}
      .dmc-title{margin:0;font-size:24px;line-height:1.25;font-weight:700}
      .dmc-subtitle{margin:6px 0 0;color:var(--dsw-alias-label-secondary,#5f6b7a)}
      .dmc-badge{flex:0 0 auto;padding:4px 10px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:999px;color:var(--dsw-alias-label-secondary,#5f6b7a);font-size:12px}
      .dmc-note{margin:0 0 14px;padding:11px 14px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:12px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.08))}
      .dmc-card{box-sizing:border-box;padding:16px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:14px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.05))}
      .dmc-card h2{margin:0 0 10px;font-size:16px}
      .dmc-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
      .dmc-muted{color:var(--dsw-alias-label-secondary,#5f6b7a)}
      .dmc-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;word-break:break-all}
      .dmc-ok{color:#16803c}.dmc-bad{color:#c0392b}.dmc-warn{color:#b7791f}
      .dmc-env-summary{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center}
      .dmc-details{margin-top:10px}.dmc-details summary{cursor:pointer;color:var(--dsw-alias-label-secondary,#5f6b7a)}
      .dmc-drop{box-sizing:border-box;margin-top:14px;padding:32px 18px;text-align:center;border:2px dashed var(--dsw-alias-border-l2,#aeb9c6);border-radius:16px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.04));transition:border-color .15s,background .15s}
      .dmc-drop.is-over{border-color:var(--dsw-alias-brand-primary,#3b82f6);background:rgba(59,130,246,.10)}
      .dmc-drop.is-disabled{opacity:.55}
      .dmc-drop-title{font-size:17px;font-weight:650}
      .dmc-actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:14px}
      .dmc-btn{appearance:none;border:1px solid var(--dsw-alias-border-l1,#cbd5e1);border-radius:9px;padding:8px 14px;background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;cursor:pointer;font:inherit}
      .dmc-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary,#3b82f6)}
      .dmc-btn:disabled{opacity:.5;cursor:not-allowed}
      .dmc-btn-primary{border-color:var(--dsw-alias-brand-primary,#2563eb);background:var(--dsw-alias-brand-primary,#2563eb);color:var(--dsw-alias-label-on-brand,#fff);font-weight:650}
      .dmc-btn-danger{border-color:#c0392b;color:#c0392b}
      .dmc-btn-small{padding:5px 10px;font-size:12px;flex:0 0 auto}
      .dmc-input,.dmc-select{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l1,#cbd5e1);border-radius:9px;padding:8px 10px;background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;font:inherit}
      .dmc-manual{display:grid;grid-template-columns:1fr auto;gap:10px;margin-top:14px}
      .dmc-list{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:9px}
      .dmc-item{display:flex;gap:12px;align-items:flex-start;justify-content:space-between;padding:11px 12px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:11px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.04))}
      .dmc-item-main{min-width:0;flex:1}.dmc-item-name{font-weight:620;word-break:break-all}
      .dmc-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
      .dmc-field label{display:block;margin-bottom:5px;color:var(--dsw-alias-label-secondary,#5f6b7a);font-size:12px}
      .dmc-check{display:flex;gap:8px;align-items:center;margin-top:14px}
      .dmc-diag{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
      .dmc-chip{padding:4px 9px;border-radius:999px;background:rgba(127,127,127,.12);font-size:12px}
      .dmc-segmented{display:flex;flex-wrap:wrap;gap:8px}
      .dmc-segmented .dmc-btn.is-active{border-color:var(--dsw-alias-brand-primary,#2563eb);background:var(--dsw-alias-brand-primary,#2563eb);color:var(--dsw-alias-label-on-brand,#fff);font-weight:650}
      .dmc-progress{height:12px;overflow:hidden;border-radius:999px;background:rgba(127,127,127,.18)}
      .dmc-progress-bar{height:100%;min-width:0;border-radius:999px;background:var(--dsw-alias-brand-primary,#2563eb);transition:width .35s ease}
      .dmc-progress-bar.is-unknown{width:35%;opacity:.55}
      .dmc-progress-small{height:7px;margin-top:8px}
      .dmc-job-head{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:baseline;justify-content:space-between}
      .dmc-percent{font-size:22px;font-weight:750}
      .dmc-advanced{margin-top:16px;padding-top:14px;border-top:1px solid var(--dsw-alias-border-l1,#d6dce5)}
      .dmc-advanced-group{margin-top:10px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:11px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.04))}
      .dmc-advanced-group summary{cursor:pointer;padding:11px 12px;font-weight:650}
      .dmc-advanced-body{padding:0 12px 12px}
      .dmc-advanced-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
      .dmc-job-list{display:grid;gap:10px;margin:12px 0}
      .dmc-job-card{padding:12px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:11px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.04))}
      .dmc-job-card.is-selected{border-color:var(--dsw-alias-brand-primary,#4c7dff)}
      @media (prefers-color-scheme:dark){.dmc-root{color:var(--dsw-alias-label-primary,#eef2f7)}.dmc-subtitle,.dmc-muted,.dmc-field label{color:var(--dsw-alias-label-secondary,#a8b3c2)}.dmc-btn,.dmc-input,.dmc-select{background:var(--dsw-alias-bg-layer-2,#202733)}}
      .dmc-root{padding:28px 24px 36px}
      .dmc-wrap{max-width:1040px;display:grid;gap:16px}
      .dmc-head{margin-bottom:0}
      .dmc-note{margin:0}
      .dmc-card{padding:20px;border-radius:18px;box-shadow:0 1px 2px rgba(15,23,42,.05)}
      .dmc-section-head{display:flex;gap:12px;align-items:flex-start;margin-bottom:14px}
      .dmc-step{flex:0 0 auto;width:28px;height:28px;border-radius:999px;display:grid;place-items:center;background:var(--dsw-alias-brand-primary,#2563eb);color:var(--dsw-alias-label-on-brand,#fff);font-weight:750;font-size:14px;margin-top:1px}
      .dmc-section-title{margin:0;font-size:18px;line-height:1.3}
      .dmc-section-desc{margin:3px 0 0;color:var(--dsw-alias-label-secondary,#5f6b7a);font-size:13px}
      .dmc-section-action{margin-left:auto;flex:0 0 auto}
      .dmc-env-summary{gap:8px}
      .dmc-env-summary>span{padding:5px 10px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:999px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));font-size:13px}
      .dmc-drop{margin-top:0;padding:36px 20px;border-radius:18px}
      .dmc-manual{margin-top:12px}
      .dmc-subpanel{padding:14px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:14px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.04))}
      .dmc-subpanel+.dmc-subpanel{margin-top:12px}
      .dmc-subpanel-title{margin:0 0 10px;font-size:14px;font-weight:700}
      .dmc-option-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
      .dmc-segmented{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:6px;padding:4px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:12px;background:var(--dsw-alias-bg-layer-1,rgba(127,127,127,.08))}
      .dmc-segmented .dmc-btn{border-color:transparent;background:transparent;padding:8px 6px}
      .dmc-segmented .dmc-btn.is-active{box-shadow:0 1px 3px rgba(15,23,42,.18)}
      .dmc-btn{min-height:38px;border-radius:10px}
      .dmc-btn-small{min-height:30px}
      .dmc-input,.dmc-select{min-height:40px;border-radius:10px}
      .dmc-field label{font-size:13px;font-weight:620;color:inherit}
      .dmc-action-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:16px;padding:14px;border:1px solid var(--dsw-alias-border-l1,#d6dce5);border-radius:14px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.06))}
      .dmc-action-bar .dmc-btn{flex:1 1 180px}
      .dmc-advanced{margin-top:16px;padding-top:16px}
      .dmc-advanced-group{border-radius:14px}
      .dmc-advanced-group summary{padding:13px 14px}
      .dmc-textarea{box-sizing:border-box;width:100%;min-height:110px;resize:vertical;border:1px solid var(--dsw-alias-border-l1,#cbd5e1);border-radius:10px;padding:10px;background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;font:inherit;line-height:1.55}
      .dmc-root{background:linear-gradient(180deg,rgba(59,130,246,.10),rgba(59,130,246,.02) 260px,transparent 520px)}
      .dmc-wrap{max-width:1180px}
      .dmc-layout{display:grid;grid-template-columns:minmax(0,1.12fr) minmax(340px,.88fr);gap:16px;align-items:start}
      .dmc-column{display:grid;gap:16px;min-width:0}
      .dmc-card{border:1.5px solid #c3d0e2;background:rgba(255,255,255,.82);box-shadow:0 8px 24px rgba(37,99,235,.08)}
      .dmc-subpanel{border:1.5px solid #d3deee;background:rgba(248,250,252,.92)}
      .dmc-section-head{padding-bottom:12px;border-bottom:2px solid #e2e8f0}
      .dmc-step{width:32px;height:32px;font-size:15px;box-shadow:0 4px 10px rgba(37,99,235,.25)}
      .dmc-accent-add{border-top:5px solid #2563eb}.dmc-accent-add .dmc-step{background:#2563eb}
      .dmc-accent-settings{border-top:5px solid #7c3aed}.dmc-accent-settings .dmc-step{background:#7c3aed}
      .dmc-accent-jobs{border-top:5px solid #059669}.dmc-accent-jobs .dmc-step{background:#059669}
      .dmc-accent-plan{border-top:5px solid #d97706}.dmc-accent-plan .dmc-step{background:#d97706}
      .dmc-accent-feedback{border-top:5px solid #db2777}.dmc-accent-feedback .dmc-step{background:#db2777}
      .dmc-drop{border:2.5px dashed #60a5fa;background:linear-gradient(180deg,rgba(219,234,254,.75),rgba(239,246,255,.65))}
      .dmc-drop.is-over{border-color:#2563eb;background:rgba(191,219,254,.75)}
      .dmc-env-summary>span{border-color:#bfdbfe;background:#eff6ff;color:#1e3a8a;font-weight:620}
      .dmc-format-label{display:flex;align-items:center;gap:8px}
      .dmc-format-dot{width:10px;height:10px;border-radius:3px;flex:0 0 auto}
      .dmc-format-image .dmc-format-dot{background:#7c3aed}.dmc-format-audio .dmc-format-dot{background:#ea580c}.dmc-format-video .dmc-format-dot{background:#2563eb}
      .dmc-format-chips{display:flex;flex-wrap:wrap;gap:7px}
      .dmc-format-chip{appearance:none;border:1.5px solid #cbd5e1;border-radius:10px;padding:7px 11px;background:#fff;color:inherit;cursor:pointer;font:inherit;font-weight:650;min-height:36px}
      .dmc-format-chip:hover{border-color:#2563eb}
      .dmc-format-image .dmc-format-chip.is-active{background:#7c3aed;border-color:#7c3aed;color:#fff}
      .dmc-format-audio .dmc-format-chip.is-active{background:#ea580c;border-color:#ea580c;color:#fff}
      .dmc-format-video .dmc-format-chip.is-active{background:#2563eb;border-color:#2563eb;color:#fff}
      .dmc-btn-primary{background:linear-gradient(135deg,#2563eb,#1d4ed8);border-color:#1d4ed8;box-shadow:0 6px 16px rgba(37,99,235,.28)}
      .dmc-action-bar{border:1.5px solid #bfdbfe;background:#eff6ff}
      .dmc-item,.dmc-job-card{border:1.5px solid #d3deee;background:rgba(255,255,255,.88)}
      .dmc-advanced-group{border:1.5px solid #ddd6fe;background:rgba(245,243,255,.75)}
      @media (prefers-color-scheme:dark){.dmc-card{background:rgba(255,255,255,.045);border-color:rgba(148,163,184,.45)}.dmc-subpanel,.dmc-item,.dmc-job-card{background:rgba(255,255,255,.035);border-color:rgba(148,163,184,.35)}.dmc-format-chip{background:rgba(255,255,255,.06)}.dmc-env-summary>span{background:rgba(59,130,246,.16);color:inherit;border-color:rgba(96,165,250,.45)}.dmc-action-bar{background:rgba(59,130,246,.12)}.dmc-advanced-group{background:rgba(124,58,237,.10)}}
      @media (max-width:920px){.dmc-layout{grid-template-columns:1fr}}
      @media (max-width:700px){.dmc-root{padding:16px 12px 24px}.dmc-card{padding:16px}.dmc-manual{grid-template-columns:1fr}.dmc-head{flex-direction:column}.dmc-section-action{margin-left:40px}}
    `;

    function formatText(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        params && params[key] !== undefined ? String(params[key]) : match
      ));
    }

    function basename(pathText) {
      const parts = String(pathText || '').split(/[\\/]+/).filter(Boolean);
      return parts.length ? parts[parts.length - 1] : String(pathText || '');
    }

    function formatBytes(bytes, t) {
      if (!Number.isFinite(bytes) || bytes <= 0) return bytes === 0 ? '0 B' : t('unknownSize');
      if (bytes < 1024) return `${bytes} B`;
      const units = ['KB', 'MB', 'GB', 'TB'];
      let value = bytes / 1024;
      let unit = units[0];
      for (let i = 1; i < units.length && value >= 1024; i += 1) {
        value /= 1024;
        unit = units[i];
      }
      return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
    }

    function shortVersion(value, toolName) {
      const text = String(value || '').trim();
      if (!text) return '';
      const withoutPrefix = text.replace(new RegExp(`^${toolName}\\s+version\\s+`, 'i'), '');
      return withoutPrefix.split(/[\s(-]/).filter(Boolean)[0] || text;
    }

    function bridgeCandidates() {
      // Real-device evidence from DSH 0.4.0-rc.1: the official host-paths
      // bridge is present. Keep the other known bridges as fallbacks, and
      // try the next one if an earlier bridge returns an empty path.
      const candidates = [
        ['__DSH_HOST_PATHS__.pathFor', window.__DSH_HOST_PATHS__, 'pathFor'],
        ['__DSH_DESKTOP_FILE_PATH__.getPathForFile', window.__DSH_DESKTOP_FILE_PATH__, 'getPathForFile'],
        ['dshDesktop.getPathForFile', window.dshDesktop, 'getPathForFile'],
        ['dshDesktop.pathFor', window.dshDesktop, 'pathFor'],
      ];
      return candidates
        .filter(([, owner, method]) => owner && typeof owner[method] === 'function')
        .map(([name, owner, method]) => ({ name, owner, method }));
    }

    function bridgeInfo() {
      const candidates = bridgeCandidates();
      return candidates.length ? candidates[0] : null;
    }

    function pathForFile(file) {
      let lastError = '';
      for (const bridge of bridgeCandidates()) {
        try {
          const resolved = bridge.owner[bridge.method](file);
          if (typeof resolved === 'string' && resolved.trim()) {
            return { path: resolved, source: bridge.name, error: '' };
          }
        } catch (error) {
          lastError = error && error.message ? error.message : String(error);
        }
      }
      if (file && typeof file.path === 'string' && file.path.trim()) {
        return { path: file.path, source: 'File.path', error: '' };
      }
      const bridge = bridgeInfo();
      return { path: '', source: bridge ? bridge.name : '', error: lastError };
    }

    async function apiRequest(path, options, t) {
      const response = await fetch(`${API_PREFIX}${path}`, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json', ...(options && options.headers ? options.headers : {}) },
        ...options,
      });
      const text = await response.text();
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { body = null; }
      if (!response.ok || !body || body.ok !== true) {
        let message = body && body.error && body.error.message
          ? body.error.message
          : t('requestFailed', { status: response.status });
        if (response.status === 404 && (!body || !body.error || body.error.code === 'not_found')) {
          message = t('routeMissing');
        }
        if (response.status === 401 || response.status === 403) message = t('authFailed');
        const error = new Error(message);
        error.status = response.status;
        error.code = body && body.error ? body.error.code : '';
        error.jobId = body && body.error ? body.error.jobId : '';
        throw error;
      }
      return body.data;
    }

    function emptyAdvanced() {
      return {
        trimMode: 'none', trimStart: '', trimDuration: '', trimEnd: '',
        resizeMode: 'none', width: '', height: '', scale: '',
        rotate: '0', fps: '',
        watermarkText: '', watermarkImage: '', watermarkPosition: 'bottom-right',
        watermarkOpacity: '', watermarkFontSize: '', watermarkColor: '',
        watermarkScale: '', fontFile: '',
        subtitleFile: '', subtitleTrack: '0',
        metadataTitle: '', metadataArtist: '', metadataAlbum: '',
        metadataComment: '', metadataDate: '', clearMetadata: false,
      };
    }

    function PanelIcon() {
      return h('svg', {
        width: 18,
        height: 18,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      h('rect', { x: 3.5, y: 5, width: 17, height: 14, rx: 3 }),
      h('path', { d: 'M7 10h8' }),
      h('path', { d: 'm12.5 7 3 3-3 3' }),
      h('path', { d: 'M17 15.5H9' }),
      h('path', { d: 'm11.5 13-3 2.5 3 2.5' }));
    }

    function apply(ctx) {
      const bound = ctx.locale && typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : null;
      const t = (key, params) => {
        let value = '';
        try { value = bound ? bound(key, params) : ''; } catch { value = ''; }
        if (!value || value === key) value = zh[key] || en[key] || key;
        return formatText(value, params);
      };

      const registerLocale = () => ctx.locale.register(NS, { zh, en });
      if (typeof ctx.effect === 'function') {
        ctx.effect(registerLocale, 'dsh-media-convert: locale');
        ctx.effect(() => {
          if (typeof document === 'undefined' || !document.head) return undefined;
          let style = document.querySelector('style[data-plugin="dsh-media-convert"]');
          if (!style) {
            style = document.createElement('style');
            style.setAttribute('data-plugin', 'dsh-media-convert');
            document.head.appendChild(style);
          }
          style.setAttribute('data-plugin-css', 'panel');
          style.textContent = CSS;
          return () => { if (style && style.parentNode) style.parentNode.removeChild(style); };
        }, 'dsh-media-convert: panel styles');
      } else {
        registerLocale();
      }

      function MediaConvertPanel(props) {
        const tt = props && typeof props.t === 'function'
          ? (key, params) => formatText(props.t(key, params) || t(key, params), params)
          : t;
        const [check, setCheck] = useState({ status: 'idle', data: null, error: '' });
        const [files, setFiles] = useState([]);
        const [dragOver, setDragOver] = useState(false);
        const [manualPath, setManualPath] = useState('');
        const [imageTo, setImageTo] = useState('webp');
        const [audioTo, setAudioTo] = useState('mp3');
        const [videoTo, setVideoTo] = useState('mp4');
        const [quality, setQuality] = useState('balanced');
        const [hardwareAcceleration, setHardwareAcceleration] = useState('auto');
        const [outputDir, setOutputDir] = useState('');
        const [recursive, setRecursive] = useState(false);
        const [advanced, setAdvanced] = useState(emptyAdvanced());
        const [plan, setPlan] = useState({ status: 'idle', data: null, error: '', excluded: 0 });
        const [job, setJob] = useState({ status: 'idle', data: null, error: '', excluded: 0 });
        const [jobs, setJobs] = useState([]);
        const [starting, setStarting] = useState(false);
        const [notice, setNotice] = useState('');
        const [copiedPath, setCopiedPath] = useState('');
        const [feedbackType, setFeedbackType] = useState('bug');
        const [feedbackText, setFeedbackText] = useState('');
        const [feedbackIncludeEnv, setFeedbackIncludeEnv] = useState(true);
        const [feedbackCopied, setFeedbackCopied] = useState(false);
        const fileInputRef = useRef(null);
        const nextIdRef = useRef(1);
        const pollTimerRef = useRef(null);
        const jobIdRef = useRef('');
        const dismissedJobIdsRef = useRef(new Set());
        const pollFailuresRef = useRef(0);
        const excludedRef = useRef(0);
        const filesRef = useRef([]);
        filesRef.current = files;
        const bridge = bridgeInfo();
        const resolvedFiles = files.filter((file) => file.path);
        const activeJobStates = ['queued', 'running', 'pausing', 'cancelling'];
        const jobActive = jobs.some((item) => activeJobStates.includes(item.state))
          || activeJobStates.includes(job.status);
        const settingsLocked = false;
        const environment = check.data && check.data.environment ? check.data.environment : null;
        const ffmpegMissing = Boolean(environment && !environment.ffmpegFound);

        const invalidatePlan = () => {
          setPlan({ status: 'idle', data: null, error: '', excluded: 0 });
        };


        const updateAdvanced = (key, value) => {
          setAdvanced((previous) => ({ ...previous, [key]: value }));
          invalidatePlan();
        };
        const clearAdvanced = () => {
          setAdvanced(emptyAdvanced());
          invalidatePlan();
          setNotice('');
        };
        const advancedText = (key) => String(advanced[key] || '').trim();
        const advancedCount = [
          advanced.trimMode !== 'none',
          advanced.resizeMode !== 'none',
          advanced.rotate !== '0',
          Boolean(advancedText('fps')),
          Boolean(advancedText('watermarkText') || advancedText('watermarkImage')),
          Boolean(advancedText('subtitleFile') || advancedText('subtitleTrack') !== '0' || videoTo === 'srt'),
          Boolean(
            advancedText('metadataTitle') || advancedText('metadataArtist')
            || advancedText('metadataAlbum') || advancedText('metadataComment')
            || advancedText('metadataDate') || advanced.clearMetadata,
          ),
        ].filter(Boolean).length;

        const advancedNumber = (key, labelKey, options = {}) => {
          const raw = advancedText(key);
          if (!raw) {
            if (options.required) throw new Error(tt('requiredAdvanced', { field: tt(labelKey) }));
            return undefined;
          }
          const value = Number(raw);
          if (
            !Number.isFinite(value)
            || (options.integer && !Number.isInteger(value))
            || (options.min !== undefined && value < options.min)
            || (options.max !== undefined && value > options.max)
            || (options.positive && value <= 0)
          ) {
            throw new Error(tt('invalidAdvanced', { field: tt(labelKey) }));
          }
          return value;
        };

        const buildAdvancedBody = () => {
          const body = {};
          const put = (key, value) => {
            if (value !== undefined && value !== '') body[key] = value;
          };

          if (advanced.trimMode === 'duration') {
            put('trimStart', advancedNumber('trimStart', 'trimStart', { min: 0 }));
            put('trimDuration', advancedNumber('trimDuration', 'trimDuration', { required: true, positive: true }));
          } else if (advanced.trimMode === 'end') {
            put('trimStart', advancedNumber('trimStart', 'trimStart', { min: 0 }));
            put('trimEnd', advancedNumber('trimEnd', 'trimEnd', { required: true, positive: true }));
            if (body.trimEnd <= (body.trimStart || 0)) {
              throw new Error(tt('invalidAdvanced', { field: tt('trimEnd') }));
            }
          }

          if (advanced.resizeMode === 'box') {
            put('width', advancedNumber('width', 'width', { min: 1, max: 16384, integer: true }));
            put('height', advancedNumber('height', 'height', { min: 1, max: 16384, integer: true }));
            if (body.width === undefined && body.height === undefined) {
              throw new Error(tt('requiredAdvanced', { field: `${tt('width')} / ${tt('height')}` }));
            }
          } else if (advanced.resizeMode === 'scale') {
            put('scale', advancedNumber('scale', 'scale', { required: true, positive: true, max: 8 }));
          }

          if (advanced.rotate !== '0') body.rotate = Number(advanced.rotate);
          put('fps', advancedNumber('fps', 'fps', { positive: true, max: 240 }));

          const watermarkText = advancedText('watermarkText');
          const watermarkImage = advancedText('watermarkImage');
          const watermarkModifiersFilled = Boolean(
            advanced.watermarkPosition !== 'bottom-right'
            || advancedText('watermarkOpacity') || advancedText('watermarkFontSize')
            || advancedText('watermarkColor') || advancedText('watermarkScale')
            || advancedText('fontFile'),
          );
          if (!watermarkText && !watermarkImage && watermarkModifiersFilled) {
            throw new Error(tt('watermarkContentRequired'));
          }
          if (watermarkText || watermarkImage) {
            put('watermarkText', watermarkText);
            put('watermarkImage', watermarkImage);
            body.watermarkPosition = advanced.watermarkPosition;
            put('watermarkOpacity', advancedNumber('watermarkOpacity', 'watermarkOpacity', { positive: true, max: 1 }));
            put('watermarkFontSize', advancedNumber('watermarkFontSize', 'watermarkFontSize', { min: 8, max: 512, integer: true }));
            put('watermarkColor', advancedText('watermarkColor'));
            put('watermarkScale', advancedNumber('watermarkScale', 'watermarkScale', { positive: true, max: 1 }));
            put('fontFile', advancedText('fontFile'));
          }

          put('subtitleFile', advancedText('subtitleFile'));
          const subtitleTrack = advancedNumber('subtitleTrack', 'subtitleTrack', {
            min: 0, max: 31, integer: true,
          });
          if (videoTo === 'srt' || (subtitleTrack !== undefined && subtitleTrack !== 0)) {
            body.subtitleTrack = subtitleTrack === undefined ? 0 : subtitleTrack;
          }

          put('metadataTitle', advancedText('metadataTitle'));
          put('metadataArtist', advancedText('metadataArtist'));
          put('metadataAlbum', advancedText('metadataAlbum'));
          put('metadataComment', advancedText('metadataComment'));
          put('metadataDate', advancedText('metadataDate'));
          if (advanced.clearMetadata) body.clearMetadata = true;

          return body;
        };

        const stopPolling = () => {
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
        };

        const applyJobs = (data, selectedSnapshot = null, excluded = excludedRef.current || 0) => {
          const rawList = data && Array.isArray(data.jobs) ? data.jobs : [];
          const list = rawList.filter((item) => !dismissedJobIdsRef.current.has(item.jobId));
          if (data && Array.isArray(data.jobs)) setJobs(list);
          const selected = selectedSnapshot && !dismissedJobIdsRef.current.has(selectedSnapshot.jobId)
            ? selectedSnapshot
            : null;
          const fallback = data && data.job && !dismissedJobIdsRef.current.has(data.job.jobId)
            ? data.job
            : null;
          const snapshot = selected
            || list.find((item) => item.jobId === jobIdRef.current)
            || fallback
            || list[0]
            || null;
          if (!snapshot) return null;
          jobIdRef.current = snapshot.jobId;
          excludedRef.current = excluded;
          setJob({ status: snapshot.state, data: snapshot, error: '', excluded });
          return snapshot;
        };

        const schedulePoll = (delay = 700) => {
          stopPolling();
          pollTimerRef.current = setTimeout(() => { pollJobs(); }, delay);
        };

        const pollJobs = async () => {
          try {
            const data = await apiRequest('/status', { method: 'GET' }, tt);
            pollFailuresRef.current = 0;
            setNotice('');
            applyJobs(data);
            const list = Array.isArray(data.jobs) ? data.jobs : [data.job].filter(Boolean);
            if (list.some((item) => ['queued', 'running', 'pausing', 'cancelling'].includes(item.state))) {
              schedulePoll(700);
            }
          } catch (error) {
            pollFailuresRef.current += 1;
            if (error.status === 404 || pollFailuresRef.current >= 8) {
              setJob((previous) => ({
                status: 'error',
                data: previous.data,
                error: error.message || String(error),
                excluded: previous.excluded || 0,
              }));
              stopPolling();
              return;
            }
            setNotice(tt('pollRetry'));
            schedulePoll(1500);
          }
        };

        const loadCheck = async () => {
          setCheck({ status: 'loading', data: null, error: '' });
          try {
            const data = await apiRequest('/check', { method: 'GET' }, tt);
            setCheck({ status: 'ready', data, error: '' });
          } catch (error) {
            setCheck({ status: 'failed', data: null, error: error.message || String(error) });
          }
        };

        const loadLatestJob = async () => {
          try {
            const data = await apiRequest('/status', { method: 'GET' }, tt);
            const list = Array.isArray(data.jobs) ? data.jobs : [data.job].filter(Boolean);
            const recent = list.filter((snapshot) => {
              const startedAt = Date.parse(snapshot.startedAt || '');
              return ['queued', 'running', 'pausing', 'paused', 'cancelling'].includes(snapshot.state)
                || !Number.isFinite(startedAt)
                || Date.now() - startedAt < 2 * 60 * 60 * 1000;
            });
            if (!recent.length) return;
            applyJobs({ ...data, jobs: recent, job: recent[0] }, recent[0], 0);
            if (recent.some((item) => ['queued', 'running', 'pausing', 'cancelling'].includes(item.state))) {
              schedulePoll(500);
            }
          } catch (error) {
            // No previous panel job is the normal first-open case.
            if (error.status !== 404) setNotice(error.message || String(error));
          }
        };

        useEffect(() => {
          loadCheck();
          loadLatestJob();
          return () => stopPolling();
        }, []);

        const addFiles = (fileList) => {
          const incoming = Array.from(fileList || []).map((file) => {
            const resolved = pathForFile(file);
            const id = nextIdRef.current;
            nextIdRef.current += 1;
            return {
              id,
              name: file.name || basename(resolved.path) || 'file',
              size: typeof file.size === 'number' ? file.size : -1,
              type: file.type || '',
              path: resolved.path,
              source: resolved.source,
              error: resolved.error || '',
            };
          });
          if (!incoming.length) return;
          const previous = filesRef.current;
          const seen = new Set(previous.map((file) => `${file.path}|${file.name}|${file.size}`));
          const fresh = incoming.filter((file) => !seen.has(`${file.path}|${file.name}|${file.size}`));
          const room = Math.max(0, MAX_QUEUE - previous.length);
          const truncated = fresh.length > room;
          const nextFiles = [...previous, ...fresh.slice(0, room)];
          filesRef.current = nextFiles;
          setFiles(nextFiles);
          setNotice(truncated ? tt('queueLimit', { count: MAX_QUEUE }) : '');
          invalidatePlan();
        };

        const addManualPath = () => {
          const pathText = manualPath.trim();
          if (!pathText) return;
          if (filesRef.current.length >= MAX_QUEUE) {
            setNotice(tt('queueLimit', { count: MAX_QUEUE }));
            return;
          }
          if (!filesRef.current.some((file) => file.path === pathText)) {
            const id = nextIdRef.current;
            nextIdRef.current += 1;
            const nextFiles = [...filesRef.current, {
              id,
              name: basename(pathText),
              size: -1,
              type: '',
              path: pathText,
              source: 'manual',
              error: '',
            }];
            filesRef.current = nextFiles;
            setFiles(nextFiles);
          }
          setManualPath('');
          setNotice('');
          invalidatePlan();
        };

        const requestBody = () => ({
          inputs: resolvedFiles.map((file) => file.path),
          imageTo,
          audioTo,
          videoTo,
          quality,
          hardwareAcceleration,
          outputDir: outputDir.trim() || undefined,
          recursive,
          ...buildAdvancedBody(),
        });

        const runPlan = async () => {
          if (!resolvedFiles.length) return;
          const excluded = files.length - resolvedFiles.length;
          setPlan({ status: 'loading', data: null, error: '', excluded });
          try {
            const data = await apiRequest('/plan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(requestBody()),
            }, tt);
            setPlan({ status: 'ready', data: data.plan, error: '', excluded });
          } catch (error) {
            setPlan({ status: 'failed', data: null, error: error.message || String(error), excluded });
          }
        };

        const startConversion = async () => {
          if (!resolvedFiles.length || starting || ffmpegMissing) return;
          const excluded = files.length - resolvedFiles.length;
          excludedRef.current = excluded;
          pollFailuresRef.current = 0;
          setNotice('');
          setStarting(true);
          try {
            const data = await apiRequest('/start', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-DSH-Media-Convert-Panel': '1',
              },
              body: JSON.stringify(requestBody()),
            }, tt);
            applyJobs(data, data.job, excluded);
            schedulePoll(500);
          } catch (error) {
            setNotice(error.message || String(error));
          } finally {
            setStarting(false);
          }
        };

        const jobAction = async (action, jobId) => {
          if (!jobId) return;
          try {
            const data = await apiRequest(`/${action}`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-DSH-Media-Convert-Panel': '1',
              },
              body: JSON.stringify({ jobId }),
            }, tt);
            applyJobs(data, data.job, excludedRef.current || 0);
            schedulePoll(300);
          } catch (error) {
            setNotice(error.message || String(error));
          }
        };

        const cancelConversion = async () => {
          const jobId = job.data && job.data.jobId ? job.data.jobId : jobIdRef.current;
          await jobAction('cancel', jobId);
        };

        const retryFailed = () => {
          const failed = (job.data && job.data.entries ? job.data.entries : [])
            .filter((entry) => entry.state === 'failed' && entry.input);
          if (!failed.length) return;
          setFiles(failed.slice(0, MAX_QUEUE).map((entry) => {
            const id = nextIdRef.current;
            nextIdRef.current += 1;
            return {
              id,
              name: basename(entry.input),
              size: -1,
              type: '',
              path: entry.input,
              source: 'retry',
              error: '',
            };
          }));
          invalidatePlan();
          setNotice('');
        };

        const copyPath = async (pathText) => {
          try {
            if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(pathText);
            } else {
              const textarea = document.createElement('textarea');
              textarea.value = pathText;
              textarea.style.position = 'fixed';
              textarea.style.opacity = '0';
              document.body.appendChild(textarea);
              textarea.select();
              const copied = document.execCommand && document.execCommand('copy');
              document.body.removeChild(textarea);
              if (!copied) throw new Error('copy failed');
            }
            setCopiedPath(pathText);
            setNotice('');
            setTimeout(() => setCopiedPath(''), 1800);
          } catch {
            setNotice(tt('copyFailed'));
          }
        };

        const methodLabel = (method) => {
          if (method === 'copy') return tt('methodCopy');
          if (method === 'extract') return tt('methodExtract');
          if (method === 'reencode') return tt('methodReencode');
          return method || '';
        };
        const planStatusLabel = (status) => {
          if (status === 'ready') return tt('statusReady');
          if (status === 'skipped') return tt('statusSkipped');
          if (status === 'missing') return tt('statusMissing');
          if (status === 'failed') return tt('statusFailed');
          return status || '';
        };
        const entryStatusLabel = (status) => {
          const labels = {
            queued: tt('entryQueued'),
            running: tt('entryRunning'),
            converted: tt('entryConverted'),
            copied: tt('entryCopied'),
            skipped: tt('entrySkipped'),
            failed: tt('entryFailed'),
            cancelled: tt('entryCancelled'),
          };
          return labels[status] || status || '';
        };
        const jobStatusLabel = (snapshot = job.data) => {
          const state = snapshot ? snapshot.state : job.status;
          if (state === 'starting') return tt('jobStarting');
          if (state === 'queued') return tt('jobQueued');
          if (state === 'running') return tt('jobRunning');
          if (state === 'pausing') return tt('jobPausing');
          if (state === 'paused') return tt('jobPaused');
          if (state === 'cancelling') return tt('cancelling');
          if (state === 'done') return tt('jobDone');
          if (state === 'cancelled') return tt('jobCancelled');
          if (state === 'failed') return tt('jobFailed');
          return state || '';
        };
        const progressBar = (percent, small = false) => {
          const unknown = !Number.isFinite(percent) || percent < 0;
          const value = unknown ? 0 : Math.max(0, Math.min(100, percent));
          return h('div', {
            className: `dmc-progress${small ? ' dmc-progress-small' : ''}`,
            role: 'progressbar',
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': unknown ? undefined : value,
          }, h('div', {
            className: `dmc-progress-bar${unknown ? ' is-unknown' : ''}`,
            style: unknown ? undefined : { width: `${value}%` },
          }));
        };
        const copyButton = (pathText) => (pathText ? h('button', {
          className: 'dmc-btn dmc-btn-small',
          type: 'button',
          onClick: () => copyPath(pathText),
        }, copiedPath === pathText ? tt('copied') : tt('copyPath')) : null);
        const targetSelect = (label, value, setter, options, kind) => h('div', { className: `dmc-field dmc-format-${kind}` },
          h('label', { className: 'dmc-format-label' }, h('span', { className: 'dmc-format-dot' }), label),
          h('div', { className: 'dmc-format-chips' }, options.map((option) => h('button', {
            key: option,
            className: `dmc-format-chip${value === option ? ' is-active' : ''}`,
            type: 'button',
            disabled: settingsLocked,
            'aria-pressed': value === option,
            onClick: () => { setter(option); invalidatePlan(); },
          }, option))));
        const qualityButton = (value, label) => h('button', {
          className: `dmc-btn${quality === value ? ' is-active' : ''}`,
          type: 'button',
          disabled: settingsLocked,
          'aria-pressed': quality === value,
          onClick: () => { setQuality(value); invalidatePlan(); },
        }, label);


        const hardwareButton = (value, label) => h('button', {
          className: `dmc-btn${hardwareAcceleration === value ? ' is-active' : ''}`,
          type: 'button',
          'aria-pressed': hardwareAcceleration === value,
          onClick: () => { setHardwareAcceleration(value); invalidatePlan(); },
        }, label);

        const advancedField = (labelKey, key, inputProps = {}) => h('div', { className: 'dmc-field' },
          h('label', null, tt(labelKey)),
          h('input', {
            className: 'dmc-input',
            value: advanced[key],
            disabled: settingsLocked,
            onChange: (event) => updateAdvanced(key, event.target.value),
            ...inputProps,
          }));
        const advancedSelect = (labelKey, key, options) => h('div', { className: 'dmc-field' },
          h('label', null, tt(labelKey)),
          h('select', {
            className: 'dmc-select',
            value: advanced[key],
            disabled: settingsLocked,
            onChange: (event) => updateAdvanced(key, event.target.value),
          }, options.map(([value, label]) => h('option', { key: value, value }, label))));
        const advancedGroup = (titleKey, children) => h('details', { className: 'dmc-advanced-group' },
          h('summary', null, tt(titleKey)),
          h('div', { className: 'dmc-advanced-body' }, children));

        const feedbackTypeLabel = () => tt({
          bug: 'feedbackBug', idea: 'feedbackIdea', ui: 'feedbackUi', other: 'feedbackOther',
        }[feedbackType] || 'feedbackOther');
        const buildFeedback = () => {
          const lines = [
            `## ${feedbackTypeLabel()}`,
            '',
            feedbackText.trim(),
          ];
          if (feedbackIncludeEnv) {
            lines.push('', `## ${tt('feedbackEnvTitle')}`, '');
            lines.push(`- Panel: ${tt('panelBadge')}`);
            if (environment) {
              lines.push(`- ffmpeg: ${environment.ffmpegFound ? shortVersion(environment.ffmpegVersion, 'ffmpeg') : tt('notFound')}`);
              lines.push(`- ffprobe: ${environment.ffprobeFound ? shortVersion(environment.ffprobeVersion, 'ffprobe') : tt('notFound')}`);
              lines.push(`- ${tt('hardware')}: ${environment.hardwareAccelerationSupported ? (environment.hardwareEncoders || []).join('/') : tt('hardwareUnavailable')}`);
              lines.push(`- ${tt('watermark')}: ${environment.watermarkSupported ? tt('yes') : tt('no')}`);
              lines.push(`- ${tt('burnSubtitle')}: ${environment.burnSubtitleSupported ? tt('yes') : tt('no')}`);
            }
          }
          return lines.join('\n');
        };
        const submitFeedback = () => {
          if (!feedbackText.trim()) { setNotice(tt('feedbackEmpty')); return; }
          const title = `[${feedbackTypeLabel()}] ${feedbackText.trim().split(/\r?\n/)[0].slice(0, 80)}`;
          const url = 'https://github.com/nxjwqwe/dsh-media-convert/issues/new'
            + `?title=${encodeURIComponent(title)}&body=${encodeURIComponent(buildFeedback())}`;
          window.open(url, '_blank', 'noopener,noreferrer');
        };
        const copyFeedback = async () => {
          if (!feedbackText.trim()) { setNotice(tt('feedbackEmpty')); return; }
          await copyPath(buildFeedback());
          setFeedbackCopied(true);
          setTimeout(() => setFeedbackCopied(false), 1800);
        };

        const sectionHead = (step, titleKey, descKey, action) => h('div', { className: 'dmc-section-head' },
          step ? h('span', { className: 'dmc-step' }, step) : null,
          h('div', null,
            h('h2', { className: 'dmc-section-title' }, tt(titleKey)),
            descKey ? h('p', { className: 'dmc-section-desc' }, tt(descKey)) : null),
          action ? h('div', { className: 'dmc-section-action' }, action) : null);

        const failedCount = job.data && job.data.entries
          ? job.data.entries.filter((entry) => entry.state === 'failed').length
          : 0;

        return h('main', { className: 'dmc-root' },
          h('div', { className: 'dmc-wrap' },
            h('header', { className: 'dmc-head' },
              h('div', null,
                h('h1', { className: 'dmc-title' }, tt('title')),
                h('p', { className: 'dmc-subtitle' }, tt('subtitle'))),
              h('span', { className: 'dmc-badge' }, tt('panelBadge'))),
            h('p', { className: 'dmc-note' }, tt('safetyNote')),
            notice ? h('p', { className: 'dmc-note dmc-warn', 'aria-live': 'polite' }, notice) : null,
            h('section', { className: 'dmc-card' },
              sectionHead('', 'checkTitle', '', h('button', {
                className: 'dmc-btn dmc-btn-small',
                type: 'button',
                onClick: loadCheck,
                disabled: check.status === 'loading',
              }, tt('refresh'))),
              check.status === 'loading' || check.status === 'idle'
                ? h('p', { className: 'dmc-muted' }, tt('checking'))
                : check.status === 'failed'
                  ? h('p', { className: 'dmc-bad' }, tt('checkFailed', { message: check.error }))
                  : environment
                    ? h('div', null,
                      h('div', { className: 'dmc-env-summary' },
                        h('span', null, h('strong', null, `${tt('ffmpeg')} `), environment.ffmpegFound ? shortVersion(environment.ffmpegVersion, 'ffmpeg') : tt('notFound')),
                        h('span', null, h('strong', null, `${tt('ffprobe')} `), environment.ffprobeFound ? shortVersion(environment.ffprobeVersion, 'ffprobe') : tt('notFound')),
                        h('span', null, environment.hardwareAccelerationSupported
                          ? tt('hardwareAvailable', { encoders: (environment.hardwareEncoders || []).join('/') })
                          : tt('hardwareUnavailable')),
                        h('span', null, `${tt('watermark')}: ${environment.watermarkSupported ? tt('yes') : tt('no')}`),
                        h('span', null, `${tt('burnSubtitle')}: ${environment.burnSubtitleSupported ? tt('yes') : tt('no')}`),
                        h('span', { className: bridge ? 'dmc-ok' : 'dmc-warn' }, bridge ? tt('bridgeReady') : tt('bridgeMissing'))),
                      ffmpegMissing ? h('p', { className: 'dmc-bad' }, tt('ffmpegMissing')) : null,
                      h('details', { className: 'dmc-details' },
                        h('summary', null, tt('envDetails')),
                        environment.ffmpegPath ? h('p', { className: 'dmc-mono dmc-muted' }, environment.ffmpegPath) : null,
                        environment.ffprobePath ? h('p', { className: 'dmc-mono dmc-muted' }, environment.ffprobePath) : null,
                        h('p', { className: 'dmc-muted' }, `${tt('supported')}: ${(environment.supportedImage || []).join('/')} · ${(environment.supportedAudio || []).join('/')} · ${(environment.supportedVideo || []).join('/')}`),
                        environment.installHint ? h('p', { className: 'dmc-muted' }, environment.installHint) : null,
                        h('p', { className: bridge ? 'dmc-ok' : 'dmc-warn' }, bridge ? tt('bridgeReady') : tt('bridgeMissing')),
                        bridge ? h('p', { className: 'dmc-mono dmc-muted' }, `${tt('bridgeName')}: ${bridge.name}`) : null,
                        h('h2', { style: { marginTop: 16 } }, tt('diagnostics')),
                        h('div', { className: 'dmc-diag' },
                          h('span', { className: 'dmc-chip' }, `✓ ${tt('clientLoaded')}`),
                          h('span', { className: 'dmc-chip' }, `${check.status === 'ready' ? '✓' : check.status === 'failed' ? '✗' : '…'} ${check.status === 'ready' ? tt('apiReady') : check.status === 'failed' ? tt('apiFailed') : tt('apiWaiting')}`),
                          h('span', { className: 'dmc-chip' }, tt('pathResolved', { count: resolvedFiles.length })))))
                    : null,
              check.status !== 'ready'
                ? h('p', { className: bridge ? 'dmc-ok' : 'dmc-warn' },
                  bridge ? `${tt('bridgeReady')} ${tt('bridgeName')}: ${bridge.name}` : tt('bridgeMissing'))
                : null),
            h('div', { className: 'dmc-layout' },
              h('div', { className: 'dmc-column' },
            h('section', { className: 'dmc-card dmc-accent-add' },
              sectionHead('1', 'stepAddTitle', 'stepAddDesc'),
              h('section', {
              className: `dmc-drop${dragOver ? ' is-over' : ''}`,
              onDragOver: (event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragOver(true);
              },
              onDragLeave: (event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
              },
              onDrop: (event) => {
                event.preventDefault();
                event.stopPropagation();
                setDragOver(false);
                addFiles(event.dataTransfer && event.dataTransfer.files);
              },
            },
            h('div', { className: 'dmc-drop-title' }, tt('dropTitle')),
            h('p', { className: 'dmc-muted' }, tt('dropHint')),
            h('div', { className: 'dmc-actions', style: { justifyContent: 'center' } },
              h('button', {
                className: 'dmc-btn',
                type: 'button',
                disabled: settingsLocked,
                onClick: () => fileInputRef.current && fileInputRef.current.click(),
              }, tt('chooseFiles')),
              h('input', {
                ref: fileInputRef,
                type: 'file',
                multiple: true,
                style: { display: 'none' },
                onChange: (event) => { addFiles(event.target.files); event.target.value = ''; },
              }))),
            h('div', { className: 'dmc-manual' },
              h('input', {
                className: 'dmc-input',
                value: manualPath,
                disabled: settingsLocked,
                placeholder: tt('manualPlaceholder'),
                onChange: (event) => setManualPath(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') addManualPath(); },
              }),
              h('button', {
                className: 'dmc-btn',
                type: 'button',
                disabled: settingsLocked,
                onClick: addManualPath,
              }, tt('addPath'))),
            h('section', { className: 'dmc-subpanel', style: { marginTop: 14 } },
              h('div', { className: 'dmc-row' },
                h('h2', { className: 'dmc-subpanel-title', style: { margin: 0 } }, tt('queueTitle', { count: files.length })),
                files.length ? h('button', {
                  className: 'dmc-btn dmc-btn-small',
                  type: 'button',
                  disabled: settingsLocked,
                  onClick: () => { setFiles([]); invalidatePlan(); },
                }, tt('clear')) : null),
              files.length === 0
                ? h('p', { className: 'dmc-muted' }, tt('queueEmpty'))
                : h('ul', { className: 'dmc-list' }, files.map((file) => h('li', { className: 'dmc-item', key: file.id },
                  h('div', { className: 'dmc-item-main' },
                    h('div', { className: 'dmc-item-name' }, file.name),
                    h('div', { className: 'dmc-muted' }, `${formatBytes(file.size, tt)}${file.type ? ` · ${file.type}` : ''}`),
                    file.path
                      ? h('div', { className: 'dmc-mono' }, file.path)
                      : h('div', { className: 'dmc-warn' }, `${tt('unresolved')}${file.error ? `: ${file.error}` : ''}`),
                    file.source ? h('div', { className: 'dmc-mono dmc-muted' }, file.source) : null),
                  h('button', {
                    className: 'dmc-btn dmc-btn-small',
                    type: 'button',
                    disabled: settingsLocked,
                    onClick: () => {
                      setFiles((previous) => previous.filter((item) => item.id !== file.id));
                      invalidatePlan();
                    },
                  }, tt('remove'))))))),
            h('section', { className: 'dmc-card dmc-accent-settings' },
              sectionHead('2', 'stepSettingsTitle', 'stepSettingsDesc'),
              h('div', { className: 'dmc-subpanel' },
                h('h3', { className: 'dmc-subpanel-title' }, tt('formatGroup')),
              h('div', { className: 'dmc-fields' },
                targetSelect(tt('imageTo'), imageTo, setImageTo, ['png', 'jpg', 'webp', 'gif', 'bmp', 'tiff', 'avif'], 'image'),
                targetSelect(tt('audioTo'), audioTo, setAudioTo, ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'aiff'], 'audio'),
                targetSelect(tt('videoTo'), videoTo, setVideoTo, ['mp4', 'mov', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'ts', 'gif', 'mp3', 'm4a', 'wav', 'srt'], 'video'))),
              h('div', { className: 'dmc-subpanel' },
                h('h3', { className: 'dmc-subpanel-title' }, tt('optionGroup')),
                h('div', { className: 'dmc-option-grid' },
              h('div', { className: 'dmc-field' },
                h('label', null, tt('quality')),
                h('div', { className: 'dmc-segmented' },
                  qualityButton('high', tt('qualityHigh')),
                  qualityButton('balanced', tt('qualityBalanced')),
                  qualityButton('small', tt('qualitySmall')))),
              h('div', { className: 'dmc-field' },
                h('label', null, tt('hardware')),
                h('div', { className: 'dmc-segmented' },
                  hardwareButton('auto', tt('hardwareAuto')),
                  hardwareButton('off', tt('hardwareOff')),
                  hardwareButton('on', tt('hardwareOn')))))),
              h('div', { className: 'dmc-subpanel' },
                h('h3', { className: 'dmc-subpanel-title' }, tt('outputGroup')),
              h('div', { className: 'dmc-field' },
                h('label', null, tt('outputDir')),
                h('input', {
                  className: 'dmc-input',
                  value: outputDir,
                  disabled: settingsLocked,
                  placeholder: tt('outputPlaceholder'),
                  onChange: (event) => { setOutputDir(event.target.value); invalidatePlan(); },
                })),
              h('label', { className: 'dmc-check' },
                h('input', {
                  type: 'checkbox',
                  checked: recursive,
                  disabled: settingsLocked,
                  onChange: (event) => { setRecursive(event.target.checked); invalidatePlan(); },
                }),
                tt('recursive'))),
              h('div', { className: 'dmc-advanced' },
                h('div', { className: 'dmc-row' },
                  h('h2', null, `${tt('advancedTitle')}${advancedCount ? ` · ${tt('advancedEnabled', { count: advancedCount })}` : ''}`),
                  advancedCount ? h('button', {
                    className: 'dmc-btn dmc-btn-small',
                    type: 'button',
                    disabled: settingsLocked,
                    onClick: clearAdvanced,
                  }, tt('clearAdvanced')) : null),
                h('p', { className: 'dmc-muted' }, tt('advancedNote')),
                advancedGroup('editTitle', h('div', { className: 'dmc-advanced-grid' },
                  advancedSelect('trimMode', 'trimMode', [
                    ['none', tt('trimNone')],
                    ['duration', tt('trimByDuration')],
                    ['end', tt('trimByEnd')],
                  ]),
                  advanced.trimMode !== 'none'
                    ? advancedField('trimStart', 'trimStart', { inputMode: 'decimal', placeholder: '0' })
                    : null,
                  advanced.trimMode === 'duration'
                    ? advancedField('trimDuration', 'trimDuration', { inputMode: 'decimal', placeholder: '10' })
                    : null,
                  advanced.trimMode === 'end'
                    ? advancedField('trimEnd', 'trimEnd', { inputMode: 'decimal', placeholder: '15' })
                    : null,
                  advancedSelect('resizeMode', 'resizeMode', [
                    ['none', tt('resizeNone')],
                    ['box', tt('resizeBox')],
                    ['scale', tt('resizeScale')],
                  ]),
                  advanced.resizeMode === 'box'
                    ? advancedField('width', 'width', { inputMode: 'numeric', placeholder: '1280' })
                    : null,
                  advanced.resizeMode === 'box'
                    ? advancedField('height', 'height', { inputMode: 'numeric', placeholder: '720' })
                    : null,
                  advanced.resizeMode === 'scale'
                    ? advancedField('scale', 'scale', { inputMode: 'decimal', placeholder: '0.5' })
                    : null,
                  advancedSelect('rotate', 'rotate', [
                    ['0', tt('rotateNone')],
                    ['90', '90°'],
                    ['180', '180°'],
                    ['270', '270°'],
                  ]),
                  advancedField('fps', 'fps', { inputMode: 'decimal', placeholder: '24' }))),
                advancedGroup('watermarkTitle', h('div', { className: 'dmc-advanced-grid' },
                  advancedField('watermarkText', 'watermarkText', { placeholder: '梦轩出品' }),
                  advancedField('watermarkImage', 'watermarkImage', { placeholder: 'D:\\桌面\\logo.png' }),
                  advancedSelect('watermarkPosition', 'watermarkPosition', [
                    ['top-left', tt('posTopLeft')],
                    ['top', tt('posTop')],
                    ['top-right', tt('posTopRight')],
                    ['left', tt('posLeft')],
                    ['center', tt('posCenter')],
                    ['right', tt('posRight')],
                    ['bottom-left', tt('posBottomLeft')],
                    ['bottom', tt('posBottom')],
                    ['bottom-right', tt('posBottomRight')],
                  ]),
                  advancedField('watermarkOpacity', 'watermarkOpacity', { inputMode: 'decimal', placeholder: '0.6' }),
                  advancedField('watermarkFontSize', 'watermarkFontSize', { inputMode: 'numeric', placeholder: '36' }),
                  advancedField('watermarkColor', 'watermarkColor', { placeholder: 'white / #FFCC00' }),
                  advancedField('watermarkScale', 'watermarkScale', { inputMode: 'decimal', placeholder: '0.2' }),
                  advancedField('fontFile', 'fontFile', { placeholder: 'C:\\Windows\\Fonts\\simhei.ttf' }))),
                advancedGroup('subtitleTitle', h('div', null,
                  h('div', { className: 'dmc-advanced-grid' },
                    advancedField('subtitleFile', 'subtitleFile', { placeholder: 'D:\\桌面\\字幕 测试.srt' }),
                    advancedField('subtitleTrack', 'subtitleTrack', { inputMode: 'numeric', placeholder: '0' })),
                  h('p', { className: 'dmc-muted' }, tt('subtitleHint')))),
                advancedGroup('metadataTitle', h('div', null,
                  h('div', { className: 'dmc-advanced-grid' },
                    advancedField('metadataFieldTitle', 'metadataTitle'),
                    advancedField('metadataArtist', 'metadataArtist'),
                    advancedField('metadataAlbum', 'metadataAlbum'),
                    advancedField('metadataComment', 'metadataComment'),
                    advancedField('metadataDate', 'metadataDate', { placeholder: '2026-12-28' })),
                  h('label', { className: 'dmc-check' },
                    h('input', {
                      type: 'checkbox',
                      checked: advanced.clearMetadata,
                      disabled: settingsLocked,
                      onChange: (event) => updateAdvanced('clearMetadata', event.target.checked),
                    }),
                    tt('clearMetadata'))))),
              files.length > resolvedFiles.length
                ? h('p', { className: 'dmc-warn' }, tt('excluded', { count: files.length - resolvedFiles.length }))
                : null,
              jobActive ? h('p', { className: 'dmc-muted' }, tt('activeLocked')) : null,
              h('div', { className: 'dmc-action-bar' },
                h('button', {
                  className: 'dmc-btn',
                  type: 'button',
                  disabled: !resolvedFiles.length || plan.status === 'loading',
                  onClick: runPlan,
                }, plan.status === 'loading' ? tt('planning') : tt('plan')),
                h('button', {
                  className: 'dmc-btn dmc-btn-primary',
                  type: 'button',
                  disabled: !resolvedFiles.length || starting || ffmpegMissing,
                  onClick: startConversion,
                }, starting ? tt('starting') : jobActive ? tt('addToQueue') : tt('start'))))),
              h('div', { className: 'dmc-column' },
            h('section', { className: 'dmc-card dmc-accent-jobs' },
              sectionHead('3', 'stepJobsTitle', 'stepJobsDesc',
                (jobs.some((item) => ['done', 'cancelled', 'failed'].includes(item.state))
                  || (job.data && ['done', 'cancelled', 'failed'].includes(job.data.state))) ? h('button', {
                  className: 'dmc-btn dmc-btn-small',
                  type: 'button',
                  onClick: () => {
                    jobs.forEach((item) => {
                      if (['done', 'cancelled', 'failed'].includes(item.state)) {
                        dismissedJobIdsRef.current.add(item.jobId);
                      }
                    });
                    if (job.data && ['done', 'cancelled', 'failed'].includes(job.data.state)) {
                      dismissedJobIdsRef.current.add(job.data.jobId);
                      setJob({ status: 'idle', data: null, error: '', excluded: 0 });
                      jobIdRef.current = '';
                    }
                    setJobs((previous) => previous.filter(
                      (item) => !['done', 'cancelled', 'failed'].includes(item.state),
                    ));
                  },
                }, tt('clearResult')) : null),
              jobs.length
                ? h('div', { className: 'dmc-job-list' }, jobs.map((item) => h('div', {
                  className: `dmc-job-card${job.data && job.data.jobId === item.jobId ? ' is-selected' : ''}`,
                  key: item.jobId,
                },
                h('div', { className: 'dmc-row' },
                  h('strong', null, `${jobStatusLabel(item)}${item.queuePosition ? ` · ${tt('queuePosition', { position: item.queuePosition })}` : ''}`),
                  h('span', null, `${Math.max(0, Math.min(100, item.percent || 0))}%`)),
                progressBar(item.percent, true),
                h('p', { className: 'dmc-muted' }, tt('jobSummary', item)),
                h('p', { className: 'dmc-muted' }, `${tt('hardware')}: ${item.hardwareAcceleration || 'auto'}${item.hardwareEncoders && item.hardwareEncoders.length ? ` · ${item.hardwareEncoders.join('/')}` : ''}`),
                item.message ? h('p', { className: 'dmc-muted' }, item.message) : null,
                h('div', { className: 'dmc-actions' },
                  h('button', {
                    className: 'dmc-btn dmc-btn-small',
                    type: 'button',
                    onClick: () => applyJobs({ jobs, job: item }, item, excludedRef.current || 0),
                  }, job.data && job.data.jobId === item.jobId ? tt('selectedJob') : tt('viewJob')),
                  item.state === 'queued' || item.state === 'running'
                    ? h('button', {
                      className: 'dmc-btn dmc-btn-small',
                      type: 'button',
                      onClick: () => jobAction('pause', item.jobId),
                    }, tt('pause'))
                    : null,
                  item.state === 'paused'
                    ? h('button', {
                      className: 'dmc-btn dmc-btn-small',
                      type: 'button',
                      onClick: () => jobAction('resume', item.jobId),
                    }, tt('resume'))
                    : null,
                  ['queued', 'running', 'paused'].includes(item.state)
                    ? h('button', {
                      className: 'dmc-btn dmc-btn-small dmc-btn-danger',
                      type: 'button',
                      onClick: () => jobAction('cancel', item.jobId),
                    }, tt('cancel'))
                    : null))))
                : null,
              job.status === 'idle'
                ? h('p', { className: 'dmc-muted' }, tt('jobEmpty'))
                : job.status === 'starting'
                  ? h('div', null,
                    h('p', { className: 'dmc-muted' }, tt('jobStarting')),
                    progressBar(-1))
                  : job.status === 'error' && !job.data
                    ? h('p', { className: 'dmc-bad' }, tt('jobError', { message: job.error }))
                    : job.data
                      ? h('div', null,
                        h('div', { className: 'dmc-job-head' },
                          h('strong', null, jobStatusLabel()),
                          h('span', { className: 'dmc-percent' }, `${Math.max(0, Math.min(100, job.data.percent || 0))}%`)),
                        progressBar(job.data.percent),
                        h('p', { className: 'dmc-muted' }, tt('jobSummary', job.data)),
                        h('p', { className: 'dmc-muted' }, tt('elapsed', { seconds: ((job.data.elapsedMs || 0) / 1000).toFixed(1) })),
                        job.excluded ? h('p', { className: 'dmc-warn' }, tt('excluded', { count: job.excluded })) : null,
                        job.data.message ? h('p', null, job.data.message) : null,
                        job.status === 'error' ? h('p', { className: 'dmc-bad' }, tt('jobError', { message: job.error })) : null,
                        failedCount ? h('div', { className: 'dmc-actions' },
                          h('button', {
                            className: 'dmc-btn',
                            type: 'button',
                            onClick: retryFailed,
                          }, tt('retryFailed'))) : null,
                        h('ul', { className: 'dmc-list' }, (job.data.entries || []).map((entry, index) => h('li', {
                          className: 'dmc-item',
                          key: `${entry.input}-${entry.output}-${index}`,
                        },
                        h('div', { className: 'dmc-item-main' },
                          h('div', { className: 'dmc-item-name' },
                            `${entryStatusLabel(entry.state)}${entry.target ? ` → ${entry.target}` : ''}${entry.method ? ` · ${methodLabel(entry.method)}` : ''}${entry.state === 'running' && entry.percent >= 0 ? ` · ${entry.percent}%` : ''}`),
                          h('div', { className: 'dmc-mono' }, entry.input),
                          entry.output && (entry.state === 'converted' || entry.state === 'copied')
                            ? h('div', { className: 'dmc-mono dmc-muted' }, `${tt('output')}: ${entry.output}`)
                            : null,
                          entry.bytesOut ? h('div', { className: 'dmc-muted' }, formatBytes(entry.bytesOut, tt)) : null,
                          entry.verify ? h('div', { className: 'dmc-muted' }, entry.verify) : null,
                          entry.edits ? h('div', { className: 'dmc-muted' }, entry.edits) : null,
                          entry.reason ? h('div', { className: entry.state === 'failed' ? 'dmc-bad' : 'dmc-muted' }, entry.reason) : null,
                          entry.state === 'running' || entry.state === 'queued'
                            ? h('div', null,
                              progressBar(entry.percent, true),
                              entry.percent < 0 ? h('div', { className: 'dmc-muted' }, tt('progressUnknown')) : null)
                            : null),
                        entry.output && (entry.state === 'converted' || entry.state === 'copied')
                          ? copyButton(entry.output)
                          : null))))
                      : null),
            h('section', { className: 'dmc-card dmc-accent-plan' },
              sectionHead('4', 'stepPlanTitle', 'stepPlanDesc'),
              plan.status === 'idle'
                ? h('p', { className: 'dmc-muted' }, tt('planEmpty'))
                : plan.status === 'loading'
                  ? h('p', { className: 'dmc-muted' }, tt('planning'))
                  : plan.status === 'failed'
                    ? h('p', { className: 'dmc-bad' }, tt('planFailed', { message: plan.error }))
                    : plan.data
                      ? h('div', null,
                        h('p', null, tt('planSummary', plan.data)),
                        plan.excluded ? h('p', { className: 'dmc-warn' }, tt('excluded', { count: plan.excluded })) : null,
                        plan.data.note ? h('p', { className: 'dmc-warn' }, plan.data.note) : null,
                        h('ul', { className: 'dmc-list' }, (plan.data.items || []).map((item, index) => h('li', { className: 'dmc-item', key: `${item.input}-${index}` },
                          h('div', { className: 'dmc-item-main' },
                            h('div', { className: 'dmc-item-name' }, `${planStatusLabel(item.status)}${item.target ? ` → ${item.target}` : ''}${item.method ? ` · ${methodLabel(item.method)}` : ''}`),
                            h('div', { className: 'dmc-mono' }, item.input),
                            item.output ? h('div', { className: 'dmc-mono dmc-muted' }, `${tt('output')}: ${item.output}`) : null,
                            item.reason ? h('div', { className: item.status === 'failed' ? 'dmc-bad' : 'dmc-muted' }, item.reason) : null,
                            item.edits ? h('div', { className: 'dmc-muted' }, item.edits) : null),
                          item.output ? copyButton(item.output) : null))))
                      : null),
            h('section', { className: 'dmc-card dmc-accent-feedback' },
              sectionHead('5', 'feedbackTitle', 'feedbackDesc'),
              h('div', { className: 'dmc-subpanel' },
                h('div', { className: 'dmc-fields' },
                  h('div', { className: 'dmc-field' },
                    h('label', null, tt('feedbackType')),
                    h('select', {
                      className: 'dmc-select',
                      value: feedbackType,
                      onChange: (event) => setFeedbackType(event.target.value),
                    },
                    h('option', { value: 'bug' }, tt('feedbackBug')),
                    h('option', { value: 'idea' }, tt('feedbackIdea')),
                    h('option', { value: 'ui' }, tt('feedbackUi')),
                    h('option', { value: 'other' }, tt('feedbackOther'))))),
                h('div', { className: 'dmc-field', style: { marginTop: 12 } },
                  h('label', null, tt('feedbackText')),
                  h('textarea', {
                    className: 'dmc-textarea',
                    value: feedbackText,
                    placeholder: tt('feedbackPlaceholder'),
                    onChange: (event) => setFeedbackText(event.target.value),
                  })),
                h('label', { className: 'dmc-check' },
                  h('input', {
                    type: 'checkbox',
                    checked: feedbackIncludeEnv,
                    onChange: (event) => setFeedbackIncludeEnv(event.target.checked),
                  }),
                  tt('feedbackIncludeEnv')),
                h('p', { className: 'dmc-muted' }, tt('feedbackPrivacy')),
                h('div', { className: 'dmc-action-bar' },
                  h('button', {
                    className: 'dmc-btn',
                    type: 'button',
                    disabled: !feedbackText.trim(),
                    onClick: copyFeedback,
                  }, feedbackCopied ? tt('feedbackCopied') : tt('feedbackCopy')),
                  h('button', {
                    className: 'dmc-btn dmc-btn-primary',
                    type: 'button',
                    disabled: !feedbackText.trim(),
                    onClick: submitFeedback,
                  }, tt('feedbackSubmit')))))))));
      }

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 20,
        label: () => t('panel'),
        locale: NS,
      }, PanelIcon));
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
      }, MediaConvertPanel));
    }

    return {
      name: 'dsh-media-convert',
      inject: ['slots', 'locale'],
      apply,
    };
  },
});
