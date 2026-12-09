import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ViteDevServer } from "vite";
import {
  deploymentVersion,
  validateExpectation,
  VerificationError,
  verificationErrors,
  verifyCloudflareDeployment,
  type CloudflareReader,
  type DeploymentExpectation,
  type VerificationCode,
  type WorkerConnection,
} from "./cloudflare-deployment.ts";
import { deploymentTarget } from "./release-gates.ts";

const scriptPath = fileURLToPath(import.meta.url);

export const createCloudflareReader = (
  accountId: string,
  token: string,
  fetcher: typeof fetch = fetch,
): CloudflareReader => {
  if (!/^[a-f0-9]{32}$/.test(accountId) || !token.trim()) {
    throw new VerificationError("credentials");
  }
  return async (path) => {
    try {
      const response = await fetcher(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers${path}`,
        {
          headers: { Authorization: `Bearer ${token}` },
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (response.status === 401 || response.status === 403) {
        throw new VerificationError("authorization");
      }
      if (!response.ok) throw new VerificationError("api");
      const envelope: unknown = await response.json();
      if (
        !envelope ||
        typeof envelope !== "object" ||
        !("success" in envelope) ||
        envelope.success !== true ||
        !("result" in envelope)
      )
        throw new VerificationError("api");
      return envelope.result;
    } catch (error) {
      // API error bodies and transport errors can contain request/credential data.
      throw error instanceof VerificationError
        ? error
        : new VerificationError("api");
    }
  };
};

export const expectationFromArguments = async (args: string[]) => {
  if (args.length !== 6) throw new VerificationError("input");
  const [phase, baseUrl, releaseTag, gitSha, target, recordPath] = args;
  let source: string;
  try {
    source = await readFile(recordPath, "utf8");
  } catch {
    throw new VerificationError("record");
  }
  const expected = {
    phase: phase as DeploymentExpectation["phase"],
    baseUrl,
    releaseTag,
    gitSha,
    target,
    versionId: deploymentVersion(source, target),
  };
  validateExpectation(expected);
  return expected;
};

const probeHeader = "x-ludovico-probe-key";

export const openWorkerConnection = async (
  expected: DeploymentExpectation,
  accountId: string,
): Promise<WorkerConnection> => {
  const directory = process.env.LUDOVICO_VERIFICATION_TEMP;
  if (!directory) throw new VerificationError("connection");
  const target = deploymentTarget(expected.target);
  const root = join(directory, "worker");
  const runtimePath = join(directory, "vite-runtime.mjs");
  const name = "ludovico-deployment-verification";
  const compatibilityDate = "2026-08-03";
  let server: ViteDevServer | undefined;

  try {
    await mkdir(root);
    // The gate is copied from main. Resolve the ESM dependencies from the
    // installed release without reading its Vite config or dotenv files.
    await Promise.all([
      symlink(
        resolve("node_modules"),
        join(directory, "node_modules"),
        "junction",
      ),
      writeFile(
        runtimePath,
        'export { cloudflare } from "@cloudflare/vite-plugin";\nexport { createServer } from "vite";\n',
      ),
      copyFile(
        new URL("./cloudflare-deployment-probe.ts", import.meta.url),
        join(root, "probe.ts"),
      ),
      // Vite plugin 1.x reads Wrangler JSON. Vite plugin 2.x reads typed config.
      writeFile(
        join(root, "wrangler.json"),
        JSON.stringify({
          name,
          account_id: accountId,
          compatibility_date: compatibilityDate,
          main: "probe.ts",
          workers_dev: false,
          preview_urls: false,
          services: [
            { binding: "TARGET", service: target.worker, remote: true },
          ],
          vars: { TARGET_ORIGIN: target.origin },
        }),
      ),
      writeFile(
        join(root, "cloudflare.config.ts"),
        `export default ${JSON.stringify({
          accountId,
          worker: {
            name,
            compatibilityDate,
            entrypoint: "./probe.ts",
            workersDev: false,
            previewUrls: false,
            env: {
              TARGET: {
                type: "worker",
                worker: target.worker,
                dev: { remote: true },
              },
              TARGET_ORIGIN: { type: "text", value: target.origin },
            },
          },
        })};\n`,
      ),
    ]);

    const { cloudflare, createServer } = (await import(
      pathToFileURL(runtimePath).href
    )) as Pick<typeof import("@cloudflare/vite-plugin"), "cloudflare"> &
      Pick<typeof import("vite"), "createServer">;
    const key = randomUUID();
    server = await createServer({
      root,
      configFile: false,
      envFile: false,
      publicDir: false,
      cacheDir: join(directory, "vite-cache"),
      logLevel: "silent",
      plugins: [
        {
          name: "private-deployment-probe",
          enforce: "pre",
          configureServer(server) {
            server.middlewares.use((request, response, next) => {
              if (request.headers[probeHeader] !== key) {
                response.writeHead(404).end();
                return;
              }
              next();
            });
          },
        },
        cloudflare({
          inspectorPort: false,
          persistState: false,
          remoteBindings: true,
        }),
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        strictPort: true,
        ws: false,
        watch: null,
      },
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (
      !address ||
      typeof address === "string" ||
      address.address !== "127.0.0.1"
    ) {
      throw new Error("Probe address unavailable");
    }
    const runningServer = server;
    return {
      fetch: (url, init) => {
        const requested = new URL(url);
        if (requested.origin !== target.origin) {
          throw new VerificationError("connection");
        }
        const local = new URL(`http://127.0.0.1:${address.port}`);
        local.pathname = requested.pathname;
        local.search = requested.search;
        return fetch(local, {
          ...init,
          headers: { [probeHeader]: key },
          redirect: "error",
        });
      },
      dispose: () => runningServer.close(),
    };
  } catch {
    await server?.close().catch(() => undefined);
    throw new VerificationError("connection");
  }
};

