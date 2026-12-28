/**
 * RPC contract of the model-schedule plugin: current model, active rule, next
 * boundary, and warnings for TUI, GUI, and other clients. Pure: imports only
 * the RPC definition helper, so the GUI half can import it without pulling the
 * server or Effect type graph into the GUI typecheck.
 */
import { Rpc } from "@opencode/plugin/rpc";
import type { ScheduleStatus } from "./status.ts";

export type { ScheduleStatus } from "./status.ts";

const statusSchema = {
  type: "object",
  properties: {
    scheduleFile: { type: "string" },
    current: {
      anyOf: [
        { type: "null" },
        {
          type: "object",
          properties: {
            providerID: { type: "string" },
            modelID: { type: "string" },
            ruleIndex: { type: "number" },
          },
          required: ["providerID", "modelID", "ruleIndex"],
          additionalProperties: false,
        },
      ],
    },
    nextBoundary: { anyOf: [{ type: "string" }, { type: "null" }] },
    rules: { type: "number" },
    totalRules: { type: "number" },
    schedule: {
      type: "array",
      items: {
        type: "object",
        properties: {
          index: { type: "number" },
          when: { type: "string" },
          providerID: { type: "string" },
          modelID: { type: "string" },
          active: { type: "boolean" },
        },
        required: ["index", "when", "providerID", "modelID", "active"],
        additionalProperties: false,
      },
    },
    warnings: { type: "array", items: { type: "string" } },
    error: { anyOf: [{ type: "string" }, { type: "null" }] },
    issues: {
      type: "array",
      items: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["error", "warning"] },
          code: { type: "string" },
          message: { type: "string" },
          path: { type: "string" },
        },
        required: ["level", "code", "message"],
        additionalProperties: false,
      },
    },
    state: { type: "string", enum: ["ok", "missing", "invalid"] },
    lastGoodKept: { type: "boolean" },
    updatedAt: { type: "string" },
  },
  required: [
    "scheduleFile",
    "current",
    "nextBoundary",
    "rules",
    "totalRules",
    "schedule",
    "warnings",
    "error",
    "issues",
    "state",
    "lastGoodKept",
    "updatedAt",
  ],
  additionalProperties: false,
} as const;

const emptyInput = { type: "object", additionalProperties: false } as const;

/** RPC methods and events exposed by the server part. */
export const ModelSchedule = Rpc.define({
  id: "model-schedule",
  methods: {
    status: { input: emptyInput, output: statusSchema },
    refresh: { input: emptyInput, output: statusSchema },
  },
  events: {
    updated: { schema: statusSchema },
  },
});