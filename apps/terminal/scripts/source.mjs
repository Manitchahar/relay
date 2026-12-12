// Materialize the pinned, unmodified upstream T3 packages in .t3src (ignored by Git).
// Source: --git <repo> or T3_SOURCE_GIT (a local object store holding the commit), else a
// shallow fetch of exactly the pinned commit from the manifest repository. Only the object
// store is read, never a working tree, and upstream install scripts are never run.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir, cacheDir, git, log, pin, readPin } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const force = args.includes("--force");
const { repository, commit, paths } = pin();

const current = readPin();
if (!force && current?.commit === commit && existsSync(join(cacheDir, "packages"))) {
  log(`source cache already at ${commit.slice(0, 12)}`);
  process.exit(0);
}

const scratch = mkdtempSync(join(tmpdir(), "relay-t3src-"));
const staging = join(appDir, `.t3src.tmp-${process.pid}`);
try {
  let gitDir;
  let origin;
  const local = flag("--git") ?? process.env.T3_SOURCE_GIT;
  if (local) {
    origin = "local-git";
    gitDir = resolveGitDir(local);
    log("using local Git objects");
  } else {
    origin = repository;
    gitDir = join(scratch, "repo.git");
    log(`fetching ${commit.slice(0, 12)} from ${repository}`);
    git(["init", "--quiet", "--bare", gitDir]);
    git(["--git-dir", gitDir, "fetch", "--quiet", "--depth", "1", "--no-tags", repository, commit]);
  }
  const resolved = git(["--git-dir", gitDir, "rev-parse", "--verify", `${commit}^{commit}`]);
  if (resolved !== commit) throw new Error(`resolved ${resolved}, expected ${commit}`);

  const tarball = join(scratch, "src.tar");
  git(["--git-dir", gitDir, "archive", "--format=tar", "-o", tarball, commit, ...paths]);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging);
  // Feed the archive on stdin: GNU tar (Git for Windows) misreads "C:" paths as remote hosts.
  execFileSync("tar", ["-xf", "-"], {
    cwd: staging, input: readFileSync(tarball), stdio: ["pipe", "inherit", "inherit"],
    windowsHide: true, maxBuffer: 1 << 30,
  });
  writeFileSync(join(staging, ".pin.json"), JSON.stringify({ commit, repository, origin, paths }, null, 2) + "\n");

  if (existsSync(cacheDir)) rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5 });
  renameSync(staging, cacheDir);
  log(`extracted ${paths.join(", ")} at ${commit.slice(0, 12)} to .t3src`);
} finally {
  rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}

function resolveGitDir(repo) {
  // Accept either a bare repository or a checkout; only its object store is used.
  try { return git(["-C", repo, "rev-parse", "--absolute-git-dir"]); } catch { return repo; }
}
