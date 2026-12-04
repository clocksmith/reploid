export function errorMessage(cause: unknown): string;
export function saveDownloadFile(file: { readonly text: string | Uint8Array; readonly name: string; readonly type?: string }): void;
export function safeLocalStorage(): Storage | null;
