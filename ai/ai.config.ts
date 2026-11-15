import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { requireEnv } from "./env.ts";

export function getAgentModel() {
  const provider = createOpenRouter({
    apiKey: requireEnv("OPENROUTER_API_KEY"),
  });
  const modelId = requireEnv("OPENROUTER_DEFAULT_MODEL");
  return provider(modelId);
}

// model for small jobs (commit messages). Falls back to the default model if not set.
export function getLightModel() {
  const provider = createOpenRouter({
    apiKey: requireEnv("OPENROUTER_API_KEY"),
  });
  const modelId =
    process.env.OPENROUTER_LIGHT_MODEL?.trim() || requireEnv("OPENROUTER_DEFAULT_MODEL");
  return provider(modelId);
}