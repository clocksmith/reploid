type Closable = { close(): Promise<unknown> | unknown };
export interface PartitionPreparationOwner {
  resident: Closable; release: Closable; commitAuthority: Closable;
  closeSources(failures: unknown[]): Promise<void>;
  trackSession(session: Closable): () => boolean;
  /** Closes everything once; a failed close stays retryable. */
  close(): Promise<void>;
}
export function createPartitionPreparationOwner(input: { source: { storage: Closable };
  registerCleanup?: (owner: PartitionPreparationOwner) => (() => void) | undefined; onSettled?: () => unknown; errorMessage?: string }): PartitionPreparationOwner;
