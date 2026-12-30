/**
 * Cliente GitHub (REST + Git Data API) para ANVIL F4.
 * Sem clone local — tudo via API (adequado ao contentor web Contabo).
 */

export type GithubRepoRef = {
  owner: string;
  repo: string;
  host: string;
};

export type GithubFileEntry = {
  path: string;
  sha: string;
  size: number;
  type: 'blob' | 'tree';
};

function githubToken(): string {
  const t =
    process.env.ANVIL_GITHUB_TOKEN?.trim() ||
    process.env.GITHUB_TOKEN?.trim() ||
    process.env.GH_TOKEN?.trim() ||
    '';
  if (!t) {
    throw new Error(
      'Falta ANVIL_GITHUB_TOKEN (PAT com repo). Define no .env do servidor e reinicia a app.',
    );
  }
  return t;
}

export function parseGithubRepoUrl(raw: string | null | undefined): GithubRepoRef {
  const s = String(raw || '').trim();
  if (!s) throw new Error('repoUrl em falta no projeto ANVIL');

  // https://github.com/owner/repo(.git)?
  // git@github.com:owner/repo.git
  let owner = '';
  let repo = '';
  let host = 'github.com';

  const https = s.match(/^https?:\/\/([^/]+)\/([^/]+)\/([^/#?]+)/i);
  if (https) {
    host = https[1].toLowerCase();
    owner = https[2];
    repo = https[3].replace(/\.git$/i, '');
  } else {
    const ssh = s.match(/^git@([^:]+):([^/]+)\/(.+)$/i);
    if (ssh) {
      host = ssh[1].toLowerCase();
      owner = ssh[2];
      repo = ssh[3].replace(/\.git$/i, '');
    }
  }

  if (!owner || !repo) {
    throw new Error(`repoUrl inválido: ${s}`);
  }
  if (host !== 'github.com' && !host.endsWith('.github.com')) {
    throw new Error(`Só GitHub.com suportado no MVP F4 (host=${host})`);
  }
  return { owner, repo, host: 'github.com' };
}

export function defaultEtholysRepoUrl(): string {
  return (
    process.env.ANVIL_DEFAULT_REPO_URL?.trim() ||
    'https://github.com/etholys/etholys'
  );
}

async function gh<T = unknown>(
  path: string,
  init?: RequestInit & { raw?: boolean },
): Promise<T> {
  const token = githubToken();
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub ${res.status} ${path}: ${body.slice(0, 400)}`);
  }
  if (init?.raw) return (await res.text()) as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export async function getBranchHeadSha(
  ref: GithubRepoRef,
  branch: string,
): Promise<{ sha: string; treeSha: string }> {
  const data = await gh<{
    object: { sha: string };
  }>(`/repos/${ref.owner}/${ref.repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  const commit = await gh<{
    sha: string;
    tree: { sha: string };
  }>(`/repos/${ref.owner}/${ref.repo}/git/commits/${data.object.sha}`);
  return { sha: commit.sha, treeSha: commit.tree.sha };
}

export async function listRepoTree(
  ref: GithubRepoRef,
  treeSha: string,
  opts?: { recursive?: boolean },
): Promise<GithubFileEntry[]> {
  const q = opts?.recursive === false ? '' : '?recursive=1';
  const data = await gh<{
    tree: Array<{ path: string; sha: string; size?: number; type: string }>;
    truncated?: boolean;
  }>(`/repos/${ref.owner}/${ref.repo}/git/trees/${treeSha}${q}`);
  if (data.truncated) {
    throw new Error('Árvore GitHub truncada — reduz repoPath ou sincroniza paths específicos');
  }
  return (data.tree || [])
    .filter((t) => t.type === 'blob' || t.type === 'tree')
    .map((t) => ({
      path: t.path,
      sha: t.sha,
      size: t.size || 0,
      type: t.type as 'blob' | 'tree',
    }));
}

export async function getFileText(
  ref: GithubRepoRef,
  path: string,
  refName: string,
): Promise<{ content: string; sha: string }> {
  const data = await gh<{
    content?: string;
    encoding?: string;
    sha: string;
    size: number;
  }>(
    `/repos/${ref.owner}/${ref.repo}/contents/${path
      .split('/')
      .map(encodeURIComponent)
      .join('/')}?ref=${encodeURIComponent(refName)}`,
  );
  if (!data.content || data.encoding !== 'base64') {
    throw new Error(`Não foi possível ler ${path} (encoding=${data.encoding})`);
  }
  const content = Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8');
  return { content, sha: data.sha };
}

export async function createBlob(
  ref: GithubRepoRef,
  content: string,
): Promise<string> {
  const data = await gh<{ sha: string }>(`/repos/${ref.owner}/${ref.repo}/git/blobs`, {
    method: 'POST',
    body: JSON.stringify({ content, encoding: 'utf-8' }),
  });
  return data.sha;
}

export async function createTree(
  ref: GithubRepoRef,
  baseTreeSha: string,
  files: Array<{ path: string; blobSha: string }>,
): Promise<string> {
  const data = await gh<{ sha: string }>(`/repos/${ref.owner}/${ref.repo}/git/trees`, {
    method: 'POST',
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: files.map((f) => ({
        path: f.path,
        mode: '100644',
        type: 'blob',
        sha: f.blobSha,
      })),
    }),
  });
  return data.sha;
}

export async function createCommit(
  ref: GithubRepoRef,
  opts: { message: string; treeSha: string; parentSha: string; authorName?: string; authorEmail?: string },
): Promise<string> {
  const data = await gh<{ sha: string }>(`/repos/${ref.owner}/${ref.repo}/git/commits`, {
    method: 'POST',
    body: JSON.stringify({
      message: opts.message,
      tree: opts.treeSha,
      parents: [opts.parentSha],
      author: {
        name: opts.authorName || 'Etholys ANVIL',
        email: opts.authorEmail || 'anvil@etholys.com',
      },
    }),
  });
  return data.sha;
}

export async function createOrUpdateBranch(
  ref: GithubRepoRef,
  branch: string,
  commitSha: string,
): Promise<void> {
  try {
    await gh(`/repos/${ref.owner}/${ref.repo}/git/refs`, {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commitSha }),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (!msg.includes('422') && !msg.includes('Reference already exists')) throw e;
    await gh(
      `/repos/${ref.owner}/${ref.repo}/git/refs/heads/${encodeURIComponent(branch)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ sha: commitSha, force: false }),
      },
    );
  }
}

export async function createPullRequest(
  ref: GithubRepoRef,
  opts: { title: string; body: string; head: string; base: string },
): Promise<{ number: number; html_url: string }> {
  const data = await gh<{ number: number; html_url: string }>(
    `/repos/${ref.owner}/${ref.repo}/pulls`,
    {
      method: 'POST',
      body: JSON.stringify({
        title: opts.title,
        body: opts.body,
        head: opts.head,
        base: opts.base,
      }),
    },
  );
  return { number: data.number, html_url: data.html_url };
}

export async function findOpenPullRequest(
  ref: GithubRepoRef,
  head: string,
  base: string,
): Promise<{ number: number; html_url: string } | null> {
  const list = await gh<Array<{ number: number; html_url: string }>>(
    `/repos/${ref.owner}/${ref.repo}/pulls?state=open&head=${encodeURIComponent(`${ref.owner}:${head}`)}&base=${encodeURIComponent(base)}`,
  );
  return list[0] ? { number: list[0].number, html_url: list[0].html_url } : null;
}

export type GithubPullState = {
  number: number;
  html_url: string;
  state: string;
  merged: boolean;
  merged_at: string | null;
  title?: string;
};

export async function getPullRequest(ref: GithubRepoRef, number: number): Promise<GithubPullState | null> {
  try {
    return await gh<GithubPullState>(`/repos/${ref.owner}/${ref.repo}/pulls/${number}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('GitHub 404')) return null;
    throw e;
  }
}

/** Latest PR for this head branch, any state (open preferred). */
export async function findPullRequestForHead(
  ref: GithubRepoRef,
  head: string,
  base: string,
): Promise<GithubPullState | null> {
  const list = await gh<GithubPullState[]>(
    `/repos/${ref.owner}/${ref.repo}/pulls?state=all&head=${encodeURIComponent(`${ref.owner}:${head}`)}&base=${encodeURIComponent(base)}&sort=updated&direction=desc&per_page=10`,
  );
  return list.find((p) => p.state === 'open') || list[0] || null;
}

/** Merge (squash) — falha se GitHub reportar conflito / checks obrigatórios em falta. */
export async function mergePullRequest(
  ref: GithubRepoRef,
  number: number,
  opts: { expectedHeadSha?: string; commitTitle?: string },
): Promise<{ sha: string; merged: boolean }> {
  const data = await gh<{ sha: string; merged: boolean }>(
    `/repos/${ref.owner}/${ref.repo}/pulls/${number}/merge`,
    {
      method: 'PUT',
      body: JSON.stringify({
        merge_method: 'squash',
        ...(opts.expectedHeadSha ? { sha: opts.expectedHeadSha } : {}),
        ...(opts.commitTitle ? { commit_title: opts.commitTitle } : {}),
      }),
    },
  );
  return data;
}

export function isTextyPath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  return [
    'ts',
    'tsx',
    'js',
    'jsx',
    'mjs',
    'cjs',
    'json',
    'md',
    'mdx',
    'css',
    'scss',
    'html',
    'htm',
    'yml',
    'yaml',
    'toml',
    'sql',
    'prisma',
    'txt',
    'svg',
    'sh',
    'bat',
    'ps1',
    'env.example',
  ].includes(ext) || path.endsWith('.env.example') || path.endsWith('.gitignore');
}

export function isBlockedRepoPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (lower.includes('/.git/') || lower.startsWith('.git/')) return true;
  if (lower.includes('node_modules/')) return true;
  if (lower.includes('/.next/') || lower.startsWith('.next/')) return true;
  if (/(^|\/)\.env($|\.)/.test(lower) && !lower.endsWith('.env.example')) return true;
  if (lower.endsWith('.pem') || lower.endsWith('.key')) return true;
  return false;
}
