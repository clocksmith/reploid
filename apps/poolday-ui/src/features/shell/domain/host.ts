/**
 * The opened Poolday host, as the composition root passes it to each feature's infrastructure.
 * Its parts (chat, computers, swarm, model storage, earning…) belong to apps/poolday/host; only
 * infrastructure adapters read them, so the shell keeps the host opaque.
 */
export type HostHandle = {
  readonly host: object;
  readonly earning: Promise<unknown>;
  /**
   * The origin of the Node server this page asks (`?server=`), or null (or absent) when it asks the network. With a
   * server the page has no network of its own: contributing, pooled training and shared tasks are left out.
   */
  readonly server?: string | null;
};

/** Where conversation history is held, when another tab of this browser holds it. */
export type HandoverState = { readonly state: 'owner' | 'elsewhere' | 'moving' | 'moved' | 'waiting' | 'suspended'; readonly failed: boolean };

export type HandoverPort = {
  readonly getState: () => HandoverState | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly request: () => void;
};
