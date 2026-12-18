import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { AiMasteringAdvice, AudioAnalysis } from '../src/types/audio.ts';

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function extractReadableError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) {
      return parsed.error.message;
    }
  } catch {
    // Not raw JSON
  }
  return raw;
}

function isTransientDemandError(err: unknown): boolean {
  const status = (err as { status?: number; code?: number } | null)?.status ??
    (err as { code?: number } | null)?.code;
  if (status === 503 || status === 429 || status === 502 || status === 504) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('resource_exhausted') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('temporarily')
  );
}

export async function generateAiMasteringAdvice(
  analysis: AudioAnalysis,
  userGoal?: string
): Promise<AiMasteringAdvice> {
  const ai = getAiClient();

  const prompt = `Analyze the following measured acoustic telemetry of an uploaded audio file and recommend the optimal AI Stereo Studio conversion and restoration parameters.
Never claim to recover frequencies or details absent from the original recording. Keep vocals centered and natural.

Measured Telemetry:
- File Name: ${analysis.fileName}
- Format & Codec: ${analysis.format} (${analysis.codec})
- Duration: ${analysis.duration} s
- Sample Rate: ${analysis.sampleRate} Hz
- Channels: ${analysis.channels} (${analysis.channelClassification})
- Stereo Correlation: ${analysis.stereoCorrelation}
- Peak Level: ${analysis.peakDb} dBFS (True Peak: ${analysis.truePeakDb} dBTP)
- RMS Level: ${analysis.rmsDb} dBFS
- Integrated Loudness: ${analysis.integratedLufs} LUFS (LRA: ${analysis.lra} LU)
- Estimated Noise Floor: ${analysis.noiseFloorDb} dBFS
- Clipping Detected: ${analysis.clippingDetected} (Samples: ${analysis.clippedSamples})
- User Intent: ${userGoal || 'Balanced natural stereo mastering with crystal-clear vocal clarity'}`;

  const baseConfig = {
    systemInstruction:
      'You are a senior mastering and audio restoration engineer. Output precise, conservative, audiophile-grade DSP recommendations grounded strictly in the provided acoustic metrics.',
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        recommendedMode: {
          type: Type.STRING,
          description:
            'One of: natural, ai_intelligent, studio_wide, cinematic, music_production',
        },
        programType: {
          type: Type.STRING,
          description:
            'Short label of detected program material (e.g. Spoken Voice, Vintage Vocal Music, Acoustic Instrumental)',
        },
        rationale: {
          type: Type.STRING,
          description:
            '2-sentence engineering rationale based on measured LUFS, noise floor, and channel state.',
        },
        warnings: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Any measured issues like clipping, dual-mono source, or high noise floor.',
        },
        suggestedAdjustments: {
          type: Type.OBJECT,
          properties: {
            stereoWidth: { type: Type.NUMBER, description: 'Percentage from 0 to 200 (default 85-135)' },
            vocalCenter: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (default 70-95)' },
            noiseReduction: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 15-65)' },
            hissHumRemoval: { type: Type.BOOLEAN },
            clickPopReduction: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 0-50)' },
            bassEnhancement: { type: Type.NUMBER, description: 'Gain in dB from -6 to +6' },
            trebleEnhancement: { type: Type.NUMBER, description: 'Gain in dB from -6 to +6' },
            highFreqClarity: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 15-55)' },
            reverb: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 5-45)' },
            stereoAmbience: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 15-60)' },
            compressionIntensity: { type: Type.NUMBER, description: 'Percentage from 0 to 100 (e.g. 15-50)' },
            outputLoudness: { type: Type.NUMBER, description: 'Target LUFS from -23 to -9 (e.g. -16 or -14)' },
          },
        },
        masteringNotes: {
          type: Type.STRING,
          description: 'Concise practical advice for mono compatibility and export format.',
        },
      },
      required: [
        'recommendedMode',
        'programType',
        'rationale',
        'warnings',
        'suggestedAdjustments',
        'masteringNotes',
      ],
    },
  };

  // Interleave primary and fallback models so a single-model 503 spike recovers rapidly
  const attempts = [
    { model: 'gemini-4-hydrogen', useLowThinking: true, waitAfterMs: 400 },
    { model: 'gemini-3.5-flash-lite', useLowThinking: false, waitAfterMs: 800 },
    { model: 'gemini-4-hydrogen', useLowThinking: true, waitAfterMs: 1200 },
    { model: 'gemini-3.5-flash-lite', useLowThinking: false, waitAfterMs: 0 },
  ];
  let lastErr: unknown = null;

  for (const step of attempts) {
    try {
      const response = await ai.models.generateContent({
        model: step.model,
        contents: prompt,
        config: step.useLowThinking
          ? { ...baseConfig, thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : baseConfig,
      });
      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText) as AiMasteringAdvice;
      const validModes = [
        'natural',
        'ai_intelligent',
        'studio_wide',
        'cinematic',
        'music_production',
      ];
      if (!validModes.includes(parsed.recommendedMode)) {
        parsed.recommendedMode = analysis.recommendedMode;
      }
      return parsed;
    } catch (err) {
      lastErr = err;
      if (!isTransientDemandError(err)) {
        throw new Error(extractReadableError(err));
      }
      if (step.waitAfterMs > 0) {
        const jitter = Math.floor(Math.random() * 200);
        await new Promise((r) => setTimeout(r, step.waitAfterMs + jitter));
      }
    }
  }

  throw new Error(extractReadableError(lastErr));
}
