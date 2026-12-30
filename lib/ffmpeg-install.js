// One-click ffmpeg install for Windows (v0.10.3, deficiency item 10).
// v0.10.1 download acceleration: same pinned gyan.dev package, fetched with
// 8 parallel Range segments into a fixed-name .part file with a sidecar
// JSON, so an interrupted download resumes only the missing bytes. A
// segment that keeps failing, or a server that ignores Range, falls back
// to a plain single-connection download. SHA-256 verification is unchanged
// and still gates extraction/execution.
//
// Design constraints agreed with the user:
// - Nothing downloads silently. This module only runs when the user clicks
//   "一键安装 ffmpeg" in the panel, or explicitly confirms the agent tool.
// - The download is pinned to one trusted build and verified by SHA-256
//   before anything is extracted or executed. A hash mismatch deletes the
//   package and reports an error; the bytes are never run.
// - ffmpeg.exe / ffprobe.exe land in the plugin's own data directory
//   (per-user, no admin rights, system PATH is never touched), so plugin
//   upgrades/uninstalls do not lose or break them.
// - Windows only for now. macOS/Linux get manual install guidance.
//
// Source choice: gyan.dev "release essentials" build, pinned to 9.1.
// - gyan.dev is the build provider ffmpeg.org links for Windows, and its
//   essentials build includes libx264/libvpx/libmp3lame/libwebp/libass/
//   libfreetype (watermark + burned subtitles keep working).
// - The versioned package URL is immutable (unlike the rolling
//   ffmpeg-release-essentials.zip alias), and gyan.dev publishes a
//   matching .sha256 file; the expected hash below was read from
//   https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip.sha256
//   and the size from the package's Content-Length, both verified
//   2026-12-30. BtbN FFmpeg-Builds win64 gpl was the alternative; its
//   current zip is ~208 MB vs ~114 MB here, so gyan essentials wins on
//   download size for the same GPL static build class.
// - License: gyan.dev builds are GPLv3. The plugin itself stays MIT and
//   does not bundle or redistribute ffmpeg; it downloads it from gyan.dev
//   at the user's request, keeps the build's LICENSE next to the binaries,
//   and records the source URL in install.json. See README "ffmpeg 来源与许可证".
import { createHash } from 'node:crypto';
import { promises as fs, createWriteStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { spawn } from 'node:child_process';

export const FFMPEG_DOWNLOAD = {
  version: '9.1',
  buildName: 'gyan.dev release essentials (win64, static, GPLv3)',
  url: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
  checksumUrl: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip.sha256',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  sizeBytes: 119467219,
  sourceName: 'gyan.dev 官方源',
  // v0.10.2 multi-source: every URL below serves the SAME pinned package
  // (identical size; first-256KB hash verified equal across gyan.dev and
  // the GyanD GitHub release 2026-12-30), so the pinned SHA256 below gates
  // all of them and .part resume bytes are reusable across sources.
  // Real-device evidence: 8 parallel connections to gyan.dev still gave
  // ~0.2 MB/s (cross-border total bandwidth bottleneck), so the fix is
  // choosing a faster route, not more connections on one route.
  // - official: gyan.dev itself + GyanD/codexffmpeg GitHub release (the
  //   same release winget's Gyan.FFmpeg manifest points at).
  // - backup: our own repo Release re-hosting the unmodified official
  //   package (GPLv3: LICENSE inside the package + source links in the
  //   release notes; see README). Until the maintainer uploads it, this
  //   URL 404s and the installer falls back to official automatically.
  // - mirror: gh-proxy style accelerators for the two GitHub URLs. They
  //   are untrusted transport only; SHA256 pinning is the trust anchor.
  sources: [
    { id: 'gyan', group: 'official', name: 'gyan.dev 官方源', url: 'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip' },
    { id: 'gyand-github', group: 'official', name: 'GyanD GitHub 官方发布', url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' },
    { id: 'backup-release', group: 'backup', name: '备份源（插件仓库 Release）', url: 'https://github.com/nxjwqwe/dsh-media-convert/releases/download/ffmpeg-9.1/ffmpeg-9.1-essentials_build.zip' },
    { id: 'mirror-backup-1', group: 'mirror', name: '备份源镜像 gh-proxy.com', url: 'https://gh-proxy.com/https://github.com/nxjwqwe/dsh-media-convert/releases/download/ffmpeg-9.1/ffmpeg-9.1-essentials_build.zip' },
    { id: 'mirror-backup-2', group: 'mirror', name: '备份源镜像 gh-proxy.org', url: 'https://gh-proxy.org/https://github.com/nxjwqwe/dsh-media-convert/releases/download/ffmpeg-9.1/ffmpeg-9.1-essentials_build.zip' },
    { id: 'mirror-gyand-1', group: 'mirror', name: '官方 GitHub 镜像 gh-proxy.com', url: 'https://gh-proxy.com/https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' },
    { id: 'mirror-gyand-2', group: 'mirror', name: '官方 GitHub 镜像 gh-proxy.org', url: 'https://gh-proxy.org/https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' },
  ],
  license: 'GPLv3',
  licenseUrl: 'https://www.gyan.dev/ffmpeg/builds/',
};

// Plugin data directory: per-user, outside the plugin folder so upgrades
// and uninstalls keep the downloaded binaries. Windows uses
// %LOCALAPPDATA%\dsh-media-convert; elsewhere ~/.dsh-media-convert.
// DSH_MEDIA_CONVERT_DATA_DIR overrides (tests, portable setups).
export function pluginDataDir(env = process.env, platform = process.platform) {
  if (env.DSH_MEDIA_CONVERT_DATA_DIR) return env.DSH_MEDIA_CONVERT_DATA_DIR;
  if (platform === 'win32' && env.LOCALAPPDATA) {
    return path.join(env.LOCALAPPDATA, 'dsh-media-convert');
  }
  const home = env.USERPROFILE || env.HOME || os.homedir();
  return path.join(home, '.dsh-media-convert');
}

export function downloadedFfmpegDir(env = process.env, platform = process.platform) {
  return path.join(pluginDataDir(env, platform), 'ffmpeg', 'bin');
}

export function downloadedBinaryPath(kind, env = process.env, platform = process.platform) {
  const exe = platform === 'win32' ? `${kind}.exe` : kind;
  return path.join(downloadedFfmpegDir(env, platform), exe);
}

// ---------- minimal ZIP reader (store + deflate, central directory) ----------
// Only the entries we ask for are inflated, so the 114 MB package never
// expands wholesale. CRC-32 of every extracted entry is verified. ZIP64
// archives are rejected with a clear error (the pinned package is <4 GB
// and does not need it).

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

export function listZipEntries(buffer) {
  // Find End Of Central Directory (scan the last 64 KB + 22 bytes).
  const minPos = Math.max(0, buffer.length - 22 - 65536);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('下载包不是有效的 zip 文件，已删除，请重新安装。');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    throw new Error('下载包是 ZIP64 格式，本插件暂不支持解压，已删除，请改用手动安装 ffmpeg。');
  }
  const entries = [];
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('下载包的目录损坏，已删除，请重新安装。');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('下载包是 ZIP64 格式，本插件暂不支持解压，已删除，请改用手动安装 ffmpeg。');
    }
    entries.push({ name, method, crc, compressedSize, size, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function extractZipEntry(buffer, entry) {
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== 0x04034b50) {
    throw new Error(`下载包中「${entry.name}」的位置损坏，已删除下载包，请重新安装。`);
  }
  const nameLen = buffer.readUInt16LE(offset + 26);
  const extraLen = buffer.readUInt16LE(offset + 28);
  const start = offset + 30 + nameLen + extraLen;
  const compressed = buffer.subarray(start, start + entry.compressedSize);
  if (compressed.length !== entry.compressedSize) {
    throw new Error(`下载包中「${entry.name}」不完整，已删除下载包，请重新安装。`);
  }
  let data;
  if (entry.method === 0) data = Buffer.from(compressed);
  else if (entry.method === 8) data = inflateRawSync(compressed);
  else throw new Error(`下载包用了不支持的压缩方式（${entry.method}），已删除，请改用手动安装 ffmpeg。`);
  if (data.length !== entry.size || crc32(data) !== entry.crc) {
    throw new Error(`下载包中「${entry.name}」校验未通过，已删除下载包，请重新安装。`);
  }
  return data;
}

// Pick bin/ffmpeg.exe, bin/ffprobe.exe and the top-level LICENSE out of
// the gyan package layout (ffmpeg-<ver>-essentials_build/bin/...).
export function pickFfmpegEntries(entries) {
  const byBase = (base) => entries.find((e) => {
    const parts = e.name.replace(/\\/g, '/').split('/');
    return parts[parts.length - 1].toLowerCase() === base;
  });
  const ffmpeg = entries.find((e) => /(^|\/)bin\/ffmpeg\.exe$/i.test(e.name.replace(/\\/g, '/')));
  const ffprobe = entries.find((e) => /(^|\/)bin\/ffprobe\.exe$/i.test(e.name.replace(/\\/g, '/')));
  const license = byBase('license') || byBase('license.txt');
  return { ffmpeg, ffprobe, license };
}

// ---------- segmented download planning / speed ----------

// 8 parallel connections by default. When a single connection is throttled
// per-connection (common on long-haul routes to gyan.dev), parallel Range
// segments multiply throughput without changing the package or the source.
export const DOWNLOAD_SEGMENTS = 8;
export const SEGMENT_RETRIES = 2; // retries after the first attempt
// Below this size a single connection is simpler and just as fast; it also
// keeps tiny test packages on the plain path.
export const SEGMENT_THRESHOLD_BYTES = 4 * 1024 * 1024;

// Split [0, totalBytes) into segmentCount contiguous ranges. Segment size
// is ceil(total/count); the last segment carries the remainder and may be
// shorter. Ranges are inclusive-end, matching HTTP Range semantics.
export function planDownloadSegments(totalBytes, segmentCount = DOWNLOAD_SEGMENTS) {
  const total = Math.floor(Number(totalBytes) || 0);
  if (total <= 0) return [];
  const count = Math.max(1, Math.min(Math.floor(segmentCount) || 1, total));
  const size = Math.ceil(total / count);
  const segments = [];
  for (let start = 0, index = 0; start < total; start += size, index += 1) {
    const end = Math.min(total - 1, start + size - 1);
    segments.push({ index, start, end, size: end - start + 1 });
  }
  return segments;
}

// Parse "bytes <start>-<end>/<total>" from a 206 Content-Range header.
// Returns null for anything malformed (including a "*" total, which we do
// not accept: segment bytes are only written at a verified offset).
export function parseContentRange(value) {
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/.exec(String(value || '').trim());
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
}

function headerValue(response, name) {
  const headers = response && response.headers;
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  return headers[name] || headers[name.toLowerCase()] || '';
}

// Speed/ETA from a sliding 5-second window of (time, downloadedBytes)
// samples. A window average is steadier than per-chunk instantaneous speed
// (which swings wildly with parallel segments) and reacts within seconds
// when the route slows down. Unknown speed -> etaSeconds -1.
export const SPEED_WINDOW_MS = 5000;
export function computeSpeedEta(samples, downloadedBytes, totalBytes, nowMs, windowMs = SPEED_WINDOW_MS) {
  if (totalBytes > 0 && downloadedBytes >= totalBytes) {
    return { speedBytesPerSec: 0, etaSeconds: 0 };
  }
  const windowStart = nowMs - windowMs;
  const inWindow = (samples || []).filter((s) => s.t >= windowStart);
  // Keep one anchor sample from just before the window so the span is real.
  const before = (samples || []).filter((s) => s.t < windowStart);
  const anchor = before.length ? before[before.length - 1] : null;
  const points = anchor ? [anchor, ...inWindow] : inWindow;
  if (points.length < 2) return { speedBytesPerSec: 0, etaSeconds: -1 };
  const first = points[0];
  const last = points[points.length - 1];
  const spanMs = last.t - first.t;
  const deltaBytes = last.bytes - first.bytes;
  if (spanMs < Math.min(500, windowMs / 2) || deltaBytes <= 0) return { speedBytesPerSec: 0, etaSeconds: -1 };
  const speedBytesPerSec = Math.round((deltaBytes / spanMs) * 1000);
  if (!(totalBytes > 0) || speedBytesPerSec <= 0) {
    return { speedBytesPerSec, etaSeconds: -1 };
  }
  const remaining = Math.max(0, totalBytes - downloadedBytes);
  return { speedBytesPerSec, etaSeconds: Math.ceil(remaining / speedBytesPerSec) };
}

function createSpeedTracker(nowImpl, windowMs = SPEED_WINDOW_MS) {
  let samples = [];
  const sampleIntervalMs = Math.min(100, Math.max(10, windowMs / 10));
  return {
    reset(downloadedBytes) {
      samples = [{ t: nowImpl(), bytes: downloadedBytes }];
    },
    update(downloadedBytes, totalBytes) {
      const nowMs = nowImpl();
      const last = samples[samples.length - 1];
      if (!last || nowMs - last.t >= sampleIntervalMs || downloadedBytes >= totalBytes) {
        samples.push({ t: nowMs, bytes: downloadedBytes });
      }
      // Prune to the window plus one anchor, so the array stays tiny.
      const cutoff = nowMs - windowMs;
      while (samples.length > 2 && samples[1].t < cutoff) samples.shift();
      return computeSpeedEta(samples, downloadedBytes, totalBytes, nowMs, windowMs);
    },
  };
}

// ---------- multi-source probing (v0.10.2) ----------
// Candidate sources for a panel choice: auto = everything, official =
// official group only, backup = backup + mirrors with official appended
// as fallback (backup Release may not be uploaded yet; never get stuck).
export function downloadCandidates(download, choice = 'auto') {
  const sources = Array.isArray(download.sources) && download.sources.length
    ? download.sources
    : [{ id: 'default', group: 'official', name: download.sourceName || '', url: download.url }];
  if (choice === 'official') return sources.filter((src) => src.group === 'official');
  if (choice === 'backup') {
    return [
      ...sources.filter((src) => src.group === 'backup' || src.group === 'mirror'),
      ...sources.filter((src) => src.group === 'official'),
    ];
  }
  return [...sources];
}

// v0.10.3 anti-throttling (technical notes; user-visible copy only ever
// shows the result: which source, current speed, ETA, and switches).
// Real-device evidence: a mirror can burst fast, then throttle hard after
// ~20-30% of the package, while the official route is slow but steady.
// No opening probe can see throttling that starts tens of MB in, so the
// probe only eliminates unavailable/extremely slow routes and orders URLs
// inside a route; the download-time watchdog (below) is what actually
// catches a route collapsing mid-download and switches, reusing .part.
export const PROBE_BYTES = 2 * 1024 * 1024;
export const PROBE_TIMEOUT_MS = 15000;
// If at least one route URL has already proven usable by this point, do
// not keep the user waiting for the slowest probe: pending probes are
// deferred (kept as takeover/fallback URLs, just not assigned first).
export const PROBE_DECISION_MS = 4000;
// A probed URL slower than this is "extremely slow": in auto mode it does
// not get to lead just because it answered.
export const PROBE_EXTREME_SLOW_BPS = 100 * 1024;
// Whole-route slow-switch watchdog defaults (all injectable via opts).
export const SLOW_MIN_ELAPSED_MS = 15000;
export const SLOW_SPEED_BPS = 512 * 1024; // 0.5 MB/s
export const SLOW_SUSTAIN_MS = 10000;
export const SLOW_PEAK_MIN_BPS = 1024 * 1024; // 1 MB/s
export const SLOW_PEAK_DROP_RATIO = 0.2;
// Per-segment takeover defaults: a segment with no progress, or far
// slower than its peers for a sustained stretch, is cancelled and its
// remaining sub-range continues on another URL of the same route.
export const SEGMENT_STALL_MS = 8000;
export const SEGMENT_SLOW_MIN_ELAPSED_MS = 15000;
export const SEGMENT_SLOW_SUSTAIN_MS = 5000;
export const SEGMENT_SLOW_RATIO = 0.25;
export const MAX_SEGMENT_TAKEOVERS = 6;
export const RETRY_BACKOFF_MS = 500;

export function isProbeEligible(src) {
  return Boolean(src && src.ok && !(src.speedBytesPerSec > 0
    && src.speedBytesPerSec < PROBE_EXTREME_SLOW_BPS));
}

// Sustained probe speed from chunk samples: exclude first-byte latency
// (speed after the first chunk) and take the slower of that and the
// second-half ("tail") window, so an opening burst that is already
// throttling inside the sample does not flatter the result. Falls back
// to plain overall speed when samples are too coarse to judge.
export function computeProbeSpeed(samples, startedMs, endedMs) {
  const total = samples && samples.length ? samples[samples.length - 1].bytes : 0;
  if (!(total > 0)) return 0;
  const overall = Math.round((total / Math.max(1, endedMs - startedMs)) * 1000);
  const sustained = [];
  const first = samples[0];
  if (samples.length > 1 && endedMs - first.t >= 20 && total - first.bytes >= 1024) {
    sustained.push(((total - first.bytes) / (endedMs - first.t)) * 1000);
  }
  const half = total / 2;
  const anchorIndex = samples.findIndex((sample) => sample.bytes >= half);
  if (anchorIndex > 0) {
    const anchor = samples[anchorIndex - 1];
    if (endedMs - anchor.t >= 20 && total - anchor.bytes >= 1024) {
      sustained.push(((total - anchor.bytes) / (endedMs - anchor.t)) * 1000);
    }
  }
  if (!sustained.length) return overall;
  return Math.round(Math.min(...sustained));
}

// Probe each candidate with a Range GET and rank by sustained speed.
// A candidate only counts if it answers 206 with Content-Range total
// exactly the pinned size (a mirror serving something else is rejected
// before a single package byte is trusted). A probe that times out
// after delivering a meaningful sample still counts, at its measured
// (slow) speed, instead of being lumped in with hard failures. Failed
// probes sort last but stay in the list as last-resort fallbacks.
// Probe bytes are discarded; they are never written to .part.
export async function probeDownloadSources(fetchImpl, candidates, opts = {}) {
  const sizeBytes = opts.sizeBytes || 0;
  const probeBytes = Math.min(opts.probeBytes || PROBE_BYTES, sizeBytes || PROBE_BYTES);
  const timeoutMs = opts.timeoutMs || PROBE_TIMEOUT_MS;
  const decisionMs = opts.decisionMs ?? PROBE_DECISION_MS;
  const nowImpl = typeof opts.nowImpl === 'function' ? opts.nowImpl : () => Date.now();
  const controllers = candidates.map(() => new AbortController());
  const deferred = candidates.map(() => false);
  const results = new Array(candidates.length).fill(null);
  let eligibleCount = 0;

  const probeOne = async (src, index) => {
    const started = nowImpl();
    const controller = controllers[index];
    let timedOut = false;
    let received = 0;
    let rangeValid = false;
    const samples = [];
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
    const onAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const response = await fetchImpl(src.url, {
        redirect: 'follow', signal: controller.signal,
        headers: { Range: `bytes=0-${probeBytes - 1}` },
      });
      if (!response || response.status !== 206 || !response.body) {
        throw new Error(`HTTP ${response ? response.status : '无响应'}`);
      }
      const range = parseContentRange(headerValue(response, 'content-range'));
      if (!range || range.start !== 0 || (sizeBytes && range.total !== sizeBytes)) {
        throw new Error('Content-Range 与固定包大小不一致');
      }
      rangeValid = true;
      for await (const chunk of response.body) {
        received += Buffer.isBuffer(chunk) ? chunk.length : Buffer.from(chunk).length;
        samples.push({ t: nowImpl(), bytes: received });
        if (received >= probeBytes) break;
      }
      const ended = nowImpl();
      return {
        ...src, index, ok: received > 0,
        probeBytes: received, probeMs: Math.max(1, ended - started),
        probeFirstByteMs: samples.length ? Math.max(0, samples[0].t - started) : -1,
        speedBytesPerSec: computeProbeSpeed(samples, started, ended),
      };
    } catch (error) {
      const ended = nowImpl();
      if (deferred[index]) {
        return {
          ...src, index, ok: false, probeDeferred: true,
          probeBytes: received, probeMs: Math.max(1, ended - started),
          speedBytesPerSec: 0, probeError: 'deferred',
        };
      }
      // Timed out mid-sample but delivered enough to measure: count it
      // as a slow-but-real route rather than a failure.
      const minSample = Math.min(256 * 1024, probeBytes);
      if (timedOut && rangeValid && received >= minSample
        && !(opts.signal && opts.signal.aborted)) {
        return {
          ...src, index, ok: true, probeTimedOut: true,
          probeBytes: received, probeMs: Math.max(1, ended - started),
          probeFirstByteMs: samples.length ? Math.max(0, samples[0].t - started) : -1,
          speedBytesPerSec: computeProbeSpeed(samples, started, ended),
        };
      }
      return {
        ...src, index, ok: false, probeBytes: received,
        probeMs: Math.max(1, ended - started), speedBytesPerSec: 0,
        probeError: error && error.message ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    }
  };

  const pending = candidates.map((src, index) => probeOne(src, index).then((result) => {
    results[index] = result;
    if (isProbeEligible(result)) eligibleCount += 1;
    return result;
  }));
  if (decisionMs > 0 && candidates.length > 1) {
    let decisionTimer = null;
    const decision = new Promise((resolve) => {
      decisionTimer = setTimeout(resolve, decisionMs);
    });
    await Promise.race([Promise.all(pending), decision]);
    clearTimeout(decisionTimer);
    if (eligibleCount > 0) {
      // A usable route is proven; stop waiting on the rest. Pending
      // probes become deferred fallback URLs, not failures.
      candidates.forEach((src, index) => {
        if (!results[index]) { deferred[index] = true; controllers[index].abort(); }
      });
    }
  }
  await Promise.all(pending);
  return results.sort((a, b) => (b.ok - a.ok)
    || (b.speedBytesPerSec - a.speedBytesPerSec) || (a.index - b.index));
}

// ---------- download routes (v0.10.3) ----------
// A route is a pool of URLs serving the same pinned package; segments
// are spread across the pool, so one throttled mirror only slows its
// own segments (which then get taken over by another URL in the pool).
// Auto mode leads with the backup/mirror pool (fast opening) and keeps
// the official pool as the steady fallback the watchdog switches to.
// Manual official/backup choices are respected: official stays
// official-only, backup leads with the backup pool. Within a pool,
// probe order only ranks URLs; it never promotes official ahead of an
// eligible mirror in auto mode (the v0.10.2 failure: a small opening
// sample let the slow-but-steady official route win and stay).
export function buildDownloadRoutes(candidates, choice = 'auto') {
  const list = (candidates || []).map((src, i) => ({ ...src, index: src.index ?? i }));
  const nonOfficial = list.filter((src) => src.group !== 'official');
  const official = list.filter((src) => src.group === 'official');
  const bySpeed = (a, b) => ((b.speedBytesPerSec || 0) - (a.speedBytesPerSec || 0))
    || (a.index - b.index);
  const makeRoute = (id, pool) => {
    if (!pool.length) return null;
    const eligible = pool.filter((src) => isProbeEligible(src)).sort(bySpeed);
    const deferredUrls = pool.filter((src) => src.probeDeferred);
    const extreme = pool.filter((src) => src.ok && !isProbeEligible(src)).sort(bySpeed);
    const unprobed = pool.filter((src) => src.ok === undefined);
    const failed = pool.filter((src) => src.ok === false && !src.probeDeferred);
    let urls = [...eligible, ...deferredUrls, ...extreme, ...unprobed];
    const onlyFailed = urls.length === 0;
    if (onlyFailed) urls = failed;
    const name = id === 'backup'
      ? (urls.length > 1 ? '备份源（多镜像）' : (urls[0].name || '备份源'))
      : (urls.length > 1 ? '官方源' : (urls[0].name || '官方源'));
    return {
      id, name, urls, onlyFailed,
      // Eligible to lead: a proven URL, or not probed yet (fallback
      // pool kept in reserve). Extreme/failed-only pools do not lead
      // in auto mode.
      canLead: eligible.length > 0 || unprobed.length > 0,
    };
  };
  const backupRoute = makeRoute('backup', nonOfficial);
  const officialRoute = makeRoute('official', official);
  if (choice === 'official') return [officialRoute].filter(Boolean);
  if (!backupRoute) return [officialRoute].filter(Boolean);
  if (!officialRoute) return [backupRoute];
  if (choice === 'backup') {
    // Respect the manual choice, unless the backup pool is entirely
    // unavailable and official is proven: then official leads and
    // backup stays as last resort instead of wasting a doomed attempt.
    return backupRoute.onlyFailed && officialRoute.canLead
      ? [officialRoute, backupRoute]
      : [backupRoute, officialRoute];
  }
  // auto: mirror/backup pool first when it can lead, official after.
  return backupRoute.canLead
    ? [backupRoute, officialRoute]
    : [officialRoute, backupRoute];
}

// Initial segment -> URL assignment inside a route pool: smooth
// weighted round-robin by probed speed (ratio capped so the fastest
// URL is favoured but never takes everything, and slower/deferred URLs
// still carry a share that takeover can rebalance later).
export function assignSegmentUrls(segmentCount, urls) {
  const count = Math.max(0, Math.floor(segmentCount) || 0);
  if (!count || !urls || !urls.length) return [];
  const maxSpeed = Math.max(0, ...urls.map((u) => (isProbeEligible(u) ? u.speedBytesPerSec || 0 : 0)));
  const weights = urls.map((u) => {
    if (maxSpeed > 0 && isProbeEligible(u) && u.speedBytesPerSec > 0) {
      return Math.max(0.25, Math.min(1, u.speedBytesPerSec / maxSpeed));
    }
    return maxSpeed > 0 ? 0.25 : 1;
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);
  const current = urls.map(() => 0);
  const assignment = [];
  for (let i = 0; i < count; i += 1) {
    let best = 0;
    for (let j = 0; j < urls.length; j += 1) {
      current[j] += weights[j];
      if (current[j] > current[best]) best = j;
    }
    current[best] -= totalWeight;
    assignment.push(best);
  }
  return assignment;
}

// Fixed resume file names inside <dataDir>/ffmpeg: the .part keeps the
// package name so a human can see what it is, and the sidecar JSON records
// per-segment progress. Derived from the pinned URL basename, sanitized.
export function downloadPartPaths(dataDir, download) {
  let base = 'ffmpeg-download.zip';
  try {
    base = path.basename(new URL(download.url).pathname) || base;
  } catch { /* keep default */ }
  base = base.replace(/[^A-Za-z0-9._-]/g, '_');
  const dir = path.join(dataDir, 'ffmpeg');
  const partPath = path.join(dir, `${base}.part`);
  return { partPath, sidecarPath: `${partPath}.json`, singlePath: `${partPath}.single` };
}

// ---------- download + install ----------

function defaultRunner(cmd, argv, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(cmd, argv, { windowsHide: true });
    } catch (error) {
      resolve({ code: -1, stdout, stderr: String(error && error.message || error) });
      return;
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* already gone */ } }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: String(error.message || error) }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, stdout, stderr }); });
  });
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function downloadedInstallInfo(env = process.env, platform = process.platform) {
  const dir = downloadedFfmpegDir(env, platform);
  const ffmpegPath = downloadedBinaryPath('ffmpeg', env, platform);
  const ffprobePath = downloadedBinaryPath('ffprobe', env, platform);
  const installed = (await exists(ffmpegPath)) && (await exists(ffprobePath));
  let meta = null;
  try {
    meta = JSON.parse(await fs.readFile(path.join(path.dirname(dir), 'install.json'), 'utf8'));
  } catch { meta = null; }
  return { installed, dir, ffmpegPath, ffprobePath, meta };
}

