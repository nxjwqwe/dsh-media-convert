# dsh-media-convert 质量基准与调参建议（v0.11.0 候选）

日期：2026-12-30。环境：构建机 ffmpeg/ffprobe 9.1、4 核。只做基准与建议，未改插件代码。
注意：用户真机 ffmpeg 为 6.0，本文所有参数在 6.0 均可用；绝对耗时/体积会有小幅差异，相对结论可迁移，落地后需真机抽测。

## 1. 基准源与方法

| 源 | 规格 | 内容 |
|---|---|---|
| 图片 | 1920×1080 PNG，1888 KB | 平滑渐变 + 圆/细网格/大字细节 + 下半部强噪声（σ18）与轻颗粒（σ6） |
| 视频 | 1280×720 30fps 5s，testsrc2 + 音频，无损 MKV（x264 crf0 + FLAC）7727 KB | 运动细节、渐变、文字、色块 |
| 音频 | 10s 立体声 48kHz WAV，1875 KB | 扫频 100→1000Hz + 440/1320/5200Hz 谐波 + 噪声突发 + 幅度包络 |

- 每组参数单次运行计时（含进程启动），体积为输出文件大小；图片/视频报 PSNR+SSIM（ffmpeg psnr/ssim 滤镜），音频报对齐后 SNR（互相关对齐编码延迟后计算）。
- MP4 的 PSNR 必须先把视频流 copy 到 MKV 再测：MP4+AAC 的 edit list 会让 psnr 滤镜错位一帧，直接测会得到约 28.7dB 的假值（已验证：balanced 直接测 28.72dB，抽视频流测 46.60dB）。下表旧 MP4 已用修正值。
- 合成源偏差（重要）：testsrc2 极易压缩，crf22 就有 45.6dB，真实相机视频同 crf 通常低得多，绝对值不可外推，只看相对排序与拐点；图片噪声区主导 PSNR，webp 平滑噪声被重罚（q95 也只有 28.2dB/SSIM 0.865），真实照片 SSIM 会高得多；音频 SNR 不是感知质量，噪声突发对感知编码不友好，只作相对参考。
- 共实测 159 组编码（旧参数 24 + 候选扫描 81 + 新预设验证 27 + 补充 27）。

## 2. 旧参数实测（现 PRESETS）

旧值：high{crf18, slow, audio256, jpgQ2, webp95, avif18, vp9 24} / balanced{21, medium, 192, 4, 82, 28, 32} / small{26, fast, 128, 8, 65, 38, 40}；音频统一 CBR（opus 封顶 192，视频内音频封顶 192、webm 内 opus 封顶 160），vp9 无 deadline/cpu-used，png 压缩级 6，avif 无 cpu-used。

### 图片
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| jpg high q2 | 1052.1 | 0.50 | 38.49 | 0.9598 | — |
| webp high q95 | 546.5 | 0.93 | 28.24 | 0.8655 | — |
| png high cl6 | 1948.4 | 0.82 | 99.00 | 1.0000 | — |
| jpg balanced q4 | 617.6 | 0.37 | 33.95 | 0.9065 | — |
| webp balanced q82 | 267.4 | 0.85 | 27.74 | 0.8324 | — |
| png balanced cl6 | 1948.4 | 0.75 | 99.00 | 1.0000 | — |
| jpg small q8 | 333.7 | 0.38 | 30.39 | 0.8405 | — |
| webp small q65 | 163.7 | 0.95 | 27.24 | 0.8017 | — |
| png small cl6 | 1948.4 | 0.85 | 99.00 | 1.0000 | — |

### 视频
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| mp4 high crf18 slow aac192k | 2877.7 | 17.13 | 49.66 | 0.9984 | — |
| webm high vp9crf24 opus160k | 2983.8 | 95.92 | 50.88 | 0.9987 | — |
| mp4 balanced crf21 medium aac192k | 2347.7 | 9.68 | 46.60 | 0.9970 | — |
| webm balanced vp9crf32 opus160k | 2139.1 | 70.09 | 46.57 | 0.9972 | — |
| mp4 small crf26 fast aac128k | 1357.1 | 9.86 | 41.31 | 0.9910 | — |
| webm small vp9crf40 opus128k | 1330.7 | 65.40 | 42.56 | 0.9940 | — |

