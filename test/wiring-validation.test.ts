import { describe, expect, test } from "bun:test";
import { makeValidator } from "../src/wiring.ts";

describe("makeValidator provider resolution", () => {
  test("provider list comes from both provider.list() and model.list()", async () => {
    const registry = {
      provider: { list: async () => ({ data: [{ id: "Other" }] }) },
      model: {
        list: async () => ({
          data: [
            { id: "Acme/a", modelID: "a", providerID: "Acme", enabled: true },
            { id: "Other/b", modelID: "b", providerID: "Other", enabled: true },
          ],
        }),
        reload: async () => {},
      },
    };
    const validate = await makeValidator(registry);
    expect(await validate({ providerID: "Acme", modelID: "a" })).toEqual({ ok: true });
    const other = await validate({ providerID: "Other", modelID: "a" });
    expect(other.ok).toBe(false);
    expect((other as { ok: false; diagnostic: string }).diagnostic).toContain("not available");
    expect(((await validate({ providerID: "Nope", modelID: "a" })) as { ok: false; diagnostic: string }).diagnostic).toContain(
      'provider "Nope" is not available',
    );
  });

  test("disabled models are rejected", async () => {
    const registry = {
      provider: { list: async () => ({ data: [{ id: "P" }] }) },
      model: {
        list: async () => ({ data: [{ modelID: "m", providerID: "P", enabled: false }] }),
        reload: async () => {},
      },
    };
    const validate = await makeValidator(registry);
    const result = await validate({ providerID: "P", modelID: "m" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.diagnostic).toContain("disabled");
  });
});