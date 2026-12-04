/** Turns an unknown thrown value into a concise message string. */
export function errorMessage(cause) {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Triggers a browser download for a generated text or JSON file. */
export function saveDownloadFile({ text, name, type = 'application/octet-stream' }) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Returns localStorage when accessible in the current browser context. */
export function safeLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
