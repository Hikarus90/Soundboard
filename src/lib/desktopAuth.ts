/**
 * Google sign-in for the desktop app: the Rust side opens the user's normal
 * browser (Google blocks sign-in inside embedded windows) and returns Google
 * tokens, which are handed to Firebase. Same Firebase account as the website
 * and the phone, so boards and sounds stay in sync.
 */
import { GoogleAuthProvider, signInWithCredential, type UserCredential } from 'firebase/auth';
import { auth } from './firebase';

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = await import('@tauri-apps/api/core');
  try {
    return await core.invoke<T>(cmd, args);
  } catch (err) {
    throw new Error(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
  }
}

export async function signInWithGoogleInBrowser(): Promise<UserCredential> {
  const tokens = await invoke<{ idToken: string; accessToken: string }>('google_login');
  const credential = GoogleAuthProvider.credential(tokens.idToken, tokens.accessToken);
  return signInWithCredential(auth, credential);
}

export async function cancelBrowserSignIn(): Promise<void> {
  await invoke('google_login_cancel').catch(() => {});
}
