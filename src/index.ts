/**
 * opencode-model-schedule — OpenCode server plugin.
 *
 * Picks the default OpenCode model from a time-based schedule: time windows,
 * weekdays, time zones, date ranges, and public holidays. The schedule lives
 * in its own JSONC file (`~/.config/opencode/model-schedule.jsonc` by default) and
 * is applied through a cheap synchronous `model.transform`; the engine does the
 * async work (file watching, holiday cache, validation) in the background.
 */
import { Plugin } from "@opencode/plugin";
import { ModelScheduleEngine, type EngineDeps } from "./engine.ts";
import { makeValidator, type RegistryLike } from "./wiring.ts";
import { resolveCacheDir } from "./holidays.ts";
import { normalizeOptions } from "./options.ts";
import { ModelSchedule } from "./rpc.ts";
import type { ScheduleStatus } from "./status.ts";

/** Event types that may change the set of providers, models, or the configuration. */
const REGISTRY_EVENTS = ["provider.updated", "model.updated", "config.updated"] as const;

/** Injectable pieces of the plugin, for tests. */
export interface ModelScheduleDeps extends Partial<Omit<EngineDeps, "validate" | "onReload" | "scheduleFile" | "intervalMinutes">> {
  readonly env?: NodeJS.ProcessEnv;
  readonly home?: string;
  readonly cacheDir?: string;
}

/** Build the plugin definition with injectable dependencies. */
export function defineModelSchedule(deps: ModelScheduleDeps = {}) {
  return Plugin.define({
    id: "model-schedule",
    async setup(ctx) {
      const diagnostics: string[] = [];
      const options = normalizeOptions(ctx.options as Record<string, unknown> | undefined, diagnostics, deps.env, deps.home);
      const prefix = (text: string) => (text.startsWith("model-schedule:") ? text : `model-schedule: ${text}`);
      const warn = deps.warn ?? ((text: string) => console.warn(prefix(text)));
      for (const diagnostic of diagnostics) warn(diagnostic);

      const engine = new ModelScheduleEngine({
        ...deps,
        scheduleFile: options.scheduleFile,
        intervalMinutes: options.intervalMinutes,
        cacheDir: deps.cacheDir ?? resolveCacheDir(deps.env ?? process.env, deps.home),
        validate: () => makeValidator(ctx as unknown as RegistryLike),
        onReload: () => ctx.model.reload(),
        warn,
      });

      let rpcRegistration: Awaited<ReturnType<typeof ctx.rpc.register<typeof ModelSchedule>>> | undefined;
      let lastPublished = "";
      const publish = (status: ScheduleStatus) => {
        const { updatedAt: _updatedAt, ...stable } = status;
        const snapshot = JSON.stringify(stable);
        if (snapshot === lastPublished) return;
        lastPublished = snapshot;
        void rpcRegistration?.events.emit("updated", status as unknown as Record<string, unknown>).catch(() => undefined);
      };
      const rpc = ctx.rpc;
      if (rpc && typeof rpc.register === "function") {
        rpcRegistration = await rpc.register(ModelSchedule, {
          status: async () => engine.status(),
          refresh: async () => {
            const result = await engine.refresh("rpc");
            if (result.changed) await ctx.model.reload();
            return engine.status();
          },
        });
      }
      // Hook the publisher into the engine after registration so every refresh emits status.
      engine.setStatusListener(publish);

      let ready = false;
      const registration = await ctx.model.transform((editor) => {
        if (!ready) return;
        const selected = engine.currentModel();
        if (!selected) return;
        editor.default.set(selected.providerID, selected.modelID);
      });

      const abort = new AbortController();
      let eventTimer: ReturnType<typeof setTimeout> | undefined;
      let eventForceTimer: ReturnType<typeof setTimeout> | undefined;
      const runEventRefresh = () => {
        if (eventTimer !== undefined) clearTimeout(eventTimer);
        if (eventForceTimer !== undefined) clearTimeout(eventForceTimer);
        eventTimer = undefined;
        eventForceTimer = undefined;
        void engine
          .refresh("event")
          .then(async (result) => {
            if (result.changed) await ctx.model.reload();
          })
          .catch((error) => warn(`registry refresh failed: ${String(error)}`));
      };
      const eventSubscription = (async () => {
        if (!ctx.event) return;
        try {
          for await (const _event of ctx.event.subscribe({ types: [...REGISTRY_EVENTS], signal: abort.signal })) {
            // Debounce bursts, but never postpone a refresh indefinitely.
            if (eventTimer === undefined && eventForceTimer === undefined) {
              eventForceTimer = setTimeout(runEventRefresh, 2000);
            }
            if (eventTimer !== undefined) clearTimeout(eventTimer);
            eventTimer = setTimeout(runEventRefresh, 200);
          }
        } catch {
          // Event stream is optional: the heartbeat still refreshes on its own.
        }
      })();

      try {
        await engine.refresh("startup");
        ready = true;
        await ctx.model.reload();
        engine.start();
      } catch (error) {
        abort.abort();
        if (eventTimer !== undefined) clearTimeout(eventTimer);
        if (eventForceTimer !== undefined) clearTimeout(eventForceTimer);
        void eventSubscription.catch(() => undefined);
        engine.dispose();
        await rpcRegistration?.dispose();
        await registration.dispose();
        throw error;
      }

      return async () => {
        abort.abort();
        if (eventTimer !== undefined) clearTimeout(eventTimer);
        if (eventForceTimer !== undefined) clearTimeout(eventForceTimer);
        void eventSubscription.catch(() => undefined);
        engine.dispose();
        ready = false;
        await rpcRegistration?.dispose();
        await registration.dispose();
      };
    },
  });
}

export default defineModelSchedule();