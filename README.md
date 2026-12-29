# dsh-media-convert

**Local batch media conversion and editing for DeepSeek Harness 0.4: images, audio and video with dry-run planning, stream-copy when possible, trim/resize/rotate/fps editing, text/image watermarks, burned and extracted subtitles, metadata write/clear, and verified outputs, plus a sidebar drag-and-drop panel with advanced settings, hardware encoding, a job queue with pause/resume, progress, cancel, and per-file results. Originals are never touched.**

**为 DeepSeek Harness 0.4 而生的本地格式转换插件：图片、音频、视频批量互转与编辑（裁剪、调尺寸、旋转、调帧率、水印、烧字幕/抽字幕、写/清元数据），转换前预检、能换封装就不重编码、转完自动验收，原文件不动。**

给 DeepSeek Harness（DSH）的**格式转换插件**：图片、音频、视频批量互转与编辑，全部在本机用 ffmpeg 完成，文件不出电脑。

- 兼容 **DSH 0.4** 线，已在 **DSH 0.4.0-rc.1 Windows 桌面版**（profile: `desktop`）真机验证
- **工具 + 拖拽面板（v0.7.4）**：agent 工具增至 8 个，新增暂停和续转；左侧栏「格式转换」面板可拖入文件/文件夹、点选目标格式、质量和硬件加速、展开高级设置（编辑/水印/字幕/元数据）、先预检或加入任务队列，并显示队列、真实进度、暂停/续转/取消和逐文件结果。面板接口走 DSH 0.4 的 `webServer` 路由鉴权（`auth: 'required'`），不用已移除的 `connection.requestRejection`。

## 它比普通转换强在哪

- **拖拽面板（v0.7.4）**：左侧栏点「格式转换」打开面板，拖入文件或文件夹后显示真实绝对路径（桌面版路径桥，零拷贝、零上传），可点选图片/音频/视频目标格式、画质优先/均衡/体积优先、硬件加速自动/关闭/强制、输出文件夹和是否包含子文件夹；高级设置折叠区可设置裁剪、调尺寸、旋转、帧率、文字/图片水印、烧字幕/抽字幕轨、写/清元数据。可先预检，也可开始转换；已有任务运行时点「加入队列」，任务逐批运行，可暂停、续转和取消。完成后逐项显示输出路径、编码器、体积、验收结果，可复制路径，失败项可只重试失败项。

- **水印+字幕+元数据（v0.4.0）**：文字水印（九宫格位置、字号、颜色、透明度，中文自动找系统字体，找不到人话报错并说明怎么指定 `fontFile`）和图片水印（位置、占画面宽度比例、透明度）；外部 srt/ass 字幕烧进视频；视频内嵌字幕轨抽成 srt（目标格式填 `srt`，`subtitleTrack` 选轨）；写入/清除标题、作者、专辑、备注、日期等元数据，只改元数据时尽量直接拷贝不重编码，验收会核对写入的字段。
- **硬件加速 + 任务队列（v0.7.0）**：环境检查会用一帧实测 NVIDIA NVENC、Intel Quick Sync、AMD AMF、Apple VideoToolbox 是否真的可用；自动模式有可用显卡编码器就用，转换中途失败自动退回软件编码并在结果里说明。后台任务跨批次排队逐批运行，可暂停和续转；暂停会停掉当前 ffmpeg 并清半成品，已完成文件保留，未完成文件续转时从头开始。
- **编辑四件套（v0.3.0）**：裁剪片段、调尺寸/分辨率、旋转、调帧率，参数可选、可组合，和转换同一条管线一次完成；有编辑时一律重新编码，产物验收会核对时长/尺寸/帧率。
- **能拷贝就不重编码**：先用 ffprobe 看编码，容器兼容（如 mkv 里的 H.264+AAC 转 mp4、视频抽 m4a）直接 stream copy，几秒完成且零画质损失；拷贝失败自动退回重新编码，并告诉你实际走的是哪条路。
- **先预检再动手**：`media_convert_plan` 先列清每个文件转成什么、输出到哪、哪些会跳过，不写任何文件。
- **输出验收**：每个结果都用 ffprobe 复查（能读、有流、时长对得上），验收不过不交付、清掉半成品。
- **绝不覆盖、绝不动原文件**：默认输出重名自动递增后缀 `(1)`、`(2)`、`(3)`…，已有产物也不会被覆盖；原文件永不修改或删除。
- **批量不怕单个失败**：一个文件坏了只报它自己，其余继续；最后给成功/拷贝/跳过/失败计数和体积变化。
- 路径带空格、中文都没问题（参数数组直传 ffmpeg，不拼 shell 命令）；取消任务会真正杀掉正在跑的 ffmpeg。

