import {
  actorIdPattern,
  intentIdPattern,
  mayHaveChangedDiagnostics,
  type ExecutionAnswer,
  type MaintenanceInput,
  type MaintenanceIntent,
  type MaintenanceTarget,
} from "@csk-ops/shared/maintenance";
import type { AppId, Environment } from "@csk-ops/shared/targets";
import { log } from "./log";
import { pollEnvironments } from "./sources/feature-policy";
import { readHealth } from "./sources/health";
import type { MaintenanceGateway } from "./sources/maintenance";

const intentLifetimeMs = 5 * 60_000;
const intentCapacity = 128;

type PendingIntent = { intent: MaintenanceIntent; actorId: string; expires: number };

export class MaintenanceRefusal extends Error {
  constructor(
    readonly status: 403 | 404 | 409 | 503,
    readonly reason: string,
  ) {
    super(reason);
  }
}

/** Short-lived operation-specific authorization; nothing is queued or replayed automatically. */
export function createMaintenance(
  environment: string,
  gateway: MaintenanceGateway,
  {
    health = readHealth,
    now = Date.now,
    invalidateDiagnostics = () => {},
  }: {
    health?: typeof readHealth;
    now?: () => number;
    invalidateDiagnostics?: (app: AppId, environment: Environment) => void;
  } = {},
) {
  const intents = new Map<string, PendingIntent>();
  function prune() {
    for (const [id, entry] of intents) if (entry.expires <= now()) intents.delete(id);
  }
  function ensureCapacity() {
    prune();
    if (intents.size >= intentCapacity)
      throw new MaintenanceRefusal(503, "Too many pending confirmations. Try again later.");
  }
  function owned(id: string, actorId: string) {
    prune();
    const entry = intents.get(id);
    return entry && entry.actorId === actorId ? entry : undefined;
  }
  function allowed(tier: Environment) {
    return pollEnvironments(environment).includes(tier);
  }
  function catalog(app: AppId, tier: Environment) {
    if (!allowed(tier)) throw new MaintenanceRefusal(403, "This Ops environment cannot access that target.");
    return gateway.readCatalog(app, tier);
  }
  async function current(target: MaintenanceTarget, commandId: string) {
    const [answer, serving] = await Promise.all([
      catalog(target.app, target.environment),
      health(target.app, target.environment),
    ]);
    if (
      answer.state !== "available" ||
      !serving.ok ||
      serving.version !== target.expectedVersion ||
      answer.catalog.runtime.version !== target.expectedVersion
    )
      return undefined;
    return answer.catalog.commands.find(
      (command) => command.id === commandId && command.environments.includes(target.environment),
    );
  }
  const auditFields = ({ actorId, intent }: PendingIntent) => ({
    actorId,
    targetApp: intent.app,
    targetEnvironment: intent.environment,
    targetVersion: intent.expectedVersion,
    commandId: intent.command.id,
    commandRequestId: intent.id,
  });

  async function prepare(input: MaintenanceInput, actorId: string) {
    if (!actorIdPattern.test(actorId) || !allowed(input.environment))
      throw new MaintenanceRefusal(403, "Operator or target not allowed.");
    ensureCapacity();
    const command = await current(input, input.commandId);
    if (!command) throw new MaintenanceRefusal(409, "The command or serving version has changed. Refresh the catalog.");
    ensureCapacity(); // check again after the awaited catalog read
    const expires = now() + intentLifetimeMs;
    const intent: MaintenanceIntent = {
      id: crypto.randomUUID(),
      app: input.app,
      environment: input.environment,
      expectedVersion: input.expectedVersion,
      command,
      expiresAt: new Date(expires).toISOString(),
      state: "needs-authorization",
    };
    const entry = { intent, expires, actorId };
    log.audit("maintenance.prepared", auditFields(entry));
    intents.set(intent.id, entry);
    return structuredClone(intent);
  }

  function view(id: string, actorId: string) {
    const entry = owned(id, actorId);
    return entry && structuredClone(entry.intent);
  }

  function beginAuthorization(id: string, actorId: string) {
    const entry = owned(id, actorId);
    if (!entry || entry.intent.state !== "needs-authorization") return false;
    entry.intent.state = "authorizing";
    return true;
  }

  function awaitingAuthorization(id: string, actorId: string) {
    return owned(id, actorId)?.intent.state === "authorizing";
  }

  function authorize(id: string, actorId: string) {
    const entry = owned(id, actorId);
    if (!entry || entry.intent.state !== "authorizing") return false;
    log.audit("maintenance.authorized", auditFields(entry));
    entry.intent.state = "ready";
    return true;
  }

  function cancel(id: string, actorId: string) {
    if (owned(id, actorId)) intents.delete(id);
  }

  function revokeActor(actorId: string) {
    for (const [id, entry] of intents) if (entry.actorId === actorId) intents.delete(id);
  }

  async function execute(id: string, actorId: string): Promise<ExecutionAnswer> {
    const entry = owned(id, actorId);
    if (!intentIdPattern.test(id) || !entry || entry.intent.state !== "ready")
      throw new MaintenanceRefusal(409, "Confirmation is missing, expired or already used.");
    // Consume before any asynchronous work. Double-clicks and retries cannot dispatch a second request.
    intents.delete(id);
    const { intent } = entry;
    let command;
    try {
      command = await current(intent, intent.command.id);
    } catch {
      command = undefined;
    }
    if (!command || JSON.stringify(command) !== JSON.stringify(intent.command)) {
      log.audit("maintenance.not_sent", { ...auditFields(entry), reason: "target-changed" });
      return { state: "not-sent", requestId: id, reason: "target-changed" };
    }
    if (entry.expires <= now()) {
      log.audit("maintenance.not_sent", { ...auditFields(entry), reason: "confirmation-expired" });
      return { state: "not-sent", requestId: id, reason: "confirmation-expired" };
    }
    log.audit("maintenance.requested", auditFields(entry));
    const answer = await gateway
      .execute(intent, id, actorId)
      .catch((): ExecutionAnswer => ({ state: "unknown", requestId: id }));
    if (mayHaveChangedDiagnostics(intent.command, answer)) invalidateDiagnostics(intent.app, intent.environment);
    log.audit("maintenance.result", {
      ...auditFields(entry),
      outcome: answer.state === "reported" ? answer.report.outcome : answer.state,
      ...((answer.state === "not-sent" || answer.state === "rejected") && { reason: answer.reason }),
    });
    return answer;
  }

  return { catalog, prepare, view, beginAuthorization, awaitingAuthorization, authorize, cancel, revokeActor, execute };
}

export type Maintenance = ReturnType<typeof createMaintenance>;
