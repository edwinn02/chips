import { state } from '../state.js';
import {
  parseVoiceTranscript,
  consumeCommittedPrefix,
  unglueBibAgainstRoster,
  createVoiceDeduplicator
} from '../voice.js';
import {
  findLocalRunnerByBib,
  quickRegisterArrival,
  captureBlankTimestamp
} from './llegadas.js';
import {
  quickRegisterCheckpoint,
  captureBlankCheckpointTimestamp
} from './checkpoint.js';
import { showToast } from './toast.js';
import { playFeedback } from './sound.js';

const VOICE_ONLY_KNOWN_KEY = 'chip_voice_only_known_v1';
const VOICE_TTS_KEY = 'chip_voice_tts_v1';

const SpeechRecognitionApi =
  typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null;

let activeController = null;

function createVoiceController({ ids, onRegisterBib, onCaptureBlank, onAfterUpdate }) {
  const deduper = createVoiceDeduplicator(4000);
  let recognition = null;
  let isListening = false;
  let restartTimer = null;
  let interimCommitTimer = null;
  let activeResultIndex = -1;
  let committedDigits = '';
  let committedCommand = false;
  let pendingInterimText = '';
  let consecutiveErrors = 0;
  let wakeLockSentinel = null;
  let onlyKnownBibs = false;
  let ttsEnabled = false;
  let lastRegisteredText = '';

  function resetSegmentTracker() {
    clearTimeout(interimCommitTimer);
    interimCommitTimer = null;
    activeResultIndex = -1;
    committedDigits = '';
    committedCommand = false;
    pendingInterimText = '';
  }

  function loadPrefs() {
    try {
      onlyKnownBibs = localStorage.getItem(VOICE_ONLY_KNOWN_KEY) === 'true';
      ttsEnabled = localStorage.getItem(VOICE_TTS_KEY) === 'true';
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(VOICE_ONLY_KNOWN_KEY, String(onlyKnownBibs));
      localStorage.setItem(VOICE_TTS_KEY, String(ttsEnabled));
    } catch (_) {}
  }

  async function acquireWakeLock() {
    if (typeof navigator === 'undefined' || !navigator.wakeLock) return;
    try {
      if (!wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
        });
      }
    } catch (_) {}
  }

  function releaseWakeLock() {
    if (!wakeLockSentinel) return;
    try {
      wakeLockSentinel.release();
    } catch (_) {}
    wakeLockSentinel = null;
  }

  function speakShortConfirmation(text) {
    if (!ttsEnabled || !state.soundEnabled) return;
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(String(text));
      utter.lang = 'es-PA';
      utter.rate = 1.18;
      utter.volume = 0.9;
      window.speechSynthesis.speak(utter);
    } catch (_) {}
  }

  function setTranscriptUI(text, isInterim = false) {
    const el = document.getElementById(ids.transcript);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('interim', !!isInterim);
  }

  function updateUI() {
    const btn = document.getElementById(ids.toggleBtn);
    const box = document.getElementById(ids.statusBox);
    const dot = document.getElementById(ids.liveDot);
    const stateLbl = document.getElementById(ids.stateLabel);
    const lastEl = document.getElementById(ids.lastBadge);
    const onlyChk = document.getElementById(ids.onlyKnownChk);
    const ttsChk = document.getElementById(ids.ttsChk);

    if (onlyChk) onlyChk.checked = onlyKnownBibs;
    if (ttsChk) ttsChk.checked = ttsEnabled;

    if (btn) {
      btn.classList.toggle('btn-accent', isListening);
      btn.classList.toggle('voice-active', isListening);
      const labelSpan = btn.querySelector('.voice-btn-label');
      if (labelSpan) {
        labelSpan.textContent = isListening ? 'Detener dictado' : 'Dictado por voz';
      }
    }
    if (box) box.classList.toggle('listening', isListening);
    if (dot) dot.classList.toggle('live', isListening);
    if (stateLbl) {
      if (!SpeechRecognitionApi) {
        stateLbl.textContent = 'No disponible en este navegador (usa Chrome, Edge o Safari)';
      } else {
        stateLbl.textContent = isListening
          ? 'Escuchando en vivo · dicta dorsales en voz alta'
          : 'Dictado manos libres inactivo';
      }
    }
    if (lastEl) {
      if (lastRegisteredText) {
        lastEl.textContent = lastRegisteredText;
        lastEl.style.display = 'inline-flex';
      } else {
        lastEl.style.display = 'none';
      }
    }
  }

  function commitTranscriptSegment(transcript, isFinal) {
    const { bibs, command } = parseVoiceTranscript(transcript);

    if (command === 'stop') {
      if (committedCommand || committedDigits) return;
      committedCommand = true;
      stop(false);
      showToast('Dictado por voz detenido por comando');
      return;
    }

    if (command === 'capture') {
      if (committedCommand || committedDigits) return;
      committedCommand = true;
      onCaptureBlank({ onAfterUpdate });
      lastRegisteredText = 'Tiempo capturado sin dorsal';
      setTranscriptUI(`"${transcript}" → Tiempo capturado sin dorsal`, false);
      speakShortConfirmation('Tiempo');
      updateUI();
      return;
    }

    if (!bibs.length) {
      if (isFinal && !committedDigits && !committedCommand) {
        setTranscriptUI(`Escuchado: "${transcript}" (sin dorsal detectado)`, false);
      }
      return;
    }

    const unconsumed = consumeCommittedPrefix(bibs, committedDigits);
    if (!unconsumed.length) return;

    committedDigits += unconsumed.join('');

    const expandedBibs = [];
    for (const rawBib of unconsumed) {
      for (const b of unglueBibAgainstRoster(rawBib, state.runners)) {
        expandedBibs.push(b);
      }
    }

    const registeredList = [];
    const ignoredUnknown = [];
    const ignoredDup = [];

    for (const spokenBib of expandedBibs) {
      const matched = findLocalRunnerByBib(spokenBib);

      if (onlyKnownBibs && state.runners.length > 0 && !matched) {
        ignoredUnknown.push(spokenBib);
        continue;
      }

      const canonicalBib = matched ? matched.bib : spokenBib;
      if (!deduper.shouldAccept(canonicalBib)) {
        ignoredDup.push(canonicalBib);
        continue;
      }

      const res = onRegisterBib({
        bibOverride: canonicalBib,
        skipFocus: true,
        onAfterUpdate
      });

      if (res && res.ok) registeredList.push(res);
    }

    if (registeredList.length) {
      const last = registeredList[registeredList.length - 1];
      const lapSuffix = last.lapNumber ? ` · #${last.lapNumber}` : '';
      const nameSuffix = last.runnerName ? ` · ${last.runnerName}` : '';
      lastRegisteredText = `Último: #${last.bib}${lapSuffix} (${last.time})`;
      setTranscriptUI(
        `Registrado: ${registeredList.map(r => '#' + r.bib).join(', ')}${nameSuffix}`,
        false
      );
      speakShortConfirmation(registeredList.map(r => r.bib).join(', '));
    } else if (ignoredUnknown.length) {
      playFeedback('error');
      setTranscriptUI(
        `Ignorado (no está en base): ${ignoredUnknown.map(b => '#' + b).join(', ')}`,
        false
      );
    } else if (ignoredDup.length) {
      setTranscriptUI(
        `Repetido (<4s), omitido: ${ignoredDup.map(b => '#' + b).join(', ')}`,
        false
      );
    }

    updateUI();
  }

  function startRecognitionSession() {
    if (!SpeechRecognitionApi || !isListening) return;
    resetSegmentTracker();

    try {
      recognition = new SpeechRecognitionApi();
      recognition.lang = 'es-PA';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        consecutiveErrors = 0;
        updateUI();
      };

      recognition.onresult = event => {
        clearTimeout(interimCommitTimer);
        interimCommitTimer = null;

        let latestInterim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const text = (res[0] && res[0].transcript ? res[0].transcript : '').trim();
          if (!text) continue;

          if (i !== activeResultIndex) {
            activeResultIndex = i;
            committedDigits = '';
            committedCommand = false;
            pendingInterimText = '';
          }

          if (res.isFinal) {
            commitTranscriptSegment(text, true);
            activeResultIndex = -1;
            committedDigits = '';
            committedCommand = false;
            pendingInterimText = '';
          } else {
            latestInterim = text;
            pendingInterimText = text;
          }
        }

        if (latestInterim) {
          const parsed = parseVoiceTranscript(latestInterim);
          const previewBibs = consumeCommittedPrefix(parsed.bibs, committedDigits);
          const previewText = previewBibs.length ? previewBibs.join(', ') : latestInterim;
          setTranscriptUI(`Oyendo: "${previewText}…"`, true);

          // Confirmar tras pausa corta (550ms) para evitar que Chrome pegue dorsales seguidos ("1", "2", "3" -> "123")
          const snapshot = latestInterim;
          interimCommitTimer = setTimeout(() => {
            if (isListening && pendingInterimText === snapshot) {
              commitTranscriptSegment(snapshot, false);
            }
          }, 550);
        }
      };

      recognition.onerror = event => {
        const err = event && event.error ? event.error : 'unknown';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          isListening = false;
          releaseWakeLock();
          updateUI();
          setTranscriptUI('Permiso de micrófono denegado. Habilítalo en el navegador para usar dictado.', false);
          showToast('Habilita el permiso del micrófono en tu navegador para dictar dorsales', true);
          return;
        }
        if (err === 'audio-capture') {
          isListening = false;
          releaseWakeLock();
          updateUI();
          setTranscriptUI('No se detectó ningún micrófono disponible.', false);
          showToast('No se encontró micrófono en este dispositivo', true);
          return;
        }
        if (err !== 'no-speech' && err !== 'aborted') {
          consecutiveErrors++;
        }
      };

      recognition.onend = () => {
        recognition = null;
        if (!isListening) {
          updateUI();
          return;
        }
        if (consecutiveErrors >= 5) {
          isListening = false;
          releaseWakeLock();
          updateUI();
          showToast('El dictado por voz se detuvo por error de red/micrófono. Toca de nuevo para reanudar.', true);
          return;
        }
        clearTimeout(restartTimer);
        restartTimer = setTimeout(() => {
          if (isListening) startRecognitionSession();
        }, 200);
      };

      recognition.start();
    } catch (err) {
      isListening = false;
      releaseWakeLock();
      updateUI();
      showToast('No se pudo iniciar el dictado por voz: ' + err.message, true);
    }
  }

  function start() {
    if (!SpeechRecognitionApi) {
      showToast('Tu navegador no soporta dictado por voz. Usa Chrome, Edge o Safari.', true);
      updateUI();
      return;
    }
    if (isListening) return;
    if (activeController && activeController !== controller) {
      activeController.stop(true);
    }
    activeController = controller;
    loadPrefs();
    isListening = true;
    consecutiveErrors = 0;
    deduper.reset();
    acquireWakeLock();
    playFeedback('start');
    setTranscriptUI('Escuchando… di números de dorsal (ej. "104", "218") o "tiempo".', true);
    updateUI();
    startRecognitionSession();
  }

  function stop(silent = false) {
    clearTimeout(restartTimer);
    resetSegmentTracker();
    const wasActive = isListening;
    isListening = false;
    if (activeController === controller) activeController = null;
    releaseWakeLock();
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.stop();
      } catch (_) {}
      recognition = null;
    }
    updateUI();
    if (wasActive && !silent) {
      setTranscriptUI('Dictado detenido. Toca "Dictado por voz" para reanudar.', false);
    }
  }

  function toggle() {
    if (isListening) {
      stop(false);
      showToast('Dictado por voz desactivado');
    } else {
      start();
    }
  }

  function bind() {
    loadPrefs();
    const btn = document.getElementById(ids.toggleBtn);
    const onlyChk = document.getElementById(ids.onlyKnownChk);
    const ttsChk = document.getElementById(ids.ttsChk);

    if (btn) btn.addEventListener('click', toggle);
    if (onlyChk) {
      onlyChk.checked = onlyKnownBibs;
      onlyChk.addEventListener('change', e => {
        onlyKnownBibs = !!e.target.checked;
        savePrefs();
      });
    }
    if (ttsChk) {
      ttsChk.checked = ttsEnabled;
      ttsChk.addEventListener('change', e => {
        ttsEnabled = !!e.target.checked;
        savePrefs();
      });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && isListening) {
        acquireWakeLock();
      }
    });
    updateUI();
  }

  const controller = {
    bind,
    start,
    stop,
    toggle,
    isActive: () => isListening
  };
  return controller;
}

