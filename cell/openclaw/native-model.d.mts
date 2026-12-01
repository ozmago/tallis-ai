// Types for native-model.mjs (decision 104 and the cell time zone), for scripts/tester.ts.
export declare const NATIVE_MODELS: Record<"openai/gpt-5.6-sol" | "openai/gpt-6.1-sol", { name: string; contextWindow: number; maxTokens: number }>;
export declare const NATIVE_THINKING: readonly ["low", "medium", "high"];
export declare function checkNativeChoice(choice?: { model?: string; thinking?: string }): { model?: string; thinking?: string };
export declare function nativeConfig(shipped: Buffer | string, choice?: { model?: string; thinking?: string; timeZone?: string }): Buffer | string;
