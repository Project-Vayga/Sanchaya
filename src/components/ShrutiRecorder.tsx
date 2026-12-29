import React, { useEffect, useRef, useState } from 'react';
import type { KoshPrefs, KoshRuntimeSession, ShrutiVoiceNote } from '../types/sanchaya';
import { canonicalProviderId } from '../lib/koshCatalog';
import { koshTranscribeShrutiAudio } from '../lib/koshRouter';

interface ShrutiRecorderProps {
  currentPage: number;
  koshPrefs: KoshPrefs;
  koshSession: KoshRuntimeSession;
  notes: ShrutiVoiceNote[];
  onSaveShrutiNote: (note: Omit<ShrutiVoiceNote, 'id' | 'createdAt'>) => void;
  onDeleteShrutiNote: (id: string) => void;
  onJumpToPage: (page?: number) => void;
}

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<{ 0?: { transcript?: string } }> }) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const ShrutiRecorder: React.FC<ShrutiRecorderProps> = ({
  currentPage,
  koshPrefs,
  koshSession,
  notes,
  onSaveShrutiNote,
  onDeleteShrutiNote,
  onJumpToPage,
}) => {
  const [recording, setRecording] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [audioDataUrl, setAudioDataUrl] = useState<string | undefined>(undefined);
  const [engineUsed, setEngineUsed] = useState<string>('');
  const [attachPage, setAttachPage] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const speechRecRef = useRef<SpeechRecLike | null>(null);
  const timerRef = useRef<number | null>(null);
  const liveSpeechBufRef = useRef<string>('');
  const elapsedRef = useRef<number>(0);

  const sttBinding = koshPrefs.bindings.stt || { providerId: 'sarvam', modelId: 'saaras:v4' };
  const sttProvider = canonicalProviderId(sttBinding.providerId || 'sarvam');
  const hasKoshStt = sttProvider !== 'local' && Boolean(koshSession.keys[sttProvider]);

  const cleanupStreams = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    try { speechRecRef.current?.stop(); } catch {}
    speechRecRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  useEffect(() => cleanupStreams, []);

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    cleanupStreams();
    setRecording(false);
  };

  const startRecording = async () => {
    setStatusMsg(null);
    setTranscript('');
    setAudioDataUrl(undefined);
    setEngineUsed('');
    liveSpeechBufRef.current = '';
    elapsedRef.current = 0;
    setElapsedSec(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const preferredMime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

      const rec = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime, audioBitsPerSecond: 24000 })
        : new MediaRecorder(stream);

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      rec.onstop = async () => {
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        const dur = Math.max(1, elapsedRef.current);

        // Convert compact audio blob to Data URL for offline playback & Drive sync
        try {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ''));
            fr.onerror = () => reject(fr.error);
            fr.readAsDataURL(blob);
          });
          setAudioDataUrl(dataUrl);
        } catch {
          // Non-fatal
        }

        // Transcribe via Yantra Kosh (Sarvam Saaras v4 Codemix / Groq / OpenAI Whisper) if unlocked
        if (hasKoshStt) {
          setTranscribing(true);
          setStatusMsg('Transcribing via Yantra Kosh…');
          try {
            const res = await koshTranscribeShrutiAudio(blob, koshPrefs, koshSession);
            setTranscript(res.transcript);
            setEngineUsed(res.engine);
            setStatusMsg(`Transcribed (${res.engine}) · ${dur}s`);
          } catch {
            const fallback = liveSpeechBufRef.current.trim();
            setTranscript(fallback || `Spoken reflection (${dur}s) — edit transcript if needed`);
            setEngineUsed(fallback ? 'Device Speech' : 'Audio Note');
            setStatusMsg('Kosh STT unavailable — saved audio with device transcript.');
          }
          setTranscribing(false);
        } else {
          const fallback = liveSpeechBufRef.current.trim();
          setTranscript(fallback || `Spoken reflection (${dur}s) — tap to add summary`);
          setEngineUsed(fallback ? 'Device Speech' : 'Audio Note');
          setStatusMsg(`Recorded ${dur}s reflection. Tap Save Shruti Note.`);
        }
      };

      recorderRef.current = rec;
      rec.start(250);
      setRecording(true);

      // Simultaneous zero-cost browser SpeechRecognition fallback (en-IN)
      const SpeechRecCtor = (window as unknown as { SpeechRecognition?: new () => SpeechRecLike; webkitSpeechRecognition?: new () => SpeechRecLike }).SpeechRecognition
        || (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecLike }).webkitSpeechRecognition;
      if (SpeechRecCtor) {
        try {
          const sr = new SpeechRecCtor();
          sr.continuous = true;
          sr.interimResults = true;
          sr.lang = 'en-IN';
          sr.onresult = (ev) => {
            let full = '';
            for (let i = 0; i < ev.results.length; i++) {
              full += (ev.results[i]?.[0]?.transcript || '') + ' ';
            }
            liveSpeechBufRef.current = full.trim();
            setTranscript(full.trim());
          };
          sr.onerror = () => {};
          sr.start();
          speechRecRef.current = sr;
        } catch {
          // Ignore SpeechRecognition errors
        }
      }

      // 30-second cap keeps Shruti notes crisp & inside Sarvam Saaras REST 30s limit
      timerRef.current = window.setInterval(() => {
        elapsedRef.current += 1;
        setElapsedSec(elapsedRef.current);
        if (elapsedRef.current >= 30) {
          stopRecording();
        }
      }, 1000);
    } catch {
      setStatusMsg('Microphone permission denied or unavailable on this device.');
    }
  };

  const handleSave = () => {
    if (!transcript.trim() && !audioDataUrl) return;
    onSaveShrutiNote({
      pageNumber: attachPage ? currentPage : undefined,
      transcript: transcript.trim() || 'Voice reflection',
      audioDataUrl,
      durationSec: elapsedRef.current || undefined,
      engine: engineUsed || undefined,
    });
    setTranscript('');
    setAudioDataUrl(undefined);
    setStatusMsg('Saved Shruti reflection');
  };

  return (
    <div className="aa-body">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          className={`shruti-rec-btn ${recording ? 'is-recording' : ''}`}
          onClick={recording ? stopRecording : startRecording}
          disabled={transcribing}
        >
          {recording ? `■ Stop (${elapsedSec}s / 30s)` : '🎙 Record Reflection'}
        </button>
        <span className="row-meta" style={{ color: '#c8c2b8' }}>
          {hasKoshStt ? `Kosh · ${sttProvider}/${sttBinding.modelId}` : 'Device Mic ($0)'}
        </span>
      </div>

      {statusMsg && <div className="row-meta" style={{ color: '#e8b84b' }}>{statusMsg}</div>}

      {audioDataUrl && (
        <audio controls src={audioDataUrl} className="shruti-audio-player" />
      )}

      {(transcript || audioDataUrl) && !recording && (
        <>
          <textarea
            rows={3}
            className="note-composer-input"
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Spoken reflection transcript…"
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <label className="checkbox-row" style={{ fontSize: 11.5, color: '#d8d2c6' }}>
              <input type="checkbox" checked={attachPage} onChange={(e) => setAttachPage(e.target.checked)} />
              <span>Page {currentPage}</span>
            </label>
            <button
              type="button"
              className="primary-btn"
              style={{ padding: '6px 12px', fontSize: 12 }}
              disabled={transcribing}
              onClick={handleSave}
            >
              Save Shruti
            </button>
          </div>
        </>
      )}

      {notes.length > 0 && (
        <div className="notes-list" style={{ marginTop: 6 }}>
          {notes.map((sn) => (
            <div key={sn.id} className="note-item">
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                <button
                  type="button"
                  className="text-btn"
                  style={{ color: '#e8b84b', padding: 0, fontSize: 11 }}
                  onClick={() => onJumpToPage(sn.pageNumber)}
                >
                  🎙 {sn.pageNumber ? `Page ${sn.pageNumber} ↗` : 'Voice Note'}
                  {sn.durationSec ? ` · ${sn.durationSec}s` : ''}
                </button>
                <button type="button" className="text-btn" style={{ color: '#f87171' }} onClick={() => onDeleteShrutiNote(sn.id)}>✕</button>
              </div>
              <div className="note-comment" style={{ color: '#faf8f3' }}>{sn.transcript}</div>
              {sn.audioDataUrl && <audio controls src={sn.audioDataUrl} className="shruti-audio-player" style={{ marginTop: 6 }} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