// Install state shared by panel polling and the agent tool. One install at
// a time: a second request joins the running one instead of downloading
// twice.
let installState = {
  state: 'idle', // idle | downloading | verifying | extracting | done | failed
  downloadedBytes: 0,
  totalBytes: FFMPEG_DOWNLOAD.sizeBytes,
  percent: 0,
  source: '', // display name, e.g. "gyan.dev 官方源·8连接并行"
  speedBytesPerSec: 0,
  etaSeconds: -1, // -1 = unknown
  segmentsTotal: 0,
  segmentsDone: 0,
  resumedBytes: 0, // bytes reused from a previous interrupted download
  sourceSwitches: 0, // whole-route switches during this install
  segmentTakeovers: 0, // per-segment URL takeovers during this install
  // Result-only selection note for the panel (which source / switched
  // to which); kind+params let the client localize it.
  sourceReason: '',
  sourceReasonKind: '', // auto | manual | switched | unavailable | final
  sourceReasonParams: {},
  message: '',
  error: '',
  ffmpegPath: '',
  ffprobePath: '',
  version: '',
  alreadyInstalled: false,
  startedAt: '',
  finishedAt: '',
};
let installPromise = null;
let installAbortController = null;

// Cancel an in-flight download (panel "取消下载" button). Aborts every
// segment / single-connection request; the installer then deletes the
// .part + sidecar (cancelling deliberately abandons resume progress, as
// the panel copy says) and lands in state 'cancelled', ready to install
// again immediately. Returns false when nothing is downloading.
export function cancelFfmpegInstall() {
  if (!installAbortController || installState.state !== 'downloading') return false;
  installAbortController.abort();
  return true;
}

