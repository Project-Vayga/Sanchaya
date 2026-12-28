import React, { useState } from 'react';
import type { KeyVaultConfig } from '../types/sanchaya';
import { testOpenRouterKey } from '../lib/openrouter';

interface KeyVaultModalProps {
  keys: KeyVaultConfig;
  onClose: () => void;
  onSaveKeys: (next: KeyVaultConfig) => void;
  onClearKeys: () => void;
}

export const KeyVaultModal: React.FC<KeyVaultModalProps> = ({
  keys,
  onClose,
  onSaveKeys,
  onClearKeys,
}) => {
  const [draft, setDraft] = useState<KeyVaultConfig>(keys);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await testOpenRouterKey(draft);
    setTestResult(res);
    setTesting(false);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Key Vault · Yantra Kosh</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
        <p className="modal-desc">
          Keys stay strictly inside your browser&apos;s local device storage—never committed to GitHub. Used for OpenRouter AI auto-tagging, missing cover artwork, contextual lookup, and translation.
        </p>

        <div className="form-stack">
          <label>
            <span>OpenRouter API Key</span>
            <div className="input-inline">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.openRouterApiKey}
                onChange={(e) => setDraft({ ...draft, openRouterApiKey: e.target.value })}
                placeholder="sk-or-v1-..."
              />
              <button type="button" className="pill" onClick={() => setShowKey((v) => !v)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
          </label>

          <label>
            <span>Text &amp; Auto-Tagging Model</span>
            <input
              value={draft.textModel}
              onChange={(e) => setDraft({ ...draft, textModel: e.target.value })}
              placeholder="google/gemini-2.5-flash"
            />
          </label>

          <label>
            <span>Editorial Cover Image Model</span>
            <input
              value={draft.imageModel}
              onChange={(e) => setDraft({ ...draft, imageModel: e.target.value })}
              placeholder="google/gemini-2.5-flash-image-preview"
            />
          </label>

          <label>
            <span>Optional Jina Reader Key (Web Clipper — free without key)</span>
            <input
              type={showKey ? 'text' : 'password'}
              value={draft.jinaApiKey}
              onChange={(e) => setDraft({ ...draft, jinaApiKey: e.target.value })}
              placeholder="Leave blank for free tier"
            />
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.autoTagOnImport}
              onChange={(e) => setDraft({ ...draft, autoTagOnImport: e.target.checked })}
            />
            <span>Auto-suggest category tags on import when OpenRouter key is set</span>
          </label>

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={draft.autoCoverWhenMissing}
              onChange={(e) => setDraft({ ...draft, autoCoverWhenMissing: e.target.checked })}
            />
            <span>Auto-generate AI editorial cover when a material has no native cover</span>
          </label>
        </div>

        {testResult && (
          <p className="modal-desc" style={{ color: testResult.ok ? '#2f855a' : '#b91c1c', marginTop: 10 }}>
            {testResult.ok ? '✓ ' : '✕ '}
            {testResult.message}
          </p>
        )}

        <div className="modal-foot">
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="pill" onClick={handleTest} disabled={testing}>
              {testing ? 'Testing…' : 'Test Key'}
            </button>
            {keys.openRouterApiKey && (
              <button
                type="button"
                className="text-btn"
                onClick={() => {
                  onClearKeys();
                  onClose();
                }}
              >
                Clear
              </button>
            )}
          </div>
          <button
            type="button"
            className="primary-btn"
            onClick={() => {
              onSaveKeys(draft);
              onClose();
            }}
          >
            Save to Device
          </button>
        </div>
      </div>
    </div>
  );
};