## 工具

| 工具 | 用途 |
|---|---|
| `media_convert_check` | 检查 ffmpeg/ffprobe、支持的目标格式和实测可用的硬件编码器；缺失时给安装提示（不自动下载） |
| `media_convert_plan` | 预检：展开文件/文件夹、分类、算输出路径、报告跳过与冲突，不写文件 |
| `media_convert` | 执行批量转换并等全部转完，返回逐文件结果（文件少时用） |
| `media_convert_start` | 把批量转换加入后台任务队列，立刻返回 jobId 和队列位置（文件多、视频大时用） |
| `media_convert_status` | 查询后台任务状态、队列位置、百分比、硬件加速、完成/失败计数和逐文件编码器 |
| `media_convert_pause` | 暂停后台任务：停掉当前 ffmpeg、清半成品，已完成文件保留 |
| `media_convert_resume` | 续转已暂停任务：重新进入队列，未完成文件从头开始 |
| `media_convert_cancel` | 取消后台任务：停掉正在跑的 ffmpeg，清半成品，未开始的不再转 |

## 支持的格式

| 类型 | 可转成 |
|---|---|
| 图片 | png / jpg / webp / gif / bmp / tiff / avif（动图也可转 mp4 / webm） |
| 音频 | mp3 / m4a / aac / wav / flac / ogg / opus / aiff |
| 视频 | mp4 / mov / mkv / webm / avi / flv / wmv / ts / gif，以及 mp3 / m4a / wav（抽音频）、srt（抽内嵌字幕轨） |

输入识别更宽：图片含 heic/heif/jfif/tga 等，音频含 wma/amr/ape 等，视频含 m4v/3gp/mpg/rmvb 等（实际能否解码取决于本机 ffmpeg，`media_convert_check` 会按编码器列出真正可用的目标格式）。

质量档位 `quality`：`high`（画质优先）/ `balanced`（默认）/ `small`（体积优先）；也可单独指定 `imageQuality`、`audioBitrateKbps`、`videoCrf`、`gifFps`、`gifWidth`。

## 前置条件：ffmpeg

插件调用你电脑上已有的 ffmpeg，不自带、不下载。先确认：

```powershell
ffmpeg -version
ffprobe -version
```

没有的话，Windows 任选一种装好后**重启 DSH**：

```powershell
winget install Gyan.FFmpeg
```

或从 gyan.dev 下载后把 `bin` 目录加入 PATH，或把 `ffmpeg.exe`/`ffprobe.exe` 放到 `C:\ffmpeg\bin`。插件还会自动找：环境变量 `FFMPEG_PATH`、`~/.dsh/tools/ffmpeg/bin`（DSH 桌面版自带位置）、`C:\ffmpeg\bin`、imageio-ffmpeg 的常见位置和 PATH。

## 安装（Windows 桌面版）

**市场 / npm 安装（发布到 npm 后）：**

```powershell
dsh plugin --profile desktop add dsh-media-convert
```

装好后完全退出并重开 DSH 桌面端。

**本地 tgz 安装：**先完全退出 DSH 桌面端（不是只关窗口），然后二选一：