### 音频
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| mp3 high 256kCBR | 314.3 | 0.64 | — | — | 21.62 |
| opus high 192k | 326.2 | 0.57 | — | — | 22.96 |
| m4a high aac256kCBR | 291.6 | 1.11 | — | — | 20.55 |
| mp3 balanced 192kCBR | 235.7 | 0.62 | — | — | 18.76 |
| opus balanced 192k | 326.2 | 0.61 | — | — | 22.96 |
| m4a balanced aac192kCBR | 226.7 | 1.31 | — | — | 19.69 |
| mp3 small 128kCBR | 157.2 | 0.59 | — | — | 16.67 |
| opus small 128k | 242.6 | 0.78 | — | — | 21.32 |
| m4a small aac128kCBR | 157.6 | 1.14 | — | — | 17.96 |

### 旧参数的六个问题（实测证据）

1. **四处三档差距为零**：png 三档完全同文件（1948 KB）；opus high=balanced 同文件（192 封顶，326 KB）；mp4 high 与 balanced 音频同为 192k（封顶）；webm high 与 balanced 音频同为 opus 160k。用户选了不同档却拿到一样的东西。
2. **vp9 默认档慢到不可用**：无 deadline/cpu-used 时 5 秒 720p 要 65–96 秒（13–19 倍实时），small 档也慢。1080p 长视频会是小时级。
3. **avif 无 cpu-used 超时**：单张 1080p crf28 编码 >180 秒未完成（已终止）；加 `-cpu-used 6` 后 13–18 秒。
4. **opus 名义码率严重超标**：libopus 默认 VBR 下 `-b:a 128k` 实际约 194kbps（243 KB/10s），192k 实际约 261kbps。体积不可预测，也让 small 档 opus（243 KB）比 balanced 档 mp3（236 KB）还大，档位语义混乱。加 `-vbr constrained` 后 128k→实际 127kbps，名实相符。
5. **音频统一 CBR 浪费**：mp3 VBR q2 比 192k CBR 小 37% 且 SNR 还高 0.9dB；aac VBR q1 与 192k CBR 同 SNR、小 20%。统一码率还忽视了编码效率差异（opus 96k ≈ aac 128k ≈ mp3 160k 的感知水平）。
6. **均衡档偏大**：mp4 balanced crf21+192k 音频；jpg q4 比 q5 大 19%、SSIM 只高 0.019；webp q82 默认 method 4 比 q80 method 6 大 19%。均衡档没有站在体积/画质拐点上。

## 3. 候选扫描（关键行）

### jpg qscale（越小越好）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| jpg q2 | 1052.1 | 0.45 | 38.49 | 0.9598 | — |
| jpg q3 | 787.7 | 0.48 | 35.78 | 0.9326 | — |
| jpg q4 | 617.6 | 0.37 | 33.95 | 0.9065 | — |
| jpg q5 | 517.5 | 0.34 | 32.75 | 0.8871 | — |
| jpg q6 | 439.6 | 0.35 | 31.77 | 0.8701 | — |
| jpg q8 | 333.7 | 0.36 | 30.39 | 0.8405 | — |
| jpg q10 | 274.5 | 0.34 | 29.61 | 0.8181 | — |
| jpg q12 | 228.0 | 0.31 | 28.92 | 0.7975 | — |
拐点：q2→q3 省 25% 体积掉 2.7dB（high 保留 q2 有理由）；q5 是均衡拐点；q10 小档与 q8 拉开 18%。

