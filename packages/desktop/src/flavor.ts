import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Desktop flavors. A normal build has no flavor and behaves exactly like upstream Paseo.
 * The Trio fork's unsigned CI build sets `paseoFlavor: "trio"` through electron-builder
 * `extraMetadata` (.github/workflows/trio-artifacts.yml). That flavor must never touch an
 * installed Paseo: it uses its own data directory and port, and it does not auto-update
 * (the update feed points at the official releases).
 */
export type DesktopFlavorName = "trio";

export interface DesktopFlavor {
  name: DesktopFlavorName;
  appName: string;
  /** Default PASEO_HOME, relative to the user's home directory. */
  homeDirName: string;
  /** Default daemon listen address. */
  listen: string;
}

const FLAVORS: Record<DesktopFlavorName, DesktopFlavor> = {
  trio: {
    name: "trio",
    appName: "Paseo Trio",
    homeDirName: ".paseo-trio",
    listen: "127.0.0.1:6777",
  },
};

// Decided once at startup from the app's own package.json. An environment variable would be
// inherited from whatever launched the app, so it is never consulted.
let activeFlavor: DesktopFlavor | null = null;

function flavorByName(value: unknown): DesktopFlavor | null {
  return typeof value === "string" && Object.hasOwn(FLAVORS, value)
    ? FLAVORS[value as DesktopFlavorName]
    : null;
}

/** Reads `paseoFlavor` from the app's package.json. Missing or unreadable means no flavor. */
export function readDesktopFlavor(appPath: string): DesktopFlavor | null {
  try {
    const pkg = JSON.parse(readFileSync(path.join(appPath, "package.json"), "utf8")) as {
      paseoFlavor?: unknown;
    };
    return flavorByName(pkg.paseoFlavor);
  } catch {
    return null;
  }
}

/**
 * Applies the flavor's defaults to `env` without overriding anything the user set, and records
 * the flavor for this process. Call before anything resolves PASEO_HOME.
 */
export function applyDesktopFlavor(
  env: NodeJS.ProcessEnv,
  appPath: string,
  homeDirectory: string,
): DesktopFlavor | null {
  const flavor = readDesktopFlavor(appPath);
  activeFlavor = flavor;
  if (!flavor) return null;
  env.PASEO_HOME ??= path.join(homeDirectory, flavor.homeDirName);
  env.PASEO_LISTEN ??= flavor.listen;
  return flavor;
}

/** True when this process runs a flavor that must not use the official update feed. */
export function isUpdateDisabledFlavor(): boolean {
  return activeFlavor !== null;
}

/**
 * The "Install CLI" action writes a `paseo` shim into ~/.local/bin and replaces whatever is there,
 * which would clobber the official Paseo CLI. A flavored build never does that; the install script
 * provides the `paseo-trio` command instead.
 */
export function assertCliInstallAllowed(): void {
  if (activeFlavor === null) return;
  throw new Error(
    "This build does not install a `paseo` command, because that would replace an existing Paseo CLI. " +
      "Use the `paseo-trio` command from scripts/install-trio.sh (or install-trio.ps1) instead.",
  );
}

export function isFlavoredBuild(): boolean {
  return activeFlavor !== null;
}
