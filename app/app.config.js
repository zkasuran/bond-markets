const { spawnSync } = require("node:child_process");

function commitHash() {
  const easCommit = process.env.EAS_BUILD_GIT_COMMIT_HASH;
  if (/^[a-f0-9]{40}$/.test(easCommit ?? "")) return easCommit;

  // Local exports and native builds resolve the commit from the app's own checkout.
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8", timeout: 3000 });
  const commit = git.stdout?.trim();
  return git.status === 0 && /^[a-f0-9]{40}$/.test(commit ?? "") ? commit : null;
}

module.exports = ({ config }) => ({
  ...config,
  extra: { ...config.extra, buildCommit: commitHash() },
});
