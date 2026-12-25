// WebUSB & Native Android USB Host driver for RTL2832U + R820T/R820T2/R860/R828D (including RTL-SDR Blog V4)
// Matches librtlsdr & rtlsdrblog/rtl-sdr-blog register programming sequences.

import { Capacitor, registerPlugin } from '@capacitor/core';

interface USBDeviceFilter {
  vendorId?: number;
  productId?: number;
  classCode?: number;
  subclassCode?: number;
  protocolCode?: number;
  serialNumber?: string;
}

interface USBControlTransferParameters {
  requestType: 'standard' | 'class' | 'vendor';
  recipient: 'device' | 'interface' | 'endpoint' | 'other';
  request: number;
  value: number;
  index: number;
}

interface USBInTransferResult {
  data?: DataView;
  status: 'ok' | 'stall' | 'babble';
}

interface USBDevice {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string;
  readonly manufacturerName?: string;
  readonly serialNumber?: string;
  readonly configuration: unknown | null;
  readonly opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  controlTransferIn(setup: USBControlTransferParameters, length: number): Promise<USBInTransferResult>;
  controlTransferOut(setup: USBControlTransferParameters, data?: BufferSource): Promise<{ status: string }>;
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResult>;
  clearHalt(direction: 'in' | 'out', endpointNumber: number): Promise<void>;
}

interface WebUsbNavigator extends Navigator {
  usb?: {
    requestDevice(options: { filters: USBDeviceFilter[] }): Promise<USBDevice>;
    getDevices?: () => Promise<USBDevice[]>;
    addEventListener?: (type: string, listener: EventListener) => void;
    removeEventListener?: (type: string, listener: EventListener) => void;
  };
}

interface RtlUsbNativeDeviceInfo {
  deviceId: number;
  vendorId: number;
  productId: number;
  productName: string;
  manufacturerName: string;
  serialNumber: string;
  hasPermission?: boolean;
  opened?: boolean;
}

interface RtlUsbNativePlugin {
  listDevices(): Promise<{ devices: RtlUsbNativeDeviceInfo[] }>;
  openDevice(options?: { deviceId?: number }): Promise<RtlUsbNativeDeviceInfo>;
  closeDevice(): Promise<void>;
  controlTransferOut(options: {
    requestType: 'standard' | 'class' | 'vendor';
    recipient: 'device' | 'interface' | 'endpoint' | 'other';
    request: number;
    value: number;
    index: number;
    data?: string;
  }): Promise<{ status: 'ok' | 'stall'; bytesWritten: number }>;
  controlTransferIn(options: {
    requestType: 'standard' | 'class' | 'vendor';
    recipient: 'device' | 'interface' | 'endpoint' | 'other';
    request: number;
    value: number;
    index: number;
    length: number;
  }): Promise<{ status: 'ok' | 'stall'; data: string }>;
  clearHalt(options: { endpointNumber: number }): Promise<void>;
  startStream(): Promise<{ wsUrl: string }>;
  stopStream(): Promise<void>;
}

const RtlUsbNative = registerPlugin<RtlUsbNativePlugin>('RtlUsb');

