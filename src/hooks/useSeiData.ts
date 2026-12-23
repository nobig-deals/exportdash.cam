'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import protobuf from 'protobufjs';
import { DashcamMP4, SeiData, SeiMetadataType } from '@/lib/dashcam-mp4';
import { timeSamples, telemetryAt, type TimedSei } from '@/lib/telemetry-time';
import { VideoSequence } from '@/types/video';

interface UseSeiDataResult {
  seiData: SeiData | null;
  isLoading: boolean;
  error: string | null;
  allSeiMessages: TimedSei[];
}

/** Place each clip's telemetry on the same timeline used by the video player. */
export function useSeiData(
  sequence: VideoSequence | null,
  absoluteTime: number
): UseSeiDataResult {
  const [result, setResult] = useState<{
    sequence: VideoSequence;
    messages: TimedSei[];
    error: string | null;
  } | null>(null);
  const seiMetadataRef = useRef<SeiMetadataType | null>(null);

  useEffect(() => {
    if (!sequence) return;
    let cancelled = false;

    const extractAllSei = async () => {
      try {
        // Load protobuf schema if not already loaded
        if (!seiMetadataRef.current) {
          console.log('[SEI] Loading protobuf schema...');
          const response = await fetch('/dashcam.proto');
          const protoText = await response.text();
          if (cancelled) return;
          const root = protobuf.parse(protoText, { keepCase: true }).root;
          seiMetadataRef.current = root.lookupType('SeiMetadata') as unknown as SeiMetadataType;
          console.log('[SEI] Protobuf schema loaded successfully');
        }

        // Extract SEI from all moments in the sequence
        const allMessages: TimedSei[] = [];
        for (let momentIdx = 0; momentIdx < sequence.moments.length; momentIdx++) {
          const moment = sequence.moments[momentIdx];

          // Find the front video (preferred) or first available video
          const frontVideo = moment.videos.find(v => v.angle === 'front');
          const videoFile = frontVideo?.file || moment.videos[0]?.file;

          if (!videoFile) {
            console.warn(`[SEI] No video file found for moment ${momentIdx}`);
            continue;
          }

          try {
            console.log(`[SEI] Processing moment ${momentIdx}: ${videoFile.name}`);
            const arrayBuffer = await videoFile.arrayBuffer();
            if (cancelled) return;
            const mp4 = new DashcamMP4(arrayBuffer);

            const messages = mp4.extractSeiMessagesWithFrameIndex(seiMetadataRef.current!);
            allMessages.push(...timeSamples(
              messages, mp4.getConfig().durations, sequence.momentOffsets[momentIdx], moment.duration
            ));
          } catch (err) {
            console.error(`[SEI] Error processing moment ${momentIdx}:`, err);
            // Continue with other moments even if one fails
          }
        }

        if (!cancelled) {
          setResult({
            sequence,
            messages: allMessages,
            error: allMessages.length ? null : 'No Tesla metadata found in this video. Make sure this is a Tesla dashcam recording.',
          });
        }
      } catch (err) {
        if (!cancelled) {
          setResult({
            sequence,
            messages: [],
            error: err instanceof Error ? err.message : 'Failed to extract metadata',
          });
        }
      }
    };

    extractAllSei();
    return () => { cancelled = true; };
  }, [sequence]);

  // Don't show the previous recording's speed while a new folder is loading.
  const active = result?.sequence === sequence ? result : null;
  const seiData = useMemo(
    () => active ? telemetryAt(active.messages, absoluteTime) : null,
    [active, absoluteTime]
  );

  return {
    seiData,
    isLoading: !!sequence && !active,
    error: active?.error ?? null,
    allSeiMessages: active?.messages ?? [],
  };
}
