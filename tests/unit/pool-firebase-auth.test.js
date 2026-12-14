import { afterEach, describe, expect, it, vi } from 'vitest';

const loadBootstrap = async () => {
  vi.resetModules();
  return (await import('../../shared/pool/firebase-auth.js')).bootstrapPoolFirebaseAuth;
};

describe('Pool Firebase Auth bootstrap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete globalThis.REPLOID_FIREBASE_CONFIG;
    delete globalThis.REPLOID_POOL_FIREBASE_CONFIG;
    delete globalThis.REPLOID_FIREBASE_APP_MODULE_URL;
    delete globalThis.REPLOID_FIREBASE_AUTH_MODULE_URL;
    delete globalThis.REPLOID_POOL_FIREBASE_AUTH;
    delete globalThis.REPLOID_POOL_FIREBASE_APP;
    delete globalThis.REPLOID_FIREBASE_SIGN_IN_ANONYMOUSLY;
    delete globalThis.REPLOID_FIREBASE_SIGN_IN_WITH_GOOGLE;
  });

  it('opens a Google account already in use instead of failing to link it, only when asked to switch', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' });
    globalThis.REPLOID_FIREBASE_APP_MODULE_URL = 'data:text/javascript,export const getApps=()=>[];export const initializeApp=(config)=>({config});';
    globalThis.REPLOID_FIREBASE_AUTH_MODULE_URL = `data:text/javascript,${encodeURIComponent(`
      export const getAuth = () => ({ currentUser: { isAnonymous: true } });
      export class GoogleAuthProvider { static credentialFromError(error) { return error.saved; } }
      export const linkWithPopup = async () => { throw Object.assign(Error('in use'), { code: 'auth/credential-already-in-use', saved: 'google-credential' }); };
      export const signInWithCredential = async (auth, credential) => ({ opened: credential });`)}`;
    const auth = await (await loadBootstrap())();
    const google = globalThis.REPLOID_FIREBASE_SIGN_IN_WITH_GOOGLE;
    await expect(google(auth)).rejects.toThrow('already has its own account');
    await expect(google(auth, { switchAccount: true })).resolves.toEqual({ opened: 'google-credential' });
  });

  it('uses public auth metadata on loopback without a Firebase Hosting endpoint', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('location', { hostname: 'localhost' });
    vi.stubGlobal('fetch', fetchMock);

    globalThis.REPLOID_FIREBASE_APP_MODULE_URL = 'data:text/javascript,export const getApps=()=>[];export const initializeApp=(config)=>({config});';
    globalThis.REPLOID_FIREBASE_AUTH_MODULE_URL = 'data:text/javascript,export const getAuth=(app)=>({app});';
    const bootstrap = await loadBootstrap();
    const auth = await bootstrap();
    expect(auth.app.config.projectId).toBe('reploid');
    expect(auth.app.config.authDomain).toBe('reploid.firebaseapp.com');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('still accepts explicit Firebase config on loopback', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('location', { hostname: '127.0.0.1' });
    vi.stubGlobal('fetch', fetchMock);
    globalThis.REPLOID_FIREBASE_CONFIG = {
      apiKey: 'test',
      projectId: 'test'
    };
    globalThis.REPLOID_FIREBASE_APP_MODULE_URL = 'data:text/javascript,export const getApps=()=>[];export const initializeApp=(config)=>({config});';
    globalThis.REPLOID_FIREBASE_AUTH_MODULE_URL = 'data:text/javascript,export const browserLocalPersistence={};export const getAuth=(app)=>({app});export const setPersistence=async()=>{};export const signInAnonymously=async()=>({});';

    const bootstrap = await loadBootstrap();
    const auth = await bootstrap();

    expect(auth.app.config).toEqual(globalThis.REPLOID_FIREBASE_CONFIG);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
