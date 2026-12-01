/**
 * Structured JSON logs, one object per line on stdout (stderr for errors).
 *
 * Never pass a source URL, a webhook URL or a credential here: source URLs can
 * carry RPC credentials and webhook URLs carry a token. Use source labels.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

export type Logger = {
  [L in LogLevel]: (msg: string, fields?: Record<string, unknown>) => void;
};

function replacer(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}

export function jsonLogger(write: (line: string, level: LogLevel) => void = defaultWrite): Logger {
  const at = (level: LogLevel) => (msg: string, fields: Record<string, unknown> = {}) =>
    write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields }, replacer), level);
  return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
}

function defaultWrite(line: string, level: LogLevel): void {
  if (level === "error") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

/** A logger that drops everything, for tests. */
export const silentLogger: Logger = jsonLogger(() => {});

/** An error's message without its stack, safe to log. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
