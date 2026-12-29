import type { ScanMode, SpoolFormat } from '@shared/types';
import type { ScanEntry } from './types';
import { scanEpoch, setScanEpoch } from './api';

type Update =
  | { type: 'connected' | 'mode_sync'; epoch: string; mode: ScanMode; defaultScanFormat: SpoolFormat }
  | { type: 'placement_changed' | 'catalog_changed' }
  | { type: 'error'; message: string }
  | ({ type: 'scan_result' } & Pick<
      ScanEntry,
      | 'status'
      | 'scanId'
      | 'code'
      | 'spoolIds'
      | 'spec'
      | 'brandName'
      | 'format'
      | 'totalCount'
      | 'totalRemainingG'
      | 'locations'
    >);

interface Events {
  onExpired: () => void;
  onDisconnected: () => void;
  onUpdate: (message: Update, modeChanged: boolean) => void;
}

/** 连接的生命周期和当前可写的模式版本分开。断线禁写，握手后再恢复。 */
export class CompanionConnection {
  private socket?: WebSocket;
  private reconnect?: ReturnType<typeof setTimeout>;
  private handshake?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private previousEpoch = '';
  constructor(
    private readonly token: string,
    private readonly open = () => new WebSocket('wss://' + window.location.host + '/ws'),
  ) {}

  close() {
    clearTimeout(this.reconnect);
    clearTimeout(this.handshake);
    setScanEpoch('');
    const ws = this.socket;
    this.socket = undefined;
    ws?.close();
  }

  setMode(mode: ScanMode) {
    const ws = this.socket;
    if (!ws || ws.readyState !== ws.OPEN || !scanEpoch()) return false;
    ws.send(JSON.stringify({ type: 'set_mode', mode, epoch: scanEpoch() }));
    return true;
  }

  connect(events: Events) {
    this.close();
    if (!this.token) {
      events.onExpired();
      return;
    }
    const ws = this.open();
    this.socket = ws;
    this.handshake = setTimeout(() => {
      if (this.socket === ws) ws.close();
    }, 12000);
    ws.onopen = () => {
      if (this.socket === ws) ws.send(JSON.stringify({ type: 'authenticate', token: this.token }));
    };
    ws.onerror = () => {
      if (this.socket === ws) ws.close();
    };
    ws.onclose = (ev) => {
      if (ws !== this.socket) return;
      this.socket = undefined;
      clearTimeout(this.handshake);
      setScanEpoch('');
      if (ev.code === 4001) {
        events.onExpired();
        return;
      }
      const delay = Math.min(4500, 1500 + this.attempt * 800);
      this.attempt++;
      this.reconnect = setTimeout(() => this.connect(events), delay);
      events.onDisconnected();
    };
    let ready = false;
    ws.onmessage = (ev) => {
      if (ws !== this.socket) return;
      let msg: Update;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || (!ready && msg.type !== 'connected')) return;
      let changed = false;
      if (msg.type === 'connected' || msg.type === 'mode_sync') {
        if (typeof msg.epoch !== 'string' || !msg.epoch || !['add', 'lookup'].includes(msg.mode)) return;
        if (msg.type === 'connected') {
          if (ready) return;
          ready = true;
          clearTimeout(this.handshake);
          this.attempt = 0;
        }
        changed = !!this.previousEpoch && msg.epoch !== this.previousEpoch;
        this.previousEpoch = msg.epoch;
        setScanEpoch(msg.epoch);
      }
      events.onUpdate(msg, changed);
    };
  }
}
