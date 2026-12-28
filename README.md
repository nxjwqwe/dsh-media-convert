# dsh-media-convert

**Local batch media conversion for DeepSeek Harness 0.4: images, audio and video with dry-run planning, stream-copy when possible, and verified outputs. Originals are never touched.**

**为 DeepSeek Harness 0.4 而生的本地格式转换插件：图片、音频、视频批量互转，转换前预检、能换封装就不重编码、转完自动验收，原文件不动。**

给 DeepSeek Harness（DSH）的**格式转换插件**：图片、音频、视频批量互转，全部在本机用 ffmpeg 完成，文件不出电脑。

- 兼容 **DSH 0.4** 线，已在 **DSH 0.4.0-rc.1 Windows 桌面版**（profile: `desktop`）真机验证
- **纯工具型插件**：没有网页界面、没有 HTTP 接口，只给 agent 注册 6 个工具。好处是避开了 0.4 版移除 `connection.requestRejection` 后一批带界面的媒体插件集体报错的问题；代价是 v1 没有拖拽面板，用自然语言让 agent 转即可。

## 它比普通转换强在哪

- **能拷贝就不重编码**：先用 ffprobe 看编码，容器兼容（如 mkv 里的 H.264+AAC 转 mp4、视频抽 m4a）直接 stream copy，几秒完成且零画质损失；拷贝失败自动退回重新编码，并告诉你实际走的是哪条路。
- **先预检再动手**：`media_convert_plan` 先列清每个文件转成什么、输出到哪、哪些会跳过，不写任何文件。
- **输出验收**：每个结果都用 ffprobe 复查（能读、有流、时长对得上），验收不过不交付、清掉半成品。
- **绝不覆盖、绝不动原文件**：默认输出重名自动递增后缀 `(1)`、`(2)`、`(3)`…，已有产物也不会被覆盖；原文件永不修改或删除。
- **批量不怕单个失败**：一个文件坏了只报它自己，其余继续；最后给成功/拷贝/跳过/失败计数和体积变化。
- 路径带空格、中文都没问题（参数数组直传 ffmpeg，不拼 shell 命令）；取消任务会真正杀掉正在跑的 ffmpeg。

## 工具

| 工具 | 用途 |
|---|---|
| `media_convert_check` | 检查 ffmpeg/ffprobe 是否可用、版本、支持哪些目标格式；缺失时给安装提示（不自动下载） |
| `media_convert_plan` | 预检：展开文件/文件夹、分类、算输出路径、报告跳过与冲突，不写文件 |
| `media_convert` | 执行批量转换并等全部转完，返回逐文件结果（文件少时用） |
| `media_convert_start` | 后台启动批量转换，立刻返回 jobId（文件多、视频大时用） |
| `media_convert_status` | 查询后台任务进度：百分比、完成/失败计数、逐文件状态 |
| `media_convert_cancel` | 取消后台任务：停掉正在跑的 ffmpeg，清半成品，未开始的不再转 |

## 支持的格式

| 类型 | 可转成 |
|---|---|
| 图片 | png / jpg / webp / gif / bmp / tiff / avif（动图也可转 mp4 / webm） |
| 音频 | mp3 / m4a / aac / wav / flac / ogg / opus / aiff |
| 视频 | mp4 / mov / mkv / webm / avi / flv / wmv / ts / gif，以及 mp3 / m4a / wav（抽音频） |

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
2. 粘贴 `dsh-media-convert-0.2.0.tgz` 的完整路径（不带引号），确认包名 `dsh-media-convert`、版本 `0.2.0` 后安装。
3. 启用后重启桌面端。

**方式 B：命令行**

```powershell
dsh plugin --profile desktop add "$env:USERPROFILE\Downloads\dsh-media-convert-0.2.0.tgz"
```

路径换成你实际保存的位置。如果 `dsh` 不在 PATH 里，用桌面端自带的 CLI（安装目录 `resources\runtime\cli\bin\dsh.cmd`），不要用 npm 全局装的 dsh，它改不到桌面版的 profile。也可以把解压后的插件文件夹路径直接 add 进去（本地目录安装，改代码后重启即生效）。

装好后新开一个会话，对 agent 说「检查一下格式转换环境」，它应调用 `media_convert_check` 并报告 ffmpeg 状态。

## 用法示例

直接用自然语言即可：

- 「把 `D:\照片` 里所有图片转成 webp，输出到 `D:\照片-webp`」
- 「把这个 mkv 转成 mp4」→ 编码兼容时秒完成（直接拷贝）
- 「把 `D:\视频` 整个文件夹的视频都抽成 mp3，子文件夹也要」
- 「先别转，列一下这个文件夹转成 mp4 会生成哪些文件」→ 走预检
- 「把这段视频做成 GIF，宽 480」
- 「把 `D:\视频` 整个文件夹转成 mp4」→ 文件多时 agent 会后台启动转换，隔一会儿报一次进度（百分比、完成几个），你说「停」就能取消

递归扫描文件夹时，输入根目录下名为 `converted`、`converted2` 等旧输出目录不会被重复扫入（直接把其中的文件或文件夹作为输入则照常处理）。

工具参数要点：`inputs` 是文件/文件夹路径数组；目标格式用 `target` 统一指定，或 `imageTo`/`audioTo`/`videoTo` 按类型分别指定（混合文件夹批量转时用后者）；`outputDir` 不填则输出到源文件旁边的 `converted` 文件夹；`recursive` 控制是否进子文件夹；`overwrite` 默认 `rename`（不覆盖），`skip` 跳过已存在的，`overwrite` 覆盖（只在你明确要求时）。

## 安全说明

- 只在本机读写你指定的媒体文件和输出目录；不联网、不下载、不读凭据。
- 原文件永不修改/删除；失败和取消的半成品会被清掉。
- 插件代码以你的权限运行（所有 DSH 插件都一样），请只装你信任的来源；本插件源码就两个文件（`lib/index.js`、`lib/core.js`），可直接审计。

## 更新与卸载

```powershell
# 更新：重新 add 新版 tgz 后重启桌面端
dsh plugin --profile desktop add "新版路径\dsh-media-convert-x.y.z.tgz"
# 卸载
dsh plugin --profile desktop remove dsh-media-convert
```

卸载不会删除你已经转换好的文件。

## 已知限制（v1）

- 没有图形界面/拖拽面板，靠对话调用工具；进度通过后台任务查询（`media_convert_status`）转告，不是实时进度条。没装 ffprobe 时拿不到源文件时长，单文件百分比显示为未知，只按完成文件数计进度。
- 不做裁剪、水印、字幕烧录、元数据编辑（专注把转换做稳）。
- HEIC/AVIF 等格式取决于本机 ffmpeg 是否带对应解码/编码器，`media_convert_check` 会如实列出。
- 加密/DRM 文件无法转换。
- 仅声明适配 DSH 0.4 线（已在 0.4.0-rc.1 Windows 桌面版真机验证）；宿主大版本升级后可能需要同步更新 `engines.dsh`。

## 故障排查

- **工具没出现**：确认装进了 `desktop` profile 且已重启桌面端；新开会话再试。
- **报未找到 ffmpeg**：按上面装好 ffmpeg 并重启 DSH；或调用时传 `ffmpegPath` 手动指定。
- **某格式转不了**：先跑 `media_convert_check`，看该格式是否在「缺编码器」名单里；换一个 ffmpeg 构建（gyan.dev full 版编码器更全）。
- **输出文件已存在**：默认自动改名不覆盖，这是预期行为；想跳过传 `overwrite: "skip"`。

## 更新日志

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
