export interface HeldChannelMessages { deliver(): void; discard(): void }
export function holdChannelMessages(options: {
  channel: RTCDataChannel; handshake: MessageEvent; maxMessages: number; maxBytes: number; onOverflow(): void;
}): HeldChannelMessages;
export function takeHeldMessages(channel: RTCDataChannel, listener: (event: { data: string | ArrayBuffer }) => void): void;
