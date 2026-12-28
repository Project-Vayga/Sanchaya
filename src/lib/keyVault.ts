import type { KeyVaultConfig } from '../types/sanchaya';
import { DEFAULT_KEY_VAULT } from '../data/seedVault';

const STORAGE_KEY = 'sanchaya_keys_v1';

export function loadKeyVault(): KeyVaultConfig {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_KEY_VAULT;
    const parsed = JSON.parse(raw) as Partial<KeyVaultConfig>;
    return {
      ...DEFAULT_KEY_VAULT,
      ...parsed,
    };
  } catch {
    return DEFAULT_KEY_VAULT;
  }
}

export function saveKeyVault(config: KeyVaultConfig): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearKeyVault(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}
