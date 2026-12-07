import { getGitHubConfig, githubHeaders, jsonResponse } from './_github.js';

interface GitHubRunResponse {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  updated_at: string;
}

interface GitHubArtifactItem {
  id: number;
  name: string;
  size_in_bytes: number;
  expired: boolean;
}

interface GitHubJobItem {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export async function GET(request: Request): Promise<Response> {
  const cfgResult = getGitHubConfig();
  if (!cfgResult.ok) {
    return cfgResult.response;
  }
  const cfg = cfgResult.config;

  const url = new URL(request.url);
  const runId = (url.searchParams.get('runId') || '').trim();
  if (!/^\d+$/.test(runId)) {
    return jsonResponse({ ok: false, error: 'Tham số runId không hợp lệ.' }, 400);
  }

  try {
    const runUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/runs/${runId}`;
    const runRes = await fetch(runUrl, {
      method: 'GET',
      headers: githubHeaders(cfg.token),
      cache: 'no-store',
    });

    if (!runRes.ok) {
      const errText = await runRes.text().catch(() => '');
      console.error('[api/render-status] Run fetch failed:', runRes.status, errText);
      return jsonResponse(
        {
          ok: false,
          error: `Không lấy được trạng thái workflow run (${runRes.status}).`,
        },
        runRes.status >= 400 && runRes.status < 500 ? runRes.status : 502
      );
    }

    const runData = (await runRes.json()) as GitHubRunResponse;

    // Best-effort fetch of job breakdown for live progress labels in UI
    let jobs: Array<{ name: string; status: string; conclusion: string | null }> = [];
    try {
      const jobsRes = await fetch(`${runUrl}/jobs?per_page=10`, {
        method: 'GET',
        headers: githubHeaders(cfg.token),
        cache: 'no-store',
      });
      if (jobsRes.ok) {
        const jobsJson = (await jobsRes.json()) as { jobs?: GitHubJobItem[] };
        jobs = (jobsJson.jobs || []).map((j) => ({
          name: j.name,
          status: j.status,
          conclusion: j.conclusion,
        }));
      }
    } catch {
      // Non-fatal
    }

    let artifactId: number | null = null;
    let artifactName: string | null = null;
    let sizeInBytes: number | null = null;

    if (runData.status === 'completed' && runData.conclusion === 'success') {
      const artRes = await fetch(`${runUrl}/artifacts`, {
        method: 'GET',
        headers: githubHeaders(cfg.token),
        cache: 'no-store',
      });
      if (artRes.ok) {
        const artJson = (await artRes.json()) as { artifacts?: GitHubArtifactItem[] };
        const artifacts = (artJson.artifacts || []).filter((a) => !a.expired);
        const outputArtifact =
          artifacts.find((a) => a.name.startsWith('output_')) || artifacts[0] || null;
        if (outputArtifact) {
          artifactId = outputArtifact.id;
          artifactName = outputArtifact.name;
          sizeInBytes = outputArtifact.size_in_bytes;
        }
      }
    }

    return jsonResponse({
      ok: true,
      runId: runData.id,
      status: runData.status,
      conclusion: runData.conclusion,
      htmlUrl: runData.html_url,
      jobs,
      artifactId,
      artifactName,
      sizeInBytes,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[api/render-status] Error:', message);
    return jsonResponse({ ok: false, error: message }, 500);
  }
}
