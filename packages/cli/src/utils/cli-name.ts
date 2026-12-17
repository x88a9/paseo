/** The command name hints print. The install wrapper sets PASEO_CLI_NAME so hints name it. */
export function cliName(env: NodeJS.ProcessEnv = process.env): string {
  return env.PASEO_CLI_NAME?.trim() || "paseo";
}

/**
 * The command that starts the daemon of `home`. A renamed CLI (the paseo-trio wrapper) already
 * sets PASEO_HOME, so it leaves `--home` out.
 */
export function daemonStartCommand(home: string, env: NodeJS.ProcessEnv = process.env): string {
  const name = cliName(env);
  return name === "paseo"
    ? `paseo daemon start --home ${JSON.stringify(home)}`
    : `${name} daemon start`;
}