### webp quality / method
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| webp q55 m4(default) | 138.4 | 0.74 | 27.09 | 0.7928 | — |
| webp q65 m4(default) | 163.7 | 0.75 | 27.24 | 0.8017 | — |
| webp q75 m4(default) | 191.3 | 0.78 | 27.41 | 0.8112 | — |
| webp q80 m4(default) | 243.5 | 0.79 | 27.66 | 0.8276 | — |
| webp q82 m4(default) | 267.4 | 0.81 | 27.74 | 0.8324 | — |
| webp q85 m4(default) | 301.0 | 0.84 | 27.88 | 0.8389 | — |
| webp q90 m4(default) | 396.7 | 0.86 | 28.10 | 0.8545 | — |
| webp q95 m4(default) | 546.5 | 0.96 | 28.24 | 0.8655 | — |
| webp q80 method0 | 287.0 | 0.40 | 27.75 | 0.8257 | — |
| webp q80 method2 | 239.5 | 0.49 | 27.64 | 0.8264 | — |
| webp q80 method6 | 224.9 | 1.51 | 27.66 | 0.8245 | — |
method 6 在 q80 比默认 method 4 小 7.6%、耗时约 1.9 倍（1.51s vs 0.79s，单图可接受）；method 2 体积接近 method 4 但快 38%。q95 比 q90 大 38%、SSIM 只 +0.011，high 用 q92 更合理。

### png 压缩级（无损，只比体积/耗时）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| png cl1 | 2229.6 | 0.51 | 99.00 | 1.0000 | — |
| png cl3 | 2079.9 | 0.61 | 99.00 | 1.0000 | — |
| png cl6 | 1948.4 | 0.71 | 99.00 | 1.0000 | — |
| png cl9 | 1890.2 | 3.23 | 99.00 | 1.0000 | — |
cl9 只比 cl6 小 3.0%、耗时 4.4 倍；cl3 大 6.7%。无损格式三档本无画质差，建议只在 small 档用 cl9 换那 3%，或干脆全档 cl6 并在 UI 说明 png 不受质量档影响。

### x264 crf（medium，纯视频 -an）与 preset（crf22）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| x264 crf16 medium -an | 3280.7 | 9.16 | 51.77 | 0.9990 | — |
| x264 crf17 medium -an | 3071.3 | 9.31 | 50.78 | 0.9987 | — |
| x264 crf18 medium -an | 2859.2 | 8.70 | 49.73 | 0.9984 | — |
| x264 crf20 medium -an | 2431.8 | 8.55 | 47.63 | 0.9976 | — |
| x264 crf21 medium -an | 2232.4 | 9.67 | 46.60 | 0.9970 | — |
| x264 crf22 medium -an | 2038.1 | 8.48 | 45.58 | 0.9964 | — |
| x264 crf23 medium -an | 1843.9 | 8.40 | 44.55 | 0.9956 | — |
| x264 crf24 medium -an | 1649.9 | 8.34 | 43.49 | 0.9945 | — |
| x264 crf26 medium -an | 1232.0 | 8.11 | 41.39 | 0.9913 | — |
| x264 crf27 medium -an | 1043.3 | 7.82 | 40.49 | 0.9892 | — |
| x264 crf28 medium -an | 879.4 | 7.72 | 39.76 | 0.9872 | — |
| x264 crf22 veryfast -an | 1813.5 | 5.10 | 43.42 | 0.9949 | — |
| x264 crf22 fast -an | 2033.4 | 7.62 | 45.39 | 0.9963 | — |
| x264 crf22 slow -an | 1948.8 | 13.56 | 45.49 | 0.9964 | — |
| x264 crf22 slower -an | 1823.5 | 21.76 | 45.72 | 0.9966 | — |
| x264 crf27 veryfast -an | 979.9 | 4.91 | 39.45 | 0.9877 | — |
| x264 crf17 slow -an | 2970.7 | 15.21 | 50.69 | 0.9988 | — |
每 +1 crf 约省 9% 体积、掉约 1.0dB，crf22 后 SSIM 下降加速（0.9964→0.9956→0.9945），22 是均衡拐点，23 可作更省的备选。preset：slower 比 medium 小 10.5% 但慢 2.6 倍；slow 小 4.4%、慢 1.6 倍（high 档值得）；fast 与 medium 几乎同体积同画质（旧 small 用 fast 没意义）；veryfast 同 crf 体积更小但 PSNR 低 2.2dB（RD 更差），只在 small 档用速度换。