type ProbeResult = "ok" | VerificationCode;

const stopProbeGroup = (pid: number) => {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    // The process group can already be empty when the verifier exits.
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

export const finishIsolatedProbe = (result: ProbeResult) => {
  if (!process.send) process.exit(1);
  process.send(result, (error) => {
    // Vite closes its server before we get here, but its remote binding proxy
    // can still keep Node alive. Exit after the IPC result has been written so
    // the parent can clean up any remaining members of the process group.
    process.exit(error || result !== "ok" ? 1 : 0);
  });
};

// Tool stdout/stderr are intentionally not forwarded. A fixed IPC vocabulary is
// the only diagnostic channel: temporary proxy tokens must never reach CI logs.
export const runIsolatedProbe = async (
  args: string[],
  options: { script?: string; timeoutMs?: number } = {},
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "deployment-verification-"));
  try {
    await new Promise<void>((resolveProbe, reject) => {
      const child = fork(options.script ?? scriptPath, ["--probe", ...args], {
        execArgv: [],
        detached: process.platform !== "win32",
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: {
          ...process.env,
          CI: "true",
          // The older Vite plugin can log through its Wrangler internals.
          WRANGLER_LOG: "none",
          WRANGLER_WRITE_LOGS: "false",
          WRANGLER_LOG_PATH: join(directory, "wrangler.log"),
          WRANGLER_SEND_METRICS: "false",
          LUDOVICO_VERIFICATION_TEMP: directory,
        },
      });
      let result: ProbeResult = "internal";
      let timedOut = false;
      let cleanupFailed = false;
      const timer = setTimeout(() => {
        timedOut = true;
        // Terminate the proxy runtime as well as Node if the SDK cannot finish.
        try {
          if (process.platform !== "win32" && child.pid)
            stopProbeGroup(child.pid);
          else child.kill("SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }, options.timeoutMs ?? 240_000);
      child.on("message", (message: unknown) => {
        if (message === "ok") result = "ok";
        else if (
          typeof message === "string" &&
          Object.hasOwn(verificationErrors, message)
        ) {
          result = message as VerificationCode;
        }
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(new VerificationError("internal"));
      });
      child.once("exit", () => {
        clearTimeout(timer);
        try {
          if (process.platform !== "win32" && child.pid)
            stopProbeGroup(child.pid);
        } catch {
          cleanupFailed = true;
        }
      });
      // Wait until IPC is drained before deciding whether the exit succeeded.
      child.once("close", (code) => {
        if (timedOut) reject(new VerificationError("timeout"));
        else if (cleanupFailed) reject(new VerificationError("cleanup"));
        else if (code === 0 && result === "ok") resolveProbe();
        else
          reject(new VerificationError(result === "ok" ? "internal" : result));
      });
    });
  } finally {
    // Parent owns cleanup even if the SDK times out or the child crashes.
    await rm(directory, { recursive: true, force: true });
  }
};

const run = async () => {
  const args = process.argv.slice(2);
  if (args[0] === "--probe") {
    let result: ProbeResult = "ok";
    try {
      const expected = await expectationFromArguments(args.slice(1));
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
      const read = createCloudflareReader(
        accountId,
        process.env.CLOUDFLARE_API_TOKEN ?? "",
      );
      await verifyCloudflareDeployment(
        expected,
        read,
        () => openWorkerConnection(expected, accountId),
        sleep,
      );
    } catch (error) {
      result = error instanceof VerificationError ? error.code : "internal";
    }
    finishIsolatedProbe(result);
  } else {
    await runIsolatedProbe(args);
    console.info(
      "Authenticated deployment and application verification passed",
    );
  }
};

if (process.argv[1] && resolve(process.argv[1]) === resolve(scriptPath)) {
  run().catch((error: unknown) => {
    console.error(
      error instanceof VerificationError
        ? error.message
        : verificationErrors.internal,
    );
    process.exitCode = 1;
  });
}
