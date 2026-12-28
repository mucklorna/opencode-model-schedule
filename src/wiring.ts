import type { ModelCheck, ModelValidator } from "./engine.ts";
import type { ModelRef } from "./types.ts";

/** Minimal registry shape needed for validation and reload. */
export interface RegistryLike {
  readonly model: {
    list(input?: unknown): Promise<{ data?: readonly unknown[] } | readonly unknown[]>;
    reload(): Promise<void>;
  };
  readonly provider: {
    list(input?: unknown): Promise<{ data?: readonly unknown[] } | readonly unknown[]>;
  };
}

type UnknownRecord = Record<string, unknown>;

function unwrapList(value: unknown): readonly UnknownRecord[] {
  const items = value && typeof value === "object" && "data" in value ? (value as { data: unknown }).data : value;
  if (!Array.isArray(items)) return [];
  return items.filter((item): item is UnknownRecord => item !== null && typeof item === "object");
}

function modelName(model: UnknownRecord): string {
  const modelID = model.modelID ?? model.id;
  return typeof modelID === "string" ? modelID : "";
}

function modelProvider(model: UnknownRecord): string {
  const providerID = model.providerID ?? model.canonical;
  if (typeof providerID === "string") return providerID;
  const id = model.id;
  if (typeof id === "string" && id.includes("/")) return id.slice(0, id.indexOf("/"));
  return typeof id === "string" ? id : "";
}

function providerName(provider: UnknownRecord): string {
  const id = provider.id ?? provider.providerID;
  return typeof id === "string" ? id : "";
}

/** Build a validator from `ctx.model.list()` and `ctx.provider.list()`. */
export async function makeValidator(registry: RegistryLike): Promise<ModelValidator> {
  const models = unwrapList(await registry.model.list());
  const providers = unwrapList(await registry.provider.list());

  const providerNames = new Set<string>();
  for (const provider of providers) {
    const name = providerName(provider);
    if (name) providerNames.add(name);
  }
  for (const model of models) {
    const name = modelProvider(model);
    if (name) providerNames.add(name);
  }

  const modelsByProvider = new Map<string, UnknownRecord[]>();
  for (const model of models) {
    const providerID = modelProvider(model);
    if (!providerID) continue;
    const list = modelsByProvider.get(providerID) ?? [];
    list.push(model);
    modelsByProvider.set(providerID, list);
  }

  return (ref: ModelRef): ModelCheck => {
    if (!providerNames.has(ref.providerID)) {
      return { ok: false, diagnostic: `provider "${ref.providerID}" is not available; rule skipped` };
    }
    const list = modelsByProvider.get(ref.providerID) ?? [];
    const found = list.find((model) => modelName(model) === ref.modelID || model.modelID === ref.modelID);
    if (!found) {
      const available = list.map(modelName).filter(Boolean).sort();
      const hint = available.length > 0 ? `available: ${available.join(", ")}` : "no models available";
      return {
        ok: false,
        diagnostic: `model "${ref.modelID}" is not available for provider "${ref.providerID}"; ${hint}`,
      };
    }
    if (found.enabled === false) {
      return {
        ok: false,
        diagnostic: `model "${ref.modelID}" for provider "${ref.providerID}" is disabled; rule skipped`,
      };
    }
    return { ok: true };
  };
}

/** Narrow the plugin context to what this plugin uses. */
export type PluginCtx = RegistryLike;