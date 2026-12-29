import type { FilamentSpec, LabelDraft, OcrResultPayload, SpoolFormat } from '@shared/types';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected' | 'expired';

export type CameraIssue = 'denied' | 'unsupported' | 'not_found' | 'failed' | null;

export type FormatPreference = 'auto' | SpoolFormat;

export interface ScanEntry {
  id: string;
  time: string;
  status: 'added' | 'lookup' | 'not_found' | 'no_text' | 'unbound' | 'bound';
  scanId?: string;
  spoolIds: string[];
  addedCount: number;
  undone?: boolean;
  pendingRepeat?: string;
  replayed?: boolean;
  mounted?: boolean;
  matchReason?: OcrResultPayload['matchReason'];
  code?: string;
  spec?: FilamentSpec;
  brandName?: string;
  format?: SpoolFormat;
  netWeightG?: number;
  totalCount?: number;
  totalRemainingG?: number;
  locations?: string[];
  draft?: LabelDraft;
  message?: string;
}

export interface ConfirmSession {
  mode: 'confirm' | 'edit' | 'manual';
  scanId: string;
  draft: LabelDraft;
  secondaryHex?: string;
  initialFormat: SpoolFormat;
  initialCount: number;
  replaceSpoolIds?: string[];
  sourceEntryId?: string;
  fromLive?: boolean;
}
