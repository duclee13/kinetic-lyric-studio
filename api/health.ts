import { jsonResponse } from './_github.js';

export async function GET(): Promise<Response> {
  const configured = Boolean(process.env.GH_PAT && process.env.GH_PAT.trim().length > 0);
  const owner = (process.env.GH_OWNER || 'duclee13').trim();
  const repo = (process.env.GH_REPO || 'kinetic-lyric-studio').trim();

  return jsonResponse({
    ok: true,
    configured,
    repo: `${owner}/${repo}`,
  });
}
