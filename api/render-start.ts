import { validateOverlayScript } from '../src/types/overlay.js';
import {
  delay,
  getGitHubConfig,
  githubHeaders,
  jsonResponse,
  normalizeJobSlug,
  repoPathExists,
  stripDataUrlPrefix,
  upsertRepoFile,
} from './_github.js';

interface RenderStartPayload {
  jobName?: string;
  script?: unknown;
  resolution?: string;
  fps?: number | string;
  chunks?: number | string;
  audioBase64?: string;
  audioExt?: string;
  bgBase64?: string;
  bgExt?: string;
}

interface WorkflowRunItem {
  id: number;
  html_url: string;
  created_at: string;
  status: string;
  conclusion: string | null;
}

const ALLOWED_RESOLUTIONS = new Set(['1024x576', '780x576', '1920x1080', '1080x1920']);
const ALLOWED_FPS = new Set(['30', '60']);
const ALLOWED_CHUNKS = new Set(['1', '2', '4']);
const ALLOWED_AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a']);
const ALLOWED_BG_EXTS = new Set(['mp4', 'mov', 'webm', 'jpg', 'jpeg', 'png']);

function sanitizeExt(raw: string | undefined, allowlist: Set<string>, fallback: string): string {
  const cleaned = (raw || '').trim().replace(/^\.+/, '').toLowerCase();
  return allowlist.has(cleaned) ? cleaned : fallback;
}

export async function POST(request: Request): Promise<Response> {
  const cfgResult = getGitHubConfig();
  if (!cfgResult.ok) {
    return cfgResult.response;
  }
  const cfg = cfgResult.config;

  let body: RenderStartPayload;
  try {
    body = (await request.json()) as RenderStartPayload;
  } catch {
    return jsonResponse({ ok: false, error: 'Payload JSON không hợp lệ.' }, 400);
  }

  const validation = validateOverlayScript(body.script);
  if (!validation.valid) {
    return jsonResponse(
      {
        ok: false,
        error: 'script.json không hợp lệ theo schema.',
        details: validation.errors.slice(0, 5),
      },
      400
    );
  }

  const resolution = ALLOWED_RESOLUTIONS.has(String(body.resolution || ''))
    ? String(body.resolution)
    : `${validation.script.meta.width}x${validation.script.meta.height}`;
  const finalResolution = ALLOWED_RESOLUTIONS.has(resolution) ? resolution : '1024x576';

  const fpsStr = ALLOWED_FPS.has(String(body.fps ?? '30')) ? String(body.fps) : '30';
  const chunksStr = ALLOWED_CHUNKS.has(String(body.chunks ?? '1')) ? String(body.chunks) : '1';

  try {
    // 1. Normalize jobName & avoid overwriting existing job folders / built-in demos
    const baseSlug = normalizeJobSlug(body.jobName || `job-${Date.now().toString(36).slice(-4)}`);
    const exists =
      baseSlug.startsWith('demo-') || (await repoPathExists(cfg, `render-jobs/${baseSlug}`));
    const shortStamp = Date.now().toString(36).slice(-5);
    const finalJobName = exists ? `${baseSlug}-${shortStamp}` : baseSlug;

    // 2. Commit files sequentially to render-jobs/{finalJobName}/ via GitHub Contents API
    const scriptContentBase64 = Buffer.from(
      `${JSON.stringify(validation.script, null, 2)}\n`,
      'utf-8'
    ).toString('base64');

    await upsertRepoFile({
      cfg,
      repoPath: `render-jobs/${finalJobName}/script.json`,
      base64Content: scriptContentBase64,
      commitMessage: `chore(job): upload script.json for ${finalJobName} [vercel skip]`,
    });

    if (typeof body.audioBase64 === 'string' && body.audioBase64.trim().length > 0) {
      const audioExt = sanitizeExt(body.audioExt, ALLOWED_AUDIO_EXTS, 'mp3');
      await upsertRepoFile({
        cfg,
        repoPath: `render-jobs/${finalJobName}/audio.${audioExt}`,
        base64Content: stripDataUrlPrefix(body.audioBase64),
        commitMessage: `chore(job): upload audio.${audioExt} for ${finalJobName} [vercel skip]`,
      });
    }

    if (typeof body.bgBase64 === 'string' && body.bgBase64.trim().length > 0) {
      const bgExt = sanitizeExt(body.bgExt, ALLOWED_BG_EXTS, 'jpg');
      await upsertRepoFile({
        cfg,
        repoPath: `render-jobs/${finalJobName}/bg.${bgExt}`,
        base64Content: stripDataUrlPrefix(body.bgBase64),
        commitMessage: `chore(job): upload bg.${bgExt} for ${finalJobName} [vercel skip]`,
      });
    }

    // 3. Dispatch GitHub Actions workflow on branch main
    const dispatchedAtMs = Date.now() - 5000;
    const dispatchUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/render-overlay.yml/dispatches`;
    const dispatchRes = await fetch(dispatchUrl, {
      method: 'POST',
      headers: githubHeaders(cfg.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          job_name: finalJobName,
          resolution: finalResolution,
          fps: fpsStr,
          chunks: chunksStr,
        },
      }),
    });

    if (!dispatchRes.ok) {
      const errText = await dispatchRes.text().catch(() => '');
      console.error('[api/render-start] GitHub Dispatch failed:', dispatchRes.status, errText);
      return jsonResponse(
        {
          ok: false,
          error: `Không thể kích hoạt GitHub Actions (${dispatchRes.status}): ${errText.slice(0, 260)}`,
        },
        dispatchRes.status >= 400 && dispatchRes.status < 500 ? dispatchRes.status : 502
      );
    }

    // 4. Wait ~1.5s then locate the newly created workflow run
    let matchedRun: WorkflowRunItem | null = null;
    const runsUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/render-overlay.yml/runs?event=workflow_dispatch&per_page=5`;

    for (let attempt = 0; attempt < 2; attempt++) {
      await delay(attempt === 0 ? 1600 : 1500);
      const runsRes = await fetch(runsUrl, {
        method: 'GET',
        headers: githubHeaders(cfg.token),
        cache: 'no-store',
      });
      if (runsRes.ok) {
        const runsJson = (await runsRes.json()) as { workflow_runs?: WorkflowRunItem[] };
        const runs = runsJson.workflow_runs || [];
        matchedRun =
          runs.find((r) => Date.parse(r.created_at) >= dispatchedAtMs) || runs[0] || null;
        if (matchedRun && Date.parse(matchedRun.created_at) >= dispatchedAtMs) {
          break;
        }
      }
    }

    const fallbackUrl = `https://github.com/${cfg.owner}/${cfg.repo}/actions/workflows/render-overlay.yml`;

    return jsonResponse({
      ok: true,
      jobName: finalJobName,
      runId: matchedRun ? matchedRun.id : null,
      htmlUrl: matchedRun ? matchedRun.html_url : fallbackUrl,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/render-start] Error:', message);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}
