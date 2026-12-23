/**
 * Pick unit tests relevant to a diff (apps/web convention: tests/<area>/*.test.ts).
 * - changed test files run directly;
 * - a change under lib/<area>/ or app/api/<area>/ runs tests/<area>/ when that folder exists;
 * - lib/lab-anvil and app/api/lab/anvil map to tests/lab-anvil.
 * `existingTestFiles` are paths relative to the project dir (e.g. tests/agents/x.test.ts).
 */
export function selectRelevantTests(changedPaths, existingTestFiles, projectPrefix = 'apps/web/') {
  const existing = new Set(existingTestFiles);
  const dirs = new Set(existingTestFiles.map((f) => f.split('/').slice(0, 2).join('/')));
  const picked = new Set();
  for (const raw of changedPaths) {
    if (!raw.startsWith(projectPrefix)) continue;
    const rel = raw.slice(projectPrefix.length);
    if (/^tests\/.+\.test\.tsx?$/.test(rel)) {
      if (existing.has(rel)) picked.add(rel);
      continue;
    }
    let area = null;
    let m = rel.match(/^lib\/([^/]+)\//);
    if (m) area = m[1];
    m = rel.match(/^app\/api\/lab\/anvil\//);
    if (m) area = 'lab-anvil';
    else {
      m = rel.match(/^app\/api\/([^/]+)\//);
      if (m) area = m[1];
    }
    if (!area) continue;
    const dir = `tests/${area}`;
    if (!dirs.has(dir)) continue;
    for (const f of existingTestFiles) if (f.startsWith(`${dir}/`)) picked.add(f);
  }
  return [...picked].sort();
}
