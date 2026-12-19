import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AspectRatio,
  AudioMixerConfig,
  RecordedClip,
  RecordingStatus,
  VideoResolutionPreset,
} from '../types/studio';
import {
  getRecommendedVideoBitrate,
  selectBestVideoMimeType,
} from '../utils/compositorMath';
import {
  clampTargetPeakDbfs,
  computeAdaptiveGainStep,
  dbfsToLinear,
  DEFAULT_AUDIO_NORMALIZATION,
  measurePeakAndRms,
  type AudioNormalizerState,
} from '../utils/audioNormalizer';
import {
  clampBgmVolume,
  computeChannelLinearGain,
  computeMusicDuckingGainStep,
  computeNoiseGateGainStep,
  DEFAULT_AUDIO_MIXER,
} from '../utils/audioMixer';

import { createRecordingBuffer, selectUnmutedAudioFallback } from '../utils/recordingLifecycle';

interface UseRecorderEngineOptions {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  aspectRatio: AspectRatio;
  resolution: VideoResolutionPreset;
  micStream: MediaStream | null;
  screenStream: MediaStream | null;
  audioNormalizationEnabled?: boolean;
  audioTargetPeakDbfs?: number;
  audioMixer?: AudioMixerConfig;
  customBgmFile?: File | null;
  onRecordingComplete: (clip: RecordedClip) => void;
  onError: (message: string) => void;
}

export interface RecorderEngineState {
  status: RecordingStatus;
  countdown: number;
  elapsedSec: number;
  normalizationGainDb: number;
  normalizationClippingPrevented: boolean;
  startRecording: () => void;
  cancelCountdown: () => void;
  pauseRecording: () => void;
  resumeRecording: () => void;
  stopRecording: () => void;
}

