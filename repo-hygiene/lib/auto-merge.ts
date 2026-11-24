import type { RepoSnapshot } from './snapshot.ts';
import type { GitHub } from './types.ts';

interface BranchRule {
  type: string;
  parameters?: {
    required_approving_review_count?: number;
  };
}

/**
 * Whether to auto-merge, i.e. whether the default branch’s rulesets
 * require at least one approving review. Classic branch protection is
 * not considered.
 */
export async function planAutoMerge(snapshot: RepoSnapshot): Promise<boolean> {
  const { octokit, org, repo, defaultBranch } = snapshot;
  const rules = (await octokit.paginate(octokit.rest.repos.getBranchRules, {
    owner: org,
    repo,
    branch: defaultBranch,
    per_page: 100,
  })) as Array<BranchRule>;
  return rules.some(
    (r) =>
      r.type === 'pull_request' &&
      (r.parameters?.required_approving_review_count ?? 0) > 0,
  );
}

/**
 * Turns on auto-merge for `pr` with a merge commit, which fails when
 * the repo or its rulesets do not allow merge commits.
 */
export async function enableAutoMerge(
  snapshot: RepoSnapshot,
  pr: GitHub.PullRequest,
): Promise<void> {
  await snapshot.octokit.graphql(
    `mutation($id: ID!) {
      enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: MERGE }) {
        clientMutationId
      }
    }`,
    { id: pr.node_id },
  );
}