**方式 A：插件页安装（推荐）**

1. 打开 DSH 桌面端，左侧栏点「插件」→「添加插件」。
2. 粘贴 `dsh-media-convert-0.7.4.tgz` 的完整路径（不带引号），确认包名 `dsh-media-convert`、版本 `0.7.4` 后安装。
3. 启用后重启桌面端。

**方式 B：命令行**

```powershell
dsh plugin --profile desktop add "$env:USERPROFILE\Downloads\dsh-media-convert-0.7.4.tgz"
```

路径换成你实际保存的位置。如果 `dsh` 不在 PATH 里，用桌面端自带的 CLI（安装目录 `resources\runtime\cli\bin\dsh.cmd`），不要用 npm 全局装的 dsh，它改不到桌面版的 profile。也可以把解压后的插件文件夹路径直接 add 进去（本地目录安装，改代码后重启即生效）。

装好后完全退出并重开 DSH：左侧栏应出现「格式转换」入口，点开后应显示环境检查和拖放区。再新开一个会话，对 agent 说「检查一下格式转换环境」，它应调用 `media_convert_check` 并报告 ffmpeg 状态。

## 拖拽面板（v0.7.4）

1. 完全退出并重开 DSH，点左侧栏「格式转换」。
2. 面板顶部显示 ffmpeg/ffprobe 版本、水印/烧字幕支持和桌面拖放路径桥状态；展开「环境与路径桥详情」可看完整路径与可转格式。
3. 从资源管理器拖入文件或文件夹，队列里显示完整真实路径；也可点击选择文件，或粘贴本机完整路径。
4. 分别选择图片、音频、视频目标格式，再选质量档位和硬件加速（默认自动）；输出文件夹留空时输出到源文件旁边的 `converted` 文件夹。环境区会显示实测可用的硬件编码器，或说明自动模式将用软件编码。
5. 需要时展开「高级设置」：编辑组可裁剪、按宽高或倍数调尺寸、旋转、改帧率；水印组可填文字水印或图片水印路径，并选九宫格位置、透明度、字号、颜色、图片大小和字体文件；字幕组可填 .srt/.ass 路径烧字幕，或把视频目标选成 srt 后选字幕轨抽取；元数据组可写标题/作者/专辑/备注/日期，或先清除原有元数据。高级设置整批共用，不用就保持空白；只编辑不换格式时，把目标格式选成和源文件相同。
6. 点「先预检」可先看可转换/跳过/缺失/失败数量、每个文件的输出路径、直接拷贝/重新编码，以及将应用或忽略的高级设置；点「开始转换」则启动后台任务。已有任务运行时按钮会变成「加入队列」，可以继续准备下一批。
7. 任务队列区显示每一批的状态、队列位置、整体百分比和硬件加速；每批可查看、暂停、续转或取消。暂停会停掉当前 ffmpeg 并清掉半成品，已完成文件保留，未完成文件续转时从头开始；暂停期间其他排队任务可以继续。完成后逐项显示输出路径、编码器、体积和验收结果，可复制输出路径；有失败项时可点「只重试失败项」。
8. 面板和对话工具共用同一个任务队列，同一时间只跑一批，避免多批同时抢 CPU；每批内部固定同时转换 2 个文件。重新打开面板会恢复最近的面板任务队列。任务记录只在内存里，DSH 重启后队列和进度记录消失，但已转好的文件还在输出文件夹里。

普通浏览器没有桌面路径桥，拖入文件拿不到真实路径；这时可把完整路径粘贴到面板输入框再预检或转换。图片水印、字幕文件和字体文件在面板里填完整路径。

## 用法示例

直接用自然语言即可：