let arrivalVoice = null;
let checkpointVoice = null;

export function initVoiceDictation({ onAfterUpdate } = {}) {
  arrivalVoice = createVoiceController({
    ids: {
      toggleBtn: 'btn-voice-toggle',
      statusBox: 'voice-status-box',
      liveDot: 'voice-live-dot',
      stateLabel: 'voice-state-label',
      lastBadge: 'voice-last-badge',
      transcript: 'voice-transcript',
      onlyKnownChk: 'chk-voice-only-known',
      ttsChk: 'chk-voice-tts'
    },
    onRegisterBib: quickRegisterArrival,
    onCaptureBlank: captureBlankTimestamp,
    onAfterUpdate
  });
  arrivalVoice.bind();
}

export function initCheckpointVoiceDictation({ onAfterUpdate } = {}) {
  checkpointVoice = createVoiceController({
    ids: {
      toggleBtn: 'btn-cp-voice-toggle',
      statusBox: 'cp-voice-status-box',
      liveDot: 'cp-voice-live-dot',
      stateLabel: 'cp-voice-state-label',
      lastBadge: 'cp-voice-last-badge',
      transcript: 'cp-voice-transcript',
      onlyKnownChk: 'chk-cp-voice-only-known',
      ttsChk: 'chk-cp-voice-tts'
    },
    onRegisterBib: quickRegisterCheckpoint,
    onCaptureBlank: captureBlankCheckpointTimestamp,
    onAfterUpdate
  });
  checkpointVoice.bind();
}

export function isVoiceDictationActive() {
  return !!((arrivalVoice && arrivalVoice.isActive()) || (checkpointVoice && checkpointVoice.isActive()));
}

export function stopVoiceDictation(silent = false) {
  if (arrivalVoice) arrivalVoice.stop(silent);
  if (checkpointVoice) checkpointVoice.stop(silent);
}
