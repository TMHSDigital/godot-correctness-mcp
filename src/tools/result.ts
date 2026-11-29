import { z } from "zod";

/** The text-content result every tool in this server returns. */
export type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

/** Successful result: `data` serialized as compact JSON (indentation can double a large response). */
export function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

/** Failed result: `{ error }` JSON with `isError: true` so clients don't read it as success. */
export function fail(message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Run a (sync or async) handler body; return its value via `ok`, or any throw via `fail`. */
export async function guard(fn: () => unknown): Promise<ToolResult> {
  try {
    const value = await fn();
    return isToolResult(value) ? value : ok(value);
  } catch (err) {
    return fail(messageOf(err));
  }
}

function isToolResult(v: unknown): v is ToolResult {
  return typeof v === "object" && v !== null && Array.isArray((v as ToolResult).content);
}

/** Annotations for tools that only read the project. */
export const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/** The optional `baseline` argument shared by the project tools. */
export const BASELINE_ARG = z
  .string()
  .min(1)
  .optional()
  .describe(
    "Optional gdcorrect baseline file (from 'gdcorrect <cmd> --write-baseline'); relative paths resolve " +
      "against the project root. When set, only findings not in the baseline are returned, plus " +
      "'baselined' and 'staleBaselineEntries' counts.",
  );