- 「把 `D:\照片` 里所有图片转成 webp，输出到 `D:\照片-webp`」
- 「把这个 mkv 转成 mp4」→ 编码兼容时秒完成（直接拷贝）
- 「把 `D:\视频` 整个文件夹的视频都抽成 mp3，子文件夹也要」
- 「先别转，列一下这个文件夹转成 mp4 会生成哪些文件」→ 走预检
- 「把这段视频做成 GIF，宽 480」
- 「把 `D:\视频` 整个文件夹转成 mp4」→ 文件多时 agent 会后台启动转换，隔一会儿报一次进度（百分比、完成几个），你说「停」就能取消
- 「把这个视频从 5 秒截到 15 秒，还是 mp4」→ 裁剪（`trimStart`/`trimEnd`/`trimDuration`，视频和音频有效）
- 「把这个视频压到 720p」→ `height=720`，保持宽高比、尺寸取偶数；「图片缩到一半」→ `scale=0.5`；宽高同给时装进框内不拉伸、不放大超过原图
- 「把这张照片顺时针转 90 度」→ `rotate=90`（只支持 90/180/270）
- 「把帧率改成 24」→ `fps=24`（视频/GIF 有效）
- 编辑可组合：「截前 10 秒、压到 720p、帧率 24」一次完成；只编辑不换格式时目标格式填与源文件相同即可。对某类文件无效的编辑（如裁剪图片、给音频调尺寸）会忽略并在结果里说明，不会静默吞掉；参数非法（负数、终点不晚于起点、帧率不大于 0、旋转角度不对等）会给中文说明。
- 「给这个视频右下角加文字水印『梦轩出品』，半透明」→ `watermarkText` + `watermarkPosition: "bottom-right"` + `watermarkOpacity: 0.5`；位置是九宫格（top-left/top/top-right/left/center/right/bottom-left/bottom/bottom-right），字号 `watermarkFontSize`、颜色 `watermarkColor`（如 white 或 #FFCC00）可选。中文水印会自动找系统字体（Windows 微软雅黑/黑体等）；找不到会人话报错，用 `fontFile` 指定字体文件路径（如 `C:\Windows\Fonts\msyh.ttc`）。
- 「把 logo.png 加到图片右上角，占画面五分之一宽」→ `watermarkImage` + `watermarkScale: 0.2` + `watermarkPosition: "top-right"`。文字和图片水印可同时加，也可和裁剪/缩放等编辑组合。
- 「把字幕文件烧进这个视频」→ `subtitleFile` 给 .srt/.ass 路径（硬字幕，强制重新编码）；「把视频里的字幕抽出来」→ 目标格式填 `srt`，多条字幕轨用 `subtitleTrack` 选（0 是第一条），没有字幕轨会人话说明。
- 「把这首歌的标题改成 X、作者改成 Y」→ `metadataTitle`/`metadataArtist`（还有 `metadataAlbum`/`metadataComment`/`metadataDate`）；「把元数据清掉」→ `clearMetadata: true`，可与写入同时用（先清后写）。只改元数据不换格式时尽量直接拷贝不重编码；png/jpg 图片元数据直接写文件（PNG 文本块/JPEG EXIF），同格式只改元数据是字节拷贝不损画质；webp/bmp 等图片格式 ffmpeg 不保存元数据，会忽略并说明。

递归扫描文件夹时，输入根目录下名为 `converted`、`converted2` 等旧输出目录不会被重复扫入（直接把其中的文件或文件夹作为输入则照常处理）。

工具参数要点：`inputs` 是文件/文件夹路径数组；目标格式用 `target` 统一指定，或 `imageTo`/`audioTo`/`videoTo` 按类型分别指定（混合文件夹批量转时用后者）；`outputDir` 不填则输出到源文件旁边的 `converted` 文件夹；`recursive` 控制是否进子文件夹；`overwrite` 默认 `rename`（不覆盖），`skip` 跳过已存在的，`overwrite` 覆盖（只在你明确要求时）。

## 安全说明