function isNativeAndroidApk(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

function bufferSourceToBase64(data?: BufferSource): string {
  if (!data) return '';
  const bytes =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function base64ToDataView(b64: string): DataView {
  if (!b64) return new DataView(new ArrayBuffer(0));
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new DataView(bytes.buffer);
}

function createNativeUsbDeviceShim(info: RtlUsbNativeDeviceInfo): USBDevice {
  let openedState = true;
  return {
    vendorId: info.vendorId,
    productId: info.productId,
    productName: info.productName,
    manufacturerName: info.manufacturerName,
    serialNumber: info.serialNumber,
    configuration: { configurationValue: 1 },
    get opened() {
      return openedState;
    },
    async open() {
      openedState = true;
    },
    async close() {
      openedState = false;
      await RtlUsbNative.closeDevice();
    },
    async selectConfiguration() {},
    async claimInterface() {},
    async releaseInterface() {},
    async controlTransferIn(setup, length) {
      const res = await RtlUsbNative.controlTransferIn({
        requestType: setup.requestType,
        recipient: setup.recipient,
        request: setup.request,
        value: setup.value,
        index: setup.index,
        length,
      });
      return {
        status: res.status,
        data: base64ToDataView(res.data || ''),
      };
    },
    async controlTransferOut(setup, data) {
      const res = await RtlUsbNative.controlTransferOut({
        requestType: setup.requestType,
        recipient: setup.recipient,
        request: setup.request,
        value: setup.value,
        index: setup.index,
        data: bufferSourceToBase64(data),
      });
      return { status: res.status };
    },
    async transferIn() {
      return { status: 'stall' };
    },
    async clearHalt(_dir, ep) {
      await RtlUsbNative.clearHalt({ endpointNumber: ep });
    },
  };
}

export interface UsbRtlInfo {
  vendorId: number;
  productId: number;
  productName: string;
  manufacturerName: string;
  serialNumber: string;
  tunerType: 'R820T' | 'R828D' | 'Unknown';
  isBlogV4: boolean;
}

const RTL_XTAL = 28_800_000;
const R828D_XTAL_FREQ = 16_000_000;
const R82XX_IF_FREQ = 3_570_000;
const R82XX_CHIP_ID = 0x69;

// RTL2832U Control Blocks
const USBB = 1;
const SYSB = 2;
const IICB = 6;

// USB & SYS Registers
const USB_SYSCTL = 0x2000;
const USB_EPA_CTL = 0x2148;
const USB_EPA_MAXPKT = 0x2158;

const DEMOD_CTL = 0x3000;
const GPO = 0x3001;
const GPOE = 0x3003;
const GPD = 0x3004;
const DEMOD_CTL_1 = 0x300b;

const FIR_DEFAULT = [
  -54, -36, -41, -40, -32, -14, 14, 53,
  101, 156, 215, 273, 327, 372, 404, 421,
];

// R82XX default registers 0x05..0x1f
const R82XX_INIT_ARRAY = [
  0x83, 0x32, 0x75, // 05..07
  0xc0, 0x40, 0xd6, 0x6c, // 08..0b
  0xf5, 0x63, 0x75, 0x68, // 0c..0f
  0x6c, 0x83, 0x80, 0x00, // 10..13
  0x0f, 0x00, 0xc0, 0x30, // 14..17
  0x48, 0xcc, 0x60, 0x00, // 18..1b
  0x54, 0xae, 0x4a, 0xc0, // 1c..1f
];

interface R82xxFreqRange {
  freqMhz: number;
  openD: number;
  rfMuxPloy: number;
  tfC: number;
  xtalCap0p: number;
}

const R82XX_FREQ_RANGES: R82xxFreqRange[] = [
  { freqMhz: 0, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xdf, xtalCap0p: 0x00 },
  { freqMhz: 50, openD: 0x08, rfMuxPloy: 0x02, tfC: 0xbe, xtalCap0p: 0x00 },
  { freqMhz: 55, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x8b, xtalCap0p: 0x00 },
  { freqMhz: 60, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x78, xtalCap0p: 0x00 },
  { freqMhz: 65, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x58, xtalCap0p: 0x00 },
  { freqMhz: 70, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x38, xtalCap0p: 0x00 },
  { freqMhz: 75, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x28, xtalCap0p: 0x00 },
  { freqMhz: 80, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x1c, xtalCap0p: 0x00 },
  { freqMhz: 90, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x1c, xtalCap0p: 0x00 },
  { freqMhz: 100, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x1c, xtalCap0p: 0x00 },
  { freqMhz: 110, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x0c, xtalCap0p: 0x00 },
  { freqMhz: 120, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x0c, xtalCap0p: 0x00 },
  { freqMhz: 140, openD: 0x08, rfMuxPloy: 0x02, tfC: 0x0c, xtalCap0p: 0x00 },
  { freqMhz: 180, openD: 0x00, rfMuxPloy: 0x02, tfC: 0x0c, xtalCap0p: 0x00 },
  { freqMhz: 350, openD: 0x00, rfMuxPloy: 0x42, tfC: 0x0c, xtalCap0p: 0x00 },
];

export const R820T_GAINS_DB = [
  0.0, 0.9, 1.4, 2.7, 3.7, 7.7, 8.7, 12.5, 14.4, 15.7,
  16.6, 19.7, 20.7, 22.9, 25.4, 28.0, 29.7, 32.8, 33.8, 36.4,
  37.2, 38.6, 40.2, 42.1, 43.4, 43.9, 44.5, 48.0, 49.6,
];

const R82XX_LNA_GAIN_STEPS = [0, 9, 13, 40, 38, 13, 31, 22, 26, 31, 26, 14, 19, 5, 35, 13];
const R82XX_MIX_GAIN_STEPS = [0, 5, 10, 10, 19, 9, 10, 25, 17, 10, 8, 16, 13, 6, 3, -8];

const BITREV_LUT = [
  0x0, 0x8, 0x4, 0xc, 0x2, 0xa, 0x6, 0xe,
  0x1, 0x9, 0x5, 0xd, 0x3, 0xb, 0x7, 0xf,
];

function r82xxBitRev(byte: number): number {
  return (BITREV_LUT[byte & 0x0f] << 4) | BITREV_LUT[(byte >> 4) & 0x0f];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export const RTL_USB_FILTERS: USBDeviceFilter[] = [
  { vendorId: 0x0bda, productId: 0x2838 }, // RTL2832U / Blog V3 / Blog V4
  { vendorId: 0x0bda, productId: 0x2832 }, // RTL2832U Generic
];

export class RtlSdrWebUsbDriver {
  private device: USBDevice | null = null;
  private info: UsbRtlInfo | null = null;
  private i2cAddr = 0x34;
  private tunerXtal = RTL_XTAL;
  private v4InputBand: 'HF' | 'VHF' | 'UHF' | null = null;
  private regs = new Uint8Array(32);
  private running = false;
  private directSampling = 0;
  private sampleRate = 1_024_000;
  private centerFreq = 100_000_000;
  private gainDb = 28.0;
  private agc = false;
  private biasT = false;
  private onIqCallback: ((iq: Uint8Array) => void) | null = null;
  private onErrorCallback: ((msg: string) => void) | null = null;
  private controlQueue: Promise<unknown> = Promise.resolve();
  private pendingCenterFreqTask: Promise<void> | null = null;
  private usingNativeBridge = false;
  private nativeStreamWs: WebSocket | null = null;

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.controlQueue.then(fn, fn);
    this.controlQueue = next.catch(() => {});
    return next;
  }

  public async getPairedCount(): Promise<number> {
    if (isNativeAndroidApk()) {
      try {
        const res = await RtlUsbNative.listDevices();
        return Array.isArray(res.devices) ? res.devices.length : 0;
      } catch {
        return 0;
      }
    }
    const usb = (navigator as WebUsbNavigator).usb;
    if (!usb?.getDevices) return 0;
    try {
      const devices = await usb.getDevices();
      return devices.filter((d) =>
        RTL_USB_FILTERS.some((f) => f.vendorId === d.vendorId && (!f.productId || f.productId === d.productId))
      ).length;
    } catch {
      return 0;
    }
  }

  public isConnected(): boolean {
    return this.device !== null && this.device.opened;
  }

  public getInfo(): UsbRtlInfo | null {
    return this.info;
  }

  public async connect(): Promise<UsbRtlInfo> {
    let dev: USBDevice;
    if (isNativeAndroidApk()) {
      const nativeInfo = await RtlUsbNative.openDevice();
      dev = createNativeUsbDeviceShim(nativeInfo);
      this.usingNativeBridge = true;
    } else {
      this.usingNativeBridge = false;
      const usb = (navigator as WebUsbNavigator).usb;
      if (!usb) {
        throw new Error('WebUSB не поддерживается в этом браузере. Используйте Chrome, Edge или Android Chrome.');
      }

      try {
        dev = await usb.requestDevice({ filters: RTL_USB_FILTERS });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.toLowerCase().includes('permissions policy') || msg.toLowerCase().includes('disallowed')) {
          throw new Error(
            'WebUSB заблокирован политикой iframe. Откройте приложение в отдельной вкладке браузера (Open in new tab).'
          );
        }
        throw err;
      }

      await dev.open();
      if (dev.configuration === null) {
        await dev.selectConfiguration(1);
      }
      try {
        await dev.claimInterface(0);
      } catch {
        throw new Error(
          'Не удалось захватить USB-интерфейс (interface 0). На Linux выгрузите dvb_usb_rtl28xxu; на Windows установите WinUSB через Zadig.'
        );
      }
    }

    this.device = dev;
    this.v4InputBand = null;
    await this.initBaseband();

    const prod = dev.productName || 'RTL2832U';
    const mfg = dev.manufacturerName || 'Realtek';
    const ser = dev.serialNumber || '';
    const isBlogV4Strings =
      prod.toLowerCase().includes('v4') || mfg.toLowerCase().includes('rtlsdrblog');

    // Probe R828D @ 0x74 first (Blog V4 / R828D), then R820T/R820T2/R860 @ 0x34.
    let tunerType: UsbRtlInfo['tunerType'] = 'Unknown';
    await this.setI2cRepeater(true);
    try {
      await sleep(5);
      if (await this.r82xxProbe(0x74)) {
        this.i2cAddr = 0x74;
        tunerType = 'R828D';
      } else if (await this.r82xxProbe(0x34)) {
        this.i2cAddr = 0x34;
        tunerType = 'R820T';
      } else {
        await sleep(10);
        if (await this.r82xxProbe(0x74)) {
          this.i2cAddr = 0x74;
          tunerType = 'R828D';
        } else if (await this.r82xxProbe(0x34)) {
          this.i2cAddr = 0x34;
          tunerType = 'R820T';
        }
      }

      const isBlogV4 = tunerType === 'R828D' || isBlogV4Strings;
      this.tunerXtal =
        tunerType === 'R828D' && !isBlogV4Strings ? R828D_XTAL_FREQ : RTL_XTAL;

      this.info = {
        vendorId: dev.vendorId,
        productId: dev.productId,
        productName: prod,
        manufacturerName: mfg,
        serialNumber: ser,
        tunerType,
        isBlogV4,
      };

      if (tunerType !== 'Unknown') {
        await this.initR82xx();
      }
    } finally {
      await this.setI2cRepeater(false);
    }

    await this.setSampleRate(this.sampleRate);
    await this.setDirectSampling(this.directSampling);
    await this.setCenterFreq(this.centerFreq);
    await this.setGain(this.gainDb, this.agc);
    await this.setBiasT(this.biasT);

    return this.info!;
  }

  public async disconnect(): Promise<void> {
    this.stopStream();
    this.v4InputBand = null;
    if (this.device) {
      try {
        if (this.device.opened) {
          await this.device.releaseInterface(0);
          await this.device.close();
        }
      } catch {
        // ignore close errors
      }
      this.device = null;
      this.info = null;
    }
    this.usingNativeBridge = false;
  }

  public startStream(onIq: (iq: Uint8Array) => void, onError: (msg: string) => void): void {
    if (!this.device || !this.device.opened) return;
    this.onIqCallback = onIq;
    this.onErrorCallback = onError;
    if (this.running) return;
    this.running = true;
    if (this.usingNativeBridge) {
      void this.startNativeStreamLoop();
    } else {
      void this.readLoop();
    }
  }

  public stopStream(): void {
    this.running = false;
    if (this.nativeStreamWs) {
      try {
        this.nativeStreamWs.close();
      } catch {
        // ignore
      }
      this.nativeStreamWs = null;
    }
    if (this.usingNativeBridge) {
      void RtlUsbNative.stopStream().catch(() => {});
    }
  }

  private async startNativeStreamLoop(): Promise<void> {
    try {
      await this.resetBuffer();
      if (!this.running || !this.device?.opened) return;
      const { wsUrl } = await RtlUsbNative.startStream();
      if (!this.running) {
        void RtlUsbNative.stopStream().catch(() => {});
        return;
      }
      if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(wsUrl)) {
        throw new Error('Отклонён некорректный адрес локального USB потока');
      }
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      this.nativeStreamWs = ws;
      ws.onmessage = (ev) => {
        if (!this.running || !(ev.data instanceof ArrayBuffer)) return;
        const bytes = new Uint8Array(ev.data);
        if (bytes.length > 0) this.onIqCallback?.(bytes);
      };
      ws.onerror = () => {
        if (!this.running) return;
        this.onErrorCallback?.('Ошибка локального USB IQ потока Android');
        this.stopStream();
      };
      ws.onclose = () => {
        if (this.nativeStreamWs === ws) {
          this.nativeStreamWs = null;
        }
      };
    } catch (err) {
      if (!this.running) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.onErrorCallback?.(`USB stream error: ${msg}`);
      this.stopStream();
    }
  }

  private async readLoop(): Promise<void> {
    if (!this.device) return;
    await this.resetBuffer();

    while (this.running && this.device && this.device.opened) {
      try {
        const res = await this.device.transferIn(1, 32768);
        if (!this.running) break;
        if (res.status === 'ok' && res.data && res.data.byteLength > 0) {
          const bytes = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
          this.onIqCallback?.(bytes);
        } else if (res.status === 'stall') {
          await this.device.clearHalt('in', 1);
        }
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? err.message : String(err);
        this.onErrorCallback?.(`USB stream error: ${msg}`);
        this.running = false;
        break;
      }
    }
  }

  private async writeReg(block: number, addr: number, data: number[]): Promise<void> {
    if (!this.device) return;
    const buf = new Uint8Array(data);
    await this.device.controlTransferOut(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: addr,
        index: (block << 8) | 0x10,
      },
      buf
    );
  }

  private async readReg(block: number, addr: number, len: number): Promise<Uint8Array> {
    if (!this.device) return new Uint8Array(len);
    const res = await this.device.controlTransferIn(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: addr,
        index: block << 8,
      },
      len
    );
    if (!res.data) return new Uint8Array(len);
    return new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength);
  }

  private async writeDemodReg(page: number, addr: number, val: number, len: number): Promise<void> {
    if (!this.device) return;
    const data = len === 2 ? [(val >> 8) & 0xff, val & 0xff] : [val & 0xff];
    await this.device.controlTransferOut(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: (addr << 8) | 0x20,
        index: 0x10 | page,
      },
      new Uint8Array(data)
    );
    await this.readDemodReg(0x0a, 0x01, 1);
  }

  private async readDemodReg(page: number, addr: number, len: number): Promise<number> {
    if (!this.device) return 0;
    const res = await this.device.controlTransferIn(
      {
        requestType: 'vendor',
        recipient: 'device',
        request: 0,
        value: (addr << 8) | 0x20,
        index: page,
      },
      len
    );
    if (!res.data || res.data.byteLength < len) return 0;
    return len === 2 ? res.data.getUint16(0, false) : res.data.getUint8(0);
  }

  private async setI2cRepeater(on: boolean): Promise<void> {
    await this.writeDemodReg(1, 0x01, on ? 0x18 : 0x10, 1);
  }

  private async i2cWrite(addr: number, data: number[]): Promise<void> {
    await this.writeReg(IICB, addr, data);
  }

  private async r82xxProbe(addr: number): Promise<boolean> {
    try {
      await this.writeReg(IICB, addr, [0x00]);
      const res = await this.readReg(IICB, addr, 1);
      const raw = res[0] ?? 0;
      return raw === R82XX_CHIP_ID || r82xxBitRev(raw) === R82XX_CHIP_ID;
    } catch {
      return false;
    }
  }

  private async r82xxRead(reg: number, len: number): Promise<Uint8Array> {
    await this.writeReg(IICB, this.i2cAddr, [reg]);
    const raw = await this.readReg(IICB, this.i2cAddr, len);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = r82xxBitRev(raw[i]);
    }
    return out;
  }

  private async r82xxWrite(reg: number, data: number[]): Promise<void> {
    // Store shadow registers
    for (let i = 0; i < data.length; i++) {
      this.regs[reg + i] = data[i] & 0xff;
    }
    // RTL2832U I2C controller max message length is 8 bytes (1 reg addr + max 7 data bytes)
    let pos = 0;
    let curReg = reg;
    let remaining = data.length;
    while (remaining > 0) {
      const chunkLen = Math.min(7, remaining);
      const chunk = data.slice(pos, pos + chunkLen);
      await this.i2cWrite(this.i2cAddr, [curReg, ...chunk]);
      curReg += chunkLen;
      pos += chunkLen;
      remaining -= chunkLen;
    }
  }

  private async r82xxWriteMask(reg: number, val: number, mask: number): Promise<void> {
    const cur = this.regs[reg] & ~mask;
    const next = cur | (val & mask);
    await this.r82xxWrite(reg, [next]);
  }

  private async setGpioBit(gpio: number, val: number): Promise<void> {
    const mask = 1 << gpio;
    const gpoRes = await this.readReg(SYSB, GPO, 1);
    if (gpoRes.length < 1) return;
    const nextGpo = val ? gpoRes[0] | mask : gpoRes[0] & ~mask;
    await this.writeReg(SYSB, GPO, [nextGpo]);

    const gpdRes = await this.readReg(SYSB, GPD, 1);
    if (gpdRes.length < 1) return;
    await this.writeReg(SYSB, GPD, [gpdRes[0] & ~mask]);

    const gpoeRes = await this.readReg(SYSB, GPOE, 1);
    if (gpoeRes.length < 1) return;
    await this.writeReg(SYSB, GPOE, [gpoeRes[0] | mask]);
  }

  private async setFir(): Promise<void> {
    // Pack 8 int8 + 8 int12 coefficients into 20 bytes (matching librtlsdr rtlsdr_set_fir)
    const fir = new Uint8Array(20);
    for (let i = 0; i < 8; i++) {
      fir[i] = FIR_DEFAULT[i] & 0xff;
    }
    for (let i = 0; i < 8; i += 2) {
      const val0 = FIR_DEFAULT[8 + i];
      const val1 = FIR_DEFAULT[8 + i + 1];
      const base = 8 + (i * 3) / 2;
      fir[base] = (val0 >> 4) & 0xff;
      fir[base + 1] = ((val0 & 0x0f) << 4) | ((val1 >> 8) & 0x0f);
      fir[base + 2] = val1 & 0xff;
    }
    for (let i = 0; i < fir.length; i++) {
      await this.writeDemodReg(1, 0x1c + i, fir[i], 1);
    }
  }

  private async initBaseband(): Promise<void> {
    await this.writeReg(USBB, USB_SYSCTL, [0x09]);
    await this.writeReg(USBB, USB_EPA_MAXPKT, [0x00, 0x02]);
    await this.writeReg(USBB, USB_EPA_CTL, [0x10, 0x02]);

    await this.writeReg(SYSB, DEMOD_CTL_1, [0x22]);
    await this.writeReg(SYSB, DEMOD_CTL, [0xe8]);

    // Reset demod
    await this.writeDemodReg(1, 0x01, 0x14, 1);
    await this.writeDemodReg(1, 0x01, 0x10, 1);

    // Disable spectrum inversion & adj channel rejection
    await this.writeDemodReg(1, 0x15, 0x00, 1);
    await this.writeDemodReg(1, 0x16, 0x00, 2);

    // Clear DDC shift registers
    for (let i = 0; i < 6; i++) {
      await this.writeDemodReg(1, 0x16 + i, 0x00, 1);
    }

    // Load 20-byte packed default FIR coefficients
    await this.setFir();

    // Enable SDR mode, disable DAGC, enable zero-IF
    await this.writeDemodReg(0, 0x19, 0x05, 1);
    await this.writeDemodReg(1, 0x93, 0xf0, 1);
    await this.writeDemodReg(1, 0x94, 0x0f, 1);
    await this.writeDemodReg(1, 0x11, 0x00, 1);
    await this.writeDemodReg(1, 0x04, 0x00, 1);
    await this.writeDemodReg(0, 0x61, 0x60, 1);
    await this.writeDemodReg(0, 0x06, 0x80, 1);
    await this.writeDemodReg(1, 0xb1, 0x1b, 1);
    await this.writeDemodReg(0, 0x08, 0xcd, 1); // Enable both I and Q ADC inputs
    await this.writeDemodReg(0, 0x0d, 0x83, 1);

    await this.setIfFreq(R82XX_IF_FREQ);
    await this.resetBuffer();
  }

  private async resetBuffer(): Promise<void> {
    await this.writeReg(USBB, USB_EPA_CTL, [0x10, 0x02]);
    await this.writeReg(USBB, USB_EPA_CTL, [0x00, 0x00]);
  }

  private async setIfFreq(freqHz: number): Promise<void> {
    const ifFreq = Math.round((-freqHz * Math.pow(2, 22)) / RTL_XTAL) & 0x3fffff;
    await this.writeDemodReg(1, 0x19, (ifFreq >> 16) & 0x3f, 1);
    await this.writeDemodReg(1, 0x1a, (ifFreq >> 8) & 0xff, 1);
    await this.writeDemodReg(1, 0x1b, ifFreq & 0xff, 1);
  }

  private async initR82xx(): Promise<void> {
    await this.r82xxWrite(5, R82XX_INIT_ARRAY);

    // r82xx_init_tv_standard (BW <= 6 MHz / SDR mode: IF = 3.57 MHz)
    const filtCalLo = 56_000_000;
    const filtGain = 0x10;
    const imgR = 0x00;
    const filtQ = 0x10;
    const hpCor = 0x6b;
    const extEnable = 0x60;
    const ltAtt = 0x00;
    const fltExtWidest = 0x00;
    const polyfilCur = 0x60;

    // Init flag & xtal check
    await this.r82xxWriteMask(0x0c, 0x00, 0x0f);

    // IF filter calibration
    let filCalCode = 0;
    for (let i = 0; i < 2; i++) {
      await this.r82xxWriteMask(0x0b, hpCor, 0x60);
      await this.r82xxWriteMask(0x0f, 0x04, 0x04); // cal clock on
      await this.r82xxWriteMask(0x10, 0x00, 0x03); // xtal cap 0pF for PLL
      await this.r82xxSetPll(filtCalLo);

      await this.r82xxWriteMask(0x0b, 0x10, 0x10); // start trigger
      await sleep(2);
      await this.r82xxWriteMask(0x0b, 0x00, 0x10); // stop trigger
      await this.r82xxWriteMask(0x0f, 0x00, 0x04); // cal clock off

      const calData = await this.r82xxRead(0x00, 5);
      filCalCode = calData[4] & 0x0f;
      if (filCalCode !== 0 && filCalCode !== 0x0f) break;
    }
    if (filCalCode === 0x0f) filCalCode = 0;

    await this.r82xxWriteMask(0x0a, filtQ | filCalCode, 0x1f);
    await this.r82xxWriteMask(0x0b, hpCor, 0xef);
    await this.r82xxWriteMask(0x07, imgR, 0x80);
    await this.r82xxWriteMask(0x0f, filtGain, 0x10);
    await this.r82xxWriteMask(0x1e, extEnable, 0x60);
    await this.r82xxWriteMask(0x1f, ltAtt, 0x80);
    await this.r82xxWriteMask(0x0f, fltExtWidest, 0x80);
    await this.r82xxWriteMask(0x19, polyfilCur, 0x60);

    // r82xx_sysfreq_sel (TUNER_DIGITAL_TV)
    await this.r82xxWriteMask(0x1d, 0x00, 0x38); // LNA TOP: lowest
    await this.r82xxWriteMask(0x06, 0x00, 0x40); // PRE_DECT off
    await this.r82xxWriteMask(0x1a, 0x30, 0x30); // agc clk 250hz
    await this.r82xxWriteMask(0x1d, 0x18, 0x38); // LNA TOP = 3
    await this.r82xxWriteMask(0x1a, 0x20, 0x30); // agc clk 60hz
    await this.r82xxWriteMask(0x1e, 0x0e, 0x1f); // LNA discharge current
  }

  public async setSampleRate(rateHz: number): Promise<void> {
    if (!Number.isFinite(rateHz) || rateHz <= 0) return;
    this.sampleRate = rateHz;
    if (!this.isConnected()) return;
    return this.enqueue(async () => {
      if (!this.isConnected()) return;
      const ratio = Math.floor((RTL_XTAL * Math.pow(2, 22)) / rateHz) & 0x0ffffffc;
      await this.writeDemodReg(1, 0x9f, (ratio >> 16) & 0xffff, 2);
      await this.writeDemodReg(1, 0xa1, ratio & 0xffff, 2);
      await this.writeDemodReg(1, 0x01, 0x14, 1);
      await this.writeDemodReg(1, 0x01, 0x10, 1);
      await this.resetBuffer();
    });
  }

  public async setDirectSampling(mode: number): Promise<void> {
    const prevMode = this.directSampling;
    this.directSampling = mode;
    if (!this.isConnected()) return;
    return this.enqueue(async () => {
      if (!this.isConnected()) return;
      if (mode > 0) {
        await this.setIfFreq(0);
        await this.writeDemodReg(1, 0xb1, 0x1a, 1); // Disable Zero-IF mode
        await this.writeDemodReg(1, 0x15, 0x00, 1); // Disable spectrum inversion
        await this.writeDemodReg(0, 0x08, 0x4d, 1); // Enable single ADC input
        await this.writeDemodReg(0, 0x06, mode > 1 ? 0x90 : 0x80, 1); // Select I or Q branch
      } else {
        const isR82xx = this.info?.tunerType === 'R820T' || this.info?.tunerType === 'R828D';
        await this.setIfFreq(isR82xx ? R82XX_IF_FREQ : 0);
        await this.writeDemodReg(1, 0xb1, isR82xx ? 0x1a : 0x1b, 1); // Disable Zero-IF for R82xx Low-IF
        await this.writeDemodReg(1, 0x15, isR82xx ? 0x01 : 0x00, 1); // Enable spectrum inversion for R82xx high-side LO
        await this.writeDemodReg(0, 0x08, isR82xx ? 0x4d : 0xcd, 1); // R82xx uses In-phase ADC input only
        await this.writeDemodReg(0, 0x06, 0x80, 1); // Default ADC_I datapath
        if (prevMode > 0 && this.info?.tunerType !== 'Unknown') {
          this.v4InputBand = null;
          await this.setI2cRepeater(true);
          try {
            await this.initR82xx();
          } finally {
            await this.setI2cRepeater(false);
          }
          void this.setCenterFreq(this.centerFreq);
          void this.setGain(this.gainDb, this.agc);
        }
      }
    });
  }

  public async setBiasT(on: boolean): Promise<void> {
    this.biasT = on;
    if (!this.isConnected()) return;
    return this.enqueue(async () => {
      if (!this.isConnected()) return;
      await this.setGpioBit(0, on ? 1 : 0);
    });
  }

  public async setCenterFreq(freqHz: number): Promise<void> {
    this.centerFreq = freqHz;
    if (!this.isConnected() || this.info?.tunerType === 'Unknown') return;
    if (this.pendingCenterFreqTask) {
      return this.pendingCenterFreqTask;
    }
    const task = this.enqueue(async () => {
      this.pendingCenterFreqTask = null;
      if (!this.isConnected() || this.info?.tunerType === 'Unknown') return;

      const targetFreqHz = this.centerFreq;
      const isBlogV4 = Boolean(this.info?.isBlogV4);
      const useV4Bands = isBlogV4 && this.directSampling === 0;
      const upconvertFreq =
        useV4Bands && targetFreqHz < 28_800_000 ? targetFreqHz + 28_800_000 : targetFreqHz;
      const loFreq = upconvertFreq + R82XX_IF_FREQ;

      let gpio5Val: number | null = null;

      await this.setI2cRepeater(true);
      try {
        await this.r82xxSetMux(loFreq);
        await this.r82xxSetPll(loFreq);

        if (useV4Bands) {
          // Blog V4 open-drain notch filter switch (off when tuned inside notch band)
          const openD =
            targetFreqHz <= 2_200_000 ||
            (targetFreqHz >= 85_000_000 && targetFreqHz <= 112_000_000) ||
            (targetFreqHz >= 172_000_000 && targetFreqHz <= 242_000_000)
              ? 0x00
              : 0x08;
          await this.r82xxWriteMask(0x17, openD, 0x08);

          const band: 'HF' | 'VHF' | 'UHF' =
            targetFreqHz <= 28_800_000 ? 'HF' : targetFreqHz < 250_000_000 ? 'VHF' : 'UHF';

          // Bypass tracking filter on HF upconverter path
          if (band === 'HF') {
            await this.r82xxWriteMask(0x1a, 0x40, 0xc3);
            await this.r82xxWrite(0x1b, [0x00]);
          }

          if (band !== this.v4InputBand) {
            this.v4InputBand = band;
            const cable2In = band === 'HF' ? 0x08 : 0x00;
            await this.r82xxWriteMask(0x06, cable2In, 0x08);
            gpio5Val = cable2In ? 0 : 1;

            const cable1In = band === 'VHF' ? 0x40 : 0x00;
            await this.r82xxWriteMask(0x05, cable1In, 0x40);

            const airIn = band === 'UHF' ? 0x00 : 0x20;
            await this.r82xxWriteMask(0x05, airIn, 0x20);
          }
        }
      } finally {
        await this.setI2cRepeater(false);
      }

      if (gpio5Val !== null) {
        await this.setGpioBit(5, gpio5Val);
      }
    });
    this.pendingCenterFreqTask = task;
    return task;
  }

  private async r82xxSetMux(freqHz: number): Promise<void> {
    const freqMhz = freqHz / 1_000_000;
    let idx = 0;
    for (; idx < R82XX_FREQ_RANGES.length - 1; idx++) {
      if (freqMhz < R82XX_FREQ_RANGES[idx + 1].freqMhz) break;
    }
    const range = R82XX_FREQ_RANGES[idx];

    // Open Drain (0x17)
    await this.r82xxWriteMask(0x17, range.openD, 0x08);
    // RF Mux and Poly (0x1a)
    await this.r82xxWriteMask(0x1a, range.rfMuxPloy, 0xc3);
    // Tracking Filter Band Capacitor (0x1b)
    await this.r82xxWrite(0x1b, [range.tfC]);
    // XTAL Cap & Drive (0x10)
    await this.r82xxWriteMask(0x10, range.xtalCap0p | 0x08, 0x0b);
  }

  private async r82xxSetPll(freqHz: number): Promise<void> {
    if (!Number.isFinite(freqHz) || freqHz <= 0) return;
    const vcoMinKhz = 1_770_000;
    const vcoMaxKhz = vcoMinKhz * 2;
    const freqKhz = Math.floor((freqHz + 500) / 1000);
    const pllRef = this.tunerXtal;

    // PLL autotune = 128 kHz
    await this.r82xxWriteMask(0x1a, 0x00, 0x0c);

    // Shadow regs 0x10..0x16
    const regs = Array.from(this.regs.subarray(0x10, 0x17));
    regs[0] = (regs[0] & ~0x10) | 0x00; // refdiv2 = 0
    regs[2] = (regs[2] & ~0xe0) | 0x80; // VCO current = 100

    let mixDiv = 2;
    let divNum = 0;
    while (mixDiv <= 64) {
      const vcoKhz = freqKhz * mixDiv;
      if (vcoKhz >= vcoMinKhz && vcoKhz < vcoMaxKhz) {
        let divBuf = mixDiv;
        while (divBuf > 2) {
          divBuf >>= 1;
          divNum++;
        }
        break;
      }
      mixDiv <<= 1;
    }
    if (mixDiv > 64) return;

    const data = await this.r82xxRead(0x00, 5);
    const vcoPowerRef = this.info?.tunerType === 'R828D' || this.info?.isBlogV4 ? 1 : 2;
    const vcoFineTune = (data[4] & 0x30) >> 4;
    if (vcoFineTune > vcoPowerRef) divNum = Math.max(0, divNum - 1);
    else if (vcoFineTune < vcoPowerRef) divNum = Math.min(7, divNum + 1);

    regs[0] = (regs[0] & ~0xe0) | ((divNum << 5) & 0xe0);

    const vcoFreq = freqHz * mixDiv;
    const nint = Math.floor(vcoFreq / (2 * pllRef));
    const vcoFra = vcoFreq - 2 * pllRef * nint;
    const sdm = Math.floor((vcoFra * 65536 + pllRef) / (2 * pllRef)) & 0xffff;

    const ni = Math.max(0, Math.floor((nint - 13) / 4));
    const si = Math.max(0, nint - 4 * ni - 13);

    regs[4] = (ni + (si << 6)) & 0xff; // 0x14
    regs[2] = (regs[2] & ~0x08) | (sdm === 0 ? 0x08 : 0x00); // 0x12 pw_sdm
    regs[5] = sdm & 0xff; // 0x15 SDM low byte
    regs[6] = (sdm >> 8) & 0xff; // 0x16 SDM high byte

    await this.r82xxWrite(0x10, regs);

    for (let i = 0; i < 2; i++) {
      await sleep(2);
      const lockData = await this.r82xxRead(0x00, 3);
      if (lockData[2] & 0x40) break;
      if (i === 0) {
        // Increase VCO current and retry lock
        await this.r82xxWriteMask(0x12, 0x60, 0xe0);
      }
    }

    // PLL autotune = 8 kHz
    await this.r82xxWriteMask(0x1a, 0x08, 0x08);
  }

  public async setGain(gainDb: number, agc: boolean): Promise<void> {
    this.gainDb = gainDb;
    this.agc = agc;
    if (!this.isConnected() || this.info?.tunerType === 'Unknown') return;
    return this.enqueue(async () => {
      if (!this.isConnected() || this.info?.tunerType === 'Unknown') return;
      await this.setI2cRepeater(true);
      try {
        if (agc) {
          await this.r82xxWriteMask(0x05, 0x00, 0x10); // LNA auto
          await this.r82xxWriteMask(0x07, 0x10, 0x10); // Mixer auto
          await this.r82xxWriteMask(0x0c, 0x0b, 0x9f); // VGA fixed mid
        } else {
          await this.r82xxWriteMask(0x05, 0x10, 0x10); // LNA manual
          await this.r82xxWriteMask(0x07, 0x00, 0x10); // Mixer manual
          await this.r82xxWriteMask(0x0c, 0x08, 0x9f); // Fixed VGA gain (16.3 dB)

          const targetTenths = Math.round(gainDb * 10);
          let lnaIdx = 0;
          let mixIdx = 0;
          let total = 0;

          for (let i = 0; i < 15; i++) {
            if (total >= targetTenths) break;
            lnaIdx++;
            total += R82XX_LNA_GAIN_STEPS[lnaIdx];
            if (total >= targetTenths) break;
            mixIdx++;
            total += R82XX_MIX_GAIN_STEPS[mixIdx];
          }
          await this.r82xxWriteMask(0x05, lnaIdx, 0x0f);
          await this.r82xxWriteMask(0x07, mixIdx, 0x0f);
        }
      } finally {
        await this.setI2cRepeater(false);
      }
    });
  }
}

