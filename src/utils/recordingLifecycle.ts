export type RecordingAudioSource = 'microphone' | 'computer audio';

export function selectUnmutedAudioFallback<T>(
  microphone: T | undefined,
  computerAudio: T | undefined,
): { source: RecordingAudioSource; track: T } | undefined {
  if (microphone !== undefined) return { source: 'microphone', track: microphone };
  if (computerAudio !== undefined) return { source: 'computer audio', track: computerAudio };
  return undefined;
}

/** Per-take buffer. Stop and error callbacks can both arrive for the same encoder. */
export function createRecordingBuffer() {
  let pieces: Blob[] = [];
  let open = true;
  return {
    add(piece: Blob) {
      if (open && piece.size > 0) pieces.push(piece);
    },
    finish(mimeType: string): Blob | null {
      if (!open) return null;
      open = false;
      const result = pieces.length > 0 ? new Blob(pieces, { type: mimeType }) : null;
      pieces = [];
      return result?.size ? result : null;
    },
    discard() {
      open = false;
      pieces = [];
    },
  };
}