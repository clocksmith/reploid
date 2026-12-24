import type { PeerContact, PeerIntroductions, IntroductionPolicy, IntroductionEnvelope, IntroductionRoute } from './introductions.js';
export interface IntroductionBootstrapRoute {
  id: string;
  open(options: { contact: PeerContact; retainedContact: PeerContact | null; signal: AbortSignal;
    receive(envelope: IntroductionEnvelope): Promise<void> }): Promise<{
      contact: PeerContact; publish: IntroductionRoute; close(): void;
    }>;
}
export interface IntroductionContactStore {
  load(): unknown | Promise<unknown>;
  save(records: { routeId: string; contact: PeerContact }[]): void | Promise<void>;
}
export interface IntroductionBootstrapOptions {
  routes: IntroductionBootstrapRoute[]; store?: IntroductionContactStore;
  /** Keep the routes for when the signaling server cannot be reached: they are then tried with each reconnect, beside it.
   * Without it they are tried first, in place of the server. */
  standby?: boolean;
}
export function bootstrapIntroductions(options: IntroductionBootstrapOptions & {
  introductions: PeerIntroductions; signal?: AbortSignal; isConnected(peerId: string): boolean;
  /** Try every route whose computer is not connected yet, not only until one connects. */
  every?: boolean;
  policy?: IntroductionPolicy; onState?: (state: Record<string, unknown>) => void;
}): Promise<{ routeId: string | null; peerId: string | null; failures: { routeId: string; message: string }[];
  /** With `every`: each route that connected in this call. */
  connected?: { routeId: string; peerId: string }[] }>;
export const introductionPolicy: Readonly<Required<IntroductionPolicy>>;
/** The answering side of one endpoint connection. `receive` rejects when the connection should end. */
export function createIntroductionEndpointSession(options: {
  getIntroductions(): PeerIntroductions | null; participants: string[];
  send(message: Record<string, unknown>): boolean | void; policy?: IntroductionPolicy;
}): { receive(text: string): Promise<void> };
export function createWebSocketIntroductionRoute(options: {
  id: string; url: string; expectedParticipantId: string; maxMessageBytes?: number; WebSocket?: typeof WebSocket;
}): IntroductionBootstrapRoute;