export function useRecorderEngine({
  canvasRef,
  aspectRatio,
  resolution,
  micStream,
  screenStream,
  audioNormalizationEnabled = DEFAULT_AUDIO_NORMALIZATION.enabled,
  audioTargetPeakDbfs = DEFAULT_AUDIO_NORMALIZATION.targetPeakDbfs,
  audioMixer = DEFAULT_AUDIO_MIXER,
  customBgmFile = null,
  onRecordingComplete,
  onError,
}: UseRecorderEngineOptions): RecorderEngineState {
  const [status, setStatus] = useState<RecordingStatus>('idle');
  const [countdown, setCountdown] = useState<number>(0);
  const [elapsedSec, setElapsedSec] = useState<number>(0);
  const [normalizationGainDb, setNormalizationGainDb] = useState<number>(0);
  const [normalizationClippingPrevented, setNormalizationClippingPrevented] =
    useState<boolean>(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const mixedAudioCtxRef = useRef<AudioContext | null>(null);
  const normalizerTimerRef = useRef<number | null>(null);
  const normalizerGainNodeRef = useRef<GainNode | null>(null);
  const micHighPassNodeRef = useRef<BiquadFilterNode | null>(null);
  const micUserGainNodeRef = useRef<GainNode | null>(null);
  const screenUserGainNodeRef = useRef<GainNode | null>(null);
  const bgmUserGainNodeRef = useRef<GainNode | null>(null);
  const bgmDuckGainNodeRef = useRef<GainNode | null>(null);
  const bgmDuckGainValueRef = useRef<number>(1.0);
  const bgmStopFnsRef = useRef<Array<() => void>>([]);
  const micNoiseGateGainRef = useRef<number>(1.0);
  const normalizerLimiterRef = useRef<DynamicsCompressorNode | null>(null);
  const normalizerStateRef = useRef<AudioNormalizerState>({
    currentGainDb: 0,
    smoothedPeakDbfs: -60,
    clippingPrevented: false,
  });
  const capturedStreamRef = useRef<MediaStream | null>(null);
  const countdownTimerRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const accumulatedMsRef = useRef<number>(0);
  const segmentStartMsRef = useRef<number>(0);
  const stoppingRef = useRef<boolean>(false);
  const unmountedRef = useRef<boolean>(false);
  const latestOptsRef = useRef({
    aspectRatio,
    resolution,
    micStream,
    screenStream,
    audioNormalizationEnabled,
    audioTargetPeakDbfs,
    audioMixer,
    customBgmFile,
    onRecordingComplete,
    onError,
  });
  latestOptsRef.current = {
    aspectRatio,
    resolution,
    micStream,
    screenStream,
    audioNormalizationEnabled,
    audioTargetPeakDbfs,
    audioMixer,
    customBgmFile,
    onRecordingComplete,
    onError,
  };
  const activeMimeRef = useRef<{ mimeType: string; extension: 'webm' | 'mp4' | 'mkv' }>({
    mimeType: 'video/webm',
    extension: 'webm',
  });

  // Update limiter threshold, high-pass noise suppression, & mixer gains dynamically mid-recording
  useEffect(() => {
    const limiter = normalizerLimiterRef.current;
    const highPass = micHighPassNodeRef.current;
    const micUserGain = micUserGainNodeRef.current;
    const screenUserGain = screenUserGainNodeRef.current;
    const bgmUserGain = bgmUserGainNodeRef.current;
    const audioCtx = mixedAudioCtxRef.current;
    if (audioCtx && audioCtx.state !== 'closed') {
      if (limiter) {
        const targetPeak = clampTargetPeakDbfs(audioTargetPeakDbfs);
        limiter.threshold.setTargetAtTime(
          audioNormalizationEnabled ? targetPeak : 0,
          audioCtx.currentTime,
          0.04
        );
      }
      if (highPass) {
        highPass.frequency.setTargetAtTime(
          audioMixer.micNoiseSuppressionEnabled ? 85 : 15,
          audioCtx.currentTime,
          0.03
        );
      }
      if (micUserGain) {
        micUserGain.gain.setTargetAtTime(
          computeChannelLinearGain(audioMixer.micVolume, audioMixer.micMuted),
          audioCtx.currentTime,
          0.03
        );
      }
      if (screenUserGain) {
        screenUserGain.gain.setTargetAtTime(
          computeChannelLinearGain(audioMixer.screenAudioVolume, audioMixer.screenAudioMuted),
          audioCtx.currentTime,
          0.03
        );
      }
      if (bgmUserGain) {
        const targetBgm =
          audioMixer.bgmMuted || audioMixer.bgmPreset === 'none'
            ? 0
            : clampBgmVolume(audioMixer.bgmVolume);
        bgmUserGain.gain.setTargetAtTime(targetBgm, audioCtx.currentTime, 0.05);
      }
    }
    if (!audioNormalizationEnabled) {
      setNormalizationGainDb(0);
      setNormalizationClippingPrevented(false);
    }
  }, [audioMixer, audioNormalizationEnabled, audioTargetPeakDbfs]);

  const cleanupTimers = () => {
    if (countdownTimerRef.current !== null) {
      window.clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = null;
    }
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (normalizerTimerRef.current !== null) {
      window.clearInterval(normalizerTimerRef.current);
      normalizerTimerRef.current = null;
    }
  };

  const cleanupAudioResources = () => {
    if (normalizerTimerRef.current !== null) {
      window.clearInterval(normalizerTimerRef.current);
      normalizerTimerRef.current = null;
    }
    const context = mixedAudioCtxRef.current;
    mixedAudioCtxRef.current = null;
    if (context && context.state !== 'closed') void context.close().catch(() => {});
    bgmStopFnsRef.current.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore cleanup error
      }
    });
    bgmStopFnsRef.current = [];
    normalizerGainNodeRef.current = null;
    micHighPassNodeRef.current = null;
    micUserGainNodeRef.current = null;
    screenUserGainNodeRef.current = null;
    bgmUserGainNodeRef.current = null;
    bgmDuckGainNodeRef.current = null;
    bgmDuckGainValueRef.current = 1.0;
    micNoiseGateGainRef.current = 1.0;
    normalizerLimiterRef.current = null;
    normalizerStateRef.current = {
      currentGainDb: 0,
      smoothedPeakDbfs: -60,
      clippingPrevented: false,
    };
    if (!unmountedRef.current) {
      setNormalizationGainDb(0);
      setNormalizationClippingPrevented(false);
    }
  };

  const cleanupRecordingResources = () => {
    if (capturedStreamRef.current) {
      capturedStreamRef.current.getTracks().forEach((t) => t.stop());
      capturedStreamRef.current = null;
    }
    cleanupAudioResources();
  };

  const beginMediaRecorder = useCallback(() => {
    const {
      aspectRatio: curAspectRatio,
      resolution: curResolution,
      micStream: curMicStream,
      screenStream: curScreenStream,
      onRecordingComplete: handleComplete,
      onError: handleError,
    } = latestOptsRef.current;

    const canvas = canvasRef.current;
    if (!canvas) {
      handleError('Preview stage is not ready to record.');
      setStatus('idle');
      return;
    }

    if (typeof MediaRecorder === 'undefined') {
      handleError('MediaRecorder is not supported in this browser.');
      setStatus('idle');
      return;
    }

    stoppingRef.current = false;

    try {
      const canvasStream = canvas.captureStream(30);
      capturedStreamRef.current = canvasStream;
      if (!canvasStream.getVideoTracks().length) throw new Error('The preview did not provide a video track.');

      // Mix microphone + optional screen audio + background music cleanly via Web Audio API
      const micAudioTracks = curMicStream?.getAudioTracks().filter((t) => t.readyState === 'live') ?? [];
      const screenAudioTracks =
        curScreenStream?.getAudioTracks().filter((t) => t.readyState === 'live') ?? [];
      const hasBgm =
        latestOptsRef.current.audioMixer.bgmPreset !== 'none' &&
        (latestOptsRef.current.audioMixer.bgmPreset !== 'custom' ||
          Boolean(latestOptsRef.current.customBgmFile));

      if (micAudioTracks.length > 0 || screenAudioTracks.length > 0 || hasBgm) {
        try {
          const AudioContextCtor =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const audioCtx = new AudioContextCtor();
          mixedAudioCtxRef.current = audioCtx;
          if (audioCtx.state === 'suspended') {
            void audioCtx.resume().catch(() => {});
          }
          const destination = audioCtx.createMediaStreamDestination();

          if (hasBgm) {
            const bgmMixer = latestOptsRef.current.audioMixer;
            const bgmUserGain = audioCtx.createGain();
            bgmUserGain.gain.value = bgmMixer.bgmMuted ? 0 : clampBgmVolume(bgmMixer.bgmVolume);
            const bgmDuckGain = audioCtx.createGain();
            bgmDuckGain.gain.value = 1.0;
            bgmUserGain.connect(bgmDuckGain);
            bgmDuckGain.connect(destination);
            bgmUserGainNodeRef.current = bgmUserGain;
            bgmDuckGainNodeRef.current = bgmDuckGain;
            bgmDuckGainValueRef.current = 1.0;

            if (bgmMixer.bgmPreset === 'custom' && latestOptsRef.current.customBgmFile) {
              const file = latestOptsRef.current.customBgmFile;
              void file
                .arrayBuffer()
                .then((buf) => audioCtx.decodeAudioData(buf.slice(0)))
                .then((decoded) => {
                  if (audioCtx.state === 'closed') return;
                  const src = audioCtx.createBufferSource();
                  src.buffer = decoded;
                  src.loop = true;
                  src.connect(bgmUserGain);
                  src.start();
                  bgmStopFnsRef.current.push(() => {
                    try {
                      src.stop();
                      src.disconnect();
                    } catch {
                      // ignore
                    }
                  });
                })
                .catch(() => {
                  // Non-fatal if browser cannot decode uploaded file
                });
            } else {
              // Synthesize warm, non-distracting ambient studio chord bed
              const chordMap: Record<string, number[]> = {
                'warm-studio': [174.61, 220.0, 261.63, 329.63], // Fmaj7
                'focus-pulse': [196.0, 246.94, 293.66, 369.99], // Gmaj7
                'minimal-chord': [130.81, 196.0, 246.94, 329.63], // Cmaj7 open
              };
              const freqs = chordMap[bgmMixer.bgmPreset] ?? chordMap['warm-studio'];
              const bedFilter = audioCtx.createBiquadFilter();
              bedFilter.type = 'lowpass';
              bedFilter.frequency.value = bgmMixer.bgmPreset === 'focus-pulse' ? 620 : 480;
              bedFilter.Q.value = 0.8;
              bedFilter.connect(bgmUserGain);

              const lfo = audioCtx.createOscillator();
              const lfoDepth = audioCtx.createGain();
              lfo.frequency.value = bgmMixer.bgmPreset === 'focus-pulse' ? 0.45 : 0.14;
              lfoDepth.gain.value = 140;
              lfo.connect(lfoDepth);
              lfoDepth.connect(bedFilter.frequency);
              lfo.start();
              bgmStopFnsRef.current.push(() => {
                try {
                  lfo.stop();
                } catch {
                  // ignore
                }
              });

              freqs.forEach((freq, idx) => {
                const osc = audioCtx.createOscillator();
                const voiceGain = audioCtx.createGain();
                osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
                osc.frequency.value = freq;
                voiceGain.gain.value = 0.08 / Math.max(1, freqs.length * 0.6);
                osc.connect(voiceGain);
                voiceGain.connect(bedFilter);
                osc.start();
                bgmStopFnsRef.current.push(() => {
                  try {
                    osc.stop();
                  } catch {
                    // ignore
                  }
                });
              });
            }
          }

          if (micAudioTracks.length > 0) {
            const micSource = audioCtx.createMediaStreamSource(new MediaStream(micAudioTracks));

            // Real-time broadcast audio normalization & noise suppression chain:
            // High-pass (85 Hz rumble filter when NS enabled, 15 Hz bypass) -> Pre-gain Analyser -> Adaptive Auto-Gain + Noise Gate -> Safety Limiter
            const highPass = audioCtx.createBiquadFilter();
            highPass.type = 'highpass';
            highPass.frequency.value = latestOptsRef.current.audioMixer.micNoiseSuppressionEnabled
              ? 85
              : 15;
            highPass.Q.value = 0.707;
            micHighPassNodeRef.current = highPass;

            const preAnalyser = audioCtx.createAnalyser();
            preAnalyser.fftSize = 1024;
            preAnalyser.smoothingTimeConstant = 0.15;

            const autoGain = audioCtx.createGain();
            autoGain.gain.value = 1;

            const micUserGain = audioCtx.createGain();
            micUserGain.gain.value = computeChannelLinearGain(
              latestOptsRef.current.audioMixer.micVolume,
              latestOptsRef.current.audioMixer.micMuted
            );

            const peakLimiter = audioCtx.createDynamicsCompressor();
            const initialTargetPeak = clampTargetPeakDbfs(
              latestOptsRef.current.audioTargetPeakDbfs
            );
            peakLimiter.threshold.value = latestOptsRef.current.audioNormalizationEnabled
              ? initialTargetPeak
              : 0;
            peakLimiter.knee.value = 3;
            peakLimiter.ratio.value = 20;
            peakLimiter.attack.value = 0.002;
            peakLimiter.release.value = 0.08;

            micSource.connect(highPass);
            highPass.connect(preAnalyser);
            preAnalyser.connect(autoGain);
            autoGain.connect(micUserGain);
            micUserGain.connect(peakLimiter);
            peakLimiter.connect(destination);

            normalizerGainNodeRef.current = autoGain;
            micUserGainNodeRef.current = micUserGain;
            micNoiseGateGainRef.current = 1.0;
            normalizerLimiterRef.current = peakLimiter;
            normalizerStateRef.current = {
              currentGainDb: 0,
              smoothedPeakDbfs: -60,
              clippingPrevented: false,
            };

            const pcmBuffer = new Float32Array(preAnalyser.fftSize);
            let lastStepMs = performance.now();
            normalizerTimerRef.current = window.setInterval(() => {
              if (!mixedAudioCtxRef.current || mixedAudioCtxRef.current.state === 'closed') return;
              const nowMs = performance.now();
              const dtSec = Math.max(0.02, Math.min(0.25, (nowMs - lastStepMs) / 1000));
              lastStepMs = nowMs;

              preAnalyser.getFloatTimeDomainData(pcmBuffer);
              const metrics = measurePeakAndRms(pcmBuffer);
              const cfg = {
                ...DEFAULT_AUDIO_NORMALIZATION,
                enabled: latestOptsRef.current.audioNormalizationEnabled,
                targetPeakDbfs: latestOptsRef.current.audioTargetPeakDbfs,
              };
              const mixer = latestOptsRef.current.audioMixer;

              const nextState = computeAdaptiveGainStep(
                normalizerStateRef.current,
                metrics.peakDbfs,
                cfg,
                dtSec
              );
              normalizerStateRef.current = nextState;

              const gateGain = computeNoiseGateGainStep({
                peakDbfs: metrics.peakDbfs,
                enabled: mixer.micNoiseGateEnabled,
                thresholdDb: mixer.micNoiseGateThresholdDb,
                currentGateGain: micNoiseGateGainRef.current,
                dtSec,
              });
              micNoiseGateGainRef.current = gateGain;

              const linearGain = dbfsToLinear(nextState.currentGainDb) * gateGain;
              autoGain.gain.setTargetAtTime(linearGain, audioCtx.currentTime, 0.03);

              // Voice-reactive BGM auto-ducking
              const duckNode = bgmDuckGainNodeRef.current;
              if (duckNode) {
                const nextDuck = computeMusicDuckingGainStep({
                  micPeakDbfs: metrics.peakDbfs,
                  enabled: mixer.bgmAutoDuckEnabled && !mixer.micMuted,
                  duckingDb: mixer.bgmDuckingDb,
                  speechThresholdDb: -34,
                  currentDuckGain: bgmDuckGainValueRef.current,
                  dtSec,
                });
                bgmDuckGainValueRef.current = nextDuck;
                duckNode.gain.setTargetAtTime(nextDuck, audioCtx.currentTime, 0.05);
              }

              if (!unmountedRef.current) {
                setNormalizationGainDb(nextState.currentGainDb);
                setNormalizationClippingPrevented(
                  nextState.clippingPrevented || (cfg.enabled && metrics.isClipping)
                );
              }
            }, 50);
          }
          if (screenAudioTracks.length > 0) {
            const sysSource = audioCtx.createMediaStreamSource(new MediaStream(screenAudioTracks));
            const screenGain = audioCtx.createGain();
            screenGain.gain.value = computeChannelLinearGain(
              latestOptsRef.current.audioMixer.screenAudioVolume,
              latestOptsRef.current.audioMixer.screenAudioMuted
            );
            sysSource.connect(screenGain);
            screenGain.connect(destination);
            screenUserGainNodeRef.current = screenGain;
          }

          for (const track of destination.stream.getAudioTracks()) canvasStream.addTrack(track);
        } catch {
          for (const track of canvasStream.getAudioTracks()) {
            canvasStream.removeTrack(track);
            track.stop();
          }
          cleanupAudioResources();
          const mixer = latestOptsRef.current.audioMixer;
          const fallback = selectUnmutedAudioFallback(
            mixer.micMuted || mixer.micVolume <= 0 ? undefined : micAudioTracks[0],
            mixer.screenAudioMuted || mixer.screenAudioVolume <= 0 ? undefined : screenAudioTracks[0],
          );
          if (fallback) {
            canvasStream.addTrack(fallback.track.clone());
            handleError(`The audio mixer could not start. This take will keep only the unprocessed ${fallback.source}.`);
          } else if (hasBgm) {
            handleError('The audio mixer could not start. Background music will not be recorded.');
          }
        }
      }

      const hasAudio = canvasStream.getAudioTracks().length > 0;
      const selected = selectBestVideoMimeType(
        (mime) => MediaRecorder.isTypeSupported(mime),
        'mp4',
        hasAudio
      );
      activeMimeRef.current = selected;

      const options: MediaRecorderOptions = {
        videoBitsPerSecond: getRecommendedVideoBitrate(curResolution),
      };
      if (MediaRecorder.isTypeSupported(selected.mimeType)) {
        options.mimeType = selected.mimeType;
      }

      const recorder = new MediaRecorder(canvasStream, options);
      const buffer = createRecordingBuffer();
      recorder.ondataavailable = (ev) => {
        if (recorderRef.current === recorder) buffer.add(ev.data);
      };

      recorder.onstop = () => {
        if (recorderRef.current !== recorder) return;
        cleanupTimers();
        cleanupRecordingResources();
        recorderRef.current = null;
        stoppingRef.current = false;

        if (unmountedRef.current) {
          buffer.discard();
          return;
        }

        const totalDurationSec = Math.max(0.2, accumulatedMsRef.current / 1000);
        const mimeType = recorder.mimeType || activeMimeRef.current.mimeType;
        const extension: 'webm' | 'mp4' | 'mkv' = mimeType.includes('mp4')
          ? 'mp4'
          : mimeType.includes('matroska')
            ? 'mkv'
            : 'webm';
        const blob = buffer.finish(mimeType);
        if (!blob) {
          setStatus('idle');
          setElapsedSec(0);
          handleError('Nothing was recorded. Check your sources and try a slightly longer take.');
          return;
        }
        const url = URL.createObjectURL(blob);

        const width = canvas.width;
        const height = canvas.height;

        setStatus('idle');
        setElapsedSec(0);

        const createdAt = Date.now();
        handleComplete({
          id: `take-${createdAt}-${Math.random().toString(36).slice(2, 6)}`,
          blob,
          url,
          mimeType,
          extension,
          durationSec: Number(totalDurationSec.toFixed(2)),
          width,
          height,
          aspectRatio: curAspectRatio,
          resolution: curResolution,
          createdAt,
        });
      };

      recorder.onerror = () => {
        if (recorderRef.current !== recorder) return;
        buffer.discard();
        cleanupTimers();
        cleanupRecordingResources();
        recorderRef.current = null;
        stoppingRef.current = false;
        if (unmountedRef.current) return;
        setStatus('idle');
        setElapsedSec(0);
        handleError('Recording stopped unexpectedly due to an encoder error.');
      };

      recorderRef.current = recorder;
      accumulatedMsRef.current = 0;
      segmentStartMsRef.current = performance.now();
      setElapsedSec(0);

      recorder.start(250);
      setStatus('recording');

      // Immediately request an initial frame so static slides always emit keyframe data on millisecond 0
      const firstVideoTrack = canvasStream.getVideoTracks()[0] as
        | (MediaStreamTrack & { requestFrame?: () => void })
        | undefined;
      if (firstVideoTrack?.requestFrame) {
        try {
          firstVideoTrack.requestFrame();
        } catch {
          // ignore
        }
      }

      elapsedTimerRef.current = window.setInterval(() => {
        const nowMs = accumulatedMsRef.current + (performance.now() - segmentStartMsRef.current);
        setElapsedSec(nowMs / 1000);
      }, 100);
    } catch (err) {
      recorderRef.current = null;
      cleanupTimers();
      cleanupRecordingResources();
      stoppingRef.current = false;
      setStatus('idle');
      setElapsedSec(0);
      const message = err instanceof Error ? err.message : 'Unable to start MediaRecorder.';
      handleError(`Could not start recording: ${message}`);
    }
  }, [canvasRef]);

  const startRecording = useCallback(() => {
    if (status !== 'idle' || countdownTimerRef.current !== null || recorderRef.current) return;
    setStatus('countdown');
    setCountdown(3);

    let remaining = 3;
    countdownTimerRef.current = window.setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        setCountdown(remaining);
      } else {
        if (countdownTimerRef.current !== null) {
          window.clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        setCountdown(0);
        beginMediaRecorder();
      }
    }, 1000);
  }, [beginMediaRecorder, status]);

  const cancelCountdown = useCallback(() => {
    if (status !== 'countdown') return;
    cleanupTimers();
    setCountdown(0);
    setStatus('idle');
  }, [status]);

  const pauseRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || status !== 'recording') return;
    if (recorder.state === 'recording') {
      recorder.pause();
      accumulatedMsRef.current += performance.now() - segmentStartMsRef.current;
      if (elapsedTimerRef.current !== null) {
        window.clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
      setElapsedSec(accumulatedMsRef.current / 1000);
      setStatus('paused');
    }
  }, [status]);

  const resumeRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || status !== 'paused') return;
    if (recorder.state === 'paused') {
      recorder.resume();
      segmentStartMsRef.current = performance.now();
      elapsedTimerRef.current = window.setInterval(() => {
        const nowMs = accumulatedMsRef.current + (performance.now() - segmentStartMsRef.current);
        setElapsedSec(nowMs / 1000);
      }, 100);
      setStatus('recording');
    }
  }, [status]);

  const stopRecording = useCallback(() => {
    if (stoppingRef.current) return;
    const recorder = recorderRef.current;
    if (!recorder) {
      cleanupTimers();
      stoppingRef.current = false;
      setStatus('idle');
      return;
    }
    stoppingRef.current = true;
    if (status === 'recording') {
      accumulatedMsRef.current += performance.now() - segmentStartMsRef.current;
    }
    if (recorder.state === 'recording' || recorder.state === 'paused') {
      try {
        if (recorder.state === 'recording') {
          recorder.requestData();
        }
      } catch {
        // ignore browsers that disallow requestData right before stop
      }
      recorder.stop();
    } else {
      stoppingRef.current = false;
    }
  }, [status]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      cleanupTimers();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      cleanupRecordingResources();
    };
  }, []);

  return {
    status,
    countdown,
    elapsedSec,
    normalizationGainDb,
    normalizationClippingPrevented,
    startRecording,
    cancelCountdown,
    pauseRecording,
    resumeRecording,
    stopRecording,
  };
}