- 只在本机读写你指定的媒体文件和输出目录；不联网、不下载、不读凭据。
- 原文件永不修改/删除；失败和取消的半成品会被清掉。
- 插件代码以你的权限运行（所有 DSH 插件都一样），请只装你信任的来源；本插件源码主要在 `lib/index.js`、`lib/core.js`、`lib/panel-api.js`、`lib/client.js`，可直接审计。面板接口暴露环境检查、预检、开始、进度和取消，请求体有大小上限、参数走白名单，开始/取消还要求面板专用请求头，且路由声明 `auth: 'required'`；面板不能指定 ffmpeg 路径、不能强制覆盖输出。

## 更新与卸载

```powershell
# 更新：重新 add 新版 tgz 后重启桌面端
dsh plugin --profile desktop add "新版路径\dsh-media-convert-x.y.z.tgz"
# 卸载
dsh plugin --profile desktop remove dsh-media-convert
```

卸载不会删除你已经转换好的文件。

## 已知限制

- v0.7.4 面板高级设置整批共用一套，尚不能逐文件单独设置；图片水印、字幕文件和字体文件需填完整路径，暂无文件选择器。硬件加速只覆盖需要重编码的 H.264 目标（mp4/mov/mkv/flv/ts）和 Intel VP9 QSV 的 webm；avi/wmv/gif、图片、音频和直接拷贝不走硬件编码。Linux VAAPI 暂未接入。暂停是文件级续转：当前未完成文件续转时从头开始，不是帧级断点续编。任务队列同一时间只跑一批、每批同时转换 2 个文件，输出策略固定为不覆盖、重名自动加后缀；任务记录只在内存里，DSH 重启后不能恢复队列。普通浏览器没有桌面路径桥，拖入文件只能粘贴路径处理。没装 ffprobe 时拿不到源文件时长，单文件百分比显示为未知，只按完成文件数计进度。
- 不做任意角度旋转（只支持 90/180/270）、逐文件单独参数（整批一套编辑/水印/元数据参数）；水印位置只有九宫格、不能平铺满屏；烧字幕不支持改字幕样式/字体（ass 自带样式除外）；webp/bmp/tiff/gif/avif 图片不写元数据（png/jpg 可写）。文字水印和烧字幕依赖 ffmpeg 的 drawtext/subtitles 滤镜（libfreetype/libass），`media_convert_check` 会报告本机是否支持。
- HEIC/AVIF 等格式取决于本机 ffmpeg 是否带对应解码/编码器，`media_convert_check` 会如实列出。
- 加密/DRM 文件无法转换。
- 仅声明适配 DSH 0.4 线（已在 0.4.0-rc.1 Windows 桌面版真机验证）；宿主大版本升级后可能需要同步更新 `engines.dsh`。

## 故障排查

- **工具没出现**：确认装进了 `desktop` profile 且已重启桌面端；新开会话再试。
- **报未找到 ffmpeg**：按上面装好 ffmpeg 并重启 DSH；或调用时传 `ffmpegPath` 手动指定。
- **某格式转不了**：先跑 `media_convert_check`，看该格式是否在「缺编码器」名单里；换一个 ffmpeg 构建（gyan.dev full 版编码器更全）。
- **输出文件已存在**：默认自动改名不覆盖，这是预期行为；想跳过传 `overwrite: "skip"`。

## 更新日志

### v0.7.4
- 参照市面格式转换工具的彩色卡片与格式标签，只借配色和层次、不照抄布局：桌面面板改双栏，左栏添加文件与转换设置，右栏开始进度、预检结果与反馈；五区各有彩色顶边和编号，卡片边框加粗、阴影分层。图片/音频/视频目标格式改彩色标签按钮，选中即填充对应颜色；拖放区、环境标签、主按钮同步彩色化。窄窗口自动变单栏。功能不变，构建测试 55 passed / 0 failed，待真机看界面。

### v0.7.3
- 面板最后新增「5 提交反馈」：可选报错/建议/界面/其他，填写反馈内容，可选附带不含文件路径的环境摘要；点「去 GitHub 提交」打开本仓库 GitHub Issues 新建页并预填标题正文，用户检查后自愿添加截图/材料再提交。另有「复制反馈内容」备用。插件不自动上传文件、不含任何账号密钥。构建测试 55 passed / 0 failed，待真机验证。