### vp9 crf / cpu-used（deadline good，含 opus 96k）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| vp9 crf24 deadline-good cpu2 | 3050.9 | 29.46 | 50.33 | 0.9983 | — |
| vp9 crf28 deadline-good cpu2 | 2577.0 | 29.04 | 48.19 | 0.9977 | — |
| vp9 crf31 deadline-good cpu2 | 2255.4 | 29.98 | 46.67 | 0.9970 | — |
| vp9 crf33 deadline-good cpu2 | 2042.2 | 29.72 | 45.73 | 0.9965 | — |
| vp9 crf36 deadline-good cpu2 | 1733.7 | 27.59 | 44.25 | 0.9955 | — |
| vp9 crf40 deadline-good cpu2 | 1333.5 | 27.03 | 42.32 | 0.9935 | — |
| vp9 crf44 deadline-good cpu2 | 954.0 | 26.36 | 40.54 | 0.9908 | — |
| vp9 crf33 deadline-good cpu0 | 1960.2 | 116.04 | 46.32 | 0.9972 | — |
| vp9 crf33 deadline-good cpu1 | 2001.0 | 68.20 | 46.10 | 0.9970 | — |
| vp9 crf33 deadline-good cpu3 | 2076.0 | 22.77 | 45.63 | 0.9964 | — |
| vp9 crf33 deadline-good cpu4 | 2096.2 | 20.75 | 45.53 | 0.9963 | — |
| vp9 crf42 deadline-realtime cpu6 | 1506.0 | 5.93 | 40.08 | 0.9874 | — |
cpu-used 0→2：耗时 116→30 秒（-74%），体积 +4.2%，PSNR -0.6dB；cpu3 再快 23%、体积 +1.7%；cpu4 与 cpu3 接近。deadline realtime cpu6 的 RD 明显差（crf42 却比 good cpu2 crf40 还大 13%），不要用。推荐 high cpu2 / balanced cpu3 / small cpu4，全部 deadline good。

### 音频：mp3 CBR vs VBR
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| mp3 96kCBR | 117.9 | 0.55 | — | — | 15.93 |
| mp3 128kCBR | 157.2 | 0.58 | — | — | 16.67 |
| mp3 160kCBR | 196.5 | 0.61 | — | — | 17.45 |
| mp3 192kCBR | 235.7 | 0.59 | — | — | 18.76 |
| mp3 256kCBR | 314.3 | 0.62 | — | — | 21.62 |
| mp3 320kCBR | 392.9 | 0.70 | — | — | 22.98 |
| mp3 VBR q0 | 244.5 | 0.54 | — | — | 23.3 |
| mp3 VBR q2 | 149.0 | 0.52 | — | — | 19.68 |
| mp3 VBR q4 | 106.8 | 0.45 | — | — | 18.46 |
| mp3 VBR q6 | 79.5 | 0.44 | — | — | 17.2 |
| mp3 VBR q1 | 182.5 | 0.54 | — | — | 20.38 |
| mp3 VBR q3 | 126.1 | 0.48 | — | — | 19.35 |
| mp3 VBR q5 | 88.6 | 0.44 | — | — | 17.65 |
VBR 全面胜 CBR：q0（平均约 196kbps）SNR 23.30 胜 320k CBR 的 22.98、体积小 38%；q2（约 119kbps）胜 192k CBR；q5（约 71kbps）SNR 17.65 仍高于 128k CBR 的 16.67、体积小 44%。

### 音频：aac（m4a）CBR vs VBR（原生编码器）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| aac 64kCBR | 81.4 | 0.80 | — | — | 15.32 |
| aac 96kCBR | 120.1 | 0.98 | — | — | 16.95 |
| aac 128kCBR | 157.6 | 0.98 | — | — | 17.96 |
| aac 160kCBR | 194.0 | 1.02 | — | — | 18.81 |
| aac 192kCBR | 226.7 | 1.11 | — | — | 19.69 |
| aac 256kCBR | 291.6 | 1.15 | — | — | 20.55 |
| aac VBR q0.5 | 122.3 | 1.08 | — | — | 18.47 |
| aac VBR q1 | 181.2 | 1.13 | — | — | 19.69 |
| aac VBR q1.5 | 225.5 | 1.19 | — | — | 20.45 |
| aac VBR q2 | 263.9 | 1.22 | — | — | 21.06 |
VBR q1 = 192k CBR 的 SNR、体积 -20%；q0.5 胜 128k CBR 且 -22%；q2 胜 256k CBR 且 -10%。注：aac 256k CBR 实际只到约 233kbps（原生编码器上限附近）。

