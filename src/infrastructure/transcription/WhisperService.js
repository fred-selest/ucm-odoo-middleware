'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const FormData = require('form-data');
const axios = require('axios');
const config = require('../../config');
const logger = require('../../logger');

const TMP_DIR   = path.join(os.tmpdir(), 'ucm-whisper');
const MODEL_DIR = process.env.WHISPER_MODEL_DIR || '/app/data/whisper';

// ── Diarisation par silence ────────────────────────────────
const DIAR_SILENCE_THRESHOLD = 1.3;  // secondes entre segments → changement de locuteur
const DIAR_MIN_SEGMENTS      = 3;    // nombre min de segments pour tenter la diarisation
const DIAR_SPEAKER_LABELS    = ['👤 Client', '🔧 Tech'];  // alternance simple

/**
 * Diarisation heuristique par analyse des silences entre segments.
 * Pour les appels à 2 personnes, un silence > seuil indique un changement de locuteur.
 * @param {Array} segments - [{start, end, text}, ...] depuis Groq verbose_json
 * @returns {string} texte formaté avec labels de locuteurs
 */
function applySilenceDiarization(segments) {
  if (!segments || segments.length < DIAR_MIN_SEGMENTS) {
    // Pas assez de segments : retour simple sans diarisation
    return segments
      ? segments.map(s => s.text.trim()).filter(Boolean).join('\n')
      : '';
  }

  // Assigner les speakers par analyse des silences
  const labeledSegments = [];
  let currentSpeaker = 0; // 0 = premier locuteur

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const text = (seg.text || '').trim();
    if (!text) continue;

    // Détecter changement de locuteur : silence entre ce segment et le précédent
    if (i > 0 && labeledSegments.length > 0) {
      const prevEnd = segments[i - 1].end;
      const gap = seg.start - prevEnd;
      if (gap > DIAR_SILENCE_THRESHOLD) {
        // Inverser le locuteur
        currentSpeaker = currentSpeaker === 0 ? 1 : 0;
      }
    }

    const label = DIAR_SPEAKER_LABELS[currentSpeaker];
    // Fusionner les segments consécutifs du même locuteur
    const last = labeledSegments[labeledSegments.length - 1];
    if (last && last.speaker === currentSpeaker && (seg.start - last.end) < 2.0) {
      // Même locuteur, concaténer
      last.text += ' ' + text;
      last.end = seg.end;
    } else {
      labeledSegments.push({
        speaker: currentSpeaker,
        text: text,
        start: seg.start,
        end: seg.end,
      });
    }
  }

  // Formater le résultat
  return labeledSegments
    .map(s => `${DIAR_SPEAKER_LABELS[s.speaker]}: ${s.text}`)
    .join('\n\n');
}

class WhisperService {
  constructor({ ucmHttpClient, callHistory, crmClient }) {
    this._ucm = ucmHttpClient;
    this._callHistory = callHistory;
    this._crm = crmClient;
    this._processing = false;
    this._whisperCmd = null;
    this._cmdDetected = false;

    if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
  }

  get isEnabled() { return config.whisper.enabled; }
  get mode() { return config.whisper.mode; }

  /**
   * Initialise le service (détecte commande Whisper si mode local).
   */
  async init() {
    // Mode local : détecter la commande Whisper
    if (this.mode === 'local' && !this._cmdDetected) {
      await this._detectCommand();
    } else if (this.mode === 'api') {
      // Mode API : ne pas chercher de commande locale
      logger.info('Whisper: mode API activé', { apiUrl: config.whisper.apiUrl, model: config.whisper.model });
      this._cmdDetected = true;
    }
  }

