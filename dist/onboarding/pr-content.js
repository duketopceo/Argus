/**
 * Pure, runtime-neutral pieces of the onboarding PR: name validation and the
 * PR body. No Node imports, so the CLI (`init --pr`) and the App Worker
 * (bundled for Cloudflare) render the same PR and cannot drift.
 */
import { scaffoldChecklist } from './scaffold.js';
export const DEFAULT_BRANCH = 'argus/onboarding';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
/** A validation message, or undefined when the repo slug is safe to use in argv and URLs. */
export function validateRepo(repo) {
    if (!REPO_RE.test(repo) || repo.split('/').some((p) => p === '.' || p === '..')) {
        return `--repo must look like owner/name (letters, digits, . _ -), got ${JSON.stringify(repo)}`;
    }
    return undefined;
}
export function validateBranch(branch) {
    if (!BRANCH_RE.test(branch) ||
        branch.includes('..') ||
        branch.endsWith('/') ||
        branch.endsWith('.lock')) {
        return `--branch is not a safe branch name: ${JSON.stringify(branch)}`;
    }
    return undefined;
}
export function renderPrBody(input) {
    const { repo, budgetUsd, paths, webBase = 'https://github.com', onboarding } = input;
    const reviewLine = '- [ ] Review the workflow files above. They use `pull_request` (never `pull_request_target`), `persist-credentials: false`, a pinned action SHA and least-privilege `permissions`.';
    const secretSection = onboarding?.secretConfigured
        ? `### Repository secret

- [x] \`OPENROUTER_API_KEY\` repository secret ${onboarding.secretWritten
            ? 'configured by the interactive `argus-reviewer init --pr` flow.'
            : 'already configured; the interactive `argus-reviewer init --pr` flow left it unchanged.'}
${reviewLine}
- [ ] Local shell runs still need their own \`OPENROUTER_API_KEY\` from https://openrouter.ai/settings/keys.`
        : `### Before merging: add the secret

- [ ] Add \`OPENROUTER_API_KEY\` as a repository secret: ${webBase}/${repo}/settings/secrets/actions/new?name=OPENROUTER_API_KEY
  - Or from your own terminal: \`gh secret set OPENROUTER_API_KEY --repo ${repo}\`
${reviewLine}`;
    const rotationKey = onboarding?.keySource === 'minted' ? 'minted key' : 'key';
    const rotation = onboarding?.secretWritten === true &&
        (onboarding.keySource === 'minted' || onboarding.expiresAt !== undefined)
        ? `
- [ ] Rotate the ${rotationKey}${onboarding.expiresAt !== undefined ? ` before ${onboarding.expiresAt}` : ''} by minting a new key in OpenRouter and replacing the repository secret and local shell key.`
        : '';
    return `## Add Argus reviewer

This PR adds a review-only [Argus](https://github.com/duketopceo/Argus) setup. Nothing runs until it is merged.

### Files added

${paths.map((p) => `- \`${p}\``).join('\n')}

${secretSection}${rotation}

Hosted Argus App and Worker never hold, see, proxy, or log your OpenRouter key. The local CLI reads the key for terminal setup checks and reviews; an existing shell key stays in your shell environment; a minted key is held in memory and persists only as a repository secret after confirmation. After confirmation, the local CLI sends the key to \`gh\` over stdin only.

### What runs and what it costs

\`\`\`
${scaffoldChecklist(budgetUsd).join('\n')}
\`\`\`

### How to stop or uninstall

- Remove \`.github/workflows/argus-reviewer.yml\` and \`.github/workflows/argus-mention.yml\`, or
- delete the \`OPENROUTER_API_KEY\` repository secret (reviews stop, nothing else changes).
- Optionally delete \`argus-reviewer.config.ts\` and \`tests/argus/\`.
`;
}
