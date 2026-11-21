import path from 'node:path';
import {
  createElevenLabsClient,
  generateAllCuratedAudio,
} from '../services/elevenLabsAudioGenerator.js';

function parseTrackIdsArg(argv: string[]): ReadonlySet<string> | undefined {
  const onlyArg = argv.find((arg) => arg.startsWith('--only='));
  if (!onlyArg) {
    return undefined;
  }
  const ids = onlyArg
    .slice('--only='.length)
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return ids.length > 0 ? new Set(ids) : undefined;
}

async function main(): Promise<void> {
  const audioDir = path.resolve(import.meta.dirname, '../../assets/audio');
  const trackIds = parseTrackIdsArg(process.argv.slice(2));
  const client = createElevenLabsClient();
  const results = await generateAllCuratedAudio(audioDir, client, trackIds);

  for (const item of results) {
    console.log(
      `[audio:generate] ${item.id} -> ${item.outputPath} (${(item.sizeBytes / 1024).toFixed(1)} KB)`
    );
  }
}

main().catch((err) => {
  console.error('[audio:generate] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
