import { describe, expect, it } from "vitest";
import { cliName, daemonStartCommand } from "./cli-name.js";

describe("cli name hints", () => {
  it("defaults to paseo and names the home", () => {
    expect(cliName({})).toBe("paseo");
    expect(daemonStartCommand("/h/.paseo", {})).toBe('paseo daemon start --home "/h/.paseo"');
  });

  it("uses PASEO_CLI_NAME and leaves --home to the wrapper", () => {
    expect(cliName({ PASEO_CLI_NAME: " paseo-trio " })).toBe("paseo-trio");
    expect(daemonStartCommand("/h/.paseo-trio", { PASEO_CLI_NAME: "paseo-trio" })).toBe(
      "paseo-trio daemon start",
    );
  });
});
