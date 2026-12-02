/**
 * File-system snapshot store. One JSON file per snapshot, named by its ID.
 *
 * Guarantees:
 *  - Snapshots are immutable: saving never overwrites an existing snapshot,
 *    so the last valid complete snapshot can't be clobbered by a later
 *    partial or failed import.
 *  - Writes are atomic (temp file + rename). A crash mid-write leaves only a
 *    `.tmp` file, which listings report and otherwise ignore.
 *  - Files are owner-readable only (0600; directory 0700) because they hold
 *    personal club data. The default location is under the git-ignored
 *    `data/` directory.
 *  - Every file read back is fully validated, including its content hash.
 */
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isCompleteSnapshot,
  isValidSnapshotId,
  toSnapshotMeta,
  validateSnapshot,
  type ClubSnapshot,
  type SnapshotMeta,
} from "./snapshot.js";

/** Relative to the working directory; inside the git-ignored `data/` folder. */
export const DEFAULT_SNAPSHOT_DIR = "data/snapshots";

const SNAPSHOT_EXT = ".json";
const TEMP_EXT = ".json.tmp";

export interface StoreProblem {
  readonly file: string;
  readonly kind: "corrupt" | "incomplete-write";
  readonly message: string;
}

export interface SnapshotListing {
  /** Valid snapshots, oldest first. */
  readonly snapshots: readonly SnapshotMeta[];
  readonly problems: readonly StoreProblem[];
}

export class SnapshotNotFoundError extends Error {
  override readonly name = "SnapshotNotFoundError";
}

/** Selectors accepted by `resolve` in addition to full IDs and unique ID prefixes. */
export const SNAPSHOT_SELECTORS = ["latest", "latest-complete"] as const;

export class SnapshotStore {
  constructor(readonly dir: string = DEFAULT_SNAPSHOT_DIR) {}

  async save(snapshot: ClubSnapshot): Promise<string> {
    // Round-trip through validation so we never persist what we can't read back.
    validateSnapshot(JSON.parse(JSON.stringify(snapshot)));

    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const finalPath = join(this.dir, snapshot.id + SNAPSHOT_EXT);
    const tempPath = join(this.dir, snapshot.id + TEMP_EXT);

    if (await exists(finalPath)) {
      throw new Error(`Snapshot ${snapshot.id} already exists; snapshots are immutable.`);
    }
    await writeFile(tempPath, JSON.stringify(snapshot, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    try {
      if (await exists(finalPath)) {
        throw new Error(`Snapshot ${snapshot.id} already exists; snapshots are immutable.`);
      }
      await rename(tempPath, finalPath);
    } catch (err) {
      await rm(tempPath, { force: true });
      throw err;
    }
    return finalPath;
  }

  async list(): Promise<SnapshotListing> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (err) {
      if (isNotFound(err)) return { snapshots: [], problems: [] };
      throw err;
    }

    const snapshots: SnapshotMeta[] = [];
    const problems: StoreProblem[] = [];
    for (const name of names.sort()) {
      if (name.endsWith(TEMP_EXT)) {
        problems.push({
          file: name,
          kind: "incomplete-write",
          message: "Leftover from an interrupted save; ignored.",
        });
        continue;
      }
      if (!name.endsWith(SNAPSHOT_EXT)) continue;
      try {
        const snapshot = await this.#readFile(name);
        snapshots.push(toSnapshotMeta(snapshot));
      } catch (err) {
        problems.push({ file: name, kind: "corrupt", message: errorMessage(err) });
      }
    }
    snapshots.sort((a, b) => a.id.localeCompare(b.id));
    return { snapshots, problems };
  }

  async load(id: string): Promise<ClubSnapshot> {
    // Validating the ID first also prevents path traversal via crafted IDs.
    if (!isValidSnapshotId(id)) throw new SnapshotNotFoundError(`Invalid snapshot ID "${id}".`);
    try {
      return await this.#readFile(id + SNAPSHOT_EXT);
    } catch (err) {
      if (isNotFound(err)) throw new SnapshotNotFoundError(`Snapshot ${id} not found.`);
      throw err;
    }
  }

  /** Resolves "latest", "latest-complete", a full ID, or a unique ID prefix. */
  async resolve(ref: string): Promise<ClubSnapshot> {
    const { snapshots } = await this.list();
    let match: SnapshotMeta | undefined;
    if (ref === "latest") {
      match = snapshots.at(-1);
    } else if (ref === "latest-complete") {
      match = snapshots.filter(isCompleteSnapshot).at(-1);
    } else {
      const candidates = snapshots.filter((s) => s.id.startsWith(ref));
      if (candidates.length > 1) {
        throw new SnapshotNotFoundError(
          `"${ref}" matches ${candidates.length} snapshots; use a longer prefix.`,
        );
      }
      match = candidates[0];
    }
    if (!match) throw new SnapshotNotFoundError(`No snapshot matches "${ref}".`);
    return this.load(match.id);
  }

  async #readFile(name: string): Promise<ClubSnapshot> {
    const text = await readFile(join(this.dir, name), "utf8");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new Error(`Invalid JSON: ${errorMessage(err)}`, { cause: err });
    }
    const snapshot = validateSnapshot(data);
    if (snapshot.id + SNAPSHOT_EXT !== name) {
      throw new Error(`File name does not match snapshot ID ${snapshot.id}.`);
    }
    return snapshot;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isNotFound(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
