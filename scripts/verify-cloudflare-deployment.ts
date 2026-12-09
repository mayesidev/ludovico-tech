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
const loopbackHost = "127.0.0.1";

const loadReleaseVite = async (directory: string) => {
  const releaseViteModule = join(directory, "vite-runtime.mjs");
  await Promise.all([
    symlink(
      resolve("node_modules"),
      join(directory, "node_modules"),
      "junction",
    ),
    writeFile(
      releaseViteModule,
      'export { cloudflare } from "@cloudflare/vite-plugin";\nexport { createServer } from "vite";\n',
    ),
  ]);
  return (await import(pathToFileURL(releaseViteModule).href)) as Pick<
    typeof import("@cloudflare/vite-plugin"),
    "cloudflare"
  > &
    Pick<typeof import("vite"), "createServer">;
};

const writeProbeProject = async (
  root: string,
  accountId: string,
  { worker, origin }: ReturnType<typeof deploymentTarget>,
) => {
  const name = "ludovico-deployment-verification";
  const compatibilityDate = "2026-08-03";
  await mkdir(root);
  await Promise.all([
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
        services: [{ binding: "TARGET", service: worker, remote: true }],
        vars: { TARGET_ORIGIN: origin },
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
            TARGET: { type: "worker", worker, dev: { remote: true } },
            TARGET_ORIGIN: { type: "text", value: origin },
          },
        },
      })};\n`,
    ),
  ]);
};

export const openWorkerConnection = async (
  expected: DeploymentExpectation,
  accountId: string,
): Promise<WorkerConnection> => {
  const directory = process.env.LUDOVICO_VERIFICATION_TEMP;
  if (!directory) throw new VerificationError("connection");
  const target = deploymentTarget(expected.target);
  const probeRoot = join(directory, "worker");
  let server: ViteDevServer | undefined;

  try {
    await writeProbeProject(probeRoot, accountId, target);
    const { cloudflare, createServer } = await loadReleaseVite(directory);
    const key = randomUUID();
    server = await createServer({
      root: probeRoot,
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
              if (request.headers[probeHeader] === key) return next();
              response.writeHead(404).end();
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
        host: loopbackHost,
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
      address.address !== loopbackHost
    ) {
      throw new Error("Probe address unavailable");
    }
    const localOrigin = `http://${loopbackHost}:${address.port}`;
    const runningServer = server;
    return {
      fetch: (url, init) => {
        const requested = new URL(url);
        if (requested.origin !== target.origin) {
          throw new VerificationError("connection");
        }
        const local = new URL(localOrigin);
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
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

export const sendProbeResultAndExit = (result: ProbeResult) => {
  if (!process.send) process.exit(1);
  process.send(result, (error) => {
    // The remote binding proxy can keep Node alive after Vite closes.
    process.exit(error || result !== "ok" ? 1 : 0);
  });
};

// SDK output can contain temporary proxy tokens. Report only fixed IPC results.
export const runIsolatedProbe = async (
  args: string[],
  options: { script?: string; timeoutMs?: number } = {},
): Promise<void> => {
  const directory = await mkdtemp(join(tmpdir(), "deployment-verification-"));
  try {
    const useProcessGroup = process.platform !== "win32";
    const child = fork(options.script ?? scriptPath, ["--probe", ...args], {
      execArgv: [],
      detached: useProcessGroup,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        ...process.env,
        CI: "true",
        WRANGLER_LOG: "none",
        WRANGLER_WRITE_LOGS: "false",
        WRANGLER_LOG_PATH: join(directory, "wrangler.log"),
        WRANGLER_SEND_METRICS: "false",
        LUDOVICO_VERIFICATION_TEMP: directory,
      },
    });
    const probeGroupId = useProcessGroup ? child.pid : undefined;
    let reportedResult: ProbeResult | undefined;
    let processFailure: VerificationError | undefined;

    const timer = setTimeout(() => {
      processFailure = new VerificationError("timeout");
      try {
        if (probeGroupId) stopProbeGroup(probeGroupId);
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs ?? 240_000);

    child.on("message", (message: unknown) => {
      if (
        typeof message === "string" &&
        (message === "ok" || Object.hasOwn(verificationErrors, message))
      ) {
        reportedResult = message as ProbeResult;
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      try {
        if (probeGroupId) stopProbeGroup(probeGroupId);
      } catch {
        processFailure ??= new VerificationError("cleanup");
      }
    });

    const exitCode = await new Promise<number | null>((resolveExit, reject) => {
      child.once("close", resolveExit);
      child.once("error", () => reject(new VerificationError("internal")));
    }).finally(() => clearTimeout(timer));

    if (processFailure) throw processFailure;
    if (reportedResult !== "ok") {
      throw new VerificationError(reportedResult ?? "internal");
    }
    if (exitCode !== 0) throw new VerificationError("internal");
  } finally {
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
    sendProbeResultAndExit(result);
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
