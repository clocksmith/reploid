export function findNamedProvider(input: { candidates: readonly string[]; recipientIds: readonly string[];
  getVerified(peerId: string): string | null; verify(peerId: string, signal: AbortSignal): Promise<string | null>;
  signal?: AbortSignal | null; timeoutMs?: number }): Promise<boolean>;
