/**
 * SDD contract: ASR worker protocol (main thread <-> worker_threads).
 * Frozen interface so the engine is swappable (turbo now, faster-whisper /
 * WebGPU later). Do not add engine-specific fields here.
 */

import type { AsrStreamMode, LocalCorrectionMode, SegmentCloseReason } from '../../shared/protocol';

/** re-exported so the worker and the host can share one vocabulary */
export type { SegmentCloseReason };

export interface WorkerInit {
  type: 'init';
  /** 'local' = Whisper turbo on-device; 'cloud' = OpenAI-compatible ASR API; 'cloud-realtime' = WebSocket streaming ASR */
  backend: 'local' | 'cloud' | 'cloud-realtime';
  modelsDir: string;
  modelId: string;
  /** ONNX Runtime execution providers, in preference order */
  ep: ('dml' | 'cpu')[];
  language: 'auto' | string;
  /** cloud ASR provider (required when backend === 'cloud' | 'cloud-realtime') */
  cloud?: { baseUrl: string; model: string; apiKey: string };
  /** upgrade P1: dual-engine strategy — moonshine-tiny as the English fast lane */
  strategy?: { mode: 'accuracy' | 'balanced' | 'latency'; moonshine: boolean; remoteHost?: string };
  /**
   * P1-1 domain terms (shared/glossary.ts). `contextText` is already packed to
   * the service's ≤5×400-char rule; `hotwords` is only ever sent to a local
   * sidecar. Absent = no term list, which is the pre-P1-1 behaviour.
   */
  glossary?: { terms?: string[]; contextText?: string; hotwords?: string[] };
  /**
   * P0-2 streaming session lifecycle. Absent/`per-utterance` = the status quo
   * (local VAD closes the session on every line); `persistent` keeps one WS
   * open and lets the service endpoint sentences.
   */
  streamMode?: AsrStreamMode;
  /**
   * P1-2 local pinyin correction against `glossary.terms`. Absent = `off`,
   * which is the pre-P1-2 behaviour; `dry-run` logs only.
   */
  localCorrection?: LocalCorrectionMode;
}

export interface WorkerPcm {
  type: 'pcm';
  /** 16 kHz mono float32 PCM frame (transferred) */
  pcm: Float32Array;
  /** Date.now() at capture of the frame's last sample */
  captureTs: number;
  /** which channel this audio belongs to */
  channel: 'them' | 'me';
}

export interface WorkerConfig {
  type: 'config';
  language?: 'auto' | string;
}

/** Force-close any open speech segment (capture stop / user request). */
export interface WorkerFlush {
  type: 'flush';
}

export interface WorkerShutdown {
  type: 'shutdown';
}

export type WorkerInMessage = WorkerInit | WorkerPcm | WorkerConfig | WorkerFlush | WorkerShutdown;

// ---- worker -> main ----

export interface WorkerReady {
  type: 'ready';
  loadMs: number;
  warmMs: number;
  ep: string;
  gpuSuspect: boolean;
}

export interface WorkerSegment {
  type: 'segment';
  id: number;
  text: string;
  lang?: string;
  speaker: 'them' | 'me';
  audioMs: number;
  /** why the local VAD closed this segment (see shared/protocol SegmentCloseReason) */
  reason?: SegmentCloseReason;
  speechStartTs: number;
  speechEndTs: number;
  vadCloseTs: number;
  inferStartTs: number;
  inferEndTs: number;
}

export interface WorkerPartial {
  type: 'partial';
  speaker: 'them' | 'me';
  text: string;
}

export interface WorkerStatus {
  type: 'status';
  state: 'listening' | 'speech' | 'transcribing';
  queuedSegments: number;
}

export interface WorkerError {
  type: 'error';
  message: string;
  fatal: boolean;
}

export type WorkerOutMessage =
  | WorkerReady
  | WorkerSegment
  | WorkerPartial
  | WorkerStatus
  | WorkerError;