### v0.7.2
- 面板界面分区重排：环境状态改为标签式摘要；主体按 1 添加文件、2 转换设置、3 开始与进度、4 预检结果分步呈现，每区有标题和一句话说明。转换设置内再分目标格式、质量与硬件、输出位置三个小分区，质量/硬件改为等宽分段选项，预检/开始按钮收进底部操作条。功能与参数不变。构建测试 55 passed / 0 failed，待真机看界面。

### v0.7.1
- 修复真机发现的清除问题：「清除结果」现在会同时清掉已完成、已取消、失败的任务卡片和下方详情，轮询不会把已清除卡片带回；排队、运行、暂停中的任务不会被清掉。上方按钮改名为「清空待转换」，和清除结果区分开。构建测试 55 passed / 0 failed；2026-12-28 用户真机复测确认清除正常。

### v0.7.0
- **硬件加速**：新增 `hardwareAcceleration` 参数（auto/off/on，默认 auto）和面板三档选择。环境检查用一帧实测 NVIDIA NVENC、Intel Quick Sync、AMD AMF、Apple VideoToolbox，列出真正可用的编码器；自动模式优先硬件编码，失败或验收不过时退回软件编码并在结果里说明，强制模式没有可用编码器时人话报错。结果和任务条目新增实际编码器字段。
- **任务队列、暂停与续转**：后台任务改为跨批次队列，同一时间只跑一批，其余排队并显示队列位置；面板不再因已有任务拒绝下一批，可继续准备并加入队列。新增 `media_convert_pause` / `media_convert_resume` 工具（共 8 个工具）和面板暂停/续转/取消按钮。暂停停掉当前 ffmpeg 并清半成品，已完成文件保留，未完成文件续转时从头开始；暂停期间其他任务可继续。
- 构建测试增至 55 项全过，新增硬件参数/编码器选择/一帧探测、自动退回软件、强制硬件报错、跨批次排队和暂停/续转/取消测试。DSH 0.4.0-rc.1 桌面版真机已确认：环境区实测可用 h264_qsv/vp9_qsv，自动模式实际用 h264_qsv 完成 10 秒 1280×720 重编码；用户确认任务队列、暂停与续转第二段完成。

### v0.6.0
- **高级设置进面板**：转换设置下新增折叠区，整批共用一套参数。编辑组支持按时长/终点裁剪、按宽高或倍数调尺寸、90/180/270 度旋转、改帧率；水印组支持文字/图片水印、九宫格位置、透明度、字号、颜色、图片大小和字体文件；字幕组支持填 .srt/.ass 路径烧字幕、选字幕轨抽 srt；元数据组支持写标题/作者/专辑/备注/日期和清除原有元数据。已启用组数会显示在标题旁，可一键清空。
- 面板 API 高级参数继续白名单校验：数字范围、互斥选项、水印内容与修饰参数、字幕扩展名、元数据日期等都在 host 侧复核并给中文人话报错；仍不能指定 ffmpeg 路径、不能强制覆盖输出。对某类文件无效的设置会忽略，并在预检/结果里说明。
- 构建测试保持 52 项全过，面板真实 ffmpeg 集成测试改为同时验证旋转、文字水印和写元数据。已在 DSH 0.4.0-rc.1 Windows 桌面版真机核心全过：视频裁剪 3 秒、中文烧字幕与文字水印正确、视频元数据标题/作者正确、图片水印右上约占主图 20%、抽字幕轨得到含时间轴的 2 条中文字幕。

