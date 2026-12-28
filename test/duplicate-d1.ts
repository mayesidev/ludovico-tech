import { vi } from "vitest";
import * as managed from "../scripts/deploy/managed-config";
import * as targets from "../scripts/deploy/managed-targets";

export async function withDuplicateD1Id(
  target: targets.DeploymentTarget,
  databaseId: string,
  check: () => Promise<void>,
) {
  const originalTarget = targets.deploymentTarget;
  const originalWorker = managed.managedWorker;
  const duplicate = databaseId.toUpperCase();
  const settings = managed.managedSettings(target);
  settings.env.DB.id = duplicate;
  using registry = vi.spyOn(targets, "deploymentTarget");
  registry.mockImplementation((name) =>
    name === target
      ? { ...originalTarget(name), databaseId: duplicate }
      : originalTarget(name),
  );
  using worker = vi.spyOn(managed, "managedWorker");
  worker.mockImplementation((name) =>
    name === target
      ? { ...originalWorker(name), ...settings }
      : originalWorker(name),
  );
  await check();
}