  /**
   * Traite les nouveaux enregistrements sans transcription.
   */
  async processNewRecordings() {
    if (!this.isEnabled || this._processing) return 0;
    this._processing = true;

    try {
      // Réduire à 2 appels max pour éviter la surcharge CPU
      const calls = await this._callHistory.getCallsNeedingTranscription(2);
      if (calls.length === 0) return 0;

      // Mode local : vérifier la commande une fois
      let cmd = this._whisperCmd;
      if (this.mode === 'local' && !cmd) {
        cmd = await this._detectCommand();
        if (!cmd) {
          logger.warn('Whisper: commande locale non disponible, transcription impossible');
          return 0;
        }
      }

      // Mode API : vérifier la clé API
      if (this.mode === 'api' && !config.whisper.apiKey) {
        logger.error('Whisper: mode API activé mais clé API manquante');
        return 0;
      }

      let count = 0;
      // Traiter en série pour éviter la surcharge CPU
      for (const call of calls) {
        try {
          // Skip si trop long
          const maxDuration = this.mode === 'local' ? 600 : config.whisper.maxDurationSec;
          if (call.duration && call.duration > maxDuration) {
            logger.debug('Whisper: appel trop long, skip', { uniqueId: call.unique_id, duration: call.duration });
            continue;
          }

          const text = await this._transcribeCall(call, cmd);
          if (text) {
            count++;
            if (call.odoo_partner_id) {
              try {
                const note = `📞 Transcription de l'appel du ${call.caller_id_num || 'inconnu'}\n\n${text}`;
                await this._crm.addContactNote(call.odoo_partner_id, note);
              } catch (err) {
                logger.warn('Whisper: erreur post chatter', { error: err.message });
              }
            }
          }
        } catch (err) {
          logger.warn('Whisper: erreur transcription appel', { uniqueId: call.unique_id, error: err.message });
        }
      }

      if (count > 0) logger.info('Whisper: transcriptions effectuées', { count, mode: this.mode });
      return count;
    } finally {
      this._processing = false;
    }
  }