### v0.5.0
- **完整拖拽面板**：在 v0.4.3 真机验证通过的入口、真实路径、环境检查和预检链路上，加入开始转换、质量档位（画质优先/均衡/体积优先）、整体与逐文件进度条、取消、逐文件结果、复制输出路径和只重试失败项。环境检查收成一行摘要，详情可展开。
- 面板 host 接口新增 `POST /media-convert/api/start`、`GET /media-convert/api/status`、`POST /media-convert/api/cancel`，复用原后台任务引擎；开始/取消要求面板专用请求头，参数继续白名单校验，固定不覆盖输出、同时转换 2 个文件，同一时间只跑一批面板任务。重新打开面板可恢复最近一次任务。
- 路径桥按真机结果优先使用 `__DSH_HOST_PATHS__.pathFor`，其他已知桥作为空路径/报错时的回退。
- 构建测试增至 52 项，新增面板开始/进度/取消/冲突/鉴权头测试和真实 ffmpeg 面板转换集成测试。已在 DSH 0.4.0-rc.1 Windows 桌面版真机全过：正常转换、第二次生成 `(1)` 不覆盖、视频转 webm 中途取消无半成品。

### v0.4.3
- **拖拽面板最小验证版**：插件升级为 host+client 双半体，保留原 6 个工具和转换引擎。新增左侧栏「格式转换」入口与主面板；桌面版拖入文件通过路径桥显示真实绝对路径，支持中文、空格和盘符路径，零拷贝、零上传；面板可做环境检查、点选图片/音频/视频目标格式、填写输出文件夹、选择是否包含子文件夹，并调用只读预检接口显示逐文件计划。
- 面板 host 接口只开放 `GET /media-convert/api/check` 与 `POST /media-convert/api/plan`，路由声明 `auth: 'required'`，请求体上限 256 KB，参数白名单校验；不开放开始转换接口，不写文件。无 `webServer` 的环境只缺面板，原工具照常可用。
- 构建测试增至 51 项，新增面板接口、client 插槽注册和 package client 声明测试。已在 DSH 0.4.0-rc.1 Windows 桌面版真机全过：入口、面板、真实路径、环境检查和预检均正常，实际路径桥为 `__DSH_HOST_PATHS__.pathFor`。

### v0.4.2
- 修复 v0.4.1 的 `media_convert_check` 输出校验失败：新增的 `watermarkFont` 字段未声明进工具输出 schema（`additionalProperties: false`），真机调用直接报错。现已声明，并加测试保证输出字段与 schema 一一对应。

### v0.4.1
- 修复 v0.4.0 真机发现的三个问题：① `media_convert_check` 在 ffmpeg 6.0 上误报「水印/烧字幕不支持」（滤镜列表标志位是 3 个字符，旧解析只认 2 个），现两种格式都认，并新增报告文字水印实际选用的字体文件；② 中文文字水印在 Windows 上渲染成方框：字体候选改为优先单文件黑体 `simhei.ttf`、去掉没有中文字形的 Arial，字体路径改为带引号传入 drawtext；③ 图片水印 `watermarkScale` 实际按 logo 自身宽度缩放（0.2 只占主图约 5%），现按说明修正为占主画面宽度比例。

### v0.4.0
- **水印**：文字水印（`watermarkText`，九宫格 `watermarkPosition`、`watermarkFontSize`、`watermarkColor`、`watermarkOpacity`）和图片水印（`watermarkImage`、`watermarkScale` 占主画面宽度比例、透明度），图片/视频有效，可与编辑四件套组合，强制重新编码。中文文字水印自动找系统字体（Windows 微软雅黑/黑体、macOS 苹方、Linux Noto CJK 等），找不到人话报错并说明怎么用 `fontFile` 指定；文字里的冒号/引号/百分号/中文正确转义。水印图/字幕文件不存在在预检阶段逐项报出，不拖垮整批。
- **字幕**：烧字幕（`subtitleFile` 外部 .srt/.ass 烧进视频，Windows 路径与中文字幕正确处理，和裁剪组合时字幕时间轴自动对齐）；抽字幕轨（目标格式 `srt`，`subtitleTrack` 选轨，无字幕轨/轨号超限人话说明），抽出的字幕验收非空且含时间轴。
- **元数据**：写入标题/作者/专辑/备注/日期（`metadataTitle` 等，或 `metadata` 对象），`clearMetadata` 清除原有元数据（可先清后写）。只改元数据时尽量 stream copy 不重编码；png/jpg 图片元数据直接写 PNG 文本块/JPEG EXIF（同格式只改元数据为字节拷贝），webp 等不保存元数据的图片格式会忽略并说明。验收用 ffprobe/回读核对写入字段与清除结果。
- `media_convert_check` 新增报告本机 ffmpeg 是否支持水印（drawtext/overlay）与烧字幕（subtitles）滤镜。

