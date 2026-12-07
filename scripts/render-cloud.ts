/**
 * CLOUD HEADLESS RENDERER (CHỈ CHẠY TRÊN GITHUB ACTIONS UBUNTU VM)
 * ----------------------------------------------------------------
 * Mở static HTTP server phục vụ `dist/render.html`, khởi chạy Playwright Chromium headless,
 * vẽ từng frame deterministic rồi pipe trực tiếp PNG buffer vào stdin của FFmpeg
 * (không ghi file ảnh tạm ra đĩa).
 */
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { chromium } from 'playwright';
import { validateOverlayScript, type OverlayScript } from '../src/types/overlay';

interface CliOptions {
  job: string;
  width: number;
  height: number;
  fps: number;
  chunk: number;
  totalChunks: number;
  outPath: string;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function parseArgs(argv: string[]): CliOptions {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        map.set(key, next);
        i++;
      } else {
        map.set(key, 'true');
      }
    }
  }

  const job = (map.get('job') || 'demo-overlay').trim();
  const width = Number(map.get('width') || 1024);
  const height = Number(map.get('height') || 576);
  const fps = Number(map.get('fps') || 30);
  const chunk = Number(map.get('chunk') || 0);
  const totalChunks = Number(map.get('total-chunks') || 1);
  const outPath =
    map.get('out') || path.resolve(process.cwd(), 'chunks', `chunk_${chunk}.mp4`);

  if (!/^[a-zA-Z0-9._-]+$/.test(job)) {
    throw new Error(`Tên job không hợp lệ: "${job}". Chỉ dùng chữ, số, dấu gạch ngang/dưới.`);
  }
  if (!Number.isFinite(width) || width < 120 || !Number.isFinite(height) || height < 120) {
    throw new Error(`Kích thước không hợp lệ: ${width}x${height}`);
  }
  if (fps !== 30 && fps !== 60 && (fps < 1 || fps > 120)) {
    throw new Error(`FPS không hợp lệ: ${fps}`);
  }
  if (!Number.isInteger(totalChunks) || totalChunks < 1) {
    throw new Error(`--total-chunks phải >= 1 (nhận: ${totalChunks})`);
  }
  if (!Number.isInteger(chunk) || chunk < 0 || chunk >= totalChunks) {
    throw new Error(`--chunk phải nằm trong đoạn [0, ${totalChunks - 1}] (nhận: ${chunk})`);
  }

  return { job, width, height, fps, chunk, totalChunks, outPath };
}

