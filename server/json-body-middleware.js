import express from 'express';

export function installJsonBodyMiddleware(app, {
  poolBackendOnly = false, poolJsonLimit
} = {}) {
  app.use(express.json({
    limit: poolBackendOnly ? (poolJsonLimit || '512kb') : '10mb',
    verify: (req, res, buffer) => {
      if (req.originalUrl?.startsWith('/change-control/github/webhooks')) {
        req.rawBody = Buffer.from(buffer);
      }
    }
  }));
}
