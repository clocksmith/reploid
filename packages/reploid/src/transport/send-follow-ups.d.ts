export interface SendFollowUpOptions {
  /** A separate unreliable channel of the connection whose sends are followed; the caller keeps its ownership. */
  channel: RTCDataChannel;
  /** 1-byte messages after the last send, `gapMs` apart. */
  count: number; gapMs: number;
  onSent?(): void;
}
export interface SendFollowUps { sent(): void; heard(): void; close(): void }
export function createSendFollowUps(options: SendFollowUpOptions): SendFollowUps;
