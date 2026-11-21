import { z } from 'zod';
import type { AppTheme } from '../domain/types';
import {
  appThemeSchema,
  safeJsonParse,
  trackIdSchema,
  uuidSchema,
} from './validators';

const STORAGE_KEYS = {
  deviceId: 'deepwork:v1:deviceId',
  activeUserId: 'deepwork:v1:activeUserId',
  authToken: 'deepwork:v1:authToken',
  selectedTrackId: 'deepwork:v1:selectedTrackId',
  localMuted: 'deepwork:v1:localMuted',
  themePalette: 'deepwork:v1:themePalette',
  googlePkce: 'deepwork:v1:googlePkce',
} as const;

export const GOOGLE_PKCE_TTL_MS = 10 * 60 * 1000;

const booleanSchema = z.boolean();

const googlePkceSchema = z
  .object({
    state: z.string().min(16).max(128),
    codeVerifier: z.string().min(43).max(128),
    mode: z.enum(['login', 'link']),
    rememberMe: z.boolean(),
    createdAt: z.number().finite().positive(),
  })
  .strict();

export type GooglePkceState = z.infer<typeof googlePkceSchema>;
export type GooglePkceInput = Omit<GooglePkceState, 'createdAt'> & { createdAt?: number };

function readValidatedFromStorage<T>(
  storage: Storage,
  key: string,
  schema: z.ZodType<T>
): T | null {
  try {
    const raw = storage.getItem(key);
    if (raw === null) {
      return null;
    }

    const parsedJson = safeJsonParse(raw, 4096);
    const result = schema.safeParse(parsedJson);
    if (!result.success) {
      storage.removeItem(key);
      return null;
    }
    return result.data;
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors in restricted environments
    }
    return null;
  }
}

function writeValidatedToStorage<T>(
  storage: Storage,
  key: string,
  value: T,
  schema: z.ZodType<T>
): boolean {
  const result = schema.safeParse(value);
  if (!result.success) {
    return false;
  }

  try {
    storage.setItem(key, JSON.stringify(result.data));
    return true;
  } catch {
    return false;
  }
}

export const safeStorage = {
  getDeviceId(): string | null {
    return readValidatedFromStorage(window.localStorage, STORAGE_KEYS.deviceId, uuidSchema);
  },
  setDeviceId(deviceId: string): boolean {
    return writeValidatedToStorage(window.localStorage, STORAGE_KEYS.deviceId, deviceId, uuidSchema);
  },
  clearDeviceId(): void {
    try {
      window.localStorage.removeItem(STORAGE_KEYS.deviceId);
    } catch {
      // Ignore
    }
  },

  getActiveUserId(): string | null {
    return readValidatedFromStorage(window.localStorage, STORAGE_KEYS.activeUserId, uuidSchema);
  },
  setActiveUserId(userId: string): boolean {
    return writeValidatedToStorage(
      window.localStorage,
      STORAGE_KEYS.activeUserId,
      userId,
      uuidSchema
    );
  },
  clearActiveUserId(): void {
    try {
      window.localStorage.removeItem(STORAGE_KEYS.activeUserId);
    } catch {
      // Ignore
    }
  },

  /**
   * Bearer tokens are never persisted in Web Storage; authentication relies on the
   * backend HttpOnly `dw_session` cookie. Always purges any legacy stored token.
   */
  getAuthToken(): string | null {
    this.clearAuthToken();
    return null;
  },
  setAuthToken(_token: string, _rememberMe: boolean): boolean {
    this.clearAuthToken();
    return false;
  },
  clearAuthToken(): void {
    try {
      window.sessionStorage.removeItem(STORAGE_KEYS.authToken);
      window.localStorage.removeItem(STORAGE_KEYS.authToken);
    } catch {
      // Ignore
    }
  },

  getGooglePkce(): GooglePkceState | null {
    const state = readValidatedFromStorage(
      window.sessionStorage,
      STORAGE_KEYS.googlePkce,
      googlePkceSchema
    );
    if (!state) {
      return null;
    }
    const ageMs = Date.now() - state.createdAt;
    if (ageMs > GOOGLE_PKCE_TTL_MS || ageMs < -60_000) {
      this.clearGooglePkce();
      return null;
    }
    return state;
  },
  setGooglePkce(value: GooglePkceInput): boolean {
    return writeValidatedToStorage(
      window.sessionStorage,
      STORAGE_KEYS.googlePkce,
      {
        ...value,
        createdAt: value.createdAt ?? Date.now(),
      },
      googlePkceSchema
    );
  },
  clearGooglePkce(): void {
    try {
      window.sessionStorage.removeItem(STORAGE_KEYS.googlePkce);
    } catch {
      // Ignore
    }
  },

  getSelectedTrackId(): string | null {
    return readValidatedFromStorage(window.localStorage, STORAGE_KEYS.selectedTrackId, trackIdSchema);
  },
  setSelectedTrackId(trackId: string): boolean {
    return writeValidatedToStorage(
      window.localStorage,
      STORAGE_KEYS.selectedTrackId,
      trackId,
      trackIdSchema
    );
  },

  getLocalMuted(): boolean {
    return readValidatedFromStorage(window.localStorage, STORAGE_KEYS.localMuted, booleanSchema) ?? false;
  },
  setLocalMuted(muted: boolean): boolean {
    return writeValidatedToStorage(window.localStorage, STORAGE_KEYS.localMuted, muted, booleanSchema);
  },

  getThemePalette(): AppTheme | null {
    return readValidatedFromStorage(window.localStorage, STORAGE_KEYS.themePalette, appThemeSchema);
  },
  setThemePalette(theme: AppTheme): boolean {
    return writeValidatedToStorage(
      window.localStorage,
      STORAGE_KEYS.themePalette,
      theme,
      appThemeSchema
    );
  },
};
