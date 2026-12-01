/** Verify Firebase Auth ID tokens for the coordinator. */
import { verifyFirebase } from '../turn.js';

/** Resolves to the decoded token with `uid`, the shape `auth.verifyIdToken()` returns. */
export function createFirebaseIdTokenVerifier(projectId, { verify = verifyFirebase } = {}) {
  if (!projectId) throw new Error('Firebase project id is required');
  return async (token) => {
    const uid = await verify(token, projectId);
    return { uid, sub: uid };
  };
}
