/**
 * @file Joining a renamed or moved repository to its new folder by its first commit (D-115).
 *
 * The logs never say that a folder was renamed (D-028), but a repository keeps its first commit
 * wherever it goes. Ingest saves each repository's while its folder exists. Once that folder is gone
 * and exactly one existing repository has the same first commit, the old one counts under it. The
 * link is stored apart from the user's own aliases, named wherever they are, and
 * `nilometer alias remove` undoes it for good.
 *
 * A folder deleted before this was first read has nothing saved, so it still needs an alias.
 */
import { existsSync } from "node:fs";

import { type Db, transaction } from "../db/database.js";
import { type GitRunner, runGit } from "./attribution.js";

/** A link this ingest made. */
export interface RepositoryRename {
  /** The repository whose folder is gone. */
  readonly from: string;
  /** The existing repository with the same first commit. */
  readonly to: string;
}

/** A `repository_commits` row. */
interface CommitRow {
  /** `repository` column. */
  readonly repository: string;
  /** `first_commit` column. */
  readonly first_commit: string;
}

/**
 * Writes a path the one way `request_repositories` does: on Windows, an uppercase drive letter and
 * `/` separators (D-049). Any other path is left as it is.
 * @param path - An absolute path.
 * @returns The same path in stored form.
 */
export function storedPath(path: string): string {
  return /^[A-Za-z]:[\\/]/.test(path)
    ? path.charAt(0).toUpperCase() + path.slice(1).replaceAll("\\", "/")
    : path;
}

/**
 * Reads a repository's first commit.
 * @param root - The repository's root.
 * @param git - Git runner.
 * @returns The commit; several, sorted and joined by spaces, when histories were merged; null when
 *   there is none, or in a shallow clone, whose oldest commit is only where the copy was cut.
 */
export function firstCommit(root: string, git: GitRunner): string | null {
  const shallow = git(["-C", root, "rev-parse", "--is-shallow-repository"]);
  if (shallow.exitCode !== 0 || shallow.stdout !== "false") {
    return null;
  }
  const commits = git(["-C", root, "rev-list", "--max-parents=0", "HEAD"]);
  return commits.exitCode !== 0 || commits.stdout === ""
    ? null
    : commits.stdout.split(/\s+/).sort().join(" ");
}

/**
 * Saves the first commit of repositories that have none saved yet, then links each repository whose
 * folder is gone to the one existing repository with the same first commit, if there is exactly one.
 * @param db - Open, migrated database, with `repositories` up to date.
 * @param now - Clock.
 * @param git - Git runner, injectable for tests.
 * @param exists - Existence check, injectable for tests.
 * @returns The links made or changed by this call.
 */
export function linkRenamedRepositories(
  db: Db,
  now: () => Date,
  git: GitRunner = runGit,
  exists: (path: string) => boolean = existsSync,
): RepositoryRename[] {
  const known = new Set(
    (db.prepare("SELECT repository FROM repository_commits").all() as { repository: string }[]).map(
      (row) => row.repository,
    ),
  );
  const roots = db
    .prepare("SELECT DISTINCT repo_root FROM repositories WHERE root_exists = 1 ORDER BY repo_root")
    .all() as { repo_root: string }[];
  // Read before the transaction, so git never runs while the database is locked. Once per
  // repository: listing first commits walks its whole history.
  const read = [...new Set(roots.map((row) => storedPath(row.repo_root)))]
    .filter((root) => !known.has(root))
    .flatMap((root) => {
      const commit = firstCommit(root, git);
      return commit === null ? [] : [{ root, commit }];
    });
  return transaction(db, () => {
    const at = now().toISOString();
    const save = db.prepare(
      "INSERT INTO repository_commits (repository, first_commit, observed_at) VALUES (?, ?, ?)",
    );
    for (const { root, commit } of read) {
      save.run(root, commit, at);
    }
    const commits = db
      .prepare("SELECT repository, first_commit FROM repository_commits ORDER BY repository")
      .all() as unknown as CommitRow[];
    const present = commits.filter((row) => exists(row.repository));
    const drop = db.prepare(
      "DELETE FROM repository_renames WHERE from_repository = ? AND undone_at IS NULL",
    );
    // A folder that is back, such as one on a drive that was unplugged, was never renamed.
    for (const row of present) {
      drop.run(row.repository);
    }
    const link = db.prepare(
      `INSERT INTO repository_renames (from_repository, to_repository, first_commit, found_at)
       SELECT :from, :to, :commit, :at
       -- The user's own link comes first, for either side: an alias from the new folder would chain.
       WHERE NOT EXISTS (SELECT 1 FROM repository_aliases WHERE from_repository IN (:from, :to))
       ON CONFLICT (from_repository) DO UPDATE SET
         to_repository = excluded.to_repository, found_at = excluded.found_at
       -- Once undone it stays undone.
       WHERE undone_at IS NULL AND to_repository <> excluded.to_repository`,
    );
    const linked = db.prepare(
      "SELECT to_repository FROM repository_renames WHERE from_repository = ?",
    );
    return commits
      .filter((row) => !present.includes(row))
      .flatMap((gone): RepositoryRename[] => {
        const previous = linked.get(gone.repository) as { to_repository: string } | undefined;
        // A link stands while its folder does, even if a second copy of the repository appears.
        if (previous !== undefined && exists(previous.to_repository)) {
          return [];
        }
        const same = present.filter((row) => row.first_commit === gone.first_commit);
        const [to] = same;
        // With two copies left, nothing says which one it became. And the saved commit is asked
        // for again: the folder could since hold another repository.
        if (
          to === undefined ||
          same.length > 1 ||
          firstCommit(to.repository, git) !== gone.first_commit
        ) {
          return [];
        }
        const { changes } = link.run({
          from: gone.repository,
          to: to.repository,
          commit: gone.first_commit,
          at,
        });
        return Number(changes) === 0 ? [] : [{ from: gone.repository, to: to.repository }];
      });
  });
}
