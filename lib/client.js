// dsh-media-convert client half — sidebar conversion panel (v0.15.2).
//
// Five screens, no step bar: add files, file info, format & settings,
// confirm, results. Bottom pager only (back | x / 5 | next). Dropped
// files resolve to real local paths through the DSH Desktop bridge
// (zero copy, zero upload); the host probes each file's actual
// contents and runs conversions with the same engine as the tools.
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
      panelBadge: 'v0.15.2 面板',
      safetyNote: '源文件不会被修改；输出文件重名时将自动添加 (1)、(2) 后缀，不会覆盖已有文件。转换任务按队列逐批执行，支持暂停与续转；硬件加速自动模式执行失败时，将自动切换为软件编码。',
      checkTitle: '环境',
      refresh: '重新检测',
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
      envOk: 'ffmpeg 正常',
      envBad: '未检测到 ffmpeg，需要安装',
      envWait: '环境检测中',
      resultFoldSummary: '转换结果：已完成 {done} 项 · 失败 {failed} 项 · 共 {total} 项',
      planFoldSummary: '逐项计划明细（共 {total} 项，展开查看）',
      bridgeTitle: '桌面拖放路径桥',
      bridgeReady: '已检测到路径桥，可以读取拖入文件的真实路径。',
      bridgeMissing: '未检测到路径桥。普通浏览器无法读取文件的真实路径，请在下方粘贴完整路径。',
      bridgeName: '桥名称',
      dropTitle: '将文件或文件夹拖放至此处',
      chooseFiles: '点击选择文件',
      manualPlaceholder: '或粘贴本机完整路径，例如 D:\\桌面\\测试 视频.mp4',
      addPath: '加入路径',
      clear: '清空待转换',
      queueTitle: '待转换（{count}）',
      queueEmpty: '尚未添加文件。请将图片、音频、视频或整个文件夹拖放至上方区域。',
      queueLimit: '待转换队列最多容纳 {count} 个路径，超出部分未予加入，请分批转换。',
      unresolved: '未能获取真实路径',
      remove: '移除',
      imageTo: '图片转',
      audioTo: '音频转',
      videoTo: '视频转',
      quality: '质量',
      qualityHigh: '画质优先',
      qualityBalanced: '均衡',
      qualitySmall: '体积优先',
      qualityAtLeastOne: '请至少选择一档质量。',
      outputDir: '输出文件夹（可空）',
      outputPlaceholder: '留空时使用源文件所在目录下的 converted 文件夹',
      recursive: '文件夹包含子文件夹',
      plan: '执行预检',
      planning: '正在预检…',
      start: '开始转换',
      starting: '正在启动…',
      cancel: '取消转换',
      cancelling: '正在取消…',
      planTitle: '预检结果',
      planSummary: '{inputCount} 个输入 · 共 {total} 项 · 预计产物 {expectedOutputs} 个：可转换 {ready}，跳过 {skipped}，缺失 {missing}，失败 {failed}',
      planFailed: '预检失败：{message}',
      excluded: '有 {count} 个文件未能获取真实路径，已排除在本次处理范围之外。',
      methodCopy: '直接复制',
      methodReencode: '重新编码',
      methodExtract: '抽字幕轨',
      statusReady: '可转换',
      statusSkipped: '跳过',
      statusMissing: '缺失',
      statusFailed: '失败',
      output: '输出',
      copyPath: '复制输出路径',
      copied: '已复制',
      copyFailed: '复制失败，请手动选中路径后复制。',
      diagnostics: '状态',
      clientLoaded: '面板代码已加载',
      apiReady: '面板接口已连通',
      apiWaiting: '面板接口检查中',
      apiFailed: '面板接口未连通',
      pathResolved: '已拿到真实路径 {count} 个',
      unknownSize: '大小未知',
      requestFailed: '请求失败（HTTP {status}）',
      routeMissing: '未找到面板接口。请完全退出 DSH 并重新启动后重试。',
      authFailed: '面板接口请求未通过宿主鉴权。请完全退出 DSH 并重新启动后重试。',
      jobTitle: '任务队列与进度',
      jobStarting: '正在读取文件并启动转换任务…',
      jobRunning: '转换中',
      jobDone: '转换完成',
      jobCancelled: '已取消',
      jobFailed: '转换失败',
      jobError: '转换任务出错：{message}',
      jobSummary: '共 {total} 项 · 完成 {done} · 重编码 {converted} · 直接拷贝 {copied} · 跳过 {skipped} · 失败 {failed} · 取消 {cancelled} · 转换中 {running} · 排队 {queued}',
      elapsed: '已用时间 {seconds} 秒',
      remainingSeconds: '预计剩余约 {seconds} 秒',
      remainingMinutes: '预计剩余约 {minutes} 分钟',
      remainingHours: '预计剩余约 {hours} 小时 {minutes} 分钟',
      remainingEstimating: '预计剩余时间估算中…',
      chooseFile: '选择文件',
      chooseFolder: '选择文件夹',
      pickerNoBridge: '未检测到桌面路径桥，无法通过点选获取路径，请手动填写完整路径。',
      pickerNoPath: '未能获取所选文件的真实路径，请手动填写完整路径。文件不会被复制或上传。',
      progressUnknown: '进度未知，按文件数量计算',
      entryQueued: '排队中',
      entryRunning: '转换中',
      entryConverted: '已转换',
      entryCopied: '已复制',
      entrySkipped: '已跳过',
      entryFailed: '失败',
      entryCancelled: '已取消',
      retryFailed: '只重试失败项',
      clearResult: '清除结果',
      activeLocked: '队列中已有任务。您可以继续准备下一批文件，并将其加入队列。',
      ffmpegMissing: '未检测到 ffmpeg，暂时无法开始转换。您可以点击下方「一键安装 ffmpeg」，或展开环境详情查看手动安装说明。',
      pollRetry: '进度查询暂时失败，正在自动重试…',
      hardware: '硬件加速',
      concurrency: '同时转换',
      concurrencyAuto: '自动',
      concurrencyAll: '全部',
      concurrencyCustom: '输入',
      concurrencyAllNote: '全部同时转换：按产物数量并行执行（多档输出按产物计数），安全上限为 16 个，内存不足时将自动降低上限，超出部分排队等待。',
      concurrencyCustomNote: '请输入同时转换的数量（1–32）；数值越大，对计算机性能的占用越高。',
      concurrencyInvalid: '同时转换数量无效：选择「输入」时，须填写 1 至 32 之间的整数。',
      hardwareAuto: '自动',
      hardwareOff: '关闭',
      hardwareOn: '强制硬件',
      hardwareAvailable: '硬件编码可用：{encoders}',
      hardwareUnavailable: '未检测到可用的硬件编码器，自动模式将使用软件编码',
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
      advancedEnabled: '已启用 {count} 组设置',
      clearAdvanced: '清空高级设置',
      editTitle: '编辑：裁剪 / 尺寸 / 旋转 / 帧率',
      trimMode: '裁剪方式',
      trimNone: '不裁剪',
      trimByDuration: '自起点截取指定时长',
      trimByEnd: '自起点截取至终点',
      trimStart: '裁剪起点（秒，留空为 0）',
      trimDuration: '截取时长（秒）',
      trimEnd: '裁剪终点（秒）',
      resizeMode: '调尺寸方式',
      resizeNone: '不调尺寸',
      resizeBox: '按目标宽高',
      resizeScale: '按缩放倍数',
      width: '目标宽度（像素，可留空）',
      height: '目标高度（像素，可留空）',
      scale: '缩放倍数（0.5 表示缩小至一半）',
      rotate: '旋转（顺时针）',
      rotateNone: '不旋转',
      fps: '目标帧率（可留空，例如 24）',
      watermarkTitle: '水印：文字 / 图片',
      watermarkText: '文字水印（可留空）',
      watermarkImage: '图片水印完整路径（可留空）',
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
      watermarkOpacity: '透明度（可留空，0.5 表示半透明）',
      watermarkFontSize: '文字字号（可留空，单位为像素）',
      watermarkColor: '文字颜色（可留空，例如 white / #FFCC00）',
      watermarkScale: '图片水印大小（可留空，0.2 表示宽度的五分之一）',
      fontFile: '字体文件完整路径（可留空）',
      subtitleTitle: '字幕：烧字幕 / 抽字幕轨',
      subtitleFile: '烧录字幕文件完整路径（.srt / .ass，可留空）',
      subtitleTrack: '抽取字幕轨序号（0 表示第一条）',
      metadataTitle: '元数据：标题 / 作者 / 专辑 / 备注 / 日期',
      metadataFieldTitle: '标题（可留空）',
      metadataArtist: '作者 / 歌手（可留空）',
      metadataAlbum: '专辑（可留空）',
      metadataComment: '备注（可空）',
      metadataDate: '日期（可留空，例如 2026-12-28）',
      clearMetadata: '先清除原有元数据',
      invalidAdvanced: '{field}的填写内容无效，请检查后重试。',
      requiredAdvanced: '请填写{field}。',
      watermarkContentRequired: '请先填写文字水印或图片水印路径，再设置水印位置、透明度等选项。',
      stepAddTitle: '添加文件',
      stepJobsTitle: '开始与进度',
      stepPlanTitle: '预检结果',
      formatGroup: '目标格式',
      formatUnknown: '有 {count} 个文件未能识别类型（可能为文件夹，或不属于图片、音频、视频）。请执行预检，识别完成后将显示可转换格式。',
      kindImage: '图片', kindAudio: '音频', kindVideo: '视频',
      kindDetected: '已识别 {count} 个',
      optionGroup: '质量与硬件',
      outputGroup: '输出位置',
      feedbackTitle: '提交反馈',
      feedbackType: '反馈类型',
      feedbackBug: '程序错误 / 无法使用',
      feedbackIdea: '功能建议',
      feedbackUi: '界面体验问题',
      feedbackOther: '其他',
      feedbackText: '反馈内容',
      feedbackPlaceholder: '请说明操作步骤、预期结果与实际结果。请勿填写密码及私人文件内容。',
      feedbackIncludeEnv: '附带环境摘要（版本、ffmpeg、硬件编码；不含文件路径）',
      feedbackSubmit: '去 GitHub 提交',
      feedbackCopy: '复制反馈内容',
      feedbackCopied: '已复制',
      feedbackEmpty: '请先填写反馈内容，再行提交。',
      feedbackPrivacy: 'GitHub Issues 为公开渠道。本插件不会自动上传任何文件；截图与附件仅在您自愿添加时随反馈提交。',
      feedbackEnvTitle: '环境摘要',
      perFileTitle: '单独设置',
      perFileBadge: '单独设置',
      perFileTarget: '单独目标格式',
      followBatch: '跟随整批',
      restoreBatch: '恢复跟随整批',
      ffmpegSourceSystem: '系统版',
      ffmpegSourceDownloaded: '插件下载版',
      ffmpegSourceExplicit: '指定路径',
      installTitle: '未检测到 ffmpeg',
      installDesc: '点击下方按钮后，本插件将下载官方 ffmpeg {version}（约 {size} MB，GPLv3 构建）。下载源可选择自动（推荐）、官方源或备份源；下载期间将显示当前源、速度与预计剩余时间，源速度下降时将自动切换并继续下载，中断后支持断点续传。校验通过后，ffmpeg 将安装至插件数据目录 {dir}。安装过程不修改系统 PATH，无需管理员权限；未点击按钮时不会执行下载。',
      installButton: '一键安装 ffmpeg',
      installSourceChoice: '下载源',
      installSourceAuto: '自动（推荐）',
      installSourceOfficial: '官方源 gyan.dev / GitHub',
      installSourceBackup: '备份源（插件仓库 Release 镜像）',
      installRetry: '重新安装',
      installing: '正在下载 ffmpeg… {percent}%（{done} / {total} MB）',
      installVerifying: '下载完成，正在校验文件完整性…',
      installExtracting: '校验通过，正在解压安装…',
      installDone: 'ffmpeg 已安装好，正在重新检查环境…',
      installFailed: '安装失败：{message}',
      installSource: '下载源：{source}',
      installSpeed: '速度 {speed} MB/s',
      installSpeedEstimating: '速度估算中…',
      installEtaSeconds: '预计剩余约 {seconds} 秒',
      installEtaMinutes: '预计剩余约 {minutes} 分钟',
      installResumed: '已通过断点续传恢复，复用此前已下载的 {done} MB',
      installReasonAuto: '自动选择：{source}',
      installReasonManual: '已选择：{source}',
      installReasonSwitched: '{from}速度下降，已切换至{source}继续下载',
      installReasonUnavailable: '{from}不可用，已切换至{source}继续下载',
      installReasonFinal: '已切换到{source}继续下载',
      cancelDownload: '取消下载',
      cancelDownloadNote: '取消后将中止下载并清理未完成文件，断点进度亦将放弃；此后可重新执行一键安装。',
      installCancelled: '下载已取消，未完成文件已清理。您可以重新点击「一键安装 ffmpeg」。',
      simulateMissing: '模拟未安装（测试用）',
      simulateNote: '勾选后将模拟本机未安装系统 ffmpeg 的状态，用于测试一键安装功能；本机原有 ffmpeg 不受影响。取消勾选后恢复正常显示，重新打开面板时该选项将自动取消。',
      simulateBanner: '当前处于模拟未安装状态：以下为测试显示，本机系统 ffmpeg 未受影响。取消勾选「模拟未安装（测试用）」即可恢复。',
      prevPage: '上一步', nextPage: '下一步', backToFirst: '回到第一页', pageNo: '{page} / 5',
      envTitle: '环境检测', feedbackWrite: '写反馈',
      dropBig: '将文件拖放至此处开始转换', dropOr: '或点击选择文件',
      dropHint: '支持图片、音频与视频混合拖放',
      probing: '正在识别文件…', probeFailed: '文件识别失败：{message}',
      probeErrorReason: '该文件识别失败，原因可能为文件已被移动或重命名，或面板接口暂时无法连接。请确认文件仍然存在，将其移除后重新添加；其他文件不受影响。',
      probeErrorSummary: '有 {count} 个文件识别失败，具体原因已标注于各文件下方。',
      themeLabel: '显示模式', themeSystem: '跟随系统', themeLight: '白天', themeDark: '夜间',
      guideTitle: '新手引导', guideReplay: '新手引导', guideSkip: '跳过引导', guideStart: '开始使用',
      guideStepNo: '第 {page} / {total} 步',
      guideTour1: '首先请选择转换模式：「快速转换」在一页内完成添加文件、选择格式与开始转换；「完整流程」则按五屏逐步查看文件信息、逐个配置设置并核对确认。两种模式共用同一批文件与设置，随时切换不会丢失文件，也不会中断正在执行的任务。以下先介绍快速转换，再介绍完整流程。',
      guideTour2: '快速转换左列上方为「环境检测」：此处显示 ffmpeg 的运行状态；状态异常时，可在此处执行一键安装。',
      guideTour3: '请将图片、音频或视频拖放至此区域，或点击「或点击选择文件」进行添加。文件可逐个累积添加，并将自动识别实际类型。',
      guideTour4: '每个文件均有独立卡片：卡片内直接显示已选格式与推荐格式，点「更多格式」可展开该文件全部可转格式。每个文件使用独立的转换设置，互不影响。',
      guideTour5: '右列「转换质量」在此选择将应用于全部文件；各文件已选目标格式、输出文件名与高级设置保持不变。',
      guideTour6: '「输出位置」在此填写将应用于全部文件；留空时输出至源文件所在目录下的 converted 文件夹，原文件不修改、不覆盖。',
      guideTour7: '如需裁剪、水印、字幕或元数据等高级设置，请点击「前往完整流程设置」；切换时文件与已选设置将完整保留。',
      guideTour8: '左列下方为「提交反馈」：点击「写反馈」，可将程序错误或改进建议提交至作者。',
      guideTour9: '底部固定操作栏显示已添加文件数量与准备状态；确认无误后，点击「开始全部转换」。开始前将自动预检，转换后自动验收，进度与结果显示在本页内。',
      guideTour10: '以下为完整流程。第一屏左上方为「环境检测」，与快速转换共用同一状态。',
      guideTour11: '第一屏右上方为「提交反馈」，反馈表单在卡内展开。',
      guideTour12: '完整流程第一屏下方为拖入区：拖入或点击选择文件，文件可逐个添加，界面不会自动跳转。',
      guideTour13: '已选文件将列示于此处。添加完成后，请点击右下角「下一步」进入下一界面。',
      guideTour14: '第二界面用于查看文件信息：各文件的编码、分辨率与时长显示于右侧信息栏；标注为「不能转」的文件将被跳过，原因已标注于对应行内。',
      guideTour15: '如需补充文件，请点击「继续添加文件」返回上一界面；确认无误后，点击右下角「下一步」。',
      guideTour16: '第三界面左侧为文件列表，右侧为所选文件的设置；每个文件均可独立配置。',
      guideTour17: '请在此处选择目标格式，例如视频转换为 mp4、图片转换为 webp；此处仅显示该文件支持转换的格式。',
      guideTour18: '随后请选择质量档位，可多选并一次生成多档输出；请至少选择一档。',
      guideTour19: '输出文件名与输出位置可在此处修改；留空时将使用原文件名，并输出至源文件所在目录下的 converted 文件夹。',
      guideTour20: '如需裁剪、水印、字幕或元数据设置，请展开「高级设置」后填写；无此需求时可保持默认。',
      guideTour21: '如需将当前设置应用于全部同类文件，请点击「统一处理」；点击「取消统一处理」可恢复各文件原有设置。',
      guideTour22: '第四界面用于核对确认表与预检结果，包括各文件的目标格式与输出位置。',
      guideTour23: '确认无误后，请点击「开始转换」；点击右下角「回到第一页」仅返回第一屏，已选文件与逐文件设置将完整保留。',
      guideTour24: '第五界面显示转换进度：每个文件均有独立进度条，并可在此处暂停、续转、取消或仅重试失败项。',
      guideTour25: '转换完成后，点击右下角「回到第一页」返回第一屏，已选文件与设置保留；如需开始下一批，请使用「清空」或逐个「移除」。新手引导到此结束。',
      canConvert: '可转换', cannotConvert: '不能转', docUnsupported: '暂不支持',
      continueAdd: '继续添加文件',
      unify: '统一处理：应用到全部同类',
      unifyDone: '已将全部同类文件的设置统一为当前文件的设置。',
      unifyCancel: '取消统一处理',
      unifyCancelled: '已取消统一处理，各文件设置已恢复至统一处理之前的状态。',
      removeFile: '移除', filesTitle: '文件', selectedFiles: '已选 {count} 个文件', keepAdding: '可继续添加文件，添加完成后请点击下一步',
      infoType: '类型', infoCodec: '编码', infoVideoCodec: '视频编码', infoAudioCodec: '音频编码',
      infoResolution: '分辨率', infoDuration: '时长', infoSize: '大小',
      infoIntegrity: '完整性', integrityOk: '正常', infoSampleRate: '采样率',
      infoChannels: '声道', infoFps: '帧率', infoSubtitles: '字幕轨', infoFormat: '容器',
      degradedProbe: '未检测到 ffprobe，文件类型按扩展名识别，文件完整性未经验证。',
      needFiles: '请先添加至少一个文件。',
      needConvertible: '没有可转换的文件。请检查文件是否已损坏，或属于暂不支持的类型。',
      settingsOf: '{name} 的设置', targetFormat: '目标格式',
      outputName: '输出文件名', outputNameHint: '留空时使用原文件名；一次生成多档输出时将自动添加档位后缀',
      outputLocation: '输出位置', outputLocationHint: '留空时使用源文件所在目录下的 converted 文件夹',
      skippedNote: '{name} 无法转换，未列示于此处',
      confirmSkipped: '已跳过，不影响其他文件',
      overallProgress: '整体进度 {percent}%',
      convertAgain: '再转一批', kindDocument: '文档', kindUnknown: '未知',
      summaryLine: '{kind} · 转 {target} · {quality}',
      planRunning: '正在执行预检…', startHere: '开始转换',
      modeLabel: '转换模式', modeQuick: '快速转换', modeFull: '完整流程',
      quickReady: '就绪', quickIdentified: '已识别 · {kind} · {size}',
      quickMore: '更多格式', quickLess: '收起', quickRecommended: '推荐',
      quickQuality: '转换质量',
      quickQualityNote: '此处选择的质量将应用于全部文件；各文件已选的目标格式、输出文件名与高级设置保持不变。',
      quickAdvancedGo: '前往完整流程设置',
      quickAdvancedNote: '裁剪、水印、字幕与元数据等高级设置请在完整流程中配置；切换模式时，文件与已选设置将完整保留。',
      quickAdded: '已添加 {count} 个文件', quickAllReady: '全部准备就绪',
      quickSomeSkipped: '{ready} 个可转换 · {skipped} 个不能转或暂不支持，将自动跳过',
      quickNoneReady: '没有可转换的文件', quickEmpty: '尚未添加文件',
      quickStartAll: '开始全部转换', quickIndependent: '每个文件使用独立的转换设置',
      quickDone: '全部完成 · 验收通过', quickRunning: '转换中 · {percent}%',
      quickPlanNone: '预检未通过：没有可转换的项目，请检查文件后重试。',
      quickMixedOutput: '各文件输出位置不同，已在完整流程中逐个设置',
    };

    const en = {
      panel: 'Media Convert',
      title: 'Media Convert',
      panelBadge: 'v0.15.2 panel',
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
      envOk: 'ffmpeg OK',
      envBad: 'ffmpeg not found; install needed',
      envWait: 'Checking environment',
      resultFoldSummary: 'Results: {done} done · {failed} failed · {total} total',
      planFoldSummary: 'Per-item plan details ({total} items, expand to view)',
      bridgeTitle: 'Desktop drop path bridge',
      bridgeReady: 'Found. Dropped files can resolve to real paths.',
      bridgeMissing: 'Not found. A plain browser cannot expose real paths; paste a path below instead.',
      bridgeName: 'Bridge',
      dropTitle: 'Drop files or folders here',
      chooseFiles: 'Choose files',
      manualPlaceholder: 'Or paste a full local path, e.g. D:\\Desktop\\test video.mp4',
      addPath: 'Add path',
      clear: 'Clear pending',
      queueTitle: 'Queue ({count})',
      queueEmpty: 'No files yet. Drop images, audio, video, or a whole folder.',
      queueLimit: 'The queue holds at most {count} paths. Extra paths were not added; convert in batches.',
      unresolved: 'Real path unavailable',
      remove: 'Remove',
      imageTo: 'Images to',
      audioTo: 'Audio to',
      videoTo: 'Video to',
      quality: 'Quality',
      qualityHigh: 'Best quality',
      qualityBalanced: 'Balanced',
      qualitySmall: 'Smallest size',
      qualityAtLeastOne: 'Please select at least one quality tier.',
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
      planSummary: '{inputCount} inputs · {total} items · {expectedOutputs} expected outputs: {ready} ready, {skipped} skipped, {missing} missing, {failed} failed',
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
      jobStarting: 'Reading files and starting the job…',
      jobRunning: 'Converting',
      jobDone: 'Conversion complete',
      jobCancelled: 'Cancelled',
      jobFailed: 'Conversion failed',
      jobError: 'Conversion job error: {message}',
      jobSummary: '{total} items · {done} done · {converted} re-encoded · {copied} copied · {skipped} skipped · {failed} failed · {cancelled} cancelled · {running} running · {queued} queued',
      elapsed: 'Elapsed {seconds}s',
      remainingSeconds: 'About {seconds}s remaining',
      remainingMinutes: 'About {minutes} min remaining',
      remainingHours: 'About {hours}h {minutes}m remaining',
      remainingEstimating: 'Estimating time remaining…',
      chooseFile: 'Choose file',
      chooseFolder: 'Choose folder',
      pickerNoBridge: 'No desktop path bridge, so picking is unavailable. Enter the full path manually.',
      pickerNoPath: 'Could not get the real path of the chosen file. Enter the full path manually. Files are not copied or uploaded.',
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
      concurrency: 'Parallel files',
      concurrencyAuto: 'Auto',
      concurrencyAll: 'All',
      concurrencyCustom: 'Custom',
      concurrencyAllNote: 'All at once: as many outputs as there are (tiers counted per output), safety cap 16 (lower on low memory); extras queue.',
      concurrencyCustomNote: 'Type how many run at once (1-32); higher uses more of the machine.',
      concurrencyInvalid: 'Parallel count is invalid: with Custom, enter an integer from 1 to 32.',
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
      stepJobsTitle: 'Start and progress',
      stepPlanTitle: 'Plan result',
      formatGroup: 'Target formats',
      formatUnknown: '{count} file(s) could not be identified (a folder, or not image/audio/video). Run a plan check; convertible formats appear once identified.',
      kindImage: 'images', kindAudio: 'audio', kindVideo: 'videos',
      kindDetected: '{count} detected',
      optionGroup: 'Quality and hardware',
      outputGroup: 'Output location',
      feedbackTitle: 'Send feedback',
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
      feedbackEmpty: 'Please enter feedback before submitting.',
      feedbackPrivacy: 'GitHub Issues are public. The plugin never uploads files automatically; screenshots and materials are submitted only if you add them voluntarily.',
      feedbackEnvTitle: 'Environment summary',
      perFileTitle: 'Per-file settings',
      perFileBadge: 'Per-file',
      perFileTarget: 'Per-file target format',
      followBatch: 'Follow batch',
      restoreBatch: 'Restore batch settings',
      ffmpegSourceSystem: 'system install',
      ffmpegSourceDownloaded: 'plugin download',
      ffmpegSourceExplicit: 'specified path',
      installTitle: 'ffmpeg not found',
      installDesc: 'Click below and the plugin downloads the official ffmpeg {version} build (about {size} MB, GPLv3). Pick a download source: automatic (recommended), official, or backup. While downloading you see the current source, speed, and time remaining; if a source slows down it switches automatically and continues, and interrupted downloads resume. Verified, then installed into the plugin data folder {dir}. System PATH is untouched and no admin rights are needed. Nothing downloads until you click.',
      installButton: 'Install ffmpeg in one click',
      installSourceChoice: 'Download source',
      installSourceAuto: 'Automatic (recommended)',
      installSourceOfficial: 'Official gyan.dev / GitHub',
      installSourceBackup: 'Backup (plugin repo Release mirror)',
      installRetry: 'Install again',
      installing: 'Downloading ffmpeg… {percent}% ({done} / {total} MB)',
      installVerifying: 'Download complete; verifying file integrity…',
      installExtracting: 'Verified; extracting and installing…',
      installDone: 'ffmpeg installed; checking the environment again…',
      installFailed: 'Install failed: {message}',
      installSource: 'Source: {source}',
      installSpeed: '{speed} MB/s',
      installSpeedEstimating: 'Estimating speed…',
      installEtaSeconds: 'About {seconds}s remaining',
      installEtaMinutes: 'About {minutes} min remaining',
      installResumed: 'Resumed; reusing {done} MB downloaded earlier',
      installReasonAuto: 'Automatically selected: {source}',
      installReasonManual: 'Selected: {source}',
      installReasonSwitched: '{from} slowed down; switched to {source} to continue',
      installReasonUnavailable: '{from} unavailable; switched to {source} to continue',
      installReasonFinal: 'Switched to {source} to continue downloading',
      cancelDownload: 'Cancel download',
      cancelDownloadNote: 'Cancelling stops the download, deletes the partial file, and abandons resume progress. You can install again afterwards.',
      installCancelled: 'Download cancelled and partial files cleaned up. You can click install again.',
      simulateMissing: 'Simulate missing ffmpeg (for testing)',
      simulateNote: 'Pretends this computer has no system ffmpeg so one-click install can be tested. Your real ffmpeg is untouched. Uncheck to restore; reopening the panel clears it.',
      simulateBanner: 'Simulating missing ffmpeg for testing. Your system ffmpeg is still there and untouched. Uncheck the simulate option to restore.',
      prevPage: 'Back', nextPage: 'Next', backToFirst: 'Back to first page', pageNo: '{page} / 5',
      envTitle: 'Environment check', feedbackWrite: 'Write feedback',
      dropBig: 'Drop files to start converting', dropOr: 'or click to choose files',
      dropHint: 'Images, audio and video can be dropped together',
      probing: 'Identifying files…', probeFailed: 'File identification failed: {message}',
      probeErrorReason: 'This file could not be identified. It may have been moved or renamed, or the panel connection dropped. Check the file still exists, remove it, and add it again. Other files are unaffected.',
      probeErrorSummary: '{count} file(s) could not be identified; the reason is shown under each file.',
      themeLabel: 'Appearance', themeSystem: 'System', themeLight: 'Light', themeDark: 'Dark',
      guideTitle: 'Getting started', guideReplay: 'Guide', guideSkip: 'Skip guide', guideStart: 'Start using',
      guideStepNo: 'Step {page} of {total}',
      guideTour1: 'First choose a mode: Quick conversion adds files, picks formats, and starts on one page; Full workflow walks five screens for file info, per-file settings, and confirmation. Both modes share the same files and settings; switching anytime loses nothing and never interrupts a running job. Quick conversion comes first, then the full workflow.',
      guideTour2: 'Top-left of Quick conversion is Environment check: it reports whether ffmpeg is ready, and offers one-click installation if it is not.',
      guideTour3: 'Drop images, audio, or video into this area, or click to choose files. Files accumulate one at a time and are identified automatically.',
      guideTour4: 'Each file has its own card showing the selected and recommended formats; More formats expands every format that file can convert to. Each file keeps independent settings.',
      guideTour5: 'Conversion quality on the right applies to all files; per-file target formats, output names, and advanced settings stay unchanged.',
      guideTour6: 'Output location applies to all files; empty uses the converted folder beside each source file. Originals are never modified or overwritten.',
      guideTour7: 'For trimming, watermark, subtitles, or metadata, press the advanced-settings entry to open the full workflow; files and settings carry over intact.',
      guideTour8: 'Below the files on the left is Submit feedback: press Write feedback to send issues or ideas to the author.',
      guideTour9: 'The fixed bottom bar shows how many files are added and whether they are ready; press Start all conversions to begin. A precheck runs first, outputs are verified, and progress and results stay on this page.',
      guideTour10: 'Now the full workflow. Screen one, top-left, is Environment check, sharing the same state as Quick conversion.',
      guideTour11: 'Screen one, top-right, is Submit feedback; the form expands inside the card.',
      guideTour12: 'The drop area fills the rest of screen one: drop or choose files, added one at a time without the screen advancing automatically.',
      guideTour13: 'Selected files are listed here. When adding is complete, press Next at the bottom right.',
      guideTour14: 'Screen two is file info: codec, resolution and duration sit in the bar beside each file. Cannot-convert files are skipped, reason on their row.',
      guideTour15: 'To add further files, press Add more files to return to the previous screen. Otherwise, press Next.',
      guideTour16: 'Screen three: pick a file on the left; its own settings are on the right, one set per file.',
      guideTour17: 'Pick the target format here. Only formats this file can convert to are shown.',
      guideTour18: 'Then choose quality tiers; multiple tiers produce multiple outputs. Keep at least one.',
      guideTour19: 'Output name and location go here. Empty keeps the source name and the converted folder beside it.',
      guideTour20: 'Expand Advanced settings if trimming, watermark, subtitles, or metadata configuration is required; otherwise, leave the defaults unchanged.',
      guideTour21: 'Apply to all of the same kind applies these settings to every file of the same type; Undo unify restores each file\'s previous settings.',
      guideTour22: 'Screen four: check the confirmation table and precheck summary before converting.',
      guideTour23: 'Press Start conversion to proceed. Back to first page only returns to the first screen; selected files and per-file settings are preserved.',
      guideTour24: 'Screen five shows per-file progress, with pause, resume, cancel and retry-failed here.',
      guideTour25: 'When conversion is complete, press Back to first page to return to the first screen with files and settings preserved; use Clear or Remove to start a new batch. This concludes the guided tour.',
      canConvert: 'Convertible', cannotConvert: 'Cannot convert', docUnsupported: 'Not supported yet',
      continueAdd: 'Add more files',
      unify: 'Apply to all of the same kind',
      unifyDone: 'Same-kind files now use this file\'s settings.',
      unifyCancel: 'Undo unify',
      unifyCancelled: 'Unify undone; per-file settings restored to before unify.',
      removeFile: 'Remove', filesTitle: 'Files', selectedFiles: '{count} file(s) selected', keepAdding: 'Additional files may be added; press Next when finished',
      infoType: 'Type', infoCodec: 'Codec', infoVideoCodec: 'Video codec', infoAudioCodec: 'Audio codec',
      infoResolution: 'Resolution', infoDuration: 'Duration', infoSize: 'Size',
      infoIntegrity: 'Integrity', integrityOk: 'OK', infoSampleRate: 'Sample rate',
      infoChannels: 'Channels', infoFps: 'Frame rate', infoSubtitles: 'Subtitle tracks', infoFormat: 'Container',
      degradedProbe: 'ffprobe is not installed; identified by extension, integrity not verified.',
      needFiles: 'Please add at least one file first.',
      needConvertible: 'No convertible files. Check for damaged or unsupported types.',
      settingsOf: 'Settings for {name}', targetFormat: 'Target format',
      outputName: 'Output file name', outputNameHint: 'Empty keeps the source name; multiple tiers add a tier suffix',
      outputLocation: 'Output location', outputLocationHint: 'Empty = converted folder beside the source file',
      skippedNote: '{name} cannot convert and is not listed here',
      confirmSkipped: 'Skipped; other files are unaffected',
      overallProgress: 'Overall progress {percent}%',
      convertAgain: 'Convert another batch', kindDocument: 'document', kindUnknown: 'unknown',
      summaryLine: '{kind} · to {target} · {quality}',
      planRunning: 'Planning…', startHere: 'Start conversion',
      modeLabel: 'Conversion mode', modeQuick: 'Quick conversion', modeFull: 'Full workflow',
      quickReady: 'Ready', quickIdentified: 'Identified · {kind} · {size}',
      quickMore: 'More formats', quickLess: 'Show less', quickRecommended: 'Recommended',
      quickQuality: 'Conversion quality',
      quickQualityNote: 'Quality chosen here applies to all files; per-file target formats, output names, and advanced settings are preserved.',
      quickAdvancedGo: 'Open full workflow settings',
      quickAdvancedNote: 'Trimming, watermark, subtitles, and metadata are configured in the full workflow; switching modes preserves files and settings.',
      quickAdded: '{count} file(s) added', quickAllReady: 'All ready',
      quickSomeSkipped: '{ready} convertible · {skipped} cannot convert or unsupported, will be skipped',
      quickNoneReady: 'No convertible files', quickEmpty: 'No files added yet',
      quickStartAll: 'Start all conversions', quickIndependent: 'Each file uses its own conversion settings',
      quickDone: 'All done · verified', quickRunning: 'Converting · {percent}%',
      quickPlanNone: 'Precheck failed: nothing convertible. Check the files and try again.',
      quickMixedOutput: 'Output locations differ per file (set in full workflow)',
    };
    // Whole-block blue family (v0.14.0): fog-white x deep-sea-blue in
    // light mode, midnight-blue in dark mode. Every module is one solid
    // tinted block, never just a colored top strip. Host tokens win
    // where present; prefers-color-scheme picks the palette so the
    // panel follows the system day/night switch.
    const CSS = `
      .dmc-root{box-sizing:border-box;height:100%;overflow:auto;padding:24px;color:var(--dsw-alias-label-primary,#21344a);background:var(--dsw-alias-bg-base,#eef2f6);font:14px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--dmc-text:#21344a;--dmc-body:#2c4258;--dmc-muted:#5d7186;--dmc-label:#40586e;--dmc-disabled:#8aa0b4;--dmc-border:#9FB8CC;--dmc-radius-lg:18px;--dmc-radius-md:14px;--dmc-radius-sm:10px;--dmc-surface:#ffffff;--dmc-surface2:#e6edf3;--dmc-block-a:#dce7f0;--dmc-block-b:#d9e6f2;--dmc-block-c:#e6e9f0;--dmc-block-d:#e3eaf1;--dmc-block-e:#e2e8f1;--dmc-accent:#438FEA;--dmc-accent-soft:#6f97b8;--dmc-wrap-bg:transparent;--dmc-wrap-border:transparent;--dmc-cell-bg:#ffffff;--dmc-summary-bg:#ffffff;--dmc-summary-color:inherit;--dmc-hover-bg:transparent;--dmc-tip-bg:#ffffff;--dmc-ok:#3d6b52;--dmc-bad:#a34a56;--dmc-warn:#8a6d2f}
      .dmc-wrap{box-sizing:border-box;max-width:1180px;margin:0 auto;background:var(--dmc-wrap-bg);border:2px solid var(--dmc-wrap-border);border-radius:22px;padding:20px}
      .dmc-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:14px}
      .dmc-title{margin:0;color:var(--dmc-text);font-size:24px;line-height:1.25;font-weight:700}
      .dmc-badge{flex:0 0 auto;padding:4px 10px;border:1.5px solid var(--dmc-border);border-radius:999px;color:var(--dmc-label);font-size:12.5px;font-weight:600;background:var(--dmc-surface)}
      .dmc-card{box-sizing:border-box;color:var(--dmc-body);padding:16px;border:2px solid var(--dmc-border);border-radius:var(--dmc-radius-lg);background:var(--dmc-block-e)}
      .dmc-block-a{background:var(--dmc-block-a)}.dmc-block-b{background:var(--dmc-block-b)}.dmc-block-c{background:var(--dmc-block-c)}.dmc-block-d{background:var(--dmc-block-d)}
      .dmc-card h3{margin:0 0 10px;font-size:15px;color:var(--dmc-text)}
      .dmc-toprow{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:12px;align-items:stretch}
      .dmc-toprow .dmc-card{padding:12px 14px}
      .dmc-toprow h3{font-size:13px;margin-bottom:6px}
      .dmc-drop{box-sizing:border-box;padding:56px 18px;text-align:center;border:2px dashed var(--dmc-accent);border-radius:var(--dmc-radius-md);background:var(--dmc-surface);transition:border-color .15s,background .15s}
      .dmc-drop.is-over{background:var(--dmc-surface2)}
      .dmc-drop-big{color:var(--dmc-text);font-size:18px;font-weight:700;margin-bottom:12px}
      .dmc-muted{color:var(--dmc-muted);font-size:13px}
      .dmc-mono{font-family:ui-monospace,Consolas,monospace;font-size:12.5px;word-break:break-all;color:var(--dmc-label)}
      .dmc-ok{color:var(--dmc-ok)}.dmc-bad{color:var(--dmc-bad)}.dmc-warn{color:var(--dmc-warn)}
      .dmc-field-notice{margin:6px 0 0;font-size:13px}
      .dmc-btn{appearance:none;border:1.5px solid var(--dmc-border);border-radius:10px;padding:8px 14px;background:var(--dmc-surface);color:inherit;cursor:pointer;font:inherit;min-height:36px}
      .dmc-btn:hover:not(:disabled){border-color:var(--dmc-accent);background:var(--dmc-hover-bg)}.dmc-btn-primary:hover:not(:disabled){background:#438FEA}.dmc-theme-switch,.dmc-mode-switch{display:inline-flex;gap:4px;padding:4px;border:1.5px solid var(--dmc-border);border-radius:999px;background:var(--dmc-surface)}.dmc-theme-switch .dmc-btn,.dmc-mode-switch .dmc-btn{border:0;border-radius:999px;min-height:30px;padding:4px 12px;font-size:12.5px;background:transparent}.dmc-theme-switch .dmc-btn.is-active,.dmc-mode-switch .dmc-btn.is-active{background:#438FEA;color:#fff;font-weight:700}.dmc-head-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-start}
      .dmc-btn:disabled{opacity:.55;color:var(--dmc-disabled);cursor:default}
      .dmc-btn-primary{background:#438FEA;border-color:#438FEA;color:#fff;font-weight:700}
      .dmc-btn-danger{border-color:#a34a56;color:#a34a56}
      .dmc-btn.is-active{background:#438FEA;border-color:#438FEA;color:#fff;font-weight:700}
      .dmc-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
      .dmc-input,.dmc-select,.dmc-textarea{box-sizing:border-box;width:100%;border:1.5px solid var(--dmc-border);border-radius:var(--dmc-radius-sm);padding:8px 10px;background:var(--dmc-surface);color:inherit;font:inherit}
      .dmc-textarea{min-height:96px;resize:vertical;line-height:1.55}
      .dmc-field{margin-bottom:12px}
      .dmc-field>label{display:block;margin-bottom:5px;color:var(--dmc-label);font-size:13px;font-weight:600}
      .dmc-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px}
      .dmc-check{display:flex;gap:8px;align-items:flex-start;margin:10px 0;cursor:pointer}
      .dmc-manual{display:grid;grid-template-columns:1fr auto;gap:8px;margin-top:12px}
      .dmc-pager{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-top:16px}
      .dmc-pageno{color:var(--dmc-muted);font-size:13px;font-variant-numeric:tabular-nums}
      .dmc-file-name{color:var(--dmc-text);font-weight:700;font-size:14px;word-break:break-all}
      .dmc-tag{flex:0 0 auto;font-size:12px;border-radius:999px;padding:3px 9px;background:var(--dmc-surface);color:var(--dmc-accent);font-weight:700}
      .dmc-tag-bad{color:#a34a56}
      .dmc-info-rows{display:flex;flex-direction:column;gap:12px}
      .dmc-info-row{display:flex;align-items:stretch}
      .dmc-info-file{box-sizing:border-box;flex:0 0 190px;padding:13px;border:2px solid var(--dmc-accent);border-right:0;border-radius:16px 0 0 16px;background:var(--dmc-block-e)}
      .dmc-info-file .dmc-tag{display:inline-block;margin-top:9px}
      .dmc-info-remove{margin-top:10px}
      .dmc-info-bar{box-sizing:border-box;flex:1;min-width:0;display:flex;flex-wrap:wrap;align-content:center;align-items:center;gap:8px;padding:10px 12px;border:2px solid var(--dmc-border);border-left:0;border-radius:0 16px 16px 0;background:var(--dmc-block-e)}
      .dmc-info-cell{flex:0 1 auto;max-width:100%;overflow-wrap:anywhere;white-space:normal;border:1.5px solid var(--dmc-border);border-radius:var(--dmc-radius-sm);padding:7px 11px;background:var(--dmc-cell-bg);color:var(--dmc-text);font-size:14px;font-weight:700}
      .dmc-info-cell span{color:var(--dmc-label);font-size:12.5px;font-weight:600;margin-right:7px}
      .dmc-info-reason{white-space:normal;flex:1 1 180px;min-width:0}
      .dmc-settings-grid{display:grid;grid-template-columns:minmax(240px,.85fr) minmax(0,1.5fr);gap:12px;align-items:start}
      .dmc-pick{display:block;width:100%;text-align:left;border:1.5px solid var(--dmc-border);border-radius:12px;padding:10px 12px;margin-bottom:8px;background:var(--dmc-surface);color:inherit;font:inherit;cursor:pointer}
      .dmc-pick.is-on{border:2px solid var(--dmc-accent);box-shadow:inset 0 0 0 1px var(--dmc-accent)}
      .dmc-chips{display:flex;flex-wrap:wrap;gap:6px}
      .dmc-format-chip{border:1.5px solid var(--dmc-border);background:var(--dmc-surface);color:inherit;border-radius:999px;padding:6px 13px;font-size:13px;cursor:pointer;font:inherit}
      .dmc-format-chip.is-on{background:#438FEA;border-color:#438FEA;color:#fff;font-weight:700}
      .dmc-segmented{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;padding:4px;border:1.5px solid var(--dmc-border);border-radius:12px;background:var(--dmc-surface)}
      .dmc-segmented .dmc-btn{border:0;border-radius:8px;background:transparent;min-height:32px}
      .dmc-segmented .dmc-btn.is-active{background:#438FEA;color:#fff}
      .dmc-details>summary,.dmc-advanced-group>summary{cursor:pointer;list-style:none;display:flex;justify-content:space-between;align-items:center;gap:10px;border:2px solid var(--dmc-accent-soft);border-radius:var(--dmc-radius-sm);padding:9px 12px;background:var(--dmc-summary-bg);color:var(--dmc-summary-color);font-weight:600}
      .dmc-details>summary::-webkit-details-marker,.dmc-advanced-group>summary::-webkit-details-marker{display:none}
      .dmc-details>summary::after,.dmc-advanced-group>summary::after{content:'›';flex:0 0 auto;width:24px;height:24px;border:1.5px solid var(--dmc-border);border-radius:50%;display:grid;place-items:center;color:var(--dmc-muted);transition:transform .15s}
      .dmc-details[open]>summary::after,.dmc-advanced-group[open]>summary::after{transform:rotate(90deg)}
      .dmc-details>summary:hover,.dmc-advanced-group>summary:hover{border-color:var(--dmc-accent)}
      .dmc-details>summary:focus-visible,.dmc-advanced-group>summary:focus-visible{outline:2px solid var(--dmc-accent);outline-offset:2px}
      .dmc-advanced-group{margin-top:10px}
      .dmc-advanced-body{padding:12px 2px 2px}
      .dmc-env-dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;background:#4f7565}
      .dmc-env-dot.is-bad{background:#a34a56}.dmc-env-dot.is-wait{background:#c4a869}
      .dmc-env-list{margin:10px 0;display:grid;gap:4px;font-size:13px}
      .dmc-table{width:100%;border-collapse:collapse;font-size:13.5px}
      .dmc-table td{padding:8px 6px;border-bottom:1.5px solid var(--dmc-border);vertical-align:top}
      .dmc-progress{height:9px;border-radius:999px;background:var(--dmc-surface2);overflow:hidden;margin-top:6px}
      .dmc-progress-fill{display:block;height:100%;background:linear-gradient(90deg,#3178CC,#438FEA);border-radius:999px;transition:width .3s}
      .dmc-result-item{border:2px solid var(--dmc-border);border-radius:12px;padding:11px 13px;margin-bottom:8px;background:var(--dmc-surface)}
      .dmc-job-head{display:flex;justify-content:space-between;align-items:center;gap:10px}
      .dmc-percent{font-weight:700;font-variant-numeric:tabular-nums}
      .dmc-list{list-style:none;margin:0;padding:0;display:grid;gap:8px}
      .dmc-selected{margin-top:14px;border-top:2px solid var(--dmc-border);padding-top:12px}
      .dmc-selected-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
      .dmc-quick-grid{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,.85fr);gap:12px;align-items:start}
      .dmc-quick-col{display:flex;flex-direction:column;gap:12px;min-width:0}
      .dmc-quick-drop{padding:34px 18px}
      .dmc-quick-file{border:2px solid var(--dmc-border);border-radius:var(--dmc-radius-md);padding:12px 14px;margin-bottom:10px;background:var(--dmc-cell-bg)}
      .dmc-quick-file-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
      .dmc-format-chip.is-rec{border-color:var(--dmc-accent);color:var(--dmc-accent)}
      .dmc-more-formats{background:none;border:0;color:var(--dmc-accent);font:inherit;font-size:13px;cursor:pointer;padding:6px 4px}
      .dmc-quick-bottom{position:sticky;bottom:12px;margin-top:14px;border:2px solid var(--dmc-border);border-radius:var(--dmc-radius-lg);padding:14px;background:var(--dmc-block-a);box-shadow:0 10px 26px rgba(9,13,19,.22)}
      .dmc-quick-bottom-row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:11px}
      .dmc-quick-count{color:var(--dmc-text);font-size:15px;font-weight:700}
      .dmc-quick-status{color:var(--dmc-accent);font-size:13px;font-weight:600}
      .dmc-quick-go{width:100%;padding:13px;font-size:15px;border-radius:12px}
      .dmc-quick-note{text-align:center;color:var(--dmc-muted);font-size:12.5px;margin-top:9px}
      .dmc-quick-results{margin-top:14px}
      .dmc-tour{position:fixed;inset:0;z-index:9998}
      .dmc-tour-hole{position:fixed;z-index:9998;border:3px solid #438FEA;border-radius:14px;box-shadow:0 0 0 9999px rgba(9,13,19,.62),0 0 18px rgba(67,143,234,.85);pointer-events:none;transition:top .25s,left .25s,width .25s,height .25s}
      .dmc-tour-tip{position:fixed;z-index:9999;box-sizing:border-box;width:320px;max-width:calc(100vw - 24px);padding:14px;border:2px solid var(--dmc-border);border-radius:16px;background:var(--dmc-tip-bg);color:var(--dmc-text);box-shadow:0 12px 32px rgba(9,13,19,.35)}
      .dmc-tour-tip h3{margin:0 0 6px;font-size:15px}
      .dmc-tour-body{margin:0 0 12px;font-size:13.5px;line-height:1.6;color:var(--dmc-body)}
      .dmc-tour-foot{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
      .dmc-selected-reason{color:var(--dmc-warn);font-size:12.5px;margin-top:3px;line-height:1.5}
      .dmc-selected-item{display:flex;justify-content:space-between;align-items:center;gap:10px;border:2px solid var(--dmc-border);border-radius:12px;padding:9px 12px;margin-bottom:8px;background:var(--dmc-surface)}
      .dmc-btn:active:not(:disabled){background:#3178CC;border-color:#3178CC;color:#fff}
      @media (prefers-color-scheme:dark){
        .dmc-root{color:#F0F5FC;background:#090D13;--dmc-text:#F0F5FC;--dmc-body:#C6D2DF;--dmc-muted:#91A1B3;--dmc-label:#B9C9DA;--dmc-disabled:#637487;--dmc-border:#46607C;--dmc-surface:#293B4E;--dmc-surface2:#151F2B;--dmc-block-a:#202E3E;--dmc-block-b:#202E3E;--dmc-block-c:#202E3E;--dmc-block-d:#202E3E;--dmc-block-e:#202E3E;--dmc-accent:#438FEA;--dmc-accent-soft:#438FEA;--dmc-wrap-bg:#151F2B;--dmc-wrap-border:#46607C;--dmc-cell-bg:#151F2B;--dmc-summary-bg:transparent;--dmc-summary-color:#438FEA;--dmc-hover-bg:#293B4E;--dmc-tip-bg:#202E3E;--dmc-ok:#57C99A;--dmc-bad:#E9AD62;--dmc-warn:#E9AD62}
      }
      /* Manual theme switch (v0.14.6): forces a palette regardless of
         host/system. Default remains follow-system. */
      .dmc-root.dmc-theme-dark{color:#F0F5FC;background:#090D13;--dmc-text:#F0F5FC;--dmc-body:#C6D2DF;--dmc-muted:#91A1B3;--dmc-label:#B9C9DA;--dmc-disabled:#637487;--dmc-border:#46607C;--dmc-surface:#293B4E;--dmc-surface2:#151F2B;--dmc-block-a:#202E3E;--dmc-block-b:#202E3E;--dmc-block-c:#202E3E;--dmc-block-d:#202E3E;--dmc-block-e:#202E3E;--dmc-accent:#438FEA;--dmc-accent-soft:#438FEA;--dmc-wrap-bg:#151F2B;--dmc-wrap-border:#46607C;--dmc-cell-bg:#151F2B;--dmc-summary-bg:transparent;--dmc-summary-color:#438FEA;--dmc-hover-bg:#293B4E;--dmc-tip-bg:#202E3E;--dmc-ok:#57C99A;--dmc-bad:#E9AD62;--dmc-warn:#E9AD62}
      .dmc-root.dmc-theme-light{color:#21344a;background:#eef2f6;--dmc-text:#21344a;--dmc-body:#2c4258;--dmc-muted:#5d7186;--dmc-label:#40586e;--dmc-disabled:#8aa0b4;--dmc-border:#9FB8CC;--dmc-radius-lg:18px;--dmc-radius-md:14px;--dmc-radius-sm:10px;--dmc-surface:#ffffff;--dmc-surface2:#e6edf3;--dmc-block-a:#dce7f0;--dmc-block-b:#d9e6f2;--dmc-block-c:#e6e9f0;--dmc-block-d:#e3eaf1;--dmc-block-e:#e2e8f1;--dmc-accent:#438FEA;--dmc-accent-soft:#6f97b8;--dmc-wrap-bg:transparent;--dmc-wrap-border:transparent;--dmc-cell-bg:#ffffff;--dmc-summary-bg:#ffffff;--dmc-summary-color:inherit;--dmc-hover-bg:transparent;--dmc-tip-bg:#ffffff;--dmc-ok:#3d6b52;--dmc-bad:#a34a56;--dmc-warn:#8a6d2f}
      @media (max-width:820px){
        .dmc-root{padding:16px 12px}
        .dmc-toprow{grid-template-columns:1fr 1fr}
        .dmc-settings-grid{grid-template-columns:1fr}.dmc-quick-grid{grid-template-columns:1fr}
        .dmc-drop{padding:40px 12px}
      }
      @media (max-width:560px){.dmc-toprow{grid-template-columns:1fr}.dmc-manual{grid-template-columns:1fr}.dmc-info-file{flex-basis:130px}}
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

    function stemOf(name) {
      return String(name || '').replace(/\.[^.]+$/, '');
    }

    function formatBytes(bytes, t) {
      if (!Number.isFinite(bytes) || bytes < 0) return t('unknownSize');
      if (bytes === 0) return '0 B';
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

    function formatDuration(seconds) {
      if (!Number.isFinite(seconds) || seconds <= 0) return '';
      const total = Math.round(seconds);
      const mm = String(Math.floor(total / 60)).padStart(2, '0');
      const ss = String(total % 60).padStart(2, '0');
      const hh = Math.floor(total / 3600);
      return hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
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

      const DEFAULT_TARGET = { image: 'webp', audio: 'mp3', video: 'mp4' };
      const defaultSettings = (file) => ({
        target: (file.targets && file.targets.includes(DEFAULT_TARGET[file.kind]))
          ? DEFAULT_TARGET[file.kind]
          : ((file.targets && file.targets[0]) || ''),
        tiers: ['balanced'],
        outputName: '',
        outputDir: '',
        advanced: emptyAdvanced(),
      });

      function MediaConvertPanel(props) {
        const tt = props && typeof props.t === 'function'
          ? (key, params) => formatText(props.t(key, params) || t(key, params), params)
          : t;
        const [screen, setScreen] = useState(0);
        // Manual day/night switch (v0.14.6): system (default) follows
        // host/system; light/dark force a palette. Persisted locally.
        const [themeMode, setThemeMode] = useState(() => {
          try {
            const saved = window.localStorage.getItem('dmc-theme-mode-v1');
            return ['system', 'light', 'dark'].includes(saved) ? saved : 'system';
          } catch { return 'system'; }
        });
        const chooseTheme = (mode) => {
          setThemeMode(mode);
          try { window.localStorage.setItem('dmc-theme-mode-v1', mode); } catch { /* ignore */ }
        };
        // Dual mode (v0.15.0): quick conversion (single page) and the
        // full five-screen workflow share the same files, per-file
        // settings, and job state; only the presentation differs.
        // First use defaults to quick; the last chosen mode is
        // remembered. Switching never loses files/settings and never
        // restarts or cancels a running job.
        const [mode, setMode] = useState(() => {
          try {
            const saved = window.localStorage.getItem('dmc-mode-v1');
            return ['quick', 'full'].includes(saved) ? saved : 'quick';
          } catch { return 'quick'; }
        });
        const chooseMode = (nextMode) => {
          setMode(nextMode);
          try { window.localStorage.setItem('dmc-mode-v1', nextMode); } catch { /* ignore */ }
        };
        const [quickMoreOpen, setQuickMoreOpen] = useState({});
        const [quickQuality, setQuickQuality] = useState('balanced');
        // Interactive guided tour (v0.14.6): coach marks highlight the
        // real control for each step and walk all five screens in
        // order. Auto-starts on first open, replayable from screen 1,
        // skippable anytime; done/skip remembered in localStorage.
        // Guide mode switches screens directly (bypassing gating) and
        // shows sample rows when nothing is selected, without touching
        // the user's real files/settings; closing returns to the
        // screen the tour started from.
        // Dual-mode tour (v0.15.1): mode switch first, then every
        // quick-page module in layout order (env top-left, drop,
        // file cards, quality, output, advanced entry, feedback
        // below the files, bottom action bar), then the full
        // five screens. Closing returns to the starting mode/screen.
        const GUIDE_STEPS = [
          { mode: 'current', screen: 0, target: 'mode-switch' },
          { mode: 'quick', screen: 0, target: 'env' },
          { mode: 'quick', screen: 0, target: 'quick-drop' },
          { mode: 'quick', screen: 0, target: 'quick-file' },
          { mode: 'quick', screen: 0, target: 'quick-quality' },
          { mode: 'quick', screen: 0, target: 'quick-output' },
          { mode: 'quick', screen: 0, target: 'quick-advanced' },
          { mode: 'quick', screen: 0, target: 'feedback' },
          { mode: 'quick', screen: 0, target: 'quick-bottom' },
          { mode: 'full', screen: 0, target: 'env' }, { mode: 'full', screen: 0, target: 'feedback' },
          { mode: 'full', screen: 0, target: 'drop' }, { mode: 'full', screen: 0, target: 'pager-next' },
          { mode: 'full', screen: 1, target: 'info-rows' }, { mode: 'full', screen: 1, target: 'continue-add' },
          { mode: 'full', screen: 2, target: 'file-list' }, { mode: 'full', screen: 2, target: 'format' },
          { mode: 'full', screen: 2, target: 'quality' }, { mode: 'full', screen: 2, target: 'output' },
          { mode: 'full', screen: 2, target: 'advanced' }, { mode: 'full', screen: 2, target: 'unify' },
          { mode: 'full', screen: 3, target: 'confirm' }, { mode: 'full', screen: 3, target: 'start' },
          { mode: 'full', screen: 4, target: 'progress' }, { mode: 'full', screen: 4, target: 'pager-back-first' },
        ];
        const [guideOpen, setGuideOpen] = useState(() => {
          try { return window.localStorage.getItem('dmc-guide-tour-done-v2') !== '1'; }
          catch { return true; }
        });
        const [guideStep, setGuideStep] = useState(0);
        const [guideRect, setGuideRect] = useState(null);
        const guidePriorScreenRef = useRef(0);
        const guidePriorModeRef = useRef(mode);
        const rootRef = useRef(null);
        const closeGuide = () => {
          setGuideOpen(false);
          setGuideRect(null);
          setMode(guidePriorModeRef.current);
          setScreen(guidePriorScreenRef.current);
          try { window.localStorage.setItem('dmc-guide-tour-done-v2', '1'); } catch { /* ignore */ }
        };
        const openGuide = () => {
          guidePriorScreenRef.current = screen;
          guidePriorModeRef.current = mode;
          setGuideStep(0);
          setScreen(GUIDE_STEPS[0].screen);
          setGuideOpen(true);
        };
        const goGuideStep = (index) => {
          const next = Math.max(0, Math.min(GUIDE_STEPS.length - 1, index));
          setGuideStep(next);
          // Guide-forced mode changes are not persisted; closing the
          // tour restores the mode/screen it started from.
          setMode(GUIDE_STEPS[next].mode === 'current'
            ? guidePriorModeRef.current : GUIDE_STEPS[next].mode);
          setScreen(GUIDE_STEPS[next].screen);
        };
        // Measure the highlighted control after each step/screen render;
        // re-measure on resize/scroll so the hole tracks the element.
        useEffect(() => {
          if (!guideOpen) return undefined;
          let raf = 0;
          const measure = () => {
            const root = rootRef.current;
            const target = GUIDE_STEPS[guideStep].target;
            const node = root && root.querySelector(`[data-guide="${target}"]`);
            if (!node) { setGuideRect(null); return; }
            const rect = node.getBoundingClientRect();
            setGuideRect({
              top: rect.top, left: rect.left, width: rect.width, height: rect.height,
            });
          };
          const node = rootRef.current
            && rootRef.current.querySelector(`[data-guide="${GUIDE_STEPS[guideStep].target}"]`);
          if (node && node.scrollIntoView) node.scrollIntoView({ block: 'center' });
          raf = requestAnimationFrame(() => requestAnimationFrame(measure));
          window.addEventListener('resize', measure);
          window.addEventListener('scroll', measure, true);
          return () => {
            cancelAnimationFrame(raf);
            window.removeEventListener('resize', measure);
            window.removeEventListener('scroll', measure, true);
          };
        }, [guideOpen, guideStep, screen, mode]);
        const [check, setCheck] = useState({ status: 'idle', data: null, error: '' });
        const [files, setFiles] = useState([]);
        const [settings, setSettings] = useState({});
        // Screen 3 unify keeps the exact pre-unify per-file settings
        // snapshot so 取消统一处理 can restore them. Screen 2 is
        // information only and has no unify.
        const [unifySnapshot, setUnifySnapshot] = useState(null);
        const [selectedPath, setSelectedPath] = useState('');
        const [dragOver, setDragOver] = useState(false);
        const [manualPath, setManualPath] = useState('');
        const [recursive, setRecursive] = useState(false);
        const [probing, setProbing] = useState(false);
        const [hardwareAcceleration, setHardwareAcceleration] = useState('auto');
        const [concurrency, setConcurrency] = useState('auto');
        const [concurrencyInput, setConcurrencyInput] = useState('4');
        const [plan, setPlan] = useState({ status: 'idle', data: null, error: '' });
        const [job, setJob] = useState({ status: 'idle', data: null, error: '' });
        const [jobs, setJobs] = useState([]);
        const [starting, setStarting] = useState(false);
        const [notice, setNotice] = useState(null);
        const [advancedOpen, setAdvancedOpen] = useState(false);
        const [advancedGroupsOpen, setAdvancedGroupsOpen] = useState({
          edit: false, watermark: false, subtitle: false, metadata: false,
        });
        const [envOpen, setEnvOpen] = useState(false);
        const [feedbackOpen, setFeedbackOpen] = useState(false);
        const [copiedPath, setCopiedPath] = useState('');
        const [feedbackType, setFeedbackType] = useState('bug');
        const [feedbackText, setFeedbackText] = useState('');
        const [feedbackIncludeEnv, setFeedbackIncludeEnv] = useState(true);
        const [feedbackCopied, setFeedbackCopied] = useState(false);
        const [simulateMissing, setSimulateMissing] = useState(false);
        const [installSourceChoice, setInstallSourceChoice] = useState('auto');
        const installSourceRef = useRef('auto');
        const [install, setInstall] = useState({ state: 'idle' });
        const installTimerRef = useRef(null);
        const simulateRef = useRef(false);
        const fileInputRef = useRef(null);
        const pickerRefs = useRef({});
        const pollTimerRef = useRef(null);
        const jobIdRef = useRef('');
        const dismissedJobIdsRef = useRef(new Set());
        const pollFailuresRef = useRef(0);
        const filesRef = useRef([]);
        filesRef.current = files;
        const settingsRef = useRef({});
        settingsRef.current = settings;
        const bridge = bridgeInfo();
        const environment = check.data && check.data.environment ? check.data.environment : null;
        const ffmpegMissing = Boolean(environment && !environment.ffmpegFound);
        const convertible = files.filter((file) => file.canConvert);
        const skippedFiles = files.filter((file) => !file.canConvert);
        const selectedFile = convertible.find((file) => file.input === selectedPath)
          || convertible[0] || null;
        // Guide-mode sample rows: shown only while the tour runs and
        // nothing real is selected, so every screen has something to
        // highlight. Real files/settings/jobs are never mutated.
        const guideSampleFiles = [
          {
            input: '__guide_sample_video__', name: '示例视频.mp4', kind: 'video',
            canConvert: true, status: 'ready', sizeBytes: 48200000,
            targets: ['mp4', 'mov', 'mkv', 'webm', 'gif', 'mp3'],
            probe: {
              videoCodec: 'h264', audioCodec: 'aac', width: 1920, height: 1080,
              fps: 30, durationSec: 154, formatName: 'mov,mp4',
            },
          },
          {
            input: '__guide_sample_audio__', name: '示例录音.wav', kind: 'audio',
            canConvert: true, status: 'ready', sizeBytes: 12600000,
            targets: ['mp3', 'm4a', 'flac', 'ogg', 'opus'],
            probe: { audioCodec: 'pcm', sampleRate: 44100, channels: 2, durationSec: 72 },
          },
        ];
        const viewFiles = guideOpen && !files.length ? guideSampleFiles : files;
        const viewConvertible = viewFiles.filter((file) => file.canConvert);
        const viewSkipped = viewFiles.filter((file) => !file.canConvert);
        const viewSelectedFile = viewConvertible.find((file) => file.input === selectedPath)
          || viewConvertible[0] || null;
        const guideSampleJob = {
          status: 'running',
          data: {
            jobId: '__guide_sample__', state: 'running', percent: 62,
            elapsedMs: 8000, estimatedRemainingSeconds: 8,
            total: 2, done: 0, converted: 0, copied: 0, skipped: 0,
            failed: 1, cancelled: 0, running: 1, queued: 0,
            entries: [
              {
                input: '示例视频.mp4', target: 'webm', state: 'running', percent: 62,
                estimatedRemainingSeconds: 8,
              },
              { input: '示例录音.wav', target: 'mp3', state: 'failed', percent: 0 },
            ],
          },
          error: '',
        };
        const viewJob = guideOpen && !job.data ? guideSampleJob : job;
        const viewJobs = guideOpen && !job.data ? [] : jobs;
        const activeJobStates = ['queued', 'running', 'pausing', 'cancelling'];
        const jobActive = jobs.some((item) => activeJobStates.includes(item.state))
          || activeJobStates.includes(job.status);

        const showNotice = (text, place) => setNotice(text ? { text, place: place || 'pager' } : null);
        const clearNotice = (place) => setNotice((previous) => (
          !place || (previous && previous.place === place) ? null : previous));
        const noticeAt = (place) => (notice && notice.place === place
          ? h('p', { className: 'dmc-warn dmc-field-notice', 'aria-live': 'polite' }, notice.text)
          : null);

        const invalidatePlan = () => setPlan({ status: 'idle', data: null, error: '' });

        // ---- environment + one-click ffmpeg install ----
        const stopInstallPolling = () => {
          if (installTimerRef.current) {
            clearTimeout(installTimerRef.current);
            installTimerRef.current = null;
          }
        };
        const pollInstall = async () => {
          try {
            const data = await apiRequest('/install-ffmpeg/status', {
              method: 'GET',
              headers: { 'X-DSH-Media-Convert-Panel': '1' },
            }, tt);
            const status = data.install || { state: 'idle' };
            setInstall(status);
            if (['downloading', 'verifying', 'extracting'].includes(status.state)) {
              installTimerRef.current = setTimeout(pollInstall, 800);
            } else if (status.state === 'done') {
              loadCheck(simulateRef.current);
            }
          } catch (error) {
            setInstall({ state: 'failed', error: error.message || String(error) });
          }
        };
        const cancelInstall = async () => {
          try {
            const data = await apiRequest('/install-ffmpeg/cancel', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
              body: JSON.stringify({}),
            }, tt);
            if (data.install) setInstall(data.install);
          } catch (error) {
            setInstall({ state: 'failed', error: error.message || String(error) });
            return;
          }
          stopInstallPolling();
          installTimerRef.current = setTimeout(pollInstall, 300);
        };
        const startInstall = async () => {
          setInstall({
            state: 'downloading', downloadedBytes: 0, totalBytes: 0, percent: 0,
            source: '', speedBytesPerSec: 0, etaSeconds: -1, resumedBytes: 0,
            sourceSwitches: 0, sourceReason: '', sourceReasonKind: '', sourceReasonParams: {},
          });
          try {
            const data = await apiRequest('/install-ffmpeg', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
              body: JSON.stringify({ simulateMissing: simulateRef.current, sourceChoice: installSourceRef.current }),
            }, tt);
            if (data.install) setInstall(data.install);
            stopInstallPolling();
            installTimerRef.current = setTimeout(pollInstall, 400);
          } catch (error) {
            setInstall({ state: 'failed', error: error.message || String(error) });
          }
        };
        const loadCheck = async (simulate) => {
          const useSimulate = typeof simulate === 'boolean' ? simulate : simulateRef.current;
          setCheck({ status: 'loading', data: null, error: '' });
          try {
            const data = await apiRequest(
              useSimulate ? '/check?simulateMissing=1' : '/check',
              { method: 'GET' },
              tt,
            );
            setCheck({ status: 'ready', data, error: '' });
            if (data.install && ['downloading', 'verifying', 'extracting'].includes(data.install.state)) {
              setInstall(data.install);
              stopInstallPolling();
              installTimerRef.current = setTimeout(pollInstall, 400);
            }
          } catch (error) {
            setCheck({ status: 'failed', data: null, error: error.message || String(error) });
          }
        };
        const toggleSimulateMissing = (checked) => {
          simulateRef.current = checked;
          setSimulateMissing(checked);
          setInstall({ state: 'idle' });
          loadCheck(checked);
        };

        // ---- jobs ----
        const stopPolling = () => {
          if (pollTimerRef.current) {
            clearTimeout(pollTimerRef.current);
            pollTimerRef.current = null;
          }
        };
        const applyJobs = (data, selectedSnapshot = null) => {
          const rawList = data && Array.isArray(data.jobs) ? data.jobs : [];
          const list = rawList.filter((item) => !dismissedJobIdsRef.current.has(item.jobId));
          if (data && Array.isArray(data.jobs)) setJobs(list);
          const selected = selectedSnapshot && !dismissedJobIdsRef.current.has(selectedSnapshot.jobId)
            ? selectedSnapshot : null;
          const fallback = data && data.job && !dismissedJobIdsRef.current.has(data.job.jobId)
            ? data.job : null;
          const snapshot = selected
            || list.find((item) => item.jobId === jobIdRef.current)
            || fallback || list[0] || null;
          if (!snapshot) return null;
          jobIdRef.current = snapshot.jobId;
          setJob({ status: snapshot.state, data: snapshot, error: '' });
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
            clearNotice('jobs');
            applyJobs(data);
            const list = Array.isArray(data.jobs) ? data.jobs : [data.job].filter(Boolean);
            if (list.some((item) => ['running', 'pausing', 'cancelling'].includes(item.state))) {
              schedulePoll(700);
            } else if (list.some((item) => item.state === 'queued')) {
              schedulePoll(2000);
            }
          } catch (error) {
            pollFailuresRef.current += 1;
            if (error.status === 404 || pollFailuresRef.current >= 8) {
              setJob((previous) => ({
                status: 'error', data: previous.data,
                error: error.message || String(error),
              }));
              stopPolling();
              return;
            }
            showNotice(tt('pollRetry'), 'jobs');
            schedulePoll(1500);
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
            applyJobs({ ...data, jobs: recent, job: recent[0] }, recent[0]);
            if (recent.some((item) => ['queued', 'running', 'pausing', 'cancelling'].includes(item.state))) {
              schedulePoll(500);
            }
          } catch (error) {
            if (error.status !== 404) showNotice(error.message || String(error), 'jobs');
          }
        };

        useEffect(() => {
          loadCheck();
          loadLatestJob();
          return () => { stopPolling(); stopInstallPolling(); };
        }, []);

        // ---- adding + probing files ----
        const mergeProbed = (probedFiles, replace) => {
          const previous = replace ? [] : filesRef.current;
          const seen = new Set(previous.map((file) => file.input));
          const fresh = (probedFiles || []).filter((file) => !seen.has(file.input));
          const room = Math.max(0, MAX_QUEUE - previous.length);
          const nextFiles = [...previous, ...fresh.slice(0, room)];
          if (fresh.length > room) showNotice(tt('queueLimit', { count: MAX_QUEUE }), 'queue');
          filesRef.current = nextFiles;
          setFiles(nextFiles);
          setSettings((previousSettings) => {
            const next = { ...previousSettings };
            for (const file of nextFiles) {
              if (file.canConvert && !next[file.input]) next[file.input] = defaultSettings(file);
              if (file.canConvert && next[file.input]
                && file.targets && file.targets.length
                && !file.targets.includes(next[file.input].target)) {
                next[file.input] = { ...next[file.input], target: defaultSettings(file).target };
              }
            }
            settingsRef.current = next;
            return next;
          });
          const firstConvertible = nextFiles.find((file) => file.canConvert);
          if (firstConvertible) setSelectedPath((current) => (
            nextFiles.some((file) => file.input === current && file.canConvert)
              ? current : firstConvertible.input));
          invalidatePlan();
          return nextFiles;
        };

        const probePaths = async (paths, { replace = false } = {}) => {
          const clean = [...new Set((paths || []).map((p) => String(p || '').trim()).filter(Boolean))];
          if (!clean.length) return;
          setProbing(true);
          clearNotice('queue');
          try {
            const data = await apiRequest('/probe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
              body: JSON.stringify({ inputs: clean, recursive }),
            }, tt);
            mergeProbed(data.probe && data.probe.files, replace);
          } catch (error) {
            // Per-file failure: attach a human-readable reason to each
            // requested file so it shows under that file's own row.
            // Never surface raw JS/HTTP error text to the user.
            const failed = clean
              .filter((input) => !filesRef.current.some((file) => file.input === input))
              .map((input) => ({
                input, name: basename(input), kind: '', sizeBytes: -1,
                canConvert: false, status: 'probe-error', targets: [],
                probe: null, degraded: false, reason: tt('probeErrorReason'),
              }));
            if (failed.length) mergeProbed(failed, false);
            showNotice(tt('probeErrorSummary', { count: clean.length }), 'queue');
          } finally {
            setProbing(false);
          }
        };

        const addFiles = (fileList) => {
          const resolved = [];
          const unresolved = [];
          for (const file of Array.from(fileList || [])) {
            const result = pathForFile(file);
            if (result.path) resolved.push(result.path);
            else unresolved.push(file.name || 'file');
          }
          if (unresolved.length) {
            showNotice(`${tt('unresolved')}: ${unresolved.join(', ')}`, 'queue');
          }
          if (resolved.length) probePaths(resolved);
        };

        const addManualPath = () => {
          const pathText = manualPath.trim();
          if (!pathText) return;
          setManualPath('');
          probePaths([pathText]);
        };

        const removeFile = (input) => {
          const nextFiles = filesRef.current.filter((file) => file.input !== input);
          filesRef.current = nextFiles;
          setFiles(nextFiles);
          invalidatePlan();
        };

        const clearFiles = () => {
          filesRef.current = [];
          setFiles([]);
          setSettings({});
          settingsRef.current = {};
          setUnifySnapshot(null);
          setSelectedPath('');
          invalidatePlan();
          setScreen(0);
        };

        // 回到第一页 (screens 4-5, v0.15.2): navigation only.
        // Files, per-file settings and running jobs are preserved;
        // clearing happens only via explicit 清空/移除 controls.
        const backToFirstPage = () => {
          clearNotice('pager');
          setScreen(0);
        };

        // ---- per-file settings ----
        const settingsOf = (file) => settings[file.input] || defaultSettings(file);
        const updateSettings = (input, patch) => {
          setSettings((previous) => {
            const file = filesRef.current.find((item) => item.input === input);
            const current = previous[input] || (file ? defaultSettings(file) : {});
            const next = { ...previous, [input]: { ...current, ...patch } };
            settingsRef.current = next;
            return next;
          });
          invalidatePlan();
        };
        const updateAdvanced = (input, key, value) => {
          const file = filesRef.current.find((item) => item.input === input);
          const current = settingsRef.current[input] || (file ? defaultSettings(file) : {});
          updateSettings(input, {
            advanced: { ...(current.advanced || emptyAdvanced()), [key]: value },
          });
        };
        const cloneSettings = (value) => JSON.parse(JSON.stringify(value || {}));
        // Pure: settings after applying sourceFile's settings to same-kind
        // files (outputName is never copied).
        const unifiedFrom = (sourceFile, previous) => {
          const source = previous[sourceFile.input] || defaultSettings(sourceFile);
          const next = { ...previous };
          for (const file of filesRef.current) {
            if (!file.canConvert || file.kind !== sourceFile.kind || file.input === sourceFile.input) continue;
            const target = file.targets && file.targets.includes(source.target)
              ? source.target : (previous[file.input] || defaultSettings(file)).target;
            next[file.input] = {
              ...(previous[file.input] || defaultSettings(file)),
              target,
              tiers: [...source.tiers],
              outputDir: source.outputDir,
              advanced: { ...(source.advanced || emptyAdvanced()) },
            };
          }
          return next;
        };
        // Screen 3 only: apply the selected file's settings to same-kind
        // files, snapshotting the exact prior per-file settings first.
        const unifyFrom = (sourceFile) => {
          if (!sourceFile) return;
          setUnifySnapshot(cloneSettings(settingsRef.current));
          const next = unifiedFrom(sourceFile, settingsRef.current);
          settingsRef.current = next;
          setSettings(next);
          invalidatePlan();
          showNotice(tt('unifyDone'), 'unify');
        };
        const cancelUnify = () => {
          if (!unifySnapshot) return;
          const restored = cloneSettings(unifySnapshot);
          settingsRef.current = restored;
          setSettings(restored);
          setUnifySnapshot(null);
          invalidatePlan();
          showNotice(tt('unifyCancelled'), 'unify');
        };
        const advancedText = (advanced, key) => String((advanced || {})[key] || '').trim();
        const buildAdvancedBody = (advanced, target) => {
          const body = {};
          const put = (key, value) => { if (value !== undefined && value !== '') body[key] = value; };
          const num = (key, labelKey, options = {}) => {
            const raw = advancedText(advanced, key);
            if (!raw) {
              if (options.required) throw new Error(tt('requiredAdvanced', { field: tt(labelKey) }));
              return undefined;
            }
            const value = Number(raw);
            if (!Number.isFinite(value)
              || (options.integer && !Number.isInteger(value))
              || (options.min !== undefined && value < options.min)
              || (options.max !== undefined && value > options.max)
              || (options.positive && value <= 0)) {
              throw new Error(tt('invalidAdvanced', { field: tt(labelKey) }));
            }
            return value;
          };
          if (advanced.trimMode === 'duration') {
            put('trimStart', num('trimStart', 'trimStart', { min: 0 }));
            put('trimDuration', num('trimDuration', 'trimDuration', { required: true, positive: true }));
          } else if (advanced.trimMode === 'end') {
            put('trimStart', num('trimStart', 'trimStart', { min: 0 }));
            put('trimEnd', num('trimEnd', 'trimEnd', { required: true, positive: true }));
            if (body.trimEnd <= (body.trimStart || 0)) {
              throw new Error(tt('invalidAdvanced', { field: tt('trimEnd') }));
            }
          }
          if (advanced.resizeMode === 'box') {
            put('width', num('width', 'width', { min: 1, max: 16384, integer: true }));
            put('height', num('height', 'height', { min: 1, max: 16384, integer: true }));
            if (body.width === undefined && body.height === undefined) {
              throw new Error(tt('requiredAdvanced', { field: `${tt('width')} / ${tt('height')}` }));
            }
          } else if (advanced.resizeMode === 'scale') {
            put('scale', num('scale', 'scale', { required: true, positive: true, max: 8 }));
          }
          if (advanced.rotate !== '0') body.rotate = Number(advanced.rotate);
          put('fps', num('fps', 'fps', { positive: true, max: 240 }));
          const watermarkText = advancedText(advanced, 'watermarkText');
          const watermarkImage = advancedText(advanced, 'watermarkImage');
          const modifiers = Boolean(
            advanced.watermarkPosition !== 'bottom-right'
            || advancedText(advanced, 'watermarkOpacity') || advancedText(advanced, 'watermarkFontSize')
            || advancedText(advanced, 'watermarkColor') || advancedText(advanced, 'watermarkScale')
            || advancedText(advanced, 'fontFile'),
          );
          if (!watermarkText && !watermarkImage && modifiers) {
            throw new Error(tt('watermarkContentRequired'));
          }
          if (watermarkText || watermarkImage) {
            put('watermarkText', watermarkText);
            put('watermarkImage', watermarkImage);
            body.watermarkPosition = advanced.watermarkPosition;
            put('watermarkOpacity', num('watermarkOpacity', 'watermarkOpacity', { positive: true, max: 1 }));
            put('watermarkFontSize', num('watermarkFontSize', 'watermarkFontSize', { min: 8, max: 512, integer: true }));
            put('watermarkColor', advancedText(advanced, 'watermarkColor'));
            put('watermarkScale', num('watermarkScale', 'watermarkScale', { positive: true, max: 1 }));
            put('fontFile', advancedText(advanced, 'fontFile'));
          }
          put('subtitleFile', advancedText(advanced, 'subtitleFile'));
          const subtitleTrack = num('subtitleTrack', 'subtitleTrack', { min: 0, max: 31, integer: true });
          if (target === 'srt' || (subtitleTrack !== undefined && subtitleTrack !== 0)) {
            body.subtitleTrack = subtitleTrack === undefined ? 0 : subtitleTrack;
          }
          put('metadataTitle', advancedText(advanced, 'metadataTitle'));
          put('metadataArtist', advancedText(advanced, 'metadataArtist'));
          put('metadataAlbum', advancedText(advanced, 'metadataAlbum'));
          put('metadataComment', advancedText(advanced, 'metadataComment'));
          put('metadataDate', advancedText(advanced, 'metadataDate'));
          if (advanced.clearMetadata) body.clearMetadata = true;
          return body;
        };

        const concurrencyValue = () => (concurrency === 'custom' ? Number(concurrencyInput) : concurrency);
        const concurrencyInputValid = () => concurrency !== 'custom'
          || (/^\d+$/.test(String(concurrencyInput).trim())
            && Number(concurrencyInput) >= 1 && Number(concurrencyInput) <= 32);

        const requestBody = () => {
          const perFile = {};
          for (const file of convertible) {
            const own = settingsOf(file);
            perFile[file.input] = {
              targetFormat: own.target,
              qualityTiers: own.tiers,
              ...(own.outputName.trim() ? { outputName: own.outputName.trim() } : {}),
              ...(own.outputDir.trim() ? { outputDir: own.outputDir.trim() } : {}),
              ...buildAdvancedBody(own.advanced || emptyAdvanced(), own.target),
            };
          }
          return {
            inputs: convertible.map((file) => file.input),
            // Batch targets stay as a fallback for the API whitelist;
            // every convertible file carries its own perFile target, so
            // batch defaults never override a per-file choice.
            imageTo: 'webp', audioTo: 'mp3', videoTo: 'mp4',
            quality: 'balanced',
            locale: tt('qualityHigh') === en.qualityHigh ? 'en' : 'zh',
            hardwareAcceleration,
            concurrency: concurrencyValue(),
            recursive,
            perFile,
          };
        };

        const validateSettings = () => {
          if (!concurrencyInputValid()) {
            showNotice(tt('concurrencyInvalid'), 'concurrency');
            return false;
          }
          for (const file of convertible) {
            const own = settingsOf(file);
            if (!own.target || !own.tiers.length) {
              setSelectedPath(file.input);
              showNotice(tt('qualityAtLeastOne'), 'quality');
              return false;
            }
            try {
              buildAdvancedBody(own.advanced || emptyAdvanced(), own.target);
            } catch (error) {
              setSelectedPath(file.input);
              setAdvancedOpen(true);
              showNotice(error.message || String(error), 'advanced');
              return false;
            }
          }
          return true;
        };

        const runPlan = async () => {
          if (!convertible.length) return;
          let body;
          try { body = requestBody(); } catch (error) {
            setAdvancedOpen(true);
            showNotice(error.message || String(error), 'advanced');
            return;
          }
          setPlan({ status: 'loading', data: null, error: '' });
          try {
            const data = await apiRequest('/plan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }, tt);
            setPlan({ status: 'ready', data: data.plan, error: '' });
          } catch (error) {
            setPlan({ status: 'failed', data: null, error: error.message || String(error) });
          }
        };

        const startConversion = async () => {
          if (!convertible.length || starting || ffmpegMissing) return;
          if (!validateSettings()) { chooseMode('full'); setScreen(2); return; }
          let body;
          try { body = requestBody(); } catch (error) {
            showNotice(error.message || String(error), 'advanced');
            chooseMode('full');
            setScreen(2);
            return;
          }
          pollFailuresRef.current = 0;
          clearNotice();
          setStarting(true);
          try {
            const data = await apiRequest('/start', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
              body: JSON.stringify(body),
            }, tt);
            applyJobs(data, data.job);
            if (mode === 'full') setScreen(4);
            schedulePoll(500);
          } catch (error) {
            showNotice(error.message || String(error), 'action');
          } finally {
            setStarting(false);
          }
        };

        // Quick start runs the same precheck + convert + verify
        // pipeline as the full workflow (no fewer checks): plan first,
        // refuse when nothing is convertible, then start the same job.
        const startQuick = async () => {
          if (!convertible.length || starting || probing || ffmpegMissing) return;
          if (!validateSettings()) { chooseMode('full'); setScreen(2); return; }
          let body;
          try { body = requestBody(); } catch (error) {
            showNotice(error.message || String(error), 'advanced');
            chooseMode('full');
            setScreen(2);
            return;
          }
          setPlan({ status: 'loading', data: null, error: '' });
          try {
            const data = await apiRequest('/plan', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }, tt);
            setPlan({ status: 'ready', data: data.plan, error: '' });
            if (!data.plan || !data.plan.ready) {
              showNotice(tt('quickPlanNone'), 'action');
              return;
            }
          } catch (error) {
            setPlan({ status: 'failed', data: null, error: error.message || String(error) });
            showNotice(tt('planFailed', { message: error.message || String(error) }), 'action');
            return;
          }
          clearNotice('action');
          await startConversion();
        };

        const jobAction = async (action, jobId) => {
          if (!jobId) return;
          try {
            const data = await apiRequest(`/${action}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-DSH-Media-Convert-Panel': '1' },
              body: JSON.stringify({ jobId }),
            }, tt);
            applyJobs(data, data.job);
            schedulePoll(300);
          } catch (error) {
            showNotice(error.message || String(error), 'jobs');
          }
        };

        const retryFailed = async () => {
          const failed = [...new Set((job.data && job.data.entries ? job.data.entries : [])
            .filter((entry) => entry.state === 'failed' && entry.input)
            .map((entry) => entry.input))];
          if (!failed.length) return;
          clearNotice('jobs');
          await probePaths(failed, { replace: true });
          if (mode === 'full') setScreen(1);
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
            clearNotice('jobs');
            setTimeout(() => setCopiedPath(''), 1800);
          } catch {
            showNotice(tt('copyFailed'), 'jobs');
          }
        };

        const clearResult = () => {
          for (const item of jobs) {
            if (['done', 'cancelled', 'failed'].includes(item.state)) {
              dismissedJobIdsRef.current.add(item.jobId);
            }
          }
          if (job.data && ['done', 'cancelled', 'failed'].includes(job.data.state)) {
            dismissedJobIdsRef.current.add(job.data.jobId);
            jobIdRef.current = '';
            setJob({ status: 'idle', data: null, error: '' });
          }
          setJobs((previous) => previous.filter(
            (item) => !['done', 'cancelled', 'failed'].includes(item.state)));
          clearNotice('jobs');
        };

        // ---- shared render helpers ----
        const kindLabel = (kind) => tt(
          kind === 'image' ? 'kindImage'
            : kind === 'audio' ? 'kindAudio'
              : kind === 'video' ? 'kindVideo'
                : kind === 'document' ? 'kindDocument' : 'kindUnknown');
        const qualityLabel = (tier) => tt(
          tier === 'high' ? 'qualityHigh' : tier === 'small' ? 'qualitySmall' : 'qualityBalanced');
        const remainingLabel = (snapshot) => {
          const seconds = snapshot && snapshot.estimatedRemainingSeconds;
          if (seconds === undefined || seconds === null || seconds < 0) {
            return snapshot && snapshot.state === 'running' ? tt('remainingEstimating') : '';
          }
          if (seconds === 0) return '';
          if (seconds < 90) return tt('remainingSeconds', { seconds });
          if (seconds < 5400) return tt('remainingMinutes', { minutes: Math.ceil(seconds / 60) });
          return tt('remainingHours', {
            hours: Math.floor(seconds / 3600),
            minutes: Math.ceil((seconds % 3600) / 60),
          });
        };
        const progressBar = (percent) => h('div', { className: 'dmc-progress' },
          h('span', {
            className: 'dmc-progress-fill',
            style: { width: `${Math.max(0, Math.min(100, percent || 0))}%` },
          }));

        const installStatusText = () => {
          if (!install || install.state === 'idle') return '';
          if (install.state === 'downloading') {
            const totalMb = install.totalBytes ? (install.totalBytes / 1048576).toFixed(0) : '?';
            const doneMb = install.downloadedBytes ? (install.downloadedBytes / 1048576).toFixed(0) : '0';
            const parts = [tt('installing', {
              percent: install.percent || 0, done: doneMb, total: totalMb,
            })];
            if (install.source) parts.push(tt('installSource', { source: install.source }));
            if (install.speedBytesPerSec > 0) {
              parts.push(tt('installSpeed', { speed: (install.speedBytesPerSec / 1048576).toFixed(1) }));
            } else parts.push(tt('installSpeedEstimating'));
            if (install.etaSeconds > 0) {
              parts.push(install.etaSeconds < 90
                ? tt('installEtaSeconds', { seconds: install.etaSeconds })
                : tt('installEtaMinutes', { minutes: Math.ceil(install.etaSeconds / 60) }));
            }
            if (install.resumedBytes > 0) {
              parts.push(tt('installResumed', { done: (install.resumedBytes / 1048576).toFixed(0) }));
            }
            const reasonParams = install.sourceReasonParams || {};
            if (install.sourceReasonKind === 'auto') {
              parts.push(tt('installReasonAuto', { source: reasonParams.source || install.source || '' }));
            } else if (install.sourceReasonKind === 'manual') {
              parts.push(tt('installReasonManual', { source: reasonParams.source || install.source || '' }));
            } else if (install.sourceReasonKind === 'switched') {
              parts.push(tt('installReasonSwitched', { from: reasonParams.from || '', source: reasonParams.source || install.source || '' }));
            } else if (install.sourceReasonKind === 'unavailable') {
              parts.push(tt('installReasonUnavailable', { from: reasonParams.from || '', source: reasonParams.source || install.source || '' }));
            } else if (install.sourceReasonKind === 'final') {
              parts.push(tt('installReasonFinal', { source: reasonParams.source || install.source || '' }));
            }
            return parts.join(' · ');
          }
          if (install.state === 'verifying') return tt('installVerifying');
          if (install.state === 'extracting') return tt('installExtracting');
          if (install.state === 'done') return tt('installDone');
          if (install.state === 'cancelled') return tt('installCancelled');
          if (install.state === 'failed') return tt('installFailed', { message: install.error || '' });
          return '';
        };

        const renderInstall = () => {
          if (!ffmpegMissing && install.state === 'idle') return null;
          const busy = ['downloading', 'verifying', 'extracting'].includes(install.state);
          const download = environment && environment.ffmpegDownload;
          return h('div', { style: { marginTop: 10 } },
            h('strong', null, tt('installTitle')),
            download ? h('p', { className: 'dmc-muted' }, tt('installDesc', {
              version: download.version || '',
              size: download.sizeBytes ? Math.round(download.sizeBytes / 1048576) : '',
              dir: download.installDir || '',
            })) : null,
            h('div', { className: 'dmc-field' },
              h('label', null, tt('installSourceChoice')),
              h('div', { className: 'dmc-segmented' },
                [['auto', 'installSourceAuto'], ['official', 'installSourceOfficial'], ['backup', 'installSourceBackup']]
                  .map(([value, labelKey]) => h('button', {
                    key: value, type: 'button',
                    className: `dmc-btn${installSourceChoice === value ? ' is-active' : ''}`,
                    disabled: busy,
                    onClick: () => { installSourceRef.current = value; setInstallSourceChoice(value); },
                  }, tt(labelKey))))),
            installStatusText()
              ? h('p', { className: install.state === 'failed' ? 'dmc-bad' : 'dmc-muted', 'aria-live': 'polite' },
                  installStatusText())
              : null,
            busy && install.state === 'downloading' ? progressBar(install.percent) : null,
            h('div', { className: 'dmc-actions', style: { marginTop: 8 } },
              busy
                ? h('button', {
                    className: 'dmc-btn dmc-btn-danger', type: 'button', onClick: cancelInstall,
                  }, tt('cancelDownload'))
                : h('button', {
                    className: 'dmc-btn dmc-btn-primary', type: 'button', onClick: startInstall,
                  }, install.state === 'failed' || install.state === 'cancelled'
                    ? tt('installRetry') : tt('installButton'))),
            busy ? h('p', { className: 'dmc-muted' }, tt('cancelDownloadNote')) : null);
        };

        const renderEnvCard = () => {
          const statusText = check.status === 'loading' || check.status === 'idle'
            ? tt('envWait')
            : check.status === 'failed'
              ? tt('checkFailed', { message: check.error })
              : ffmpegMissing ? tt('envBad') : tt('envOk');
          const dotClass = check.status === 'ready'
            ? (ffmpegMissing ? 'dmc-env-dot is-bad' : 'dmc-env-dot')
            : 'dmc-env-dot is-wait';
          const sourceLabel = (source) => tt(
            source === 'bundled-download' ? 'ffmpegSourceDownloaded'
              : source === 'explicit' ? 'ffmpegSourceExplicit' : 'ffmpegSourceSystem');
          return h('section', { className: 'dmc-card dmc-block-b', 'data-guide': 'env' },
            h('h3', null, tt('envTitle')),
            h('div', null, h('span', { className: dotClass }), statusText),
            simulateMissing ? h('p', { className: 'dmc-warn' }, tt('simulateBanner')) : null,
            h('div', { className: 'dmc-actions', style: { marginTop: 9 } },
              h('button', {
                className: 'dmc-btn', type: 'button',
                onClick: () => setEnvOpen(!envOpen),
              }, tt('envDetails')),
              h('button', {
                className: 'dmc-btn', type: 'button',
                onClick: () => loadCheck(),
              }, tt('refresh'))),
            envOpen ? h('div', null,
              environment ? h('div', { className: 'dmc-env-list' },
                h('div', null, `${tt('ffmpeg')}: ${environment.ffmpegFound
                  ? `${shortVersion(environment.ffmpegVersion, 'ffmpeg')} (${sourceLabel(environment.ffmpegSource)})`
                  : tt('notFound')}`),
                h('div', null, `${tt('ffprobe')}: ${environment.ffprobeFound
                  ? shortVersion(environment.ffprobeVersion, 'ffprobe') : tt('notFound')}`),
                h('div', null, `${tt('supported')}: ${(environment.supportedTargets || []).join(' / ')}`),
                h('div', null, `${tt('watermark')}: ${environment.watermarkSupported ? tt('yes') : tt('no')} · ${tt('burnSubtitle')}: ${environment.burnSubtitleSupported ? tt('yes') : tt('no')}`),
                h('div', null, environment.hardwareEncoders && environment.hardwareEncoders.length
                  ? tt('hardwareAvailable', { encoders: environment.hardwareEncoders.join(' / ') })
                  : tt('hardwareUnavailable')),
                h('div', null, `${tt('bridgeTitle')}: ${bridge ? tt('bridgeReady') : tt('bridgeMissing')}`),
                bridge ? h('div', { className: 'dmc-mono' }, `${tt('bridgeName')}: ${bridge.name}`) : null)
                : h('p', { className: 'dmc-muted' }, tt('checking')),
              h('label', { className: 'dmc-check' },
                h('input', {
                  type: 'checkbox', checked: simulateMissing,
                  onChange: (event) => toggleSimulateMissing(event.target.checked),
                }),
                tt('simulateMissing')),
              h('p', { className: 'dmc-muted' }, tt('simulateNote')),
              renderInstall())
              : (ffmpegMissing ? renderInstall() : null));
        };

        const feedbackEnvSummary = () => {
          if (!environment) return '';
          return [
            tt('feedbackEnvTitle'),
            `Panel ${tt('panelBadge')}`,
            `ffmpeg: ${environment.ffmpegFound ? shortVersion(environment.ffmpegVersion, 'ffmpeg') : tt('notFound')}`,
            `ffprobe: ${environment.ffprobeFound ? shortVersion(environment.ffprobeVersion, 'ffprobe') : tt('notFound')}`,
            `${tt('hardware')}: ${(environment.hardwareEncoders || []).join(' / ') || '-'}`,
            `${tt('watermark')}: ${environment.watermarkSupported ? tt('yes') : tt('no')}`,
            `${tt('burnSubtitle')}: ${environment.burnSubtitleSupported ? tt('yes') : tt('no')}`,
          ].join('\n');
        };
        const feedbackBody = () => [
          feedbackText.trim(),
          feedbackIncludeEnv && feedbackEnvSummary() ? `\n\n${feedbackEnvSummary()}` : '',
        ].join('');
        const submitFeedback = () => {
          if (!feedbackText.trim()) { showNotice(tt('feedbackEmpty'), 'feedback'); return; }
          const typeLabel = tt(
            feedbackType === 'idea' ? 'feedbackIdea'
              : feedbackType === 'ui' ? 'feedbackUi'
                : feedbackType === 'other' ? 'feedbackOther' : 'feedbackBug');
          const title = `[${typeLabel}] ${feedbackText.trim().split('\n')[0].slice(0, 80)}`;
          const url = 'https://github.com/nxjwqwe/dsh-media-convert/issues/new'
            + `?title=${encodeURIComponent(title)}&body=${encodeURIComponent(feedbackBody())}`;
          if (typeof window !== 'undefined' && typeof window.open === 'function') {
            window.open(url, '_blank', 'noopener');
          }
        };
        const copyFeedback = async () => {
          if (!feedbackText.trim()) { showNotice(tt('feedbackEmpty'), 'feedback'); return; }
          await copyPath(feedbackBody());
          setFeedbackCopied(true);
          setTimeout(() => setFeedbackCopied(false), 1800);
        };

        const renderFeedbackCard = () => h('section', { className: 'dmc-card dmc-block-c', 'data-guide': 'feedback' },
          h('h3', null, tt('feedbackTitle')),
          h('div', { className: 'dmc-muted' }, tt('feedbackPrivacy')),
          h('div', { className: 'dmc-actions', style: { marginTop: 9 } },
            h('button', {
              className: 'dmc-btn', type: 'button',
              onClick: () => setFeedbackOpen(!feedbackOpen),
            }, tt('feedbackWrite'))),
          feedbackOpen ? h('div', { style: { marginTop: 12 } },
            h('div', { className: 'dmc-field' },
              h('label', null, tt('feedbackType')),
              h('select', {
                className: 'dmc-select', value: feedbackType,
                onChange: (event) => setFeedbackType(event.target.value),
              },
              h('option', { value: 'bug' }, tt('feedbackBug')),
              h('option', { value: 'idea' }, tt('feedbackIdea')),
              h('option', { value: 'ui' }, tt('feedbackUi')),
              h('option', { value: 'other' }, tt('feedbackOther')))),
            h('div', { className: 'dmc-field' },
              h('label', null, tt('feedbackText')),
              h('textarea', {
                className: 'dmc-textarea', value: feedbackText,
                placeholder: tt('feedbackPlaceholder'),
                onChange: (event) => { setFeedbackText(event.target.value); clearNotice('feedback'); },
              }),
              noticeAt('feedback')),
            h('label', { className: 'dmc-check' },
              h('input', {
                type: 'checkbox', checked: feedbackIncludeEnv,
                onChange: (event) => setFeedbackIncludeEnv(event.target.checked),
              }),
              tt('feedbackIncludeEnv')),
            h('div', { className: 'dmc-actions' },
              h('button', {
                className: 'dmc-btn', type: 'button',
                disabled: !feedbackText.trim(), onClick: copyFeedback,
              }, feedbackCopied ? tt('feedbackCopied') : tt('feedbackCopy')),
              h('button', {
                className: 'dmc-btn dmc-btn-primary', type: 'button',
                disabled: !feedbackText.trim(), onClick: submitFeedback,
              }, tt('feedbackSubmit'))))
            : null);

        const dropHandlers = () => ({
          onDragOver: (event) => { event.preventDefault(); setDragOver(true); },
          onDragLeave: () => setDragOver(false),
          onDrop: (event) => {
            event.preventDefault();
            setDragOver(false);
            addFiles(event.dataTransfer && event.dataTransfer.files);
          },
        });

        const renderScreenAdd = () => h('div', null,
          h('div', { className: 'dmc-actions', style: { justifyContent: 'flex-end', marginBottom: 10 } },
            h('button', { className: 'dmc-btn', type: 'button', onClick: openGuide },
              tt('guideReplay'))),
          h('div', { className: 'dmc-toprow' }, renderEnvCard(), renderFeedbackCard()),
          h('section', { className: 'dmc-card dmc-block-a' },
            h('div', {
              className: `dmc-drop${dragOver ? ' is-over' : ''}`,
              'data-guide': 'drop',
              ...dropHandlers(),
            },
            h('div', { className: 'dmc-drop-big' }, tt('dropBig')),
            h('button', {
              className: 'dmc-btn dmc-btn-primary', type: 'button',
              disabled: probing,
              onClick: () => fileInputRef.current && fileInputRef.current.click(),
            }, tt('dropOr')),
            h('div', { className: 'dmc-muted', style: { marginTop: 12 } },
              probing ? tt('probing') : tt('dropHint'))),
            h('div', { className: 'dmc-manual' },
              h('input', {
                className: 'dmc-input', value: manualPath,
                placeholder: tt('manualPlaceholder'),
                onChange: (event) => setManualPath(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Enter') addManualPath(); },
              }),
              h('button', {
                className: 'dmc-btn', type: 'button', disabled: probing,
                onClick: addManualPath,
              }, tt('addPath'))),
            h('label', { className: 'dmc-check' },
              h('input', {
                type: 'checkbox', checked: recursive,
                onChange: (event) => setRecursive(event.target.checked),
              }),
              tt('recursive')),
            h('p', { className: 'dmc-muted' }, tt('safetyNote')),
            noticeAt('queue'),
            viewFiles.length ? h('div', { className: 'dmc-selected' },
              h('div', { className: 'dmc-selected-head' },
                h('strong', null, tt('selectedFiles', { count: viewFiles.length })),
                h('span', { className: 'dmc-actions' },
                  h('span', { className: 'dmc-muted' }, tt('keepAdding')),
                  h('button', { className: 'dmc-btn', type: 'button', onClick: clearFiles }, tt('clear')))),
              viewFiles.map((file) => h('div', { className: 'dmc-selected-item', key: file.input },
                h('span', null,
                  h('span', { className: 'dmc-file-name' }, file.name),
                  !file.canConvert && file.reason
                    ? h('div', { className: 'dmc-selected-reason' }, file.reason)
                    : null),
                h('span', { className: 'dmc-actions' },
                  h('span', {
                    className: `dmc-tag${file.canConvert ? '' : ' dmc-tag-bad'}`,
                  }, file.status === 'document' ? tt('docUnsupported')
                    : file.canConvert ? tt('canConvert') : tt('cannotConvert')),
                  h('button', {
                    className: 'dmc-btn', type: 'button',
                    onClick: () => removeFile(file.input),
                  }, tt('removeFile'))))))
              : null));

        const infoCells = (file) => {
          const probe = file.probe || {};
          const cells = [[tt('infoType'), kindLabel(file.kind)]];
          // Only fields that apply to this kind (v0.14.7): an image has
          // no duration/fps/audio fields, audio has no resolution/fps.
          const isImage = file.kind === 'image';
          const isAudio = file.kind === 'audio';
          if (probe.videoCodec && !isAudio) cells.push([tt(isImage ? 'infoCodec' : 'infoVideoCodec'), probe.videoCodec]);
          if (probe.audioCodec && !isImage) cells.push([tt('infoAudioCodec'), probe.audioCodec]);
          if (!isAudio && probe.width && probe.height) cells.push([tt('infoResolution'), `${probe.width}×${probe.height}`]);
          if (!isImage && !isAudio && probe.fps) cells.push([tt('infoFps'), `${probe.fps} fps`]);
          if (!isImage && probe.sampleRate) cells.push([tt('infoSampleRate'), `${(probe.sampleRate / 1000).toFixed(1)} kHz`]);
          if (!isImage && probe.channels) cells.push([tt('infoChannels'), String(probe.channels)]);
          if (!isImage && probe.durationSec) cells.push([tt('infoDuration'), formatDuration(probe.durationSec)]);
          if (!isImage && !isAudio && probe.subtitleCount) cells.push([tt('infoSubtitles'), String(probe.subtitleCount)]);
          if (probe.formatName) cells.push([tt('infoFormat'), probe.formatName]);
          cells.push([tt('infoSize'), formatBytes(file.sizeBytes, tt)]);
          cells.push([tt('infoIntegrity'), file.canConvert ? tt('integrityOk') : tt('cannotConvert')]);
          return cells;
        };

        // Screen 2 (user's hand sketch): file boxes all on the left in
        // a column, each file extends right as one long bar filling the
        // width. Info items flow horizontally and wrap to a second row
        // when they do not fit (no sideways scrolling). Everything
        // expanded at once, no folding.
        const renderScreenInfo = () => h('div', { ...dropHandlers() },
          h('div', { className: 'dmc-actions', style: { marginBottom: 12 } },
            h('button', {
              className: 'dmc-btn', type: 'button', disabled: probing,
              'data-guide': 'continue-add',
              onClick: () => setScreen(0),
            }, tt('continueAdd')),
            viewFiles.length ? h('button', {
              className: 'dmc-btn', type: 'button', onClick: clearFiles,
            }, tt('clear')) : null),
          noticeAt('queue'),
          probing ? h('p', { className: 'dmc-muted' }, tt('probing')) : null,
          viewFiles.some((file) => file.degraded)
            ? h('p', { className: 'dmc-warn' }, tt('degradedProbe')) : null,
          h('div', { className: 'dmc-info-rows', 'data-guide': 'info-rows' }, viewFiles.map((file) => h('div', {
            className: 'dmc-info-row', key: file.input,
          },
          h('div', { className: 'dmc-info-file', title: file.input },
            h('div', { className: 'dmc-file-name' }, file.name),
            h('div', { className: 'dmc-muted' },
              `${kindLabel(file.kind)} · ${formatBytes(file.sizeBytes, tt)}`),
            h('span', {
              className: `dmc-tag${file.canConvert ? '' : ' dmc-tag-bad'}`,
            }, file.status === 'document' ? tt('docUnsupported')
              : file.canConvert ? tt('canConvert') : tt('cannotConvert')),
            h('div', { className: 'dmc-info-remove' },
              h('button', {
                className: 'dmc-btn', type: 'button',
                onClick: () => removeFile(file.input),
              }, tt('removeFile')))),
          h('div', { className: 'dmc-info-bar' },
            infoCells(file).map(([label, value]) => h('div', {
              className: 'dmc-info-cell', key: label,
            }, h('span', null, label), value)),
            file.reason ? h('div', { className: 'dmc-info-cell dmc-info-reason dmc-warn' },
              `${file.name}：${file.reason}`) : null)))));

        const pathPicker = (field, labelKey, accept, directory, onPicked) => h('span', { className: 'dmc-actions' },
          h('button', {
            className: 'dmc-btn', type: 'button',
            disabled: !bridge,
            title: bridge ? '' : tt('pickerNoBridge'),
            onClick: () => {
              const input = pickerRefs.current[field];
              if (input) input.click();
            },
          }, tt(labelKey)),
          h('input', {
            type: 'file',
            accept: accept || undefined,
            webkitdirectory: directory ? '' : undefined,
            style: { display: 'none' },
            ref: (node) => { pickerRefs.current[field] = node; },
            onChange: (event) => {
              const picked = Array.from(event.target.files || []);
              event.target.value = '';
              if (!picked.length) return;
              if (directory) {
                const first = picked[0];
                const resolved = pathForFile(first);
                const relative = first.webkitRelativePath || '';
                if (resolved.path && relative) {
                  const suffix = relative.split('/').slice(1).join('/');
                  const dir = suffix && resolved.path.endsWith(suffix)
                    ? resolved.path.slice(0, resolved.path.length - suffix.length).replace(/[\\/]+$/, '')
                    : resolved.path;
                  onPicked(dir);
                  return;
                }
                showNotice(tt('pickerNoPath'), 'advanced');
                return;
              }
              const resolved = pathForFile(picked[0]);
              if (resolved.path) onPicked(resolved.path);
              else showNotice(tt('pickerNoPath'), 'advanced');
            },
          }));

        const advancedPathField = (file, field, labelKey, accept) => {
          const own = settingsOf(file);
          const advanced = own.advanced || emptyAdvanced();
          return h('div', { className: 'dmc-field' },
            h('label', null, tt(labelKey)),
            h('div', { className: 'dmc-manual', style: { marginTop: 0 } },
              h('input', {
                className: 'dmc-input', value: advanced[field] || '',
                onChange: (event) => updateAdvanced(file.input, field, event.target.value),
              }),
              pathPicker(field, 'chooseFile', accept, false,
                (picked) => updateAdvanced(file.input, field, picked))));
        };

        const advancedTextField = (file, field, labelKey) => {
          const advanced = settingsOf(file).advanced || emptyAdvanced();
          return h('div', { className: 'dmc-field' },
            h('label', null, tt(labelKey)),
            h('input', {
              className: 'dmc-input', value: advanced[field] || '',
              onChange: (event) => updateAdvanced(file.input, field, event.target.value),
            }));
        };

        const advancedSelectField = (file, field, labelKey, options) => {
          const advanced = settingsOf(file).advanced || emptyAdvanced();
          return h('div', { className: 'dmc-field' },
            h('label', null, tt(labelKey)),
            h('select', {
              className: 'dmc-select', value: advanced[field],
              onChange: (event) => updateAdvanced(file.input, field, event.target.value),
            }, options.map(([value, text]) => h('option', { key: value, value }, text))));
        };

        // Advanced groups collapse in place (v0.15.2): a native
        // <details> toggle event bubbles, so without stopping it the
        // inner group's collapse reached the outer 高级设置 handler
        // with open=false and closed the whole advanced section,
        // jumping back to its top. Each group keeps independent
        // controlled state; collapsing anchors scroll to that
        // group's own header, other groups keep their state.
        const toggleAdvancedGroup = (group) => (event) => {
          event.stopPropagation();
          if (event.target !== event.currentTarget) return;
          const open = event.currentTarget.open;
          setAdvancedGroupsOpen((previous) => ({ ...previous, [group]: open }));
          if (!open) {
            const summary = event.currentTarget.querySelector('summary');
            if (summary && summary.scrollIntoView) {
              summary.scrollIntoView({ block: 'nearest' });
            }
          }
        };

        const renderAdvanced = (file) => {
          const advanced = settingsOf(file).advanced || emptyAdvanced();
          const positions = [
            ['top-left', 'posTopLeft'], ['top', 'posTop'], ['top-right', 'posTopRight'],
            ['left', 'posLeft'], ['center', 'posCenter'], ['right', 'posRight'],
            ['bottom-left', 'posBottomLeft'], ['bottom', 'posBottom'], ['bottom-right', 'posBottomRight'],
          ].map(([value, labelKey]) => [value, tt(labelKey)]);
          return h('details', {
            className: 'dmc-details',
            'data-guide': 'advanced',
            open: advancedOpen,
            onToggle: (event) => {
              event.stopPropagation();
              if (event.target === event.currentTarget) {
                setAdvancedOpen(event.currentTarget.open);
              }
            },
          },
          h('summary', null, tt('advancedTitle')),
          h('div', { className: 'dmc-advanced-body' },
            noticeAt('advanced'),
            h('details', {
              className: 'dmc-advanced-group', 'data-advanced-group': 'edit',
              open: advancedGroupsOpen.edit,
              onToggle: toggleAdvancedGroup('edit'),
            },
              h('summary', null, tt('editTitle')),
              h('div', { className: 'dmc-advanced-body' },
                h('div', { className: 'dmc-fields' },
                  advancedSelectField(file, 'trimMode', 'trimMode', [
                    ['none', tt('trimNone')], ['duration', tt('trimByDuration')], ['end', tt('trimByEnd')],
                  ]),
                  advancedTextField(file, 'trimStart', 'trimStart'),
                  advanced.trimMode === 'duration'
                    ? advancedTextField(file, 'trimDuration', 'trimDuration') : null,
                  advanced.trimMode === 'end'
                    ? advancedTextField(file, 'trimEnd', 'trimEnd') : null,
                  advancedSelectField(file, 'resizeMode', 'resizeMode', [
                    ['none', tt('resizeNone')], ['box', tt('resizeBox')], ['scale', tt('resizeScale')],
                  ]),
                  advanced.resizeMode === 'box' ? advancedTextField(file, 'width', 'width') : null,
                  advanced.resizeMode === 'box' ? advancedTextField(file, 'height', 'height') : null,
                  advanced.resizeMode === 'scale' ? advancedTextField(file, 'scale', 'scale') : null,
                  advancedSelectField(file, 'rotate', 'rotate', [
                    ['0', tt('rotateNone')], ['90', '90°'], ['180', '180°'], ['270', '270°'],
                  ]),
                  advancedTextField(file, 'fps', 'fps')))),
            h('details', {
              className: 'dmc-advanced-group', 'data-advanced-group': 'watermark',
              open: advancedGroupsOpen.watermark,
              onToggle: toggleAdvancedGroup('watermark'),
            },
              h('summary', null, tt('watermarkTitle')),
              h('div', { className: 'dmc-advanced-body' },
                h('div', { className: 'dmc-fields' },
                  advancedTextField(file, 'watermarkText', 'watermarkText'),
                  advancedSelectField(file, 'watermarkPosition', 'watermarkPosition', positions),
                  advancedTextField(file, 'watermarkOpacity', 'watermarkOpacity'),
                  advancedTextField(file, 'watermarkFontSize', 'watermarkFontSize'),
                  advancedTextField(file, 'watermarkColor', 'watermarkColor'),
                  advancedTextField(file, 'watermarkScale', 'watermarkScale')),
                advancedPathField(file, 'watermarkImage', 'watermarkImage',
                  '.png,.jpg,.jpeg,.webp,.gif,.bmp,.tiff,.tif,.avif,.heic,.heif'),
                advancedPathField(file, 'fontFile', 'fontFile', '.ttf,.otf,.ttc'))),
            h('details', {
              className: 'dmc-advanced-group', 'data-advanced-group': 'subtitle',
              open: advancedGroupsOpen.subtitle,
              onToggle: toggleAdvancedGroup('subtitle'),
            },
              h('summary', null, tt('subtitleTitle')),
              h('div', { className: 'dmc-advanced-body' },
                advancedPathField(file, 'subtitleFile', 'subtitleFile', '.srt,.ass,.ssa'),
                h('div', { className: 'dmc-fields' },
                  advancedTextField(file, 'subtitleTrack', 'subtitleTrack')))),
            h('details', {
              className: 'dmc-advanced-group', 'data-advanced-group': 'metadata',
              open: advancedGroupsOpen.metadata,
              onToggle: toggleAdvancedGroup('metadata'),
            },
              h('summary', null, tt('metadataTitle')),
              h('div', { className: 'dmc-advanced-body' },
                h('div', { className: 'dmc-fields' },
                  advancedTextField(file, 'metadataTitle', 'metadataFieldTitle'),
                  advancedTextField(file, 'metadataArtist', 'metadataArtist'),
                  advancedTextField(file, 'metadataAlbum', 'metadataAlbum'),
                  advancedTextField(file, 'metadataComment', 'metadataComment'),
                  advancedTextField(file, 'metadataDate', 'metadataDate')),
                h('label', { className: 'dmc-check' },
                  h('input', {
                    type: 'checkbox', checked: Boolean(advanced.clearMetadata),
                    onChange: (event) => updateAdvanced(file.input, 'clearMetadata', event.target.checked),
                  }),
                  tt('clearMetadata')))),
            h('div', { className: 'dmc-actions', style: { marginTop: 10 } },
              h('button', {
                className: 'dmc-btn', type: 'button',
                onClick: () => updateSettings(file.input, { advanced: emptyAdvanced() }),
              }, tt('clearAdvanced')))));
        };

        const renderScreenSettings = () => {
          if (!viewSelectedFile) return h('p', { className: 'dmc-warn' }, tt('needConvertible'));
          const file = viewSelectedFile;
          const own = settingsOf(file);
          const probe = file.probe || {};
          const infoLine = [
            kindLabel(file.kind),
            probe.videoCodec && probe.audioCodec
              ? `${probe.videoCodec} + ${probe.audioCodec}`
              : (probe.videoCodec || probe.audioCodec || ''),
            probe.width && probe.height ? `${probe.width}×${probe.height}` : '',
            formatBytes(file.sizeBytes, tt),
          ].filter(Boolean).join(' · ');
          return h('div', { className: 'dmc-settings-grid' },
            h('section', { className: 'dmc-card dmc-block-d', 'data-guide': 'file-list' },
              h('h3', null, tt('filesTitle')),
              viewConvertible.map((item) => {
                const itemSettings = settingsOf(item);
                return h('button', {
                  key: item.input, type: 'button',
                  className: `dmc-pick${item.input === file.input ? ' is-on' : ''}`,
                  onClick: () => { setSelectedPath(item.input); clearNotice(); },
                },
                h('span', { className: 'dmc-file-name' }, item.name),
                h('div', { className: 'dmc-muted' }, tt('summaryLine', {
                  kind: kindLabel(item.kind),
                  target: itemSettings.target,
                  quality: itemSettings.tiers.map(qualityLabel).join('/'),
                })));
              }),
              viewSkipped.map((item) => h('p', {
                className: 'dmc-muted', key: item.input,
              }, tt('skippedNote', { name: item.name }))),
              h('div', { className: 'dmc-field', style: { marginTop: 14 } },
                h('label', null, tt('hardware')),
                h('div', { className: 'dmc-segmented' },
                  [['auto', 'hardwareAuto'], ['off', 'hardwareOff'], ['on', 'hardwareOn']]
                    .map(([value, labelKey]) => h('button', {
                      key: value, type: 'button',
                      className: `dmc-btn${hardwareAcceleration === value ? ' is-active' : ''}`,
                      onClick: () => { setHardwareAcceleration(value); invalidatePlan(); },
                    }, tt(labelKey))))),
              h('div', { className: 'dmc-field' },
                h('label', null, tt('concurrency')),
                h('div', { className: 'dmc-segmented' },
                  [['auto', 'concurrencyAuto'], ['all', 'concurrencyAll'], ['custom', 'concurrencyCustom']]
                    .map(([value, labelKey]) => h('button', {
                      key: value, type: 'button',
                      className: `dmc-btn${concurrency === value ? ' is-active' : ''}`,
                      onClick: () => { setConcurrency(value); invalidatePlan(); clearNotice('concurrency'); },
                    }, tt(labelKey)))),
                concurrency === 'custom' ? h('input', {
                  className: 'dmc-input dmc-concurrency-input', style: { marginTop: 8 },
                  value: concurrencyInput, inputMode: 'numeric',
                  onChange: (event) => {
                    setConcurrencyInput(event.target.value);
                    invalidatePlan();
                    clearNotice('concurrency');
                  },
                }) : null,
                h('p', { className: 'dmc-muted' },
                  concurrency === 'all' ? tt('concurrencyAllNote')
                    : concurrency === 'custom' ? tt('concurrencyCustomNote') : ''),
                noticeAt('concurrency'))),
            h('section', { className: 'dmc-card dmc-block-a' },
              h('h3', null, tt('settingsOf', { name: file.name })),
              h('p', { className: 'dmc-muted', style: { marginTop: 0 } }, infoLine),
              h('div', { className: 'dmc-field', 'data-guide': 'format' },
                h('label', null, tt('targetFormat')),
                h('div', { className: 'dmc-chips' },
                  (file.targets || []).map((target) => h('button', {
                    key: target, type: 'button',
                    className: `dmc-format-chip${own.target === target ? ' is-on' : ''}`,
                    onClick: () => updateSettings(file.input, { target }),
                  }, target)))),
              h('div', { className: 'dmc-field', 'data-guide': 'quality' },
                h('label', null, tt('quality')),
                h('div', { className: 'dmc-segmented' },
                  ['high', 'balanced', 'small'].map((tier) => h('button', {
                    key: tier, type: 'button',
                    className: `dmc-btn${own.tiers.includes(tier) ? ' is-active' : ''}`,
                    onClick: () => {
                      const tiers = own.tiers.includes(tier)
                        ? own.tiers.filter((item) => item !== tier)
                        : ['high', 'balanced', 'small'].filter(
                            (item) => item === tier || own.tiers.includes(item));
                      if (!tiers.length) { showNotice(tt('qualityAtLeastOne'), 'quality'); return; }
                      clearNotice('quality');
                      updateSettings(file.input, { tiers });
                    },
                  }, qualityLabel(tier)))),
                noticeAt('quality')),
              h('div', { className: 'dmc-fields', 'data-guide': 'output' },
                h('div', { className: 'dmc-field' },
                  h('label', null, tt('outputName')),
                  h('input', {
                    className: 'dmc-input', value: own.outputName,
                    placeholder: stemOf(file.name),
                    onChange: (event) => updateSettings(file.input, { outputName: event.target.value }),
                  }),
                  h('p', { className: 'dmc-muted' }, tt('outputNameHint'))),
                h('div', { className: 'dmc-field' },
                  h('label', null, tt('outputLocation')),
                  h('div', { className: 'dmc-manual', style: { marginTop: 0 } },
                    h('input', {
                      className: 'dmc-input', value: own.outputDir,
                      placeholder: tt('outputPlaceholder'),
                      onChange: (event) => updateSettings(file.input, { outputDir: event.target.value }),
                    }),
                    pathPicker('outputDir', 'chooseFolder', '', true,
                      (picked) => updateSettings(file.input, { outputDir: picked }))),
                  h('p', { className: 'dmc-muted' }, tt('outputLocationHint')))),
              renderAdvanced(file),
              h('div', { className: 'dmc-actions', style: { marginTop: 12 }, 'data-guide': 'unify' },
                unifySnapshot
                  ? h('button', {
                      className: 'dmc-btn', type: 'button',
                      onClick: cancelUnify,
                    }, tt('unifyCancel'))
                  : h('button', {
                      className: 'dmc-btn', type: 'button',
                      onClick: () => unifyFrom(file),
                    }, tt('unify'))),
              noticeAt('unify')));
        };

        const renderScreenConfirm = () => {
          const planItems = plan.data && Array.isArray(plan.data.items) ? plan.data.items : [];
          const outputOf = (file) => {
            const items = planItems.filter((item) => item.input === file.input && item.output);
            return items.map((item) => basename(item.output)).join(' / ');
          };
          return h('section', { className: 'dmc-card dmc-block-a', 'data-guide': 'confirm' },
            h('table', { className: 'dmc-table' },
              h('tbody', null,
                viewConvertible.map((file) => {
                  const own = settingsOf(file);
                  return h('tr', { key: file.input },
                    h('td', null, file.name),
                    h('td', null, `→ ${own.target}`),
                    h('td', null, own.tiers.map(qualityLabel).join('/')),
                    h('td', { className: 'dmc-muted' },
                      outputOf(file) || own.outputDir || tt('outputLocationHint')));
                }),
                viewSkipped.map((file) => h('tr', { key: file.input },
                  h('td', null, file.name),
                  h('td', { className: 'dmc-muted', colSpan: 3 },
                    file.reason || tt('confirmSkipped')))))),
            plan.status === 'loading'
              ? h('p', { className: 'dmc-muted' }, tt('planRunning'))
              : plan.status === 'failed'
                ? h('p', { className: 'dmc-bad' }, tt('planFailed', { message: plan.error }))
                : plan.data
                  ? h('div', null,
                      h('p', { className: 'dmc-muted' }, tt('planSummary', {
                        inputCount: plan.data.inputCount,
                        total: plan.data.total,
                        expectedOutputs: plan.data.expectedOutputs,
                        ready: plan.data.ready,
                        skipped: plan.data.skipped + viewSkipped.length,
                        missing: plan.data.missing,
                        failed: plan.data.failed,
                      })),
                      plan.data.note ? h('p', { className: 'dmc-warn' }, plan.data.note) : null,
                      h('details', { className: 'dmc-details' },
                        h('summary', null, tt('planFoldSummary', { total: planItems.length })),
                        h('ul', { className: 'dmc-list', style: { marginTop: 10 } },
                          planItems.map((item, index) => h('li', {
                            className: 'dmc-result-item', key: `${item.input}-${index}`,
                          },
                          h('div', { className: 'dmc-file-name' }, basename(item.input)),
                          h('div', { className: 'dmc-muted' },
                            `${tt(item.status === 'ready' ? 'statusReady'
                              : item.status === 'missing' ? 'statusMissing'
                                : item.status === 'failed' ? 'statusFailed' : 'statusSkipped')}`
                            + `${item.target ? ` · → ${item.target}` : ''}`
                            + `${item.method ? ` · ${tt(item.method === 'copy' ? 'methodCopy' : item.method === 'extract' ? 'methodExtract' : 'methodReencode')}` : ''}`),
                          item.output ? h('div', { className: 'dmc-mono' }, item.output) : null,
                          item.edits ? h('div', { className: 'dmc-muted' }, item.edits) : null,
                          item.reason ? h('div', { className: 'dmc-warn' }, item.reason) : null)))))
                  : null,
            ffmpegMissing ? h('p', { className: 'dmc-warn' }, tt('ffmpegMissing')) : null,
            noticeAt('action'),
            h('div', { className: 'dmc-actions', style: { marginTop: 12 } },
              h('button', {
                className: 'dmc-btn', type: 'button',
                disabled: plan.status === 'loading',
                onClick: runPlan,
              }, tt('plan')),
              h('button', {
                className: 'dmc-btn dmc-btn-primary', type: 'button',
                'data-guide': 'start',
                disabled: starting || ffmpegMissing || !viewConvertible.length
                  || plan.status === 'loading'
                  || (plan.data && plan.data.ready === 0),
                onClick: startConversion,
              }, starting ? tt('starting') : jobActive ? tt('addToQueue') : tt('startHere'))));
        };

        const entryStatusLabel = (state) => tt(
          state === 'converted' ? 'entryConverted'
            : state === 'copied' ? 'entryCopied'
              : state === 'running' ? 'entryRunning'
                : state === 'skipped' ? 'entrySkipped'
                  : state === 'failed' ? 'entryFailed'
                    : state === 'cancelled' ? 'entryCancelled' : 'entryQueued');
        const jobStatusLabel = (snapshot) => {
          if (!snapshot) return '';
          if (snapshot.state === 'queued') {
            return snapshot.queuePosition > 0
              ? `${tt('jobQueued')} · ${tt('queuePosition', { position: snapshot.queuePosition })}`
              : tt('jobQueued');
          }
          if (snapshot.state === 'paused') return tt('jobPaused');
          if (snapshot.state === 'pausing') return tt('jobPausing');
          if (snapshot.state === 'done') return tt('jobDone');
          if (snapshot.state === 'cancelled') return tt('jobCancelled');
          if (snapshot.state === 'failed') return tt('jobFailed');
          return tt('jobRunning');
        };

        const renderScreenResults = () => {
          const snapshot = viewJob.data;
          const entries = snapshot && Array.isArray(snapshot.entries) ? snapshot.entries : [];
          const failedCount = entries.filter((entry) => entry.state === 'failed').length;
          return h('section', { className: 'dmc-card dmc-block-a', 'data-guide': 'progress' },
            viewJobs.length > 1 ? h('div', { style: { marginBottom: 12 } },
              h('strong', null, tt('queueTitleJobs')),
              h('ul', { className: 'dmc-list', style: { marginTop: 8 } },
                viewJobs.map((item) => h('li', { className: 'dmc-result-item', key: item.jobId },
                  h('div', { className: 'dmc-job-head' },
                    h('span', null, `${jobStatusLabel(item)} · ${item.percent || 0}%`),
                    h('button', {
                      className: 'dmc-btn', type: 'button',
                      onClick: () => {
                        jobIdRef.current = item.jobId;
                        setJob({ status: item.state, data: item, error: '' });
                      },
                    }, item.jobId === (snapshot && snapshot.jobId) ? tt('selectedJob') : tt('viewJob'))))))) : null,
            noticeAt('jobs'),
            viewJob.status === 'error' && !snapshot
              ? h('p', { className: 'dmc-bad' }, tt('jobError', { message: viewJob.error }))
              : snapshot
                ? h('div', null,
                    h('div', { className: 'dmc-job-head' },
                      h('strong', null, jobStatusLabel(snapshot)),
                      h('span', { className: 'dmc-percent' },
                        `${Math.max(0, Math.min(100, snapshot.percent || 0))}%`)),
                    progressBar(snapshot.percent),
                    h('p', { className: 'dmc-muted' },
                      `${tt('overallProgress', { percent: snapshot.percent || 0 })} · ${tt('jobSummary', snapshot)}`),
                    h('p', { className: 'dmc-muted' },
                      `${tt('elapsed', { seconds: ((snapshot.elapsedMs || 0) / 1000).toFixed(1) })}`
                      + `${remainingLabel(snapshot) ? ` · ${remainingLabel(snapshot)}` : ''}`),
                    snapshot.message ? h('p', null, snapshot.message) : null,
                    h('div', { className: 'dmc-actions', style: { margin: '10px 0' } },
                      snapshot.state === 'running' || snapshot.state === 'queued'
                        ? h('button', {
                            className: 'dmc-btn', type: 'button',
                            onClick: () => jobAction('pause', snapshot.jobId),
                          }, tt('pause')) : null,
                      snapshot.state === 'paused'
                        ? h('button', {
                            className: 'dmc-btn dmc-btn-primary', type: 'button',
                            onClick: () => jobAction('resume', snapshot.jobId),
                          }, tt('resume')) : null,
                      ['queued', 'running', 'pausing', 'paused'].includes(snapshot.state)
                        ? h('button', {
                            className: 'dmc-btn dmc-btn-danger', type: 'button',
                            onClick: () => jobAction('cancel', snapshot.jobId),
                          }, tt('cancel')) : null,
                      failedCount ? h('button', {
                        className: 'dmc-btn', type: 'button', onClick: retryFailed,
                      }, tt('retryFailed')) : null,
                      ['done', 'cancelled', 'failed'].includes(snapshot.state)
                        ? h('button', {
                            className: 'dmc-btn', type: 'button', onClick: clearResult,
                          }, tt('clearResult')) : null,
                      h('button', {
                        className: 'dmc-btn', type: 'button',
                        onClick: () => { clearFiles(); },
                      }, tt('convertAgain'))),
                    h('div', null, entries.map((entry, index) => {
                      const percent = entry.state === 'converted' || entry.state === 'copied'
                        ? 100 : Math.max(0, Math.min(100, entry.percent || 0));
                      return h('div', { className: 'dmc-result-item', key: `${entry.input}-${index}` },
                        h('div', { className: 'dmc-job-head' },
                          h('span', { className: 'dmc-file-name' },
                            `${basename(entry.input)}${entry.target ? ` → ${entry.target}` : ''}`),
                          h('span', { className: 'dmc-tag' }, `${percent}%`)),
                        progressBar(percent),
                        h('div', { className: 'dmc-muted' },
                          `${entryStatusLabel(entry.state)}`
                          + `${entry.bytesOut ? ` · ${formatBytes(entry.bytesOut, tt)}` : ''}`
                          + `${remainingLabel(entry) ? ` · ${remainingLabel(entry)}` : ''}`),
                        entry.output ? h('div', { className: 'dmc-actions', style: { marginTop: 6 } },
                          h('span', { className: 'dmc-mono' }, entry.output),
                          h('button', {
                            className: 'dmc-btn', type: 'button',
                            onClick: () => copyPath(entry.output),
                          }, copiedPath === entry.output ? tt('copied') : tt('copyPath'))) : null,
                        entry.verify ? h('div', { className: 'dmc-muted' }, entry.verify) : null,
                        entry.reason ? h('div', { className: 'dmc-warn' }, entry.reason) : null);
                    })))
                : h('p', { className: 'dmc-muted' }, tt('jobStarting')));
        };


        // ---- quick conversion mode (v0.15.0) ----
        // Single page over the same shared state: left drop area + file
        // cards with directly visible format chips (selected +
        // recommended by default, 更多格式 expands all); environment
        // card above the drop area and feedback card below the files,
        // both in the left column (v0.15.1, filling the empty-state
        // space), right quality /
        // output / advanced entry, fixed
        // bottom action bar. Recommended formats: image jpg, audio
        // mp3, video webm (defaults stay webp / mp3 / mp4).
        const RECOMMENDED_TARGET = { image: 'jpg', audio: 'mp3', video: 'webm' };
        const recommendedOf = (file) => {
          const targets = file.targets || [];
          if (targets.includes(RECOMMENDED_TARGET[file.kind])) return RECOMMENDED_TARGET[file.kind];
          return targets.find((target) => target !== settingsOf(file).target) || targets[0] || '';
        };
        const applyQuickQuality = (tier) => {
          setQuickQuality(tier);
          setSettings((previous) => {
            const next = { ...previous };
            for (const file of filesRef.current) {
              if (!file.canConvert) continue;
              next[file.input] = {
                ...(previous[file.input] || defaultSettings(file)), tiers: [tier],
              };
            }
            settingsRef.current = next;
            return next;
          });
          invalidatePlan();
        };
        const applyQuickOutputDir = (dir) => {
          setSettings((previous) => {
            const next = { ...previous };
            for (const file of filesRef.current) {
              if (!file.canConvert) continue;
              next[file.input] = {
                ...(previous[file.input] || defaultSettings(file)), outputDir: dir,
              };
            }
            settingsRef.current = next;
            return next;
          });
          invalidatePlan();
        };
        const renderQuick = () => {
          const readyCount = viewConvertible.length;
          const skippedCount = viewSkipped.length;
          const sharedTiers = readyCount
            && viewConvertible.every((file) => {
              const tiers = settingsOf(file).tiers;
              return tiers.length === 1
                && tiers[0] === settingsOf(viewConvertible[0]).tiers[0];
            })
            ? settingsOf(viewConvertible[0]).tiers[0] : null;
          const displayQuality = sharedTiers || quickQuality;
          const outputDirs = [...new Set(viewConvertible.map(
            (file) => settingsOf(file).outputDir || ''))];
          const sharedOutputDir = outputDirs.length === 1 ? outputDirs[0] : '';
          const snapshot = job.data;
          const bottomStatus = !viewFiles.length
            ? tt('quickEmpty')
            : probing ? tt('probing')
              : snapshot && ['queued', 'running', 'pausing', 'cancelling'].includes(snapshot.state)
                ? tt('quickRunning', { percent: snapshot.percent || 0 })
                : snapshot && snapshot.state === 'done' && !snapshot.failed
                  ? tt('quickDone')
                  : !readyCount ? tt('quickNoneReady')
                    : skippedCount
                      ? tt('quickSomeSkipped', { ready: readyCount, skipped: skippedCount })
                      : tt('quickAllReady');
          return h('div', null,
            h('div', { className: 'dmc-quick-grid' },
              h('div', { className: 'dmc-quick-col' },
                renderEnvCard(),
                h('section', { className: 'dmc-card dmc-block-a' },
                  h('div', {
                    className: `dmc-drop dmc-quick-drop${dragOver ? ' is-over' : ''}`,
                    'data-guide': 'quick-drop',
                    ...dropHandlers(),
                  },
                  h('div', { className: 'dmc-drop-big' }, tt('dropBig')),
                  h('button', {
                    className: 'dmc-btn dmc-btn-primary', type: 'button',
                    disabled: probing,
                    onClick: () => fileInputRef.current && fileInputRef.current.click(),
                  }, tt('dropOr')),
                  h('div', { className: 'dmc-muted', style: { marginTop: 12 } },
                    probing ? tt('probing') : tt('dropHint'))),
                  h('div', { className: 'dmc-manual' },
                    h('input', {
                      className: 'dmc-input', value: manualPath,
                      placeholder: tt('manualPlaceholder'),
                      onChange: (event) => setManualPath(event.target.value),
                      onKeyDown: (event) => { if (event.key === 'Enter') addManualPath(); },
                    }),
                    h('button', {
                      className: 'dmc-btn', type: 'button', disabled: probing,
                      onClick: addManualPath,
                    }, tt('addPath'))),
                  h('label', { className: 'dmc-check' },
                    h('input', {
                      type: 'checkbox', checked: recursive,
                      onChange: (event) => setRecursive(event.target.checked),
                    }),
                    tt('recursive')),
                  noticeAt('queue'),
                  viewFiles.length ? h('div', { className: 'dmc-actions', style: { margin: '6px 0 10px' } },
                    h('strong', null, tt('selectedFiles', { count: viewFiles.length })),
                    h('button', { className: 'dmc-btn', type: 'button', onClick: clearFiles }, tt('clear')))
                    : null,
                  viewFiles.map((file) => {
                    const own = settingsOf(file);
                    const recommended = file.canConvert ? recommendedOf(file) : '';
                    const open = Boolean(quickMoreOpen[file.input]);
                    const shown = open
                      ? (file.targets || [])
                      : [...new Set([own.target, recommended].filter(Boolean))]
                        .filter((target) => (file.targets || []).includes(target));
                    return h('div', { className: 'dmc-quick-file', key: file.input, 'data-guide': 'quick-file' },
                      h('div', { className: 'dmc-quick-file-head' },
                        h('span', null,
                          h('span', { className: 'dmc-file-name' }, file.name),
                          h('div', { className: 'dmc-muted' }, tt('quickIdentified', {
                            kind: kindLabel(file.kind),
                            size: formatBytes(file.sizeBytes, tt),
                          }))),
                        h('span', { className: 'dmc-actions' },
                          h('span', {
                            className: `dmc-tag${file.canConvert ? '' : ' dmc-tag-bad'}`,
                          }, file.status === 'document' ? tt('docUnsupported')
                            : file.canConvert ? tt('quickReady') : tt('cannotConvert')),
                          h('button', {
                            className: 'dmc-btn', type: 'button',
                            onClick: () => removeFile(file.input),
                          }, tt('removeFile')))),
                      file.reason
                        ? h('div', { className: 'dmc-selected-reason' }, file.reason) : null,
                      file.canConvert ? h('div', { className: 'dmc-chips', style: { marginTop: 11 } },
                        shown.map((target) => h('button', {
                          key: target, type: 'button',
                          className: `dmc-format-chip${own.target === target ? ' is-on'
                            : target === recommended ? ' is-rec' : ''}`,
                          onClick: () => updateSettings(file.input, { target }),
                        }, target === recommended && own.target !== target
                          ? `${target} · ${tt('quickRecommended')}` : target)),
                        (file.targets || []).length > shown.length || open
                          ? h('button', {
                              className: 'dmc-more-formats', type: 'button',
                              onClick: () => setQuickMoreOpen((previous) => ({
                                ...previous, [file.input]: !open,
                              })),
                            }, open ? tt('quickLess') : tt('quickMore'))
                          : null)
                        : null);
                  })),
                renderFeedbackCard()),
              h('div', { className: 'dmc-quick-col' },
                h('section', { className: 'dmc-card dmc-block-d' },
                  h('div', { className: 'dmc-actions', style: { justifyContent: 'flex-end', marginBottom: 10 } },
                    h('button', { className: 'dmc-btn', type: 'button', onClick: openGuide },
                      tt('guideReplay'))),
                  h('div', { className: 'dmc-field', 'data-guide': 'quick-quality' },
                    h('label', null, tt('quickQuality')),
                    h('div', { className: 'dmc-segmented' },
                      ['high', 'balanced', 'small'].map((tier) => h('button', {
                        key: tier, type: 'button',
                        className: `dmc-btn${displayQuality === tier ? ' is-active' : ''}`,
                        onClick: () => applyQuickQuality(tier),
                      }, qualityLabel(tier)))),
                    h('p', { className: 'dmc-muted' }, tt('quickQualityNote'))),
                  h('div', { className: 'dmc-field', 'data-guide': 'quick-output' },
                    h('label', null, tt('outputLocation')),
                    h('div', { className: 'dmc-manual', style: { marginTop: 0 } },
                      h('input', {
                        className: 'dmc-input', value: sharedOutputDir,
                        placeholder: outputDirs.length > 1
                          ? tt('quickMixedOutput') : tt('outputPlaceholder'),
                        onChange: (event) => applyQuickOutputDir(event.target.value),
                      }),
                      pathPicker('quickOutputDir', 'chooseFolder', '', true,
                        (picked) => applyQuickOutputDir(picked))),
                    h('p', { className: 'dmc-muted' }, tt('outputLocationHint'))),
                  h('div', { className: 'dmc-field', 'data-guide': 'quick-advanced' },
                    h('label', null, tt('advancedTitle')),
                    h('button', {
                      className: 'dmc-btn', type: 'button',
                      onClick: () => { chooseMode('full'); setScreen(2); },
                    }, tt('quickAdvancedGo')),
                    h('p', { className: 'dmc-muted' }, tt('quickAdvancedNote'))),
                  h('p', { className: 'dmc-muted' }, tt('safetyNote'))))),
            (job.data || jobs.length)
              ? h('div', { className: 'dmc-quick-results' }, renderScreenResults()) : null,
            h('div', { className: 'dmc-quick-bottom', 'data-guide': 'quick-bottom' },
              h('div', { className: 'dmc-quick-bottom-row' },
                h('span', { className: 'dmc-quick-count' },
                  tt('quickAdded', { count: viewFiles.length })),
                h('span', { className: 'dmc-quick-status' }, bottomStatus)),
              noticeAt('action'),
              ffmpegMissing ? h('p', { className: 'dmc-warn' }, tt('ffmpegMissing')) : null,
              h('button', {
                className: 'dmc-btn dmc-btn-primary dmc-quick-go', type: 'button',
                disabled: starting || probing || ffmpegMissing || !readyCount
                  || plan.status === 'loading',
                onClick: startQuick,
              }, starting || plan.status === 'loading' ? tt('starting') : tt('quickStartAll')),
              h('div', { className: 'dmc-quick-note' }, tt('quickIndependent'))));
        };

        const goNext = () => {
          clearNotice('pager');
          if (screen === 0) {
            if (!files.length) { showNotice(tt('needFiles'), 'pager'); return; }
            setScreen(1);
          } else if (screen === 1) {
            if (!convertible.length) { showNotice(tt('needConvertible'), 'pager'); return; }
            setScreen(2);
          } else if (screen === 2) {
            if (!validateSettings()) return;
            setScreen(3);
            runPlan();
          }
          // Screen 4 advances only via 开始转换. Screens 4 and 5 pager
          // button is 回到第一页 (navigation only: files, per-file
          // settings and running jobs are preserved).
        };

        const screens = [
          renderScreenAdd, renderScreenInfo, renderScreenSettings,
          renderScreenConfirm, renderScreenResults,
        ];

        const renderGuide = () => {
          if (!guideOpen) return null;
          const step = Math.max(0, Math.min(GUIDE_STEPS.length - 1, guideStep));
          const pad = 6;
          const hole = guideRect ? {
            top: guideRect.top - pad, left: guideRect.left - pad,
            width: guideRect.width + pad * 2, height: guideRect.height + pad * 2,
          } : null;
          const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
          const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
          const tipWidth = Math.min(320, vw - 24);
          let tipTop = 16;
          let tipLeft = Math.max(12, (vw - tipWidth) / 2);
          if (hole) {
            tipLeft = Math.max(12, Math.min(hole.left, vw - tipWidth - 12));
            tipTop = hole.top + hole.height + 14;
            if (tipTop + 190 > vh) tipTop = Math.max(12, hole.top - 204);
          }
          return h('div', { className: 'dmc-tour', 'aria-label': tt('guideTitle') },
            hole ? h('div', {
              className: 'dmc-tour-hole',
              style: {
                top: hole.top, left: hole.left, width: hole.width, height: hole.height,
              },
            }) : null,
            h('div', {
              className: 'dmc-tour-tip',
              style: { top: tipTop, left: tipLeft, width: tipWidth },
            },
            h('h3', null, `${tt('guideTitle')} · ${tt('guideStepNo', {
              page: step + 1, total: GUIDE_STEPS.length,
            })}`),
            h('p', { className: 'dmc-tour-body' }, tt(`guideTour${step + 1}`)),
            h('div', { className: 'dmc-tour-foot' },
              h('button', { className: 'dmc-btn', type: 'button', onClick: closeGuide },
                tt('guideSkip')),
              h('span', { className: 'dmc-actions' },
                h('button', {
                  className: 'dmc-btn', type: 'button', disabled: step === 0,
                  onClick: () => goGuideStep(step - 1),
                }, tt('prevPage')),
                step < GUIDE_STEPS.length - 1
                  ? h('button', {
                      className: 'dmc-btn dmc-btn-primary', type: 'button',
                      onClick: () => goGuideStep(step + 1),
                    }, tt('nextPage'))
                  : h('button', {
                      className: 'dmc-btn dmc-btn-primary', type: 'button',
                      onClick: closeGuide,
                    }, tt('guideStart'))))));
        };

        return h('main', {
          className: `dmc-root${themeMode === 'system' ? '' : ` dmc-theme-${themeMode}`}`,
          ref: rootRef,
        },
          h('div', { className: 'dmc-wrap' },
            h('div', { className: 'dmc-head' },
              h('span', { className: 'dmc-head-tools' },
                h('h1', { className: 'dmc-title' }, tt('title')),
                h('span', {
                  className: 'dmc-theme-switch', role: 'group',
                  'aria-label': tt('themeLabel'),
                }, ['system', 'light', 'dark'].map((mode) => h('button', {
                  key: mode, type: 'button',
                  className: `dmc-btn${themeMode === mode ? ' is-active' : ''}`,
                  'aria-pressed': themeMode === mode,
                  onClick: () => chooseTheme(mode),
                }, tt(mode === 'system' ? 'themeSystem' : mode === 'light' ? 'themeLight' : 'themeDark'))))),
              h('span', { className: 'dmc-head-tools' },
                h('span', {
                  className: 'dmc-mode-switch', role: 'group',
                  'aria-label': tt('modeLabel'), 'data-guide': 'mode-switch',
                }, ['quick', 'full'].map((value) => h('button', {
                  key: value, type: 'button',
                  className: `dmc-btn${mode === value ? ' is-active' : ''}`,
                  'aria-pressed': mode === value,
                  onClick: () => chooseMode(value),
                }, tt(value === 'quick' ? 'modeQuick' : 'modeFull')))),
                h('span', { className: 'dmc-badge' }, tt('panelBadge')))),
            h('input', {
              type: 'file', multiple: true, style: { display: 'none' },
              ref: fileInputRef,
              onChange: (event) => {
                addFiles(event.target.files);
                event.target.value = '';
              },
            }),
            mode === 'quick' ? renderQuick() : screens[screen](),
            mode === 'quick' ? null : noticeAt('pager'),
            mode === 'quick' ? null : h('div', { className: 'dmc-pager' },
              h('button', {
                className: 'dmc-btn', type: 'button', disabled: screen === 0,
                onClick: () => { clearNotice('pager'); setScreen(Math.max(0, screen - 1)); },
              }, tt('prevPage')),
              h('span', { className: 'dmc-pageno' }, tt('pageNo', { page: screen + 1 })),
              screen >= 3
                ? h('button', {
                    className: 'dmc-btn dmc-btn-primary', type: 'button',
                    'data-guide': 'pager-back-first',
                    onClick: backToFirstPage,
                  }, tt('backToFirst'))
                : h('button', {
                    className: 'dmc-btn dmc-btn-primary', type: 'button',
                    'data-guide': 'pager-next',
                    disabled: probing,
                    onClick: goNext,
                  }, tt('nextPage'))),
            renderGuide()));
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