### 音频：opus 名义码率与 vbr 模式
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| opus 48k VBR(default) | 108.1 | 0.45 | — | — | 15.96 |
| opus 64k VBR(default) | 137.9 | 0.44 | — | — | 17.51 |
| opus 96k VBR(default) | 193.2 | 0.49 | — | — | 18.24 |
| opus 128k VBR(default) | 242.6 | 0.54 | — | — | 21.32 |
| opus 160k VBR(default) | 287.8 | 0.57 | — | — | 22.52 |
| opus 192k VBR(default) | 326.2 | 0.57 | — | — | 22.96 |
| opus 128k CBR | 158.0 | 0.49 | — | — | 18.13 |
| opus 64k vbr=constrained | 79.8 | 0.48 | — | — | 16.05 |
| opus 96k vbr=constrained | 119.1 | 0.46 | — | — | 17.25 |
| opus 128k vbr=constrained | 158.8 | 0.49 | — | — | 18.69 |
| opus 160k vbr=constrained | 198.0 | 0.52 | — | — | 21.51 |
默认 VBR 实际码率约为名义的 1.4–1.5 倍；constrained 后名实相符。按实际码率对齐后 opus 仍是效率最高的：constrained 128k 的 SNR 18.69 高于 aac 128k CBR 的 17.96 与 mp3 128k 的 16.67。

### avif crf / cpu-used（still-picture）
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| avif crf18 cpu-used6 | 613.2 | 18.13 | 43.46 | 0.9848 | — |
| avif crf24 cpu-used6 | 491.1 | 16.30 | 41.04 | 0.9732 | — |
| avif crf30 cpu-used6 | 319.8 | 15.19 | 37.88 | 0.9375 | — |
| avif crf38 cpu-used6 | 183.5 | 13.41 | 34.87 | 0.9003 | — |
| avif crf30 cpu-used4 | 327.0 | 42.99 | 38.16 | 0.9389 | — |
| avif crf28 NO cpu-used (old style) | — | 超时 | — | — | — |
| avif crf30 cpu-used8 | 319.8 | 16.15 | 37.88 | 0.9375 | — |
cpu-used 6 与 4 相比快 2.8 倍、体积还略小（PSNR -0.28dB）；cpu-used 8 与 6 输出完全相同、无收益。旧 crf 18/28/38 本身差距合理，但必须加 cpu-used 6；balanced crf30（320 KB，SSIM 0.937）在本源上体积/画质明显优于 webp balanced。avif 耗时仍是图片里最高的（13–17 秒/1080p），UI 应提示。

## 4. 推荐新 PRESETS

设计目标：三档体积比拉开到约 2 : 1.4 : 1（视频/音频）至 4 : 2 : 1（jpg/mp3）；均衡档站在拐点；不牺牲兼容（H.264 High yuv420p + AAC-LC、VP9+Opus、MP3 VBR 均为通用格式）。

```js
const PRESETS = {
  high: {
    crf: 17, x264Preset: 'slow', jpgQ: 2, webpQ: 92, webpMethod: 6,
    pngLevel: 6, avifCrf: 22, avifCpuUsed: 6, vp9Crf: 26, vp9CpuUsed: 2,
    mp4AudioKbps: 160, webmAudioKbps: 128,
    mp3VbrQ: 0, aacVbrQ: 2, opusKbps: 160,
  },
  balanced: {
    crf: 22, x264Preset: 'medium', jpgQ: 5, webpQ: 80, webpMethod: 6,
    pngLevel: 6, avifCrf: 30, avifCpuUsed: 6, vp9Crf: 33, vp9CpuUsed: 3,
    mp4AudioKbps: 128, webmAudioKbps: 96,
    mp3VbrQ: 2, aacVbrQ: 1, opusKbps: 128,
  },
  small: {
    crf: 27, x264Preset: 'veryfast', jpgQ: 10, webpQ: 60, webpMethod: 4,
    pngLevel: 9, avifCrf: 40, avifCpuUsed: 6, vp9Crf: 42, vp9CpuUsed: 4,
    mp4AudioKbps: 96, webmAudioKbps: 64,
    mp3VbrQ: 5, aacVbrQ: 0.5, opusKbps: 64,
  },
};
```

