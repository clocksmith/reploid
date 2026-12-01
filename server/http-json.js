/**
 * @fileoverview Shared Node `http.Server` JSON response and bounded body-reading helpers.
 */

export function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.destroyed || res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

export function readJsonBody(req, { maxBytes, signal = null, destroyOnLimit = false } = {}) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    function cleanup() {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('aborted', onAborted);
      req.off('error', onFail);
      signal?.removeEventListener('abort', onAborted);
    }
    function onFail(error) {
      cleanup();
      if (!destroyOnLimit) req.resume();
      reject(error);
    }
    function onAborted() {
      onFail(signal?.reason ?? new Error('Client disconnected'));
    }
    function onData(chunk) {
      total += chunk.length;
      if (Number.isFinite(maxBytes) && total > maxBytes) {
        const error = Object.assign(new Error(`Request body exceeds limit (${maxBytes} bytes)`), {
          statusCode: 413,
          code: 'BODY_TOO_LARGE'
        });
        cleanup();
        if (destroyOnLimit) req.destroy();
        else req.resume();
        reject(error);
        return;
      }
      chunks.push(chunk);
    }
    function onEnd() {
      cleanup();
      try {
        const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : '';
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400, code: 'INVALID_JSON' }));
      }
    }
    signal?.addEventListener('abort', onAborted, { once: true });
    req.on('data', onData);
    req.once('end', onEnd);
    req.once('aborted', onAborted);
    req.once('error', onFail);
  });
}

export default { sendJson, readJsonBody };
