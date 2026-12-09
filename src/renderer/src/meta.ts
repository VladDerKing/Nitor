/** Project identity and links. One place to change the repo, owner or contact. */

/** Display credit, which differs from the GitHub handle below. */
const FOUNDER = "VladDerKing";
const GITHUB_USER = "VladDerKing";
const GITHUB_REPO = `https://github.com/${GITHUB_USER}/Nitor`;

export const PROJECT = {
    name: "Nitor",
    founder: FOUNDER,
    discord: "",
    githubUser: GITHUB_USER,
    repo: GITHUB_REPO,
    repoIssues: `${GITHUB_REPO}/issues`,
    profile: `https://github.com/${GITHUB_USER}`,
    license: "MIT",
} as const;