### 每格式参数（ffmpeg 追加参数）

| 格式 | high | balanced | small | 说明 |
|---|---|---|---|---|
| jpg | `-q:v 2` | `-q:v 5` | `-q:v 10` | 保持 yuvj420p 白底 flatten 现逻辑 |
| webp | `-c:v libwebp -quality 92 -compression_level 6` | `80 / 6` | `60 / 4` | method 6 单图约 1.5s（1080p 噪声图），批量时 balanced 可降 4 |
| png | `-compression_level 6` | `6` | `9` | 无损；small 只省约 3%、慢 4.4 倍，可按 UI 说明取舍 |
| avif | `-c:v libaom-av1 -crf 22 -b:v 0 -still-picture 1 -cpu-used 6` | `crf 30` | `crf 40` | cpu-used 必加，否则单图 >180s |
| mp4/mov/mkv（x264） | `-preset slow -crf 17 -pix_fmt yuv420p -c:a aac -b:a 160k` | `medium / 22 / 128k` | `veryfast / 27 / 96k` | 视频内音频保持 CBR（seek/兼容）；mp4/mov 保持 `+faststart` |
| webm（vp9） | `-c:v libvpx-vp9 -crf 26 -b:v 0 -row-mt 1 -deadline good -cpu-used 2 -c:a libopus -b:a 128k -vbr constrained` | `crf 33 / cpu 3 / 96k` | `crf 42 / cpu 4 / 64k` | deadline/cpu-used 必加；禁用 realtime |
| mp3 | `-c:a libmp3lame -q:a 0` | `-q:a 2` | `-q:a 5` | VBR；极少数老车机 seek 不准，介意可回退 CBR 256/192/128 |
| m4a/aac | `-c:a aac -q:a 2` | `-q:a 1` | `-q:a 0.5` | 原生 AAC-LC VBR，兼容无问题 |
| opus | `-c:a libopus -b:a 160k -vbr constrained` | `128k` | `64k` | constrained 让实际码率=名义码率 |
| ogg（未实测，外推） | `-c:a libvorbis -q:a 6` | `-q:a 4` | `-q:a 2` | 与 aac 档位大致对齐，落地前抽测 |

硬件编码器（本机无 GPU，未实测）：保持现有映射方式、只换新 crf/vp9Crf 数值（nvenc `-cq`、qsv `-global_quality`、amf qp、videotoolbox 质量档、vp9_qsv global_quality）；硬件档的实际画质通常比同数值软件档低一截，真机验证时若发现 high 档硬件输出明显差，可给硬件路径 crf 偏移 -2。avi/wmv/gif 不在本基准范围，维持现状。

用户手动指定 audioBitrateKbps / videoCrf / imageQuality 时应继续覆盖预设（现逻辑已支持）；注意新结构拆了 audioKbps 为分编码字段，手动码率对 mp3/aac VBR 档的语义需在代码里定清：建议手动指定码率时对所有音频格式走 CBR/constrained 目标码率，VBR q 只在未手动指定时用。

## 5. 新预设验证实测与调参前后对比

