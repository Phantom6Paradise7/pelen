/**
 * Fetch-standard Pelen Server with a Health Endpoint, Custom Routes and built-in Pelen Features.
 *
 * Mount routes under one Base Path with shared authorization, error handling and an Origin Guard.
 *
 * @packageDocumentation
 */
export { createPelenServer } from "./create-pelen-server.js";
export { chatRoute, type ChatRouteOptions } from "./chat-route.js";
export { chatFeature, type ChatFeatureOptions } from "./features/chat.js";
export { aiSettingsFeature, type AiSettingsFeatureOptions } from "./features/settings.js";
export { usageFeature, type UsageFeatureOptions } from "./features/usage.js";
export { systemFeature, type SystemFeatureOptions } from "./features/system.js";
export { evalFeature, type EvalFeatureOptions } from "./features/eval.js";
export type {
  PelenAuthorize,
  PelenCsrfOptions,
  PelenErrorBody,
  PelenErrorInfo,
  PelenFeature,
  PelenFeatureName,
  PelenHealthOptions,
  PelenHealthPayload,
  PelenHttpMethod,
  PelenRoute,
  PelenRouteContext,
  PelenRouteManifestEntry,
  PelenServer,
  PelenServerErrorCode,
  PelenServerOptions,
  PelenVersionPayload,
} from "./types.js";
