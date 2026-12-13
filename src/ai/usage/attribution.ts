import type { UsageAttribution } from "./types.js";

const MAX_SCOPE_LENGTH = 64;
const MAX_SESSION_ID_LENGTH = 256;
const MAX_TAG_KEY_LENGTH = 64;
const MAX_TAG_VALUE_LENGTH = 256;
const MAX_TAGS = 16;

const FORBIDDEN_TAG_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeBoundedString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const bounded = trimmed.length > maxLength ? trimmed.slice(0, maxLength).trim() : trimmed;
  return bounded.length > 0 ? bounded : undefined;
}

function normalizeTags(raw: unknown): Readonly<Record<string, string>> | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }

  const record = raw as Record<string, unknown>;
  const normalized: Record<string, string> = {};
  let count = 0;

  for (const rawKey of Object.keys(record)) {
    if (count >= MAX_TAGS) {
      break;
    }
    const key = normalizeBoundedString(rawKey, MAX_TAG_KEY_LENGTH);
    if (key === undefined || FORBIDDEN_TAG_KEYS.has(key)) {
      continue;
    }
    const value = normalizeBoundedString(record[rawKey], MAX_TAG_VALUE_LENGTH);
    if (value === undefined) {
      continue;
    }
    if (!Object.hasOwn(normalized, key)) {
      count += 1;
    }
    Object.defineProperty(normalized, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return count > 0 ? Object.freeze(normalized) : undefined;
}

export function normalizeUsageAttribution(
  value?: UsageAttribution,
): UsageAttribution | undefined {
  if (value === undefined || value === null || typeof value !== "object") {
    return undefined;
  }

  const scope = Object.hasOwn(value, "scope")
    ? normalizeBoundedString(value.scope, MAX_SCOPE_LENGTH)
    : undefined;
  const sessionId = Object.hasOwn(value, "sessionId")
    ? normalizeBoundedString(value.sessionId, MAX_SESSION_ID_LENGTH)
    : undefined;
  const tags = Object.hasOwn(value, "tags") ? normalizeTags(value.tags) : undefined;

  if (scope === undefined && sessionId === undefined && tags === undefined) {
    return undefined;
  }

  return Object.freeze({
    ...(scope !== undefined ? { scope } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(tags !== undefined ? { tags } : {}),
  });
}
