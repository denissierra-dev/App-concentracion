import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import dotenv from 'dotenv';
import { clearAudioCatalogCache } from './audioCatalog.js';

const execFileAsync = promisify(execFile);

export interface AmbientSoundSpec {
  id: 'rain-ambient' | 'brown-noise' | 'focus-drone';
  filename: string;
  text: string;
  durationSeconds: number;
  promptInfluence: number;
  loop: boolean;
  audioFilter: string;
}

export const AMBIENT_SOUND_SPECS: readonly AmbientSoundSpec[] = [
  {
    id: 'rain-ambient',
    filename: 'rain-ambient.wav',
    text: 'Very light soft drizzle heard faintly from inside a quiet cozy room with closed windows, calm distant gentle raindrops, ultra relaxing muted background ambience for deep studying, no heavy rain, no thunder, no wind gusts',
    durationSeconds: 20,
    promptInfluence: 0.65,
    loop: true,
    // Roll off sharp droplet highs above 4.5kHz and keep background level soft (-25 LUFS)
    audioFilter: 'highpass=f=80,lowpass=f=4500,loudnorm=I=-25:TP=-6:LRA=5',
  },
  {
    id: 'brown-noise',
    filename: 'brown-noise.wav',
    text: 'Ultra soft muffled deep brown noise ambience, very gentle distant warm low room hum like a quiet calm cabin, deeply soothing smooth low-frequency warmth for concentration, no rushing waterfall, no hiss, no static',
    durationSeconds: 20,
    promptInfluence: 0.7,
    loop: true,
    // Gentle 650Hz lowpass eliminates distracting rushing/hiss while preserving cozy brown warmth
    audioFilter: 'highpass=f=35,lowpass=f=650,loudnorm=I=-26:TP=-6:LRA=4',
  },
  {
    id: 'focus-drone',
    filename: 'focus-drone.wav',
    text: 'Warm serene ambient synthesizer pad drone, soft harmonic Tibetan singing bowl resonance, peaceful deep meditation chord for concentration, smooth steady atmosphere',
    durationSeconds: 20,
    promptInfluence: 0.55,
    loop: true,
    audioFilter: 'loudnorm=I=-21:TP=-3:LRA=6',
  },
];

export function loadElevenLabsEnv(): void {
  if (!process.env.ELEVENLABS_API_KEY) {
    dotenv.config({ path: '.env.local' });
  }
}

export function createElevenLabsClient(): ElevenLabsClient {
  loadElevenLabsEnv();
  return new ElevenLabsClient();
}

async function readStreamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (value) {
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks);
}

async function transcodeMp3BufferToWav(
  mp3Buffer: Buffer,
  targetWavPath: string,
  audioFilter: string
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deepwork-sfx-'));
  const tmpMp3 = path.join(tmpDir, 'input.mp3');
  const tmpWav = path.join(tmpDir, 'output.wav');

  try {
    fs.writeFileSync(tmpMp3, mp3Buffer);
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      tmpMp3,
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'pcm_s16le',
      '-af',
      audioFilter,
      tmpWav,
    ]);

    const wavBuffer = fs.readFileSync(tmpWav);
    if (wavBuffer.subarray(0, 4).toString('ascii') !== 'RIFF') {
      throw new Error('Transcoded audio is not a valid RIFF/WAVE file');
    }

    fs.mkdirSync(path.dirname(targetWavPath), { recursive: true });
    fs.writeFileSync(targetWavPath, wavBuffer);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Generates a single looping ambient track via ElevenLabs SFX v3 and stores it as a 44.1kHz WAV.
 */
export async function generateTrackWithElevenLabs(
  spec: AmbientSoundSpec,
  audioDir: string,
  client: ElevenLabsClient = createElevenLabsClient()
): Promise<{ id: string; outputPath: string; sizeBytes: number }> {
  const audioStream = await client.textToSoundEffects.convert({
    text: spec.text,
    modelId: 'eleven_text_to_sound_v3',
    durationSeconds: spec.durationSeconds,
    promptInfluence: spec.promptInfluence,
    loop: spec.loop,
    outputFormat: 'mp3_44100_128',
  });

  const mp3Buffer = await readStreamToBuffer(audioStream);
  if (mp3Buffer.length === 0) {
    throw new Error(`ElevenLabs returned empty audio for track "${spec.id}"`);
  }

  const outputPath = path.resolve(audioDir, spec.filename);
  await transcodeMp3BufferToWav(mp3Buffer, outputPath, spec.audioFilter);
  clearAudioCatalogCache();

  const stat = fs.statSync(outputPath);
  return {
    id: spec.id,
    outputPath,
    sizeBytes: stat.size,
  };
}

/**
 * Generates and replaces curated ambient tracks in `audioDir` using ElevenLabs Sound Effects.
 */
export async function generateAllCuratedAudio(
  audioDir: string,
  client: ElevenLabsClient = createElevenLabsClient(),
  trackIds?: ReadonlySet<string>
): Promise<Array<{ id: string; outputPath: string; sizeBytes: number }>> {
  const specs = trackIds
    ? AMBIENT_SOUND_SPECS.filter((spec) => trackIds.has(spec.id))
    : AMBIENT_SOUND_SPECS;

  const results: Array<{ id: string; outputPath: string; sizeBytes: number }> = [];
  for (const spec of specs) {
    const generated = await generateTrackWithElevenLabs(spec, audioDir, client);
    results.push(generated);
  }
  return results;
}