新预设全矩阵实测（opus balanced 验证时用 96k，推荐值改 128k，见对比表注）：
| 参数 | 体积 KB | 耗时 s | PSNR dB | SSIM | SNR dB |
|---|---:|---:|---:|---:|---:|
| jpg high q2 | 1052.1 | 0.41 | 38.49 | 0.9598 | — |
| webp high q92 m6 | 449.5 | 1.79 | 28.16 | 0.8606 | — |
| png high cl6 | 1948.4 | 0.76 | 99.00 | 1.0000 | — |
| avif high crf22 cpu6 | 534.2 | 17.27 | 41.90 | 0.9782 | — |
| jpg balanced q5 | 517.5 | 0.34 | 32.75 | 0.8871 | — |
| webp balanced q80 m6 | 224.9 | 1.50 | 27.66 | 0.8245 | — |
| png balanced cl6 | 1948.4 | 0.70 | 99.00 | 1.0000 | — |
| avif balanced crf30 cpu6 | 319.8 | 16.51 | 37.88 | 0.9375 | — |
| jpg small q10 | 274.5 | 0.32 | 29.61 | 0.8181 | — |
| webp small q60 m4 | 148.0 | 0.79 | 27.15 | 0.7966 | — |
| png small cl9 | 1890.2 | 3.11 | 99.00 | 1.0000 | — |
| avif small crf40 cpu6 | 152.6 | 12.69 | 34.02 | 0.8867 | — |
| mp4 high crf17 slow aac160k | 3069.3 | 16.30 | 50.69 | 0.9988 | — |
| webm high vp9crf26 good cpu2 opus128k | 2790.2 | 30.64 | 49.17 | 0.9980 | — |
| mp4 balanced crf22 medium aac128k | 2119.4 | 8.74 | 45.58 | 0.9964 | — |
| webm balanced vp9crf33 good cpu3 opus96k | 2049.7 | 23.05 | 45.63 | 0.9964 | — |
| mp4 small crf27 veryfast aac96k | 1043.0 | 4.69 | 39.45 | 0.9877 | — |
| webm small vp9crf42 good cpu4 opus64k | 1106.4 | 20.74 | 41.14 | 0.9918 | — |
| mp3 high VBRq0 | 244.5 | 0.54 | — | — | 23.3 |
| opus high 160k constrained | 198.0 | 0.79 | — | — | 21.51 |
| m4a high aacVBRq2 | 263.9 | 1.51 | — | — | 21.06 |
| mp3 balanced VBRq2 | 149.0 | 0.47 | — | — | 19.68 |
| opus balanced 96k constrained | 119.1 | 0.49 | — | — | 17.25 |
| m4a balanced aacVBRq1 | 181.2 | 1.17 | — | — | 19.69 |
| mp3 small VBRq5 | 88.6 | 0.49 | — | — | 17.65 |
| opus small 64k constrained | 79.8 | 0.44 | — | — | 16.05 |
| m4a small aacVBRq0.5 | 122.3 | 1.14 | — | — | 18.47 |

### 旧 → 新对比
| 格式·档 | 旧 KB / s | 新 KB / s | 体积变化 | 耗时变化 | 质量变化 |
|---|---|---|---:|---:|---|
| jpg high | 1052 / 0.5 | 1052 / 0.4 | +0% | -18% | PSNR 38.49→38.49 |
| jpg balanced | 618 / 0.4 | 518 / 0.3 | -16% | -8% | PSNR 33.95→32.75 |
| jpg small | 334 / 0.4 | 274 / 0.3 | -18% | -16% | PSNR 30.39→29.61 |
| webp high | 546 / 0.9 | 450 / 1.8 | -18% | +92% | PSNR 28.24→28.16 |
| webp balanced | 267 / 0.8 | 225 / 1.5 | -16% | +76% | PSNR 27.74→27.66 |
| webp small | 164 / 0.9 | 148 / 0.8 | -10% | -17% | PSNR 27.24→27.15 |
| png small | 1948 / 0.8 | 1890 / 3.1 | -3% | +266% | 无损不变 |
| mp4 high | 2878 / 17.1 | 3069 / 16.3 | +7% | -5% | PSNR 49.66→50.69 |
| mp4 balanced | 2348 / 9.7 | 2119 / 8.7 | -10% | -10% | PSNR 46.60→45.58 |
| mp4 small | 1357 / 9.9 | 1043 / 4.7 | -23% | -52% | PSNR 41.31→39.45 |
| webm high | 2984 / 95.9 | 2790 / 30.6 | -6% | -68% | PSNR 50.88→49.17 |
| webm balanced | 2139 / 70.1 | 2050 / 23.1 | -4% | -67% | PSNR 46.57→45.63 |
| webm small | 1331 / 65.4 | 1106 / 20.7 | -17% | -68% | PSNR 42.56→41.14 |
| mp3 high | 314 / 0.6 | 244 / 0.5 | -22% | -16% | SNR 21.62→23.3 |
| mp3 balanced | 236 / 0.6 | 149 / 0.5 | -37% | -24% | SNR 18.76→19.68 |
| mp3 small | 157 / 0.6 | 89 / 0.5 | -44% | -17% | SNR 16.67→17.65 |
| m4a high | 292 / 1.1 | 264 / 1.5 | -9% | +36% | SNR 20.55→21.06 |
| m4a balanced | 227 / 1.3 | 181 / 1.2 | -20% | -11% | SNR 19.69→19.69 |
| m4a small | 158 / 1.1 | 122 / 1.1 | -22% | +0% | SNR 17.96→18.47 |
| opus high | 326 / 0.6 | 198 / 0.8 | -39% | +33% | SNR 22.96→21.51（旧实际码率约 261kbps，新 158kbps） |
| opus balanced | 326 / 0.6 | 159 / 0.5 | -51% | -17% | SNR 22.96→18.69（旧实际约 261kbps，新 127kbps） |
| opus small | 243 / 0.8 | 80 / 0.4 | -67% | -50% | SNR 21.32→16.05（旧实际约 194kbps，新 64kbps） |
png high/balanced 不变（1948 KB）；avif 旧参数超时无可比值，新三档 534/320/153 KB、17.3/16.5/12.7 秒。

