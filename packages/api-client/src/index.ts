import { httpsCallable, type Functions } from "firebase/functions";
import type {
  AskAssistantChunk,
  AskAssistantInput,
  AskAssistantOutput,
  BootstrapAccountInput,
  BootstrapAccountOutput,
  GetAssistantModelsOutput,
} from "@myai/shared-schemas";

/**
 * Typed wrappers for the callable Cloud Functions (PLAN section 14).
 * The web passes its `Functions` instance; mobile will get a React Native Firebase variant in phase 3.
 * chatStream (the streaming HTTPS endpoint) is added in phase 5.
 */
export function createApiClient(functions: Functions) {
  return {
    async chatRequestStatus(requestId: string, cancelUnused = false) {
      const call = httpsCallable<{ requestId: string; cancelUnused: boolean }, { state: string; outcome?: string | null; conversationId: string | null }>(functions, "chatRequestStatus");
      return (await call({ requestId, cancelUnused })).data;
    },
    async deleteAccount() {
      const call = httpsCallable<{ confirm: true }, { receipt: string }>(functions, "deleteAccount");
      return (await call({ confirm: true })).data;
    },
    async issueChatRequest() {
      const result = await httpsCallable<{}, { requestId: string }>(functions, "issueChatRequest")({});
      return result.data.requestId;
    },
    async acceptConsent(version: string) {
      await httpsCallable(functions, "acceptConsent")({ version, accepted: true });
    },
    async bootstrapAccount(input: BootstrapAccountInput = {}): Promise<BootstrapAccountOutput> {
      const call = httpsCallable<BootstrapAccountInput, BootstrapAccountOutput>(functions, "bootstrapAccount");
      const res = await call(input);
      return res.data;
    },
    /**
     * Streams an answer. Iterate `stream` for chunks, then await `data` for the final result.
     * Errors reject both; HttpsError details are typed as AskAssistantErrorDetails.
     */
    askAssistantStream(input: AskAssistantInput, options?: { signal?: AbortSignal }) {
      const call = httpsCallable<AskAssistantInput, AskAssistantOutput, AskAssistantChunk>(functions, "askAssistant", {
        timeout: 190_000,
      });
      return call.stream(input, options);
    },
    /** Read-only: the provider and model behind each persona right now. */
    async getAssistantModels(): Promise<GetAssistantModelsOutput> {
      const call = httpsCallable<Record<string, never>, GetAssistantModelsOutput>(functions, "getAssistantModels");
      const res = await call({});
      return res.data;
    },
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