/**
 * Optional rtl_tcp over WebSocket bridge client (e.g. websockify localhost:1235 localhost:1234)
 */
export class RtlTcpWebSocketClient {
  private ws: WebSocket | null = null;

  public connect(
    url: string,
    onOpen: () => void,
    onIq: (iq: Uint8Array) => void,
    onError: (msg: string) => void
  ): void {
    this.disconnect();
    const trimmed = url.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      onError('Некорректный адрес RTL-TCP. Используйте формат ws://host:port или wss://host:port');
      return;
    }
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      onError('Разрешены только протоколы ws:// и wss:// для RTL-TCP');
      return;
    }
    try {
      const ws = new WebSocket(parsed.toString());
      ws.binaryType = 'arraybuffer';
      let headerSkipped = false;

      ws.onopen = () => {
        headerSkipped = false;
        onOpen();
      };
      ws.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        let bytes = new Uint8Array(ev.data);
        if (!headerSkipped && bytes.length >= 12) {
          // Check "RTL0" 12-byte rtl_tcp header
          if (bytes[0] === 0x52 && bytes[1] === 0x54 && bytes[2] === 0x4c && bytes[3] === 0x30) {
            bytes = bytes.subarray(12);
          }
          headerSkipped = true;
        }
        if (bytes.length > 0) onIq(bytes);
      };
      ws.onerror = () => {
        onError(`Не удалось подключиться к ${parsed.host}`);
      };
      ws.onclose = () => {
        this.ws = null;
      };
      this.ws = ws;
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  }

  public sendCommand(cmd: number, param: number): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !Number.isFinite(param)) return;
    const buf = new ArrayBuffer(5);
    const view = new DataView(buf);
    view.setUint8(0, cmd & 0xff);
    view.setUint32(1, Math.max(0, Math.min(0xffffffff, Math.round(param))), false);
    this.ws.send(buf);
  }

  public disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}

export const rtlUsbDriver = new RtlSdrWebUsbDriver();
export const rtlTcpClient = new RtlTcpWebSocketClient();
