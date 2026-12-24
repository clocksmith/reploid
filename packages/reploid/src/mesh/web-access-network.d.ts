export interface WebAccessOffer { peerId: string; participantId: string; service: string; version: string | number }
export interface WebAccessWorker { service: string; version: string | number; isAvailable?(): boolean; [member: string]: unknown }
export interface WebAccessNetwork {
  getOffers(): WebAccessOffer[];
  refresh(): void;
  /** How long a connected computer's first offer can still take, in ms; 0 once there is an offer. */
  arrivesWithin(): number;
  /** Asks the contributor of `offer`, after its identity is verified again; refused when the offer changed. */
  request(offer: WebAccessOffer, operation: string, args: unknown, signal?: AbortSignal): Promise<any>;
  close(): Promise<void>;
}
export function createWebAccessNetwork(input: { transport: any; verifyPeer(peerId: string, signal?: AbortSignal): Promise<string>;
  worker?: WebAccessWorker | null; enabled?: () => boolean; onChange?: () => void;
  /** Announces 'swarm:peer-connected'; each computer that connects then gets this one's offer at once. */
  eventBus?: { on(event: string, listener: (detail: any) => void): () => void } | null }): WebAccessNetwork;
