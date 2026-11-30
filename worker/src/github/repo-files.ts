import type { GitHub } from './app';
import { encryptSecret } from './sealedbox';
import { LABELS } from '../labels';

/** Commit many files in one commit on `branch` (created from the default branch if missing). */
export async function commitFiles(
  gh: GitHub,
  repo: string,
  files: Record<string, string>,
  message: string,
  branch: string,
  baseBranch: string,
) {
  const baseRef = await gh.get(`/repos/${repo}/git/ref/heads/${encodeURIComponent(baseBranch)}`);
  let parentSha: string = baseRef.object.sha;
  if (branch !== baseBranch) {
    try {
      const existing = await gh.get(`/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
      parentSha = existing.object.sha;
    } catch {
      await gh.post(`/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: parentSha });
    }
  }
  const parent = await gh.get(`/repos/${repo}/git/commits/${parentSha}`);
  const tree = await gh.post(`/repos/${repo}/git/trees`, {
    base_tree: parent.tree.sha,
    tree: Object.entries(files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
  });
  const commit = await gh.post(`/repos/${repo}/git/commits`, { message, tree: tree.sha, parents: [parentSha] });
  await gh.patch(`/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, { sha: commit.sha });
  return commit.sha as string;
}

export async function ensureLabels(gh: GitHub, repo: string) {
  for (const l of LABELS) {
    try {
      await gh.post(`/repos/${repo}/labels`, l);
    } catch {
      /* exists */
    }
  }
}

export async function setActionsSecret(gh: GitHub, repo: string, name: string, value: string) {
  const key = await gh.get(`/repos/${repo}/actions/secrets/public-key`);
  await gh.put(`/repos/${repo}/actions/secrets/${name}`, {
    encrypted_value: encryptSecret(value, key.key),
    key_id: key.key_id,
  });
}

export async function setActionsVariable(gh: GitHub, repo: string, name: string, value: string) {
  try {
    await gh.patch(`/repos/${repo}/actions/variables/${name}`, { name, value });
  } catch {
    await gh.post(`/repos/${repo}/actions/variables`, { name, value });
  }
}
