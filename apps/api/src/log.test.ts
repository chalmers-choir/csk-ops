import { expect, test } from "bun:test";
import { join } from "node:path";

function run(args: string[], settings: Record<string, string>) {
  return Bun.spawnSync([process.execPath, ...args], {
    cwd: import.meta.dir,
    env: { PATH: process.env.PATH, ...settings },
    stdout: "pipe",
    stderr: "pipe",
  });
}

test("normal operations log validated runtime metadata even when bootstrap settings were absent", () => {
  const child = run(
    [
      "-e",
      `import { applicationRuntime } from "@chalmers-choir/runtime";
     import { initializeLogging, log } from "./log";
     const env = { NODE_ENV: "development" };
     initializeLogging(applicationRuntime("csk-ops", env).public, env);
     log.debug("app.sample");`,
    ],
    { NODE_ENV: "test" },
  );
  expect(child.exitCode).toBe(0);
  expect(JSON.parse(child.stdout.toString())).toMatchObject({
    service: "csk-ops",
    environment: "development",
    version: "dev",
    msg: "app.sample",
    level: "debug",
  });
});

test("invalid runtime is still reported by the startup logger and fails before serving", () => {
  const invalidOrigin = "https://invalid.example.test/private-example-token";
  const child = run([join(import.meta.dir, "main.ts")], {
    NODE_ENV: "production",
    ENVIRONMENT: "staging",
    APP_ORIGIN: invalidOrigin,
    APP_VERSION: "1.2.3",
  });
  expect(child.exitCode).toBe(1);
  const output = child.stdout.toString();
  expect(output).not.toContain(invalidOrigin);
  expect(JSON.parse(output)).toMatchObject({
    service: "csk-ops",
    environment: "staging",
    version: "1.2.3",
    msg: "app.crashed",
    level: "fatal",
    err: { message: "Unexpected APP_ORIGIN" },
  });
});