### 结论

- **差距拉开**：旧三档体积比（high:balanced:small）mp4 为 2.1:1.7:1、webm 2.2:1.6:1、opus 1.3:1.3:1（high=balanced）、png 1:1:1；新为 mp4 2.9:2.0:1、webm 2.5:1.9:1、opus 2.5:2.0:1、jpg 3.8:1.9:1、mp3 2.8:1.7:1、m4a 2.2:1.5:1、webp 3.0:1.5:1、avif 3.5:2.1:1。每档都有明确存在感。
- **均衡档站在拐点**：mp4 balanced 体积 -10%（crf22 + 音频 128k），SSIM 0.9970→0.9964；jpg -16%、webp -16%、mp3 -37% 且 SNR 反升、m4a -20% 同 SNR。均衡档是三档里体积/画质比最优的一档，符合默认档定位。
- **速度大修**：webm 三档耗时 -68%/-67%/-68%（96→31s、70→23s、65→21s，5 秒 720p）；avif 从 >180s 超时降到 13–17s；mp4 small -53% 耗时。代价是 webm PSNR 降 1.4–1.7dB（cpu-used 换速度 + crf 微调），SSIM 仍 ≥0.9918，感知影响远小于速度收益。
- **high 档名实相符**：mp4 high 体积 +7% 换 PSNR +1.03dB（crf17）；jpg high 不变；webp high -18% 体积、SSIM 只降 0.005（q92 method6 替代 q95）；音频 high 全部更小且 SNR 持平或更高（mp3 +1.68dB、m4a +0.51dB），opus high 实际码率从虚标 261k 回到 158k。
- **small 档真的小**：mp4 -23%、webm -17%、jpg -18%、mp3 -44%、m4a -22%、opus -67%（含纠正虚标），质量下降均在小档预期内（mp4 PSNR 39.45、webm 41.14 仍属可用）。
- **兼容性未动**：仍是 H.264 High/yuv420p/AAC-LC、VP9/Opus、libmp3lame VBR、原生 AAC VBR、libwebp、libaom still-picture，均为播放器通用组合；未引入 10bit、HEVC、AV1 视频等兼容风险项。

## 6. 落地前待验证

1. 真机 ffmpeg 6.0 抽测每格式一档（参数兼容性已确认，数值可能微差），重点 webm 耗时与 avif 耗时在用户 CPU 上的表现；若 avif 仍太慢，balanced/small 可试 `-cpu-used 8`（本机与 6 输出相同，6.0 行为可能不同）或在 UI 给 avif 加耗时提示。
2. 用真实照片/相机视频复核 balanced 档（合成源对 crf 与 webp quality 的绝对感受有偏差）；若真实视频 crf22 噪点涂抹明显，可把 balanced crf 降回 21（体积约 +9%）。
3. 硬件编码路径（qsv/nvenc 等）用新 crf 数值真机看画质，必要时加 -2 偏移。
4. mp3 VBR 与 aac VBR 在用户常用播放器（手机/车机）各试一首，确认 seek 与时长显示正常。