### v0.3.0
- **编辑四件套**：新增可选、可组合的编辑参数，转换与编辑同一条管线，`media_convert_plan` / `media_convert` / `media_convert_start` 都支持，后台进度/取消照常。
  - 裁剪：`trimStart` + `trimEnd` 或 `trimDuration`（秒，视频/音频；图片忽略并说明）。只编辑不换格式时目标格式填与源文件相同，如 mp4 截短后还是 mp4。
  - 调尺寸：`width` / `height`（如压到 720p 填 `height=720`）或 `scale` 倍数（如缩一半填 0.5）；保持宽高比不拉伸，宽高同给时装进框内且不放大超过原图，视频尺寸取偶数。
  - 旋转：`rotate` 90/180/270（顺时针，图片/视频）。
  - 调帧率：`fps`（视频/GIF；转 GIF 时优先于 `gifFps`，`width` 优先于 `gifWidth`）。
  - 有编辑参数时一律重新编码（不能直接拷贝）；预检逐项展示将应用的编辑；参数非法给中文人话报错；产物验收核对裁剪后时长、编辑后尺寸与帧率。
- **没装 ffprobe 不再卡住**：预检按扩展名降级出计划并说明降级项，编辑参数照常应用；转换产物验收降级为未核对并说清未核对什么，装上 ffprobe 后恢复完整验收。

### v0.2.0
- **转换进度反馈（任务式）**：新增 `media_convert_start` / `media_convert_status` / `media_convert_cancel` 三个工具。文件多或视频大时后台启动转换，agent 轮询状态把百分比、完成/失败/跳过计数和逐文件状态转告用户；取消会真正停掉正在跑的 ffmpeg 并清掉半成品。单文件百分比来自 ffmpeg 实时进度（需 ffprobe 提供源时长；没有 ffprobe 时百分比为未知，按文件数计）。原 `media_convert` 同步转换保留不变，小批量照常用。
- **报错说人话**：文件损坏、磁盘满、没权限、文件被占用、缺编码器、加密/DRM、超时、验收没通过等常见失败，改为中文说明加可操作建议，不再直接甩 ffmpeg 英文日志。

### v0.1.2
- 修复第三次重名覆盖：`name` 与 `name (1)` 都存在时规划并写入 `name (2)`，依此类推；落盘用排他方式，`rename` 策略绝不覆盖已有产物。
- 递归扫描不再扫入输入根目录下的旧输出目录（`converted`、`converted2`…），不只排除本次输出目录。

### v0.1.1
- 环境检查补报 ffprobe 版本（此前只报路径）。
- 同格式损坏文件不再悄悄跳过：预检会先探测，坏了明确报失败。
- 验收结果逐项展示时长、尺寸、编码，不只打勾。
- 输出目录在输入目录内时，递归不再把旧产物重复扫进来。
- 子进程输出改 UTF-8 流式解码，避免中文路径乱码。
- 没装 ffprobe 时预检降级为按扩展名出计划，并注明未验证项。

## 开发

```bash
node test/run.mjs   # 单元 + 工具注册 stub + 真实 ffmpeg 集成测试
npm pack            # 打包 tgz
```

## License

MIT License. See [LICENSE](LICENSE).

## Listing authorization

> This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
