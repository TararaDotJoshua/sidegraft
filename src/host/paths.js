import nodePath, { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The root of this package. */
export const PACKAGE_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** Everything Sidegraft writes lives in one folder: ~/.sidegraft, or $SIDEGRAFT_HOME. */
export function homePaths({ home, env }) {
  const root = env.SIDEGRAFT_HOME || join(home, ".sidegraft");
  return {
    root,
    plugins: join(root, "plugins"),
    frontend: join(root, "frontend"),
    config: join(root, "config.json"),
    lock: join(root, "sync.lock"),
    log: join(root, "autosync.log"),
    app: join(root, "app"),
  };
}

/** Whether `child` is `parent` or somewhere below it. `path` is there to test Windows rules elsewhere. */
export function isInside(parent, child, path = nodePath) {
  const way = path.relative(parent, child);
  // Between two Windows drives there is no relative path, so `way` is then absolute.
  return way !== ".." && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way);
}
