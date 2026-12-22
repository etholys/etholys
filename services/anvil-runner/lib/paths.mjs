import path from 'node:path';

/** Paths the agent may never read or write inside a workspace. */
export function isDeniedPath(rel) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const lower = p.toLowerCase();
  const base = lower.split('/').pop() || '';
  if (lower === '.git' || lower.startsWith('.git/') || lower.includes('/.git/')) return true;
  if (/(^|\/)node_modules(\/|$)/.test(lower)) return true;
  if (/^\.env($|\.)/.test(base) && !/\.(example|sample|template)$/.test(base)) return true;
  if (/\.(pem|key|p12|pfx)$/.test(base)) return true;
  if (/^id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/.test(base)) return true;
  if (base === '.npmrc' || base === '.netrc' || base === '.git-credentials') return true;
  return false;
}

/**
 * Resolve a workspace-relative path; throws if it escapes the root.
 * Absolute paths are interpreted relative to the workspace root.
 */
export function resolveInside(root, rel) {
  const clean = String(rel || '.').replace(/\\/g, '/').replace(/^\/+/, '') || '.';
  const abs = path.resolve(root, clean);
  const rootResolved = path.resolve(root);
  if (abs !== rootResolved && !abs.startsWith(rootResolved + path.sep)) {
    throw Object.assign(new Error(`path escapes workspace: ${rel}`), { status: 400 });
  }
  return { abs, rel: path.relative(rootResolved, abs).split(path.sep).join('/') || '.' };
}

export function isValidWorkspaceId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(id);
}

export function isValidBranchName(name) {
  return (
    typeof name === 'string' &&
    /^[a-zA-Z0-9._/-]{1,120}$/.test(name) &&
    !name.includes('..') &&
    !name.startsWith('/') &&
    !name.startsWith('-') &&
    !name.endsWith('/') &&
    !name.endsWith('.lock')
  );
}

/** Only https://github.com/<owner>/<repo>(.git) — returns canonical clone URL + key. */
export function parseGithubUrl(raw) {
  const m = String(raw || '')
    .trim()
    .match(/^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/);
  if (!m) throw Object.assign(new Error(`unsupported repoUrl: ${raw}`), { status: 400 });
  return {
    owner: m[1],
    repo: m[2],
    url: `https://github.com/${m[1]}/${m[2]}.git`,
    key: `${m[1]}__${m[2]}`.toLowerCase(),
  };
}

/** Exact-string replace (Claude Code StrReplace semantics). */
export function applyStrReplace(content, oldString, newString, replaceAll = false) {
  if (typeof oldString !== 'string' || oldString.length === 0) {
    throw Object.assign(new Error('old_string must be a non-empty string'), { status: 400 });
  }
  if (oldString === newString) {
    throw Object.assign(new Error('old_string and new_string are identical'), { status: 400 });
  }
  const count = content.split(oldString).length - 1;
  if (count === 0) {
    throw Object.assign(new Error('old_string not found in file'), { status: 422 });
  }
  if (count > 1 && !replaceAll) {
    throw Object.assign(
      new Error(`old_string matches ${count} times; add more context or set replace_all`),
      { status: 422 },
    );
  }
  const next = replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, () => newString);
  return { content: next, replacements: replaceAll ? count : 1 };
}

/** Keep the tail of long output (errors usually at the end). */
export function capOutput(text, max = 60_000) {
  if (text.length <= max) return { text, truncated: false };
  return { text: `…[${text.length - max} chars truncated]…\n` + text.slice(-max), truncated: true };
}
