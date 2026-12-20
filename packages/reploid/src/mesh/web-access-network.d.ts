export interface WebAccessOffer { peerId: string; participantId: string; service: string; version: string | number }
export interface WebAccessWorker { service: string; version: string | number; isAvailable?(): boolean; [member: string]: unknown }
export interface WebAccessNetwork {
  getOffers(): WebAccessOffer[];
  refresh(): void;
  /** Asks the contributor of `offer`, after its identity is verified again; refused when the offer changed. */
  request(offer: WebAccessOffer, operation: string, args: unknown, signal?: AbortSignal): Promise<any>;
  close(): Promise<void>;
}
export function createWebAccessNetwork(input: { transport: any; verifyPeer(peerId: string, signal?: AbortSignal): Promise<string>;
  worker?: WebAccessWorker | null; enabled?: () => boolean; onChange?: () => void }): WebAccessNetwork;
