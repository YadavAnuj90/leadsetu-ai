import { AsyncLocalStorage } from 'async_hooks';

export interface RuntimeProviderKeys {
  openaiApiKey?: string;
  geminiApiKey?: string;
  claudeApiKey?: string;
}

export const aiRuntimeKeysStorage = new AsyncLocalStorage<RuntimeProviderKeys>();

export function getRuntimeProviderKey(
  provider: keyof RuntimeProviderKeys,
): string | undefined {
  const store = aiRuntimeKeysStorage.getStore();
  const val = store?.[provider];
  return val && val.trim() ? val.trim() : undefined;
}
