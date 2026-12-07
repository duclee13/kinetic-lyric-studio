export interface GitHubConfig {
  token: string;
  owner: string;
  repo: string;
}

export function getGitHubConfig():
  | { ok: true; config: GitHubConfig }
  | { ok: false; response: Response } {
  const token = process.env.GH_PAT?.trim();
  const owner = (process.env.GH_OWNER || 'duclee13').trim();
  const repo = (process.env.GH_REPO || 'kinetic-lyric-studio').trim();

  if (!token) {
    return {
      ok: false,
      response: jsonResponse(
        {
          ok: false,
          code: 'MISSING_GH_PAT',
          error:
            'Server thiếu biến môi trường GH_PAT. Hãy thêm GitHub Fine-Grained Token (Contents: Read & Write, Actions: Read & Write) vào Vercel Project Settings -> Environment Variables rồi Redeploy.',
        },
        500
      ),
    };
  }

  return {
    ok: true,
    config: { token, owner, repo },
  };
}

export function githubHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'kinetic-lyric-studio-vercel',
    ...extra,
  };
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function normalizeJobSlug(rawName: string): string {
  const ascii = rawName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 44);

  return ascii || 'job';
}

export function stripDataUrlPrefix(b64: string): string {
  const trimmed = b64.trim();
  const commaIdx = trimmed.indexOf(',');
  const raw = trimmed.startsWith('data:') && commaIdx !== -1 ? trimmed.slice(commaIdx + 1) : trimmed;
  return raw.replace(/\s+/g, '');
}

export async function repoPathExists(
  cfg: GitHubConfig,
  repoPath: string
): Promise<boolean> {
  const encodedPath = repoPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodedPath}?ref=main`;
  const res = await fetch(url, {
    method: 'GET',
    headers: githubHeaders(cfg.token),
    cache: 'no-store',
  });
  return res.ok;
}

export async function upsertRepoFile(params: {
  cfg: GitHubConfig;
  repoPath: string;
  base64Content: string;
  commitMessage: string;
}): Promise<void> {
  const { cfg, repoPath, base64Content, commitMessage } = params;
  const encodedPath = repoPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodedPath}`;

  // Fetch existing sha if the file already exists so PUT updates cleanly without HTTP 422
  let existingSha: string | undefined;
  const checkRes = await fetch(`${url}?ref=main`, {
    method: 'GET',
    headers: githubHeaders(cfg.token),
    cache: 'no-store',
  });
  if (checkRes.ok) {
    const existing = (await checkRes.json()) as { sha?: string };
    if (typeof existing.sha === 'string') {
      existingSha = existing.sha;
    }
  }

  const putBody: Record<string, string> = {
    message: commitMessage,
    content: base64Content,
    branch: 'main',
  };
  if (existingSha) {
    putBody.sha = existingSha;
  }

  const putRes = await fetch(url, {
    method: 'PUT',
    headers: githubHeaders(cfg.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(putBody),
  });

  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => '');
    throw new Error(
      `GitHub Contents API lỗi (${putRes.status}) khi ghi "${repoPath}": ${errText.slice(0, 320)}`
    );
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