export function getFfmpegInstallStatus() {
  return { ...installState };
}

function setInstallState(patch) {
  installState = { ...installState, ...patch };
  if (installState.totalBytes > 0) {
    installState.percent = Math.min(100, Math.floor(
      (installState.downloadedBytes / installState.totalBytes) * 100,
    ));
  }
  return getFfmpegInstallStatus();
}

// Core installer. opts are injectable for tests (fake fetch / fake package /
// temp data dir) so the test suite never downloads the real 114 MB.
// opts: { env, platform, dataDir, fetchImpl, download, runner, force,
//         checkSystemFfmpeg: async () => ({found, path, source}),
//         ignoreSystemFfmpeg (panel "模拟未安装" test switch) }
export async function installFfmpeg(opts = {}) {
  if (installPromise) return installPromise;
  installAbortController = new AbortController();
  const signal = installAbortController.signal;
  installPromise = doInstallFfmpeg({ ...opts, signal }).finally(() => {
    installPromise = null;
    installAbortController = null;
  });
  return installPromise;
}

async function doInstallFfmpeg(opts) {
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const download = opts.download || FFMPEG_DOWNLOAD;
  const runner = opts.runner || defaultRunner;
  const dataDir = opts.dataDir || pluginDataDir(env, platform);
  const binDir = path.join(dataDir, 'ffmpeg', 'bin');
  const ffmpegPath = path.join(binDir, platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const ffprobePath = path.join(binDir, platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');

  const signal = opts.signal || null;
  const nowImpl = typeof opts.nowImpl === 'function' ? opts.nowImpl : () => Date.now();
  const cancelled = () => Boolean(signal && signal.aborted);
  const cancelMessage = '已取消下载，未完成产物已清理（取消会放弃断点进度）。可以重新点「一键安装 ffmpeg」。';

  setInstallState({
    state: 'downloading', downloadedBytes: 0, totalBytes: download.sizeBytes || 0,
    percent: 0, source: '', speedBytesPerSec: 0, etaSeconds: -1,
    segmentsTotal: 0, segmentsDone: 0, resumedBytes: 0,
    sourceSwitches: 0, segmentTakeovers: 0,
    sourceReason: '', sourceReasonKind: '', sourceReasonParams: {},
    message: '', error: '', alreadyInstalled: false,
    ffmpegPath: '', ffprobePath: '', version: '',
    startedAt: new Date().toISOString(), finishedAt: '',
  });

  const fail = (message) => {
    setInstallState({
      state: 'failed', error: message, speedBytesPerSec: 0, etaSeconds: -1,
      finishedAt: new Date().toISOString(),
    });
    throw new Error(message);
  };

  if (platform !== 'win32') {
    fail(platform === 'darwin'
      ? '一键安装目前只支持 Windows。macOS 请用 brew install ffmpeg 安装，装好后重启 DSH 再检查。'
      : '一键安装目前只支持 Windows。Linux 请用系统包管理器安装 ffmpeg（如 apt install ffmpeg），装好后重启 DSH 再检查。');
  }

  // Already have a working downloaded copy: do not download again.
  if (!opts.force && (await exists(ffmpegPath)) && (await exists(ffprobePath))) {
    const probe = await runner(ffmpegPath, ['-version']);
    if (probe.code === 0) {
      const version = (probe.stdout || probe.stderr).split('\n')[0].trim();
      setInstallState({
        state: 'done', alreadyInstalled: true, ffmpegPath, ffprobePath, version,
        downloadedBytes: download.sizeBytes || 0, speedBytesPerSec: 0, etaSeconds: 0,
        message: '插件下载版 ffmpeg 已经装好了，不用重复下载。',
        finishedAt: new Date().toISOString(),
      });
      return getFfmpegInstallStatus();
    }
  }

  // A working system ffmpeg wins and must not trigger a duplicate download.
  // The panel's 模拟未安装 switch (ignoreSystemFfmpeg) is the one exception,
  // so the user can test this flow without touching their real ffmpeg.
  if (!opts.ignoreSystemFfmpeg && typeof opts.checkSystemFfmpeg === 'function') {
    const system = await opts.checkSystemFfmpeg();
    if (system && system.found) {
      setInstallState({
        state: 'done', alreadyInstalled: true,
        ffmpegPath: system.path || '', version: system.version || '',
        speedBytesPerSec: 0, etaSeconds: 0,
        message: '本机已存在可用的 ffmpeg，无需再下载插件版。',
        finishedAt: new Date().toISOString(),
      });
      return getFfmpegInstallStatus();
    }
  }

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    fail('当前运行环境没有下载能力，无法一键安装。请手动安装 ffmpeg 后重启 DSH。');
  }

  await fs.mkdir(binDir, { recursive: true });
  const ffmpegDir = path.join(dataDir, 'ffmpeg');
  const { partPath, sidecarPath, singlePath } = downloadPartPaths(dataDir, download);
  const stagingDir = path.join(ffmpegDir, `staging-${Date.now()}`);
  const sourceName = download.sourceName
    || (() => { try { return new URL(download.url).hostname; } catch { return '下载源'; } })();
  const totalBytes = download.sizeBytes || 0;
  const maxBytes = Math.max(totalBytes, 1) * 1.2 + 1024 * 1024;
  // zipPath is whichever file ends up holding the complete package
  // (segmented .part, or the single-connection fallback file).
  let zipPath = partPath;
  let downloaded = 0;
  // preservePart: keep .part + sidecar for resume after a download failure.
  // Cancel and verification failures clear it (cancel abandons resume;
  // a hash mismatch must never be resumed or run).
  let preservePart = false;
  const cleanup = async () => {
    await fs.rm(singlePath, { force: true }).catch(() => {});
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    if (!preservePart) {
      await fs.rm(partPath, { force: true }).catch(() => {});
      await fs.rm(sidecarPath, { force: true }).catch(() => {});
      await fs.rm(`${sidecarPath}.tmp`, { force: true }).catch(() => {});
    }
  };
  // Legacy v0.10.0 temp downloads (download-<ts>.zip.part) carry no resume
  // state and cannot be trusted; remove them so they do not pile up.
  try {
    for (const name of await fs.readdir(ffmpegDir)) {
      if (/^download-\d+\.zip\.part$/.test(name)) {
        await fs.rm(path.join(ffmpegDir, name), { force: true }).catch(() => {});
      }
    }
  } catch { /* directory was just created */ }

  const tracker = createSpeedTracker(nowImpl, opts.speedWindowMs || SPEED_WINDOW_MS);
  const reportProgress = (bytes, patch = {}) => {
    const { speedBytesPerSec, etaSeconds } = tracker.update(bytes, totalBytes);
    setInstallState({ downloadedBytes: bytes, speedBytesPerSec, etaSeconds, ...patch });
  };

  // Plain single-connection download into targetPath (truncates it).
  // Throws on any failure; the caller decides preserve/fail wording.
  const downloadSingle = async (targetPath, sourceLabel, url = download.url) => {
    setInstallState({
      source: sourceLabel, segmentsTotal: 1, segmentsDone: 0, resumedBytes: 0,
      downloadedBytes: 0, speedBytesPerSec: 0, etaSeconds: -1,
    });
    tracker.reset(0);
    const response = await fetchImpl(url, { redirect: 'follow', signal });
    if (!response || !response.ok || !response.body) {
      throw new Error(`下载源返回 HTTP ${response ? response.status : '无响应'}`);
    }
    let received = 0;
    const out = createWriteStream(targetPath);
    try {
      for await (const chunk of response.body) {
        if (cancelled()) throw new Error('cancelled');
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        received += buffer.length;
        if (received > maxBytes) {
          throw new Error('下载的 ffmpeg 包比预期大很多，已停止并删除');
        }
        if (!out.write(buffer)) await new Promise((r) => out.once('drain', r));
        reportProgress(received);
      }
    } catch (error) {
      out.destroy();
      throw error;
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
    return received;
  };

  // Segmented parallel download into partPath with sidecar resume state.
  // `route` is a pool of URLs for the same pinned package (a bare source
  // object is treated as a one-URL pool): segments are spread across the
  // pool, a stalled/far-slower segment is taken over by another URL, and
  // a watchdog aborts the whole route when its sustained speed collapses
  // (slowSwitch) so the caller can continue on the next route reusing
  // .part. User cancel is distinct: it abandons resume progress.
  // Returns { ok, resumedBytes, downloadedBytes, elapsedMs,
  // avgSpeedBytesPerSec, slowSwitch, segmentTakeovers, ... }.
  const downloadSegmented = async (segmentCount, route = null, routeOpts = {}) => {
    const routeUrls = route && Array.isArray(route.urls) && route.urls.length
      ? route.urls
      : [{ name: (route && route.name) || sourceName, url: (route && route.url) || download.url }];
    const routeName = (route && route.name) || routeUrls[0].name || sourceName;
    const startedAtMs = nowImpl();
    const plan = planDownloadSegments(totalBytes, segmentCount);
    const assignment = assignSegmentUrls(plan.length, routeUrls);
    const segments = plan.map((seg, i) => ({
      ...seg, downloadedBytes: 0, done: false,
      urlCursor: assignment[i] || 0, takeovers: 0,
      activeController: null, attemptStartedAt: 0, attemptStartBytes: 0,
      lastProgressAt: 0, slowSince: null, takeoverRequested: false,
      rangeUnsupportedUrls: new Set(),
    }));
    let resumedBytes = 0;
    let segmentTakeovers = 0;
    let slowSwitch = false;
    let switchSpeedBytesPerSec = 0;
    let peakSpeedBytesPerSec = 0;
    // Per-route abort: fired by the slow-switch watchdog only. User
    // cancel travels on `signal` and is checked separately everywhere.
    const routeController = new AbortController();
    const wd = {
      enabled: routeOpts.watchdog !== false && opts.slowSwitchEnabled !== false,
      intervalMs: Math.max(5, opts.watchdogIntervalMs ?? 1000),
      minElapsedMs: opts.slowMinElapsedMs ?? SLOW_MIN_ELAPSED_MS,
      speedBps: opts.slowSpeedBytesPerSec ?? SLOW_SPEED_BPS,
      sustainMs: opts.slowSustainMs ?? SLOW_SUSTAIN_MS,
      peakMinBps: opts.slowPeakMinBytesPerSec ?? SLOW_PEAK_MIN_BPS,
      peakDropRatio: opts.slowPeakDropRatio ?? SLOW_PEAK_DROP_RATIO,
      segmentStallMs: opts.segmentStallMs ?? SEGMENT_STALL_MS,
      segmentSlowMinElapsedMs: opts.segmentSlowMinElapsedMs ?? SEGMENT_SLOW_MIN_ELAPSED_MS,
      segmentSlowSustainMs: opts.segmentSlowSustainMs ?? SEGMENT_SLOW_SUSTAIN_MS,
      segmentSlowRatio: opts.segmentSlowRatio ?? SEGMENT_SLOW_RATIO,
      maxSegmentTakeovers: opts.maxSegmentTakeovers ?? MAX_SEGMENT_TAKEOVERS,
      retryBackoffMs: opts.retryBackoffMs ?? RETRY_BACKOFF_MS,
      takeoverBackoffMs: opts.takeoverBackoffMs ?? 200,
    };
    const resultStats = () => {
      const downloadedBytes = segments.reduce((sum, seg) => sum + seg.downloadedBytes, 0);
      const elapsedMs = Math.max(1, nowImpl() - startedAtMs);
      const deltaBytes = Math.max(0, downloadedBytes - resumedBytes);
      return {
        resumedBytes, downloadedBytes, elapsedMs, deltaBytes,
        avgSpeedBytesPerSec: Math.round((deltaBytes / elapsedMs) * 1000),
        slowSwitch, switchSpeedBytesPerSec, peakSpeedBytesPerSec,
        segmentTakeovers,
      };
    };
    // Abortable short delay for retry/takeover backoff: a transient
    // mirror failure gets a brief pause, not an instant death sentence,
    // but cancel / route switch still interrupt the wait immediately.
    const backoff = (ms) => new Promise((resolve, reject) => {
      if (!(ms > 0)) { resolve(); return; }
      const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
      const onAbort = () => { cleanup(); reject(new Error('aborted')); };
      const cleanup = () => {
        clearTimeout(timer);
        routeController.signal.removeEventListener('abort', onAbort);
        if (signal) signal.removeEventListener('abort', onAbort);
      };
      routeController.signal.addEventListener('abort', onAbort, { once: true });
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });

    // Load resume state only if sidecar + .part agree exactly with the
    // pinned package (sha/size/plan). Anything else restarts clean:
    // resuming bytes of unknown provenance would fail the hash anyway.
    // Cross-route resume: every route serves the same pinned package,
    // so the URL that fetched earlier bytes does not matter.
    let resume = null;
    try {
      const parsed = JSON.parse(await fs.readFile(sidecarPath, 'utf8'));
      const partStat = await fs.stat(partPath).catch(() => null);
      if (parsed
        && String(parsed.sha256 || '').toLowerCase() === String(download.sha256 || '').toLowerCase()
        && parsed.sizeBytes === totalBytes
        && Array.isArray(parsed.segments) && parsed.segments.length === segments.length
        && partStat && partStat.size === totalBytes
        && parsed.segments.every((saved, i) => saved
          && saved.start === segments[i].start && saved.end === segments[i].end
          && Number.isInteger(saved.downloadedBytes)
          && saved.downloadedBytes >= 0 && saved.downloadedBytes <= segments[i].size
          && (!saved.done || saved.downloadedBytes === segments[i].size))) {
        resume = parsed;
      }
    } catch { resume = null; }
    if (resume) {
      resume.segments.forEach((saved, i) => {
        segments[i].downloadedBytes = saved.downloadedBytes;
        segments[i].done = Boolean(saved.done);
        resumedBytes += saved.downloadedBytes;
      });
    } else {
      await fs.rm(partPath, { force: true }).catch(() => {});
      await fs.rm(sidecarPath, { force: true }).catch(() => {});
    }

    const sourceLabel = `${routeName}·${segments.length}连接并行${resumedBytes > 0 ? '·断点续传' : ''}`;
    setInstallState({
      source: sourceLabel, segmentsTotal: segments.length,
      segmentsDone: segments.filter((seg) => seg.done).length,
      resumedBytes, downloadedBytes: resumedBytes,
      speedBytesPerSec: 0, etaSeconds: -1,
    });
    tracker.reset(resumedBytes);

    // Preallocate to full size; segments write at their own offsets.
    const handle = await fs.open(partPath, resume ? 'r+' : 'w+');
    let watchdogTimer = null;
    try {
      if (!resume) await handle.truncate(totalBytes);

      // Sidecar writes are serialized; throttled during streaming, forced
      // on segment completion/failure so a killed DSH resumes accurately.
      let sidecarChain = Promise.resolve();
      let lastSidecarAt = 0;
      const persistSidecar = (force = false) => {
        const nowMs = nowImpl();
        if (!force && nowMs - lastSidecarAt < 1000) return sidecarChain;
        lastSidecarAt = nowMs;
        const snapshot = JSON.stringify({
          version: 1, url: routeUrls[0].url, sourceName: routeName,
          sha256: download.sha256 || '',
          sizeBytes: totalBytes, segmentCount: segments.length,
          segments: segments.map((seg) => ({
            index: seg.index, start: seg.start, end: seg.end,
            downloadedBytes: seg.downloadedBytes, done: seg.done,
          })),
          updatedAt: new Date().toISOString(),
        });
        sidecarChain = sidecarChain.then(async () => {
          await fs.writeFile(`${sidecarPath}.tmp`, snapshot);
          await fs.rename(`${sidecarPath}.tmp`, sidecarPath);
        }).catch(() => {});
        return sidecarChain;
      };
      await persistSidecar(true);

      const progress = () => {
        const bytes = segments.reduce((sum, seg) => sum + seg.downloadedBytes, 0);
        reportProgress(bytes, {
          segmentsDone: segments.filter((seg) => seg.done).length,
        });
        return installState.speedBytesPerSec;
      };
      progress();

      // Watchdog: independent of chunk callbacks, so a fully stalled
      // route/segment (no chunks at all) is still caught. It refreshes
      // the displayed speed each tick, tracks this route's peak window
      // speed, takes over stalled/far-slower segments onto another URL
      // in the pool, and aborts the whole route when sustained speed
      // collapses (absolute floor, or a small fraction of a real peak).
      // Near-complete downloads (<10% left) are left alone to finish.
      let slowSince = null;
      const watchdogTick = () => {
        if (cancelled() || slowSwitch) return;
        const nowMs = nowImpl();
        const bytes = segments.reduce((sum, seg) => sum + seg.downloadedBytes, 0);
        if (totalBytes > 0 && bytes >= totalBytes) return;
        const speed = progress();
        if (speed > peakSpeedBytesPerSec) peakSpeedBytesPerSec = speed;
        const elapsedMs = nowMs - startedAtMs;
        const remainingRatio = totalBytes > 0 ? (totalBytes - bytes) / totalBytes : 1;

        if (wd.enabled && elapsedMs >= wd.minElapsedMs && remainingRatio >= 0.1) {
          const collapsed = speed < wd.speedBps
            || (peakSpeedBytesPerSec > wd.peakMinBps
              && speed < peakSpeedBytesPerSec * wd.peakDropRatio);
          if (collapsed) {
            if (slowSince === null) slowSince = nowMs;
            if (nowMs - slowSince >= wd.sustainMs) {
              slowSwitch = true;
              switchSpeedBytesPerSec = speed;
              routeController.abort();
              return;
            }
          } else {
            slowSince = null;
          }
        } else if (remainingRatio < 0.1) {
          slowSince = null;
        }

        // Per-segment takeover (multi-URL pools only; a one-URL route
        // is handled by segment retry + whole-route switch).
        if (routeUrls.length < 2) return;
        const active = segments.filter((seg) => !seg.done && seg.activeController
          && !seg.takeoverRequested);
        const attemptSpeed = (seg) => {
          const span = Math.max(1, nowMs - seg.attemptStartedAt);
          return ((seg.downloadedBytes - seg.attemptStartBytes) / span) * 1000;
        };
        for (const seg of active) {
          if (seg.takeovers >= wd.maxSegmentTakeovers) continue;
          const attemptElapsed = nowMs - seg.attemptStartedAt;
          const stalled = attemptElapsed >= wd.segmentStallMs
            && nowMs - seg.lastProgressAt >= wd.segmentStallMs;
          let farSlower = false;
          if (!stalled && attemptElapsed >= wd.segmentSlowMinElapsedMs) {
            const peerSpeeds = active
              .filter((other) => other !== seg
                && nowMs - other.attemptStartedAt >= wd.segmentSlowMinElapsedMs)
              .map(attemptSpeed)
              .sort((a, b) => a - b);
            if (peerSpeeds.length) {
              const median = peerSpeeds[Math.floor(peerSpeeds.length / 2)];
              farSlower = median > 0 && attemptSpeed(seg) < median * wd.segmentSlowRatio;
            }
          }
          if (stalled) {
            seg.takeoverRequested = true;
            seg.activeController.abort();
          } else if (farSlower) {
            if (seg.slowSince === null) seg.slowSince = nowMs;
            if (nowMs - seg.slowSince >= wd.segmentSlowSustainMs) {
              seg.takeoverRequested = true;
              seg.activeController.abort();
            }
          } else {
            seg.slowSince = null;
          }
        }
      };
      // Not unref'd: the watchdog must fire even when every segment
      // request is stalled and nothing else keeps the loop busy.
      watchdogTimer = setInterval(watchdogTick, wd.intervalMs);

      const retries = Math.max(0, Math.floor(opts.segmentRetries ?? SEGMENT_RETRIES));
      const downloadSegment = async (seg) => {
        let failures = 0;
        for (;;) {
          if (seg.done) return;
          if (cancelled()) throw new Error('cancelled');
          if (slowSwitch) throw new Error('slow-switch');
          const src = routeUrls[seg.urlCursor % routeUrls.length];
          const start = seg.start + seg.downloadedBytes;
          // Per-attempt controller linked to user cancel + route switch;
          // segment takeover aborts only this attempt.
          const attemptController = new AbortController();
          seg.activeController = attemptController;
          seg.attemptStartedAt = nowImpl();
          seg.attemptStartBytes = seg.downloadedBytes;
          seg.lastProgressAt = seg.attemptStartedAt;
          seg.slowSince = null;
          const linkAbort = () => attemptController.abort();
          routeController.signal.addEventListener('abort', linkAbort, { once: true });
          if (signal) {
            if (signal.aborted) attemptController.abort();
            else signal.addEventListener('abort', linkAbort, { once: true });
          }
          try {
            const response = await fetchImpl(src.url, {
              redirect: 'follow', signal: attemptController.signal,
              headers: { Range: `bytes=${start}-${seg.end}` },
            });
            if (response && response.status === 200) {
              // This URL ignored Range. Another URL in the pool may
              // support it; only when every URL refuses does the
              // caller fall back to single-connection.
              const error = new Error('服务器不支持分段下载');
              error.rangeUnsupported = true;
              throw error;
            }
            if (!response || response.status !== 206 || !response.body) {
              throw new Error(`分段下载返回 HTTP ${response ? response.status : '无响应'}`);
            }
            const range = parseContentRange(headerValue(response, 'content-range'));
            if (!range || range.start !== start || range.end !== seg.end
              || range.total !== totalBytes) {
              throw new Error('分段下载的 Content-Range 与请求不一致');
            }
            for await (const chunk of response.body) {
              if (cancelled()) throw new Error('cancelled');
              if (slowSwitch) throw new Error('slow-switch');
              if (seg.takeoverRequested) throw new Error('segment-takeover');
              const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              if (seg.downloadedBytes + buffer.length > seg.size) {
                throw new Error('分段下载的数据比预期多');
              }
              // Verify-then-write: bytes only land at their checked offset.
              await handle.write(buffer, 0, buffer.length, seg.start + seg.downloadedBytes);
              seg.downloadedBytes += buffer.length;
              seg.lastProgressAt = nowImpl();
              progress();
              persistSidecar();
            }
            if (seg.downloadedBytes !== seg.size) {
              throw new Error('分段下载中途中断');
            }
            seg.done = true;
            await persistSidecar(true);
            progress();
            return;
          } catch (error) {
            await persistSidecar(true);
            if (cancelled() || slowSwitch) throw error;
            if (seg.takeoverRequested) {
              // Keep every byte already written; continue this segment's
              // remaining sub-range on the next URL in the pool.
              seg.takeoverRequested = false;
              seg.takeovers += 1;
              segmentTakeovers += 1;
              setInstallState({
                segmentTakeovers: (routeOpts.takeoverBase || 0) + segmentTakeovers,
              });
              seg.urlCursor = (seg.urlCursor + 1) % routeUrls.length;
              await backoff(wd.takeoverBackoffMs);
              continue;
            }
            if (error.rangeUnsupported) {
              seg.rangeUnsupportedUrls.add(src.url);
              if (seg.rangeUnsupportedUrls.size < routeUrls.length) {
                seg.urlCursor = (seg.urlCursor + 1) % routeUrls.length;
                await backoff(wd.retryBackoffMs);
                continue;
              }
              throw error;
            }
            if (failures >= retries) throw error;
            failures += 1;
            // Retry from where this segment stopped, on the next URL in
            // the pool when there is one, after a short backoff.
            if (routeUrls.length > 1) {
              seg.urlCursor = (seg.urlCursor + 1) % routeUrls.length;
            }
            await backoff(Math.min(4000, wd.retryBackoffMs * (2 ** (failures - 1))));
          } finally {
            routeController.signal.removeEventListener('abort', linkAbort);
            if (signal) signal.removeEventListener('abort', linkAbort);
            if (seg.activeController === attemptController) seg.activeController = null;
          }
        }
      };

      const results = await Promise.allSettled(segments.map((seg) => downloadSegment(seg)));
      await persistSidecar(true);
      const failures = results.filter((r) => r.status === 'rejected');
      if (cancelled()) return { ok: false, cancelled: true, ...resultStats() };
      if (slowSwitch) {
        return {
          ok: false, slowSwitch: true,
          error: new Error('下载源速度过慢，已切换'),
          ...resultStats(),
        };
      }
      if (failures.length) {
        return {
          ok: false,
          rangeUnsupported: failures.some((r) => r.reason && r.reason.rangeUnsupported),
          error: failures[0].reason,
          ...resultStats(),
        };
      }
      return { ok: true, ...resultStats() };
    } finally {
      if (watchdogTimer) clearInterval(watchdogTimer);
      await handle.close().catch(() => {});
    }
  };

  try {
    // --- download: choose a route, watch it, switch routes if needed ---
    const segmentCount = Math.max(1, Math.min(16,
      Math.floor(opts.segmentCount ?? download.segments ?? DOWNLOAD_SEGMENTS) || 1));
    const threshold = opts.segmentThresholdBytes ?? SEGMENT_THRESHOLD_BYTES;
    const useSegments = totalBytes >= threshold && segmentCount > 1;
    const choice = ['auto', 'official', 'backup'].includes(opts.sourceChoice)
      ? opts.sourceChoice : 'auto';
    let candidates = downloadCandidates(download, choice);
    // Probe the leading pool first (backup/mirror pool for auto/backup,
    // official pool for manual official). The fallback pool is only
    // probed when the leading pool has no usable URL, so a fast mirror
    // start is never held up waiting on the slow official route, and
    // probe traffic stays off routes we may never use. User-visible
    // copy shows only the outcome, never how it was measured.
    if (candidates.length > 1 && totalBytes >= threshold && !opts.skipProbe) {
      setInstallState({ source: '正在选择下载源…' });
      const primary = choice === 'official'
        ? candidates.filter((src) => src.group === 'official')
        : candidates.filter((src) => src.group !== 'official');
      const secondary = choice === 'official'
        ? []
        : candidates.filter((src) => src.group === 'official');
      const mergeProbed = (probed) => {
        const byId = new Map(probed.map((src) => [src.id || src.url, src]));
        candidates = candidates.map((src) => byId.get(src.id || src.url) || src);
      };
      if (primary.length) {
        mergeProbed(await probeDownloadSources(fetchImpl, primary, {
          sizeBytes: totalBytes, signal, nowImpl,
          timeoutMs: opts.probeTimeoutMs, probeBytes: opts.probeBytes,
          decisionMs: opts.probeDecisionMs,
        }));
        if (cancelled()) throw new Error('cancelled');
      }
      const primaryIds = new Set(primary.map((src) => src.id || src.url));
      const primaryUsable = candidates.some(
        (src) => primaryIds.has(src.id || src.url) && isProbeEligible(src),
      );
      if (secondary.length && !primaryUsable) {
        mergeProbed(await probeDownloadSources(fetchImpl, secondary, {
          sizeBytes: totalBytes, signal, nowImpl,
          timeoutMs: opts.probeTimeoutMs, probeBytes: opts.probeBytes,
          decisionMs: opts.probeDecisionMs,
        }));
        if (cancelled()) throw new Error('cancelled');
      }
    }
    const routes = buildDownloadRoutes(candidates, choice);
    if (!routes.length) fail('无可用下载源，请检查网络后重新安装，或手动安装 ffmpeg。');

    // Result-only selection note (localized by the client via kind).
    const setSourceReason = (kind, params, text) => {
      setInstallState({
        sourceReasonKind: kind, sourceReasonParams: params,
        sourceReason: text, message: text,
      });
    };
    let lastError = null;
    let downloadedOk = false;
    let sourceSwitches = 0;
    let segmentTakeovers = 0;
    const attemptStats = [];
    let pendingReason = false;

    const tryRoute = async (route, { watchdog = true } = {}) => {
      const label = route.name || sourceName;
      if (!useSegments) {
        // Single-connection path (small package / one segment): no
        // slow-switch watchdog; a failure moves to the next route.
        downloaded = await downloadSingle(partPath, `${label}·单连接`, route.urls[0].url);
        zipPath = partPath;
        preservePart = false;
        return { ok: true };
      }
      const segmented = await downloadSegmented(segmentCount, route, {
        watchdog, takeoverBase: segmentTakeovers,
      });
      segmentTakeovers += segmented.segmentTakeovers || 0;
      setInstallState({ segmentTakeovers });
      attemptStats.push({
        route, slowSwitch: Boolean(segmented.slowSwitch),
        avgSpeedBytesPerSec: segmented.avgSpeedBytesPerSec || 0,
        deltaBytes: segmented.deltaBytes || 0,
        elapsedMs: segmented.elapsedMs || 0,
      });
      if (segmented.cancelled || cancelled()) throw new Error('cancelled');
      if (segmented.ok) {
        downloaded = totalBytes;
        zipPath = partPath;
        preservePart = false;
        return { ok: true };
      }
      if (segmented.slowSwitch) {
        // Keep .part + sidecar; the next route resumes the same bytes.
        preservePart = true;
        return { ok: false, slowSwitch: true, error: segmented.error };
      }
      if (segmented.rangeUnsupported) {
        preservePart = false;
        await fs.rm(sidecarPath, { force: true }).catch(() => {});
        downloaded = await downloadSingle(
          partPath, `${label}·单连接`, route.urls[0].url);
        zipPath = partPath;
        return { ok: true };
      }
      preservePart = true;
      throw segmented.error || new Error('分段下载失败');
    };

    for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
      if (cancelled()) throw new Error('cancelled');
      const route = routes[routeIndex];
      if (!pendingReason) {
        if (choice === 'auto') {
          setSourceReason('auto', { source: route.name }, `自动选择：${route.name}`);
        } else {
          setSourceReason('manual', { source: route.name }, `已选择：${route.name}`);
        }
      }
      pendingReason = false;
      try {
        const outcome = await tryRoute(route);
        if (outcome.ok) { downloadedOk = true; break; }
        // Slow-switch: move to the next route and say so (result only).
        lastError = outcome.error || lastError;
        const nextRoute = routes[routeIndex + 1];
        if (nextRoute) {
          sourceSwitches += 1;
          setInstallState({ sourceSwitches });
          setSourceReason(
            'switched',
            { from: route.name, source: nextRoute.name },
            `${route.name}速度下降，已切换至${nextRoute.name}继续下载`,
          );
          pendingReason = true;
        }
      } catch (error) {
        if (cancelled() || (error && error.message === 'cancelled')) {
          throw new Error('cancelled');
        }
        lastError = error;
        preservePart = true;
        const nextRoute = routes[routeIndex + 1];
        if (nextRoute) {
          sourceSwitches += 1;
          setInstallState({ sourceSwitches });
          setSourceReason(
            'unavailable',
            { from: route.name, source: nextRoute.name },
            `${route.name}不可用，已切换至${nextRoute.name}继续下载`,
          );
          pendingReason = true;
        }
      }
    }

    // Anti ping-pong: every route gets one watchdog-guarded attempt.
    // If routes were abandoned for slowness and none finished, pick the
    // route with the best measured average speed and let it run to
    // completion with the watchdog off. Exactly one final round, so
    // switching is always bounded.
    if (!downloadedOk && useSegments && !cancelled()
      && attemptStats.some((stat) => stat.slowSwitch)) {
      const slowed = attemptStats.filter((stat) => stat.slowSwitch);
      const fastest = slowed.reduce((best, stat) => (
        stat.avgSpeedBytesPerSec > best.avgSpeedBytesPerSec ? stat : best
      ), slowed[0]);
      sourceSwitches += 1;
      setInstallState({ sourceSwitches });
      setSourceReason(
        'final', { source: fastest.route.name },
        `已切换到${fastest.route.name}继续下载`,
      );
      try {
        const outcome = await tryRoute(fastest.route, { watchdog: false });
        if (outcome.ok) downloadedOk = true;
        else lastError = outcome.error || lastError;
      } catch (error) {
        if (cancelled() || (error && error.message === 'cancelled')) {
          throw new Error('cancelled');
        }
        lastError = error;
        preservePart = true;
      }
    }
    if (!downloadedOk) {
      fail(`下载 ffmpeg 失败：${lastError && lastError.message ? lastError.message : lastError}。已尝试可用下载源${choice === 'backup' ? '（备份源未就绪时已自动回退官方源）' : ''}。请检查网络后点击「重新安装」重试${preservePart ? '，已下载的部分会断点续传' : ''}，或手动安装 ffmpeg。`);
    }
    if (cancelled()) throw new Error('cancelled');

    // --- verify SHA-256 before extracting or running anything ---
    setInstallState({
      state: 'verifying', speedBytesPerSec: 0, etaSeconds: 0,
      message: '下载完成，正在校验文件完整性…',
    });
    const zipBuffer = await fs.readFile(zipPath);
    downloaded = zipBuffer.length;
    const actualSha = createHash('sha256').update(zipBuffer).digest('hex');
    if (download.sha256 && actualSha.toLowerCase() !== String(download.sha256).toLowerCase()) {
      preservePart = false;
      await cleanup();
      fail('下载的 ffmpeg 安装包校验未通过（SHA256 不一致），已删除且未予运行。请重新安装；如反复失败，请手动安装 ffmpeg。');
    }
    if (download.sizeBytes && downloaded !== download.sizeBytes) {
      preservePart = false;
      await cleanup();
      fail(`下载的 ffmpeg 安装包大小不正确（应为 ${download.sizeBytes} 字节，实际为 ${downloaded} 字节），已删除且未予运行。请重新安装。`);
    }

    // --- extract only ffmpeg.exe / ffprobe.exe / LICENSE ---
    setInstallState({
      state: 'extracting', speedBytesPerSec: 0, etaSeconds: 0,
      message: '校验通过，正在解压 ffmpeg…',
    });
    let entries;
    try {
      entries = listZipEntries(zipBuffer);
    } catch (error) {
      await cleanup();
      fail(error.message);
    }
    const picked = pickFfmpegEntries(entries);
    if (!picked.ffmpeg || !picked.ffprobe) {
      await cleanup();
      fail('下载包中未找到 ffmpeg.exe / ffprobe.exe，已删除下载包。请重新安装，或手动安装 ffmpeg。');
    }
    await fs.mkdir(stagingDir, { recursive: true });
    const staged = {};
    try {
      staged.ffmpeg = path.join(stagingDir, 'ffmpeg.exe');
      staged.ffprobe = path.join(stagingDir, 'ffprobe.exe');
      await fs.writeFile(staged.ffmpeg, extractZipEntry(zipBuffer, picked.ffmpeg));
      await fs.writeFile(staged.ffprobe, extractZipEntry(zipBuffer, picked.ffprobe));
      if (picked.license) {
        await fs.writeFile(
          path.join(stagingDir, 'LICENSE-ffmpeg.txt'),
          extractZipEntry(zipBuffer, picked.license),
        );
      }
    } catch (error) {
      await cleanup();
      fail(error.message);
    }

    // Smoke-test the staged binaries before they replace anything.
    const probe = await runner(staged.ffmpeg, ['-version']);
    const probe2 = await runner(staged.ffprobe, ['-version']);
    if (probe.code !== 0 || probe2.code !== 0) {
      await cleanup();
      fail('下载的 ffmpeg 无法在本机运行，已删除且未予安装。请手动安装 ffmpeg（winget install Gyan.FFmpeg）后重启 DSH。');
    }
    const version = (probe.stdout || probe.stderr).split('\n')[0].trim();

    // Move into place (same volume rename; replace previous download).
    for (const [from, to] of [
      [staged.ffmpeg, ffmpegPath],
      [staged.ffprobe, ffprobePath],
      [path.join(stagingDir, 'LICENSE-ffmpeg.txt'), path.join(binDir, 'LICENSE-ffmpeg.txt')],
    ]) {
      if (await exists(from)) {
        await fs.rm(to, { force: true });
        await fs.rename(from, to);
      }
    }
    await fs.writeFile(path.join(dataDir, 'ffmpeg', 'install.json'), JSON.stringify({
      version: download.version,
      build: download.buildName,
      sourceUrl: download.url,
      checksumUrl: download.checksumUrl,
      sha256: actualSha,
      sizeBytes: downloaded,
      downloadSource: installState.source,
      sourceSwitches: installState.sourceSwitches,
      segmentTakeovers: installState.segmentTakeovers,
      resumedBytes: installState.resumedBytes,
      license: download.license,
      licenseUrl: download.licenseUrl,
      installedAt: new Date().toISOString(),
      ffmpegPath,
      ffprobePath,
    }, null, 2));
    await cleanup();
    setInstallState({
      state: 'done', ffmpegPath, ffprobePath, version,
      downloadedBytes: downloaded, speedBytesPerSec: 0, etaSeconds: 0,
      message: `ffmpeg ${download.version} 已安装至插件数据目录，无需重启即可使用。`,
      finishedAt: new Date().toISOString(),
    });
    return getFfmpegInstallStatus();
  } catch (error) {
    if (cancelled() || (error && error.message === 'cancelled')) {
      // Cancel abandons resume progress by design (panel copy says so):
      // delete .part + sidecar, land in 'cancelled', ready to retry now.
      preservePart = false;
      await cleanup();
      setInstallState({
        state: 'cancelled', downloadedBytes: 0, percent: 0,
        speedBytesPerSec: 0, etaSeconds: -1, segmentsDone: 0, resumedBytes: 0,
        message: cancelMessage, error: '',
        finishedAt: new Date().toISOString(),
      });
      throw new Error(cancelMessage);
    }
    await cleanup();
    if (installState.state !== 'failed') {
      setInstallState({
        state: 'failed',
        error: error && error.message ? error.message : String(error),
        speedBytesPerSec: 0, etaSeconds: -1,
        finishedAt: new Date().toISOString(),
      });
    }
    throw error;
  }
}
