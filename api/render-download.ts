import { getGitHubConfig, githubHeaders, jsonResponse } from './_github.js';

export async function GET(request: Request): Promise<Response> {
  const cfgResult = getGitHubConfig();
  if (!cfgResult.ok) {
    return cfgResult.response;
  }
  const cfg = cfgResult.config;

  const url = new URL(request.url);
  const artifactId = (url.searchParams.get('artifactId') || '').trim();
  if (!/^\d+$/.test(artifactId)) {
    return jsonResponse({ ok: false, error: 'Tham số artifactId không hợp lệ.' }, 400);
  }

  try {
    const zipApiUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/artifacts/${artifactId}/zip`;

    // Step 1: Request with GitHub PAT and redirect: 'manual' so Authorization header is NOT leaked to Azure Blob redirect URL
    const initRes = await fetch(zipApiUrl, {
      method: 'GET',
      headers: githubHeaders(cfg.token),
      redirect: 'manual',
    });

    let zipStreamRes: Response;
    if (initRes.status >= 300 && initRes.status < 400) {
      const redirectLocation = initRes.headers.get('location');
      if (!redirectLocation) {
        console.error('[api/render-download] Missing redirect Location header from GitHub');
        return jsonResponse(
          { ok: false, error: 'GitHub không trả về URL tải artifact.' },
          502
        );
      }
      // Step 2: Follow signed SAS redirect URL without GitHub Authorization header
      zipStreamRes = await fetch(redirectLocation, { method: 'GET' });
    } else if (initRes.ok) {
      zipStreamRes = initRes;
    } else {
      const errText = await initRes.text().catch(() => '');
      console.error('[api/render-download] Artifact request failed:', initRes.status, errText);
      return jsonResponse(
        {
          ok: false,
          error: `Không tải được artifact (${initRes.status}): ${errText.slice(0, 200)}`,
        },
        initRes.status >= 400 && initRes.status < 500 ? initRes.status : 502
      );
    }

    if (!zipStreamRes.ok || !zipStreamRes.body) {
      console.error('[api/render-download] Upstream blob error:', zipStreamRes.status);
      return jsonResponse(
        { ok: false, error: `Lỗi tải stream zip từ GitHub (${zipStreamRes.status}).` },
        502
      );
    }

    const headers = new Headers({
      'Content-Type': 'application/zip',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="artifact_${artifactId}.zip"`,
    });
    const contentLength = zipStreamRes.headers.get('content-length');
    if (contentLength) {
      headers.set('Content-Length', contentLength);
    }

    // Stream ReadableStream directly to client (avoids Vercel 4.5MB buffered response cap)
    return new Response(zipStreamRes.body, {
      status: 200,
      headers,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/render-download] Error:', message);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}