  /**
   * Transcrit un appel spécifique (local ou API).
   */
  async _transcribeCall(call, cmd) {
    const filename = decodeURIComponent((call.recording_url || '').replace(/^\/api\/recordings\/download\//, ''));
    if (!filename) return null;

    logger.info('Whisper: transcription en cours', { uniqueId: call.unique_id, filename, mode: this.mode });

    const internalUrl = `http://localhost:3000/api/recordings/download/${encodeURIComponent(filename)}`;

    let wavBuffer;
    try {
      const response = await axios.get(internalUrl, {
        responseType: 'arraybuffer',
        timeout: 30000
      });
      wavBuffer = Buffer.from(response.data);
    } catch (err) {
      logger.warn('Whisper: erreur téléchargement', { filename, error: err.message });
      return null;
    }

    if (!wavBuffer || wavBuffer.length < 1000) {
      logger.warn('Whisper: fichier WAV trop petit ou vide', { filename, size: wavBuffer?.length });
      return null;
    }

    const safeId = call.unique_id.replace(/[^a-zA-Z0-9.-]/g, '_');
    const wavPath = path.join(TMP_DIR, `${safeId}.wav`);

    try {
      fs.writeFileSync(wavPath, wavBuffer);
    } catch (err) {
      logger.warn('Whisper: erreur écriture fichier temporaire', { wavPath, error: err.message });
      return null;
    }

    try {
      const text = this.mode === 'api'
        ? await this._transcribeViaApi(wavPath, filename)
        : await this._transcribeLocal(cmd, wavPath);

      if (text?.trim()) {
        await this._callHistory.updateCallTranscription(call.unique_id, text.trim());
        logger.info('Whisper: transcription réussie', { uniqueId: call.unique_id, length: text.trim().length });
        return text.trim();
      }

      return null;
    } finally {
      // Nettoyage complet des fichiers temporaires
      const cleanupFiles = [
        wavPath,
        wavPath.replace('.wav', '.txt'),
        wavPath.replace('.wav', '.json'),
        wavPath.replace('.wav', '.vtt'),
        wavPath.replace('.wav', '.srt'),
        wavPath.replace('.wav', '.tsv'),
      ];
      for (const file of cleanupFiles) {
        try {
          if (fs.existsSync(file)) fs.unlinkSync(file);
        } catch { /* ignore */ }
      }
    }
  }

  /**
   * Transcription via API HTTP (OpenAI ou Groq).
   * Retourne le texte AVEC diarisation par silence si verbose_json fournit des segments.
   */
  async _transcribeViaApi(wavPath, originalFilename) {
    if (!config.whisper.apiKey) {
      throw new Error('WHISPER_API_KEY non configurée');
    }

    if (!config.whisper.apiUrl) {
      throw new Error('WHISPER_API_URL non configurée');
    }

    const form = new FormData();
    const safeFilename = originalFilename ? path.basename(originalFilename) : 'audio.wav';
    form.append('file', fs.createReadStream(wavPath), {
      filename: safeFilename,
      contentType: 'audio/wav',
    });

    // Adapter le modèle selon l'API
    const isOpenAI = config.whisper.apiUrl.includes('openai.com');
    const model = isOpenAI
      ? 'whisper-1'                  // OpenAI n'accepte que ce nom
      : config.whisper.model;        // Groq, faster-whisper, etc. : utiliser le modèle configuré

    form.append('model', model);
    form.append('language', config.whisper.language);
    form.append('response_format', 'verbose_json');

    // Timeout = 2x la durée max configurée (en ms), minimum 120s
    const timeoutMs = Math.max(config.whisper.maxDurationSec * 2 * 1000, 120000);

    try {
      const response = await axios.post(config.whisper.apiUrl, form, {
        headers: {
          ...form.getHeaders(),
          'Authorization': `Bearer ${config.whisper.apiKey}`,
        },
        timeout: timeoutMs,
        validateStatus: (status) => status >= 200 && status < 300,
      });

      // ── Extraction des segments ET diarisation par silence ──
      let result;
      if (typeof response.data === 'string') {
        result = response.data;
      } else if (response.data?.segments?.length) {
        const segments = response.data.segments;
        logger.info('Whisper API: segments reçus', { count: segments.length, callId: originalFilename });

        // Appliquer la diarisation par silence
        result = applySilenceDiarization(segments);
        if (!result) {
          // Fallback: format standard avec timestamps
          result = segments
            .map(seg => {
              const t = Math.floor(seg.start);
              const mm = Math.floor(t / 60);
              const ss = String(t % 60).padStart(2, '0');
              return `[${mm}:${ss}] ${seg.text.trim()}`;
            })
            .join('\n');
        }
      } else {
        result = response.data?.text;
      }

      if (!result) {
        logger.warn('Whisper API: réponse vide', { status: response.status, data: response.data });
        return null;
      }

      return result;
    } catch (err) {
      const status = err.response?.status;
      const data = err.response?.data;

      if (status === 401) {
        throw new Error('Whisper API: clé invalide (401)');
      } else if (status === 429) {
        throw new Error('Whisper API: rate limit dépassé (429)');
      } else if (status && status >= 500) {
        throw new Error(`Whisper API: erreur serveur (${status})`);
      } else if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
        throw new Error(`Whisper API: timeout dépassé (${Math.round(timeoutMs / 1000)}s)`);
      } else {
        logger.warn('Whisper API: erreur inattendue', {
          status,
          code: err.code,
          message: err.message,
          data: typeof data === 'string' ? data : JSON.stringify(data),
        });
        throw err;
      }
    }
  }

  /**
   * Transcription via CLI Whisper local.
   */
  async _transcribeLocal(cmd, wavPath) {
    const args = [
      wavPath,
      '--model', config.whisper.model,
      '--language', config.whisper.language,
      '--output_format', 'txt',
      '--output_dir', TMP_DIR,
      '--model_dir', MODEL_DIR,
      '--verbose', 'False',
    ];

    // Timeout plus long pour CPU (5 min max par appel)
    await this._exec(cmd, args, { timeout: 300000 });

    const txtPath = wavPath.replace('.wav', '.txt');
    if (fs.existsSync(txtPath)) {
      const content = fs.readFileSync(txtPath, 'utf8');
      // Nettoyer les artefacts Whisper (timestamps, etc.)
      return content.trim().replace(/^\[.*?\s*/gm, '').trim();
    }
    return null;
  }

  /**
   * Détecte la commande Whisper locale disponible sur le système.
   */
  async _detectCommand() {
    if (this._whisperCmd) return this._whisperCmd;

    if (config.whisper.command) {
      this._whisperCmd = config.whisper.command;
      this._cmdDetected = true;
      return this._whisperCmd;
    }

    for (const cmd of ['whisper', '/usr/local/bin/whisper', '/usr/bin/whisper']) {
      try {
        await this._exec(cmd, ['--help'], { timeout: 5000 });
        this._whisperCmd = cmd;
        this._cmdDetected = true;
        logger.info('Whisper: commande locale détectée', { command: cmd });
        return cmd;
      } catch { /* pas trouvé */ }
    }

    logger.warn('Whisper: aucune commande locale trouvée');
    this._cmdDetected = true;
    return null;
  }

  _exec(cmd, args, options = {}) {
    return new Promise((resolve, reject) => {
      execFile(cmd, args, { timeout: options.timeout || 10000, ...options }, (err, stdout, stderr) => {
        if (err) {
          logger.debug('Whisper exec error', { cmd, args, error: err.message, stderr });
          return reject(err);
        }
        resolve(stdout);
      });
    });
  }
}

module.exports = WhisperService;
