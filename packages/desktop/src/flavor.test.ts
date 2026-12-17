import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyDesktopFlavor,
  assertCliInstallAllowed,
  isFlavoredBuild,
  isUpdateDisabledFlavor,
  readDesktopFlavor,
} from "./flavor";

describe("desktop flavor", () => {
  let appPath: string;

  beforeEach(() => {
    appPath = mkdtempSync(path.join(tmpdir(), "paseo-flavor-"));
  });

  afterEach(() => {
    rmSync(appPath, { recursive: true, force: true });
  });

  function writePackage(contents: unknown): void {
    writeFileSync(path.join(appPath, "package.json"), JSON.stringify(contents));
  }

  it("leaves a normal build untouched", () => {
    writePackage({ name: "@getpaseo/desktop" });
    const env: NodeJS.ProcessEnv = {};
    expect(applyDesktopFlavor(env, appPath, "/home/u")).toBeNull();
    expect(env).toEqual({});
    expect(isUpdateDisabledFlavor()).toBe(false);
  });

  it("ignores an unknown or malformed flavor and a missing package.json", () => {
    writePackage({ paseoFlavor: "other" });
    expect(readDesktopFlavor(appPath)).toBeNull();
    writePackage({ paseoFlavor: 3 });
    expect(readDesktopFlavor(appPath)).toBeNull();
    expect(readDesktopFlavor(path.join(appPath, "missing"))).toBeNull();
  });

  it("gives the trio flavor its own home, port and no updates", () => {
    writePackage({ paseoFlavor: "trio" });
    const env: NodeJS.ProcessEnv = {};
    const flavor = applyDesktopFlavor(env, appPath, "/home/u");
    expect(flavor?.appName).toBe("Paseo Trio");
    expect(env.PASEO_HOME).toBe(path.join("/home/u", ".paseo-trio"));
    expect(env.PASEO_LISTEN).toBe("127.0.0.1:6777");
    expect(isUpdateDisabledFlavor()).toBe(true);
  });

  it("keeps a home and listen address the user set explicitly", () => {
    writePackage({ paseoFlavor: "trio" });
    const env: NodeJS.ProcessEnv = { PASEO_HOME: "/data/mine", PASEO_LISTEN: "127.0.0.1:7000" };
    applyDesktopFlavor(env, appPath, "/home/u");
    expect(env.PASEO_HOME).toBe("/data/mine");
    expect(env.PASEO_LISTEN).toBe("127.0.0.1:7000");
  });

  it("blocks the CLI install only in a flavored build", () => {
    writePackage({ name: "@getpaseo/desktop" });
    applyDesktopFlavor({}, appPath, "/home/u");
    expect(() => assertCliInstallAllowed()).not.toThrow();
    expect(isFlavoredBuild()).toBe(false);
    writePackage({ paseoFlavor: "trio" });
    applyDesktopFlavor({}, appPath, "/home/u");
    expect(isFlavoredBuild()).toBe(true);
    expect(() => assertCliInstallAllowed()).toThrow(/paseo-trio/);
  });

  it("ignores an inherited PASEO_DESKTOP_FLAVOR variable", () => {
    writePackage({ name: "@getpaseo/desktop" });
    const env: NodeJS.ProcessEnv = { PASEO_DESKTOP_FLAVOR: "trio" };
    applyDesktopFlavor(env, appPath, "/home/u");
    expect(isFlavoredBuild()).toBe(false);
    expect(isUpdateDisabledFlavor()).toBe(false);
    expect(() => assertCliInstallAllowed()).not.toThrow();
  });
});