function startStaticDistServer(distDir: string): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqUrl = (req.url || '/').split('?')[0];
      const relPath = reqUrl === '/' ? 'render.html' : reqUrl.replace(/^\/+/, '');
      const safePath = path.normalize(path.join(distDir, relPath));

      if (!safePath.startsWith(distDir)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!fs.existsSync(safePath) || fs.statSync(safePath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }

      const ext = path.extname(safePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      fs.createReadStream(safePath).pipe(res);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Không lấy được cổng static server.'));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

function findJobBackgroundMedia(jobDir: string): {
  type: 'video' | 'image' | null;
  filePath: string | null;
} {
  const videoCandidates = ['bg.mp4', 'bg.mov', 'bg.webm'];
  for (const name of videoCandidates) {
    const full = path.join(jobDir, name);
    if (fs.existsSync(full)) {
      return { type: 'video', filePath: full };
    }
  }
  const imageCandidates = ['bg.jpg', 'bg.jpeg', 'bg.png'];
  for (const name of imageCandidates) {
    const full = path.join(jobDir, name);
    if (fs.existsSync(full)) {
      return { type: 'image', filePath: full };
    }
  }
  return { type: null, filePath: null };
}

function spawnFfmpegEncoder(params: {
  fps: number;
  width: number;
  height: number;
  outPath: string;
  chunkStartSec: number;
  chunkDurationSec: number;
  bgMediaType: 'video' | 'image' | null;
  bgMediaPath: string | null;
  useBgComposite: boolean;
}): ChildProcessByStdio<Writable, null, Readable> {
  const {
    fps,
    width,
    height,
    outPath,
    chunkStartSec,
    chunkDurationSec,
    bgMediaType,
    bgMediaPath,
    useBgComposite,
  } = params;

  let args: string[];

  if (useBgComposite && bgMediaPath && bgMediaType) {
    const bgInputs =
      bgMediaType === 'video'
        ? [
            '-stream_loop',
            '-1',
            '-ss',
            chunkStartSec.toFixed(4),
            '-t',
            (chunkDurationSec + 0.25).toFixed(4),
            '-i',
            bgMediaPath,
          ]
        : [
            '-loop',
            '1',
            '-framerate',
            String(fps),
            '-t',
            (chunkDurationSec + 0.25).toFixed(4),
            '-i',
            bgMediaPath,
          ];

    const filterComplex = [
      `[0:v]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},setsar=1,setpts=PTS-STARTPTS,eq=brightness=-0.10:contrast=1.05:saturation=0.92,vignette=PI/4.2,format=rgba[bg]`,
      `[1:v]setpts=PTS-STARTPTS,format=rgba[fg]`,
      `[bg][fg]overlay=0:0:shortest=1:eof_action=endall,format=yuv420p[outv]`,
    ].join(';');

    args = [
      '-y',
      ...bgInputs,
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-filter_complex',
      filterComplex,
      '-map',
      '[outv]',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-profile:v',
      'high',
      '-level',
      '4.1',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-frames:v',
      String(Math.max(1, Math.round(chunkDurationSec * fps))),
      '-an',
      outPath,
    ];
  } else {
    args = [
      '-y',
      '-f',
      'image2pipe',
      '-vcodec',
      'png',
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '18',
      '-profile:v',
      'high',
      '-level',
      '4.1',
      '-pix_fmt',
      'yuv420p',
      '-r',
      String(fps),
      '-an',
      outPath,
    ];
  }

  console.log(`[FFmpeg] Spawning: ffmpeg ${args.join(' ')}`);
  const proc = spawn('ffmpeg', args, {
    stdio: ['pipe', 'ignore', 'pipe'],
  });

  proc.stderr.on('data', (buf: Buffer) => {
    const line = buf.toString().trim();
    if (line.includes('Error') || line.includes('Invalid') || line.includes('failed')) {
      console.error(`[FFmpeg stderr] ${line}`);
    }
  });

  return proc;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const rootDir = process.cwd();
  const distDir = path.resolve(rootDir, 'dist');
  const renderHtmlPath = path.join(distDir, 'render.html');

  if (!fs.existsSync(renderHtmlPath)) {
    throw new Error(
      `Không tìm thấy "${renderHtmlPath}". Vui lòng chạy "npm run build" trước khi render cloud.`
    );
  }

  const jobDir = path.resolve(rootDir, 'render-jobs', opts.job);
  const scriptPath = path.join(jobDir, 'script.json');
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`Không tìm thấy file kịch bản tại: ${scriptPath}`);
  }

  const rawJson = JSON.parse(fs.readFileSync(scriptPath, 'utf-8')) as unknown;
  const validation = validateOverlayScript(rawJson);
  if (!validation.valid) {
    const details = validation.errors.map((e) => `  - ${e.path}: ${e.message}`).join('\n');
    throw new Error(`script.json không hợp lệ:\n${details}`);
  }

  // Override FPS from workflow_dispatch input while keeping script timing deterministic
  const script: OverlayScript = {
    ...validation.script,
    meta: {
      ...validation.script.meta,
      fps: opts.fps,
    },
  };

  const totalFrames = Math.max(1, Math.ceil(script.meta.duration * opts.fps));
  const framesPerChunk = Math.ceil(totalFrames / opts.totalChunks);
  const startFrame = opts.chunk * framesPerChunk;
  const endFrame = Math.min(totalFrames, startFrame + framesPerChunk);
  const chunkFrameCount = Math.max(0, endFrame - startFrame);

  fs.mkdirSync(path.dirname(opts.outPath), { recursive: true });

  if (chunkFrameCount === 0) {
    console.log(`[Chunk ${opts.chunk}] Không có frame nào trong phân đoạn này.`);
    return;
  }

  const bgMedia = findJobBackgroundMedia(jobDir);
  const useBgComposite =
    script.meta.mode === 'aesthetic' && bgMedia.type !== null && bgMedia.filePath !== null;
  const transparentComposite =
    useBgComposite || script.meta.background.type === 'transparent';

  console.log('==============================================================');
  console.log(` KINETIC LYRIC CLOUD RENDERER`);
  console.log(` Job          : ${opts.job} (mode=${script.meta.mode})`);
  console.log(` Resolution   : ${opts.width}x${opts.height} @ ${opts.fps}fps`);
  console.log(
    ` Chunk        : ${opts.chunk + 1}/${opts.totalChunks} (frames ${startFrame}..${endFrame - 1} / total ${totalFrames})`
  );
  console.log(
    ` Background   : ${
      useBgComposite
        ? `FFmpeg Direct RGBA Overlay onto ${path.basename(bgMedia.filePath!)}`
        : transparentComposite
          ? 'Transparent RGBA'
          : 'Procedural Canvas 2D'
    }`
  );
  console.log(` Output       : ${opts.outPath}`);
  console.log('==============================================================');

  const { server, baseUrl } = await startStaticDistServer(distDir);
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--font-render-hinting=none',
    ],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: opts.width, height: opts.height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => {
      console.error('[PageError]', err);
    });

    await page.goto(`${baseUrl}/render.html`, { waitUntil: 'networkidle', timeout: 45000 });

    await page.evaluate(
      async ({ s, w, h, transparent }) => {
        await window.__initOverlay(s, w, h, { transparentComposite: transparent });
      },
      {
        s: script,
        w: opts.width,
        h: opts.height,
        transparent: transparentComposite,
      }
    );

    const chunkStartSec = startFrame / opts.fps;
    const chunkDurationSec = chunkFrameCount / opts.fps;

    const ffmpeg = spawnFfmpegEncoder({
      fps: opts.fps,
      width: opts.width,
      height: opts.height,
      outPath: opts.outPath,
      chunkStartSec,
      chunkDurationSec,
      bgMediaType: bgMedia.type,
      bgMediaPath: bgMedia.filePath,
      useBgComposite,
    });

    let ffmpegExitError: Error | null = null;
    const ffmpegDone = new Promise<void>((resolve, reject) => {
      ffmpeg.on('error', (err) => {
        ffmpegExitError = err;
        reject(err);
      });
      ffmpeg.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          const err = new Error(`FFmpeg thoát với mã lỗi ${code}`);
          ffmpegExitError = err;
          reject(err);
        }
      });
    });

    const t0 = Date.now();
    for (let frameIdx = startFrame; frameIdx < endFrame; frameIdx++) {
      if (ffmpegExitError) {
        throw ffmpegExitError;
      }

      await page.evaluate((idx) => {
        window.__renderFrame(idx);
      }, frameIdx);

      const pngBuffer = await page.screenshot({
        type: 'png',
        omitBackground: transparentComposite,
        clip: { x: 0, y: 0, width: opts.width, height: opts.height },
      });

      const canContinue = ffmpeg.stdin.write(pngBuffer);
      if (!canContinue) {
        await once(ffmpeg.stdin, 'drain');
      }

      const rendered = frameIdx - startFrame + 1;
      if (rendered === 1 || rendered % 30 === 0 || frameIdx === endFrame - 1) {
        const pct = ((rendered / chunkFrameCount) * 100).toFixed(1);
        const elapsedSec = Math.max(0.001, (Date.now() - t0) / 1000);
        const speedFps = (rendered / elapsedSec).toFixed(1);
        console.log(
          `[Chunk ${opts.chunk}] Frame ${frameIdx} (${rendered}/${chunkFrameCount} - ${pct}%) • ${speedFps} frames/s`
        );
      }
    }

    ffmpeg.stdin.end();
    await ffmpegDone;
    console.log(`[Chunk ${opts.chunk}] Hoàn tất xuất MP4: ${opts.outPath}`);
  } finally {
    await browser.close().catch(() => undefined);
    server.close();
  }
}

main().catch((err) => {
  console.error('[render-cloud] LỖI:', err);
  process.exit(1);
});
