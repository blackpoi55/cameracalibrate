"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Swal from "sweetalert2";
import {
  applyCameraAdjustmentsToCanvas,
  buildCameraCropClip,
  buildCameraFilterString,
  CAMERA_SLIDERS,
  CameraColorFilterDefs,
  DEFAULT_CAMERA_VALUES,
  getCameraColorFilterParams,
  isRecord,
  normalizeCameraPresetValues,
  toNumber,
  type CameraPresetValues,
} from "./camera-adjust";
import styles from "./page.module.css";

declare global {
  interface Window {
    showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<FileSystemDirectoryHandle>;
  }

  interface FileSystemHandle {
    queryPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
    requestPermission?: (descriptor?: { mode?: "read" | "readwrite" }) => Promise<PermissionState>;
  }
}

type CameraPreset = {
  id: string;
  name: string;
  serialNumber: string;
  description: string;
  values: CameraPresetValues;
  updatedAt: string;
};

type CaptureRecord = {
  id: string;
  fileName: string;
  metadataFileName: string;
  capturedAt: string;
  cameraLabel: string;
  presetId: string | null;
  presetName: string;
  serialNumber: string;
  description: string;
  values: CameraPresetValues;
  width: number;
  height: number;
};

type CaptureResult =
  | { ok: true; fileName: string; capture: PersistCaptureJob }
  | { ok: false; message: string };

type PersistCaptureJob = {
  blob: Blob;
  record: CaptureRecord;
};

const HANDLE_STORAGE_KEY = "demointraview-storage-handle";
const LABEL_STORAGE_KEY = "demointraview-storage-label";
const IDB_DB = "demointraview-db";
const IDB_STORE = "kv";

const DEFAULT_VALUES: CameraPresetValues = { ...DEFAULT_CAMERA_VALUES };

const SEED_PRESETS: CameraPreset[] = [
  {
    id: "preset-default",
    name: "Default",
    serialNumber: "000000",
    description: "Preset กลางที่ใช้ค่า adjust ชุดเดียวกับโปรเจคต้นทาง",
    values: { ...DEFAULT_CAMERA_VALUES },
    updatedAt: new Date().toISOString(),
  },
  {
    id: "preset-soft-light",
    name: "Soft Light",
    serialNumber: "NB-2401",
    description: "ลด contrast ลงเล็กน้อยและ crop เข้ามาแบบ soft light",
    values: {
      brightness: 110,
      contrast: 90,
      saturation: 95,
      sharpness: 40,
      temperature: 100,
      whiteBalance: 100,
      red: 100,
      green: 100,
      blue: 100,
      gamma: 100,
      cropLeft: 4,
      cropRight: 4,
      cropTop: 2,
      cropBottom: 2,
    },
    updatedAt: new Date().toISOString(),
  },
  {
    id: "preset-document",
    name: "Document",
    serialNumber: "DOC-100",
    description: "ดึง contrast และ sharpness เพื่อใช้กับงานเอกสารหรือรายละเอียดสูง",
    values: {
      brightness: 98,
      contrast: 124,
      saturation: 82,
      sharpness: 68,
      temperature: 100,
      whiteBalance: 100,
      red: 100,
      green: 100,
      blue: 100,
      gamma: 96,
      cropLeft: 0,
      cropRight: 0,
      cropTop: 0,
      cropBottom: 0,
    },
    updatedAt: new Date().toISOString(),
  },
];

function cloneValues(values: CameraPresetValues): CameraPresetValues {
  return { ...values };
}

function buildId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function toText(value: unknown, fallback = "") {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  return fallback;
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("th-TH", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function sortCaptures(records: CaptureRecord[]) {
  return [...records].sort((left, right) => right.capturedAt.localeCompare(left.capturedAt));
}

function fileStamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

async function listVideoInputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((device) => device.kind === "videoinput");
}

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function normalizePreset(raw: unknown, index: number): CameraPreset {
  const record = isRecord(raw) ? raw : {};
  const valuesSource =
    isRecord(record.values) ? record.values : isRecord(record.setting) ? record.setting : record;

  return {
    id: toText(record.id, `preset-${index + 1}`),
    name: toText(record.name, `Preset ${index + 1}`),
    serialNumber: toText(record.serialNumber ?? record.serial_number ?? record.sn),
    description: toText(record.description ?? record.desc),
    values: normalizeCameraPresetValues(valuesSource),
    updatedAt: toText(record.updatedAt ?? record.updated_at, new Date().toISOString()),
  };
}

function normalizeCapture(raw: unknown): CaptureRecord | null {
  const record = isRecord(raw) ? raw : null;
  if (!record) return null;

  return {
    id: toText(record.id, buildId("capture")),
    fileName: toText(record.fileName ?? record.file_name),
    metadataFileName: toText(record.metadataFileName ?? record.metadata_file_name),
    capturedAt: toText(record.capturedAt ?? record.captured_at, new Date().toISOString()),
    cameraLabel: toText(record.cameraLabel ?? record.camera_label, "Default Camera"),
    presetId: toText(record.presetId ?? record.preset_id) || null,
    presetName: toText(record.presetName ?? record.preset_name, "Untitled preset"),
    serialNumber: toText(record.serialNumber ?? record.serial_number),
    description: toText(record.description),
    values: normalizeCameraPresetValues(record.values),
    width: toNumber(record.width, 1280),
    height: toNumber(record.height, 720),
  };
}

function normalizePresetList(raw: unknown): CameraPreset[] {
  const rows = Array.isArray(raw) ? raw : [];
  const normalized = rows.map(normalizePreset).filter((item) => item.name);
  return normalized.length ? normalized : SEED_PRESETS;
}

function normalizeCaptureList(raw: unknown): CaptureRecord[] {
  const rows = Array.isArray(raw) ? raw : [];
  return sortCaptures(rows.map(normalizeCapture).filter(Boolean) as CaptureRecord[]);
}

function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function idbSet<T>(key: string, value: T) {
  const db = await idbOpen();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readwrite");
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await idbOpen();
  const value = await new Promise<T | null>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, "readonly");
    const request = tx.objectStore(IDB_STORE).get(key);
    request.onsuccess = () => resolve((request.result as T | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return value;
}

async function readJsonFile<T>(
  directory: FileSystemDirectoryHandle,
  fileName: string,
  fallback: T
): Promise<T> {
  try {
    const fileHandle = await directory.getFileHandle(fileName);
    const file = await fileHandle.getFile();
    const raw = await file.text();
    return raw.trim() ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJsonFile(directory: FileSystemDirectoryHandle, fileName: string, data: unknown) {
  const fileHandle = await directory.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();
}

async function writeBlobFile(directory: FileSystemDirectoryHandle, fileName: string, data: Blob) {
  const fileHandle = await directory.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(data);
  await writable.close();
}

async function ensureStorageShape(directory: FileSystemDirectoryHandle) {
  await directory.getDirectoryHandle("captures", { create: true });
  await directory.getDirectoryHandle("meta", { create: true });

  const presets = await readJsonFile<unknown[]>(directory, "presets.json", []);
  const normalizedPresets = normalizePresetList(presets);
  await writeJsonFile(directory, "presets.json", normalizedPresets);

  const manifest = await readJsonFile<unknown[]>(directory, "manifest.json", []);
  const normalizedManifest = normalizeCaptureList(manifest);
  await writeJsonFile(directory, "manifest.json", normalizedManifest);
}

async function canUseDirectory(directory: FileSystemDirectoryHandle) {
  const mode = { mode: "readwrite" as const };
  if (!directory.queryPermission) return false;
  const state = await directory.queryPermission(mode);
  return state === "granted";
}

function Slider({
  label,
  value,
  min,
  max,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className={styles.sliderField}>
      <div className={styles.sliderHeader}>
        <span>{label}</span>
        <span>
          {value}
          {suffix}
        </span>
      </div>
      <div className={styles.sliderRow}>
        <input
          type="range"
          min={min}
          max={max}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <input
          className={styles.sliderNumber}
          type="number"
          min={min}
          max={max}
          value={value}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isNaN(next)) return;
            onChange(clamp(next, min, max));
          }}
        />
      </div>
    </label>
  );
}

function shouldIgnoreCaptureShortcut(target: EventTarget | null) {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  if (element.closest(".swal2-container,[role='dialog'],[aria-modal='true']")) return true;
  return element.isContentEditable;
}

function countPendingCaptures(captureQueueCount: number, persistQueueCount: number) {
  return captureQueueCount + persistQueueCount;
}

type ImageStats = {
  r: number;
  g: number;
  b: number;
  luma: number;
  contrast: number;
  saturation: number;
};

type PixelSample = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

const clampPresetValue = (value: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, value)));

const safeRatio = (target: number, source: number, floor = 1) => target / Math.max(floor, source);

const samplePixels = (source: CanvasImageSource, sourceW: number, sourceH: number): PixelSample => {
  const maxSide = 180;
  const scale = Math.min(1, maxSide / Math.max(sourceW, sourceH));
  const width = Math.max(1, Math.round(sourceW * scale));
  const height = Math.max(1, Math.round(sourceH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Cannot read image data.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return { data: ctx.getImageData(0, 0, width, height).data, width, height };
};

const clampChannel = (value: number) => Math.min(255, Math.max(0, value));

const transformPixel = (r: number, g: number, b: number, values: CameraPresetValues) => {
  const { redSlope, greenSlope, blueSlope, gammaExponent } = getCameraColorFilterParams(values);
  let nr = Math.pow(Math.min(1, Math.max(0, (r / 255) * redSlope)), gammaExponent) * 255;
  let ng = Math.pow(Math.min(1, Math.max(0, (g / 255) * greenSlope)), gammaExponent) * 255;
  let nb = Math.pow(Math.min(1, Math.max(0, (b / 255) * blueSlope)), gammaExponent) * 255;

  const brightness = Math.max(0, values.brightness) / 100;
  nr *= brightness;
  ng *= brightness;
  nb *= brightness;

  const contrast = Math.max(0, values.contrast) / 100;
  nr = (nr - 128) * contrast + 128;
  ng = (ng - 128) * contrast + 128;
  nb = (nb - 128) * contrast + 128;

  const saturation = Math.max(0, values.saturation) / 100;
  const sr = (0.213 + 0.787 * saturation) * nr + (0.715 - 0.715 * saturation) * ng + (0.072 - 0.072 * saturation) * nb;
  const sg = (0.213 - 0.213 * saturation) * nr + (0.715 + 0.285 * saturation) * ng + (0.072 - 0.072 * saturation) * nb;
  const sb = (0.213 - 0.213 * saturation) * nr + (0.715 - 0.715 * saturation) * ng + (0.072 + 0.928 * saturation) * nb;

  return [clampChannel(sr), clampChannel(sg), clampChannel(sb)] as const;
};

const statsFromPixels = (sample: PixelSample, values?: CameraPresetValues): ImageStats => {
  const { data } = sample;
  const count = Math.max(1, data.length / 4);
  let r = 0;
  let g = 0;
  let b = 0;
  let luma = 0;
  let lumaSq = 0;
  let saturation = 0;

  for (let i = 0; i < data.length; i += 4) {
    const pixel = values
      ? transformPixel(data[i], data[i + 1], data[i + 2], values)
      : ([data[i], data[i + 1], data[i + 2]] as const);
    const pr = pixel[0];
    const pg = pixel[1];
    const pb = pixel[2];
    const y = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
    const max = Math.max(pr, pg, pb);
    const min = Math.min(pr, pg, pb);
    r += pr;
    g += pg;
    b += pb;
    luma += y;
    lumaSq += y * y;
    saturation += max === 0 ? 0 : (max - min) / max;
  }

  r /= count;
  g /= count;
  b /= count;
  luma /= count;
  saturation = (saturation / count) * 100;
  const variance = Math.max(0, lumaSq / count - luma * luma);
  return { r, g, b, luma, contrast: Math.sqrt(variance), saturation };
};

const calibrationScore = (target: ImageStats, actual: ImageStats) => {
  const channelScore =
    Math.abs(target.r - actual.r) / 255 +
    Math.abs(target.g - actual.g) / 255 +
    Math.abs(target.b - actual.b) / 255;
  return (
    (Math.abs(target.luma - actual.luma) / 255) * 2.2 +
    (Math.abs(target.contrast - actual.contrast) / 128) * 1.6 +
    (Math.abs(target.saturation - actual.saturation) / 100) * 1.4 +
    channelScore * 1.8
  );
};

const transformedPixelLoss = (targetSample: PixelSample, liveSample: PixelSample, values: CameraPresetValues) => {
  if (targetSample.width !== liveSample.width || targetSample.height !== liveSample.height) return 0;
  const target = targetSample.data;
  const live = liveSample.data;
  const count = Math.max(1, Math.min(target.length, live.length) / 4);
  let total = 0;

  for (let i = 0; i < target.length && i < live.length; i += 4) {
    const [r, g, b] = transformPixel(live[i], live[i + 1], live[i + 2], values);
    total += Math.abs(target[i] - r) + Math.abs(target[i + 1] - g) + Math.abs(target[i + 2] - b);
  }

  return total / (count * 3 * 255);
};

const calibrationCandidateScore = (
  targetStats: ImageStats,
  referenceSample: PixelSample,
  liveSample: PixelSample,
  values: CameraPresetValues
) => {
  const statsScore = calibrationScore(targetStats, statsFromPixels(liveSample, values));
  const pixelScore = transformedPixelLoss(referenceSample, liveSample, values);
  return statsScore + pixelScore * 2.8;
};

const calibratePresetValues = (
  referenceSample: PixelSample,
  liveSample: PixelSample,
  current: CameraPresetValues
): Partial<CameraPresetValues> => {
  const target = statsFromPixels(referenceSample);
  const live = statsFromPixels(liveSample);
  const rawLuma = Math.max(1, live.luma);
  const refLuma = Math.max(1, target.luma);
  const base: CameraPresetValues = {
    ...current,
    brightness: clampPresetValue(safeRatio(target.luma, live.luma) * 100, 0, 200),
    contrast: clampPresetValue(safeRatio(target.contrast, live.contrast) * 100, 50, 200),
    saturation: clampPresetValue(safeRatio(target.saturation, live.saturation) * 100, 50, 200),
    temperature: 100,
    whiteBalance: 100,
    red: clampPresetValue(safeRatio(target.r / refLuma, live.r / rawLuma, 0.001) * 100, 0, 200),
    green: clampPresetValue(safeRatio(target.g / refLuma, live.g / rawLuma, 0.001) * 100, 0, 200),
    blue: clampPresetValue(safeRatio(target.b / refLuma, live.b / rawLuma, 0.001) * 100, 0, 200),
    gamma: 100,
  };

  const bounds: Record<keyof CameraPresetValues, [number, number]> = {
    brightness: [0, 200],
    contrast: [50, 200],
    saturation: [50, 200],
    sharpness: [0, 100],
    temperature: [100, 100],
    whiteBalance: [100, 100],
    red: [0, 200],
    green: [0, 200],
    blue: [0, 200],
    gamma: [50, 180],
    cropLeft: [current.cropLeft, current.cropLeft],
    cropRight: [current.cropRight, current.cropRight],
    cropTop: [current.cropTop, current.cropTop],
    cropBottom: [current.cropBottom, current.cropBottom],
  };
  const keys: Array<keyof CameraPresetValues> = ["brightness", "contrast", "saturation", "red", "green", "blue", "gamma"];
  const steps = [25, 12, 6, 3, 1];
  let best = base;
  let bestScore = calibrationCandidateScore(target, referenceSample, liveSample, best);

  for (const step of steps) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const key of keys) {
        for (const direction of [-1, 1]) {
          const [min, max] = bounds[key];
          const candidate = {
            ...best,
            [key]: clampPresetValue(best[key] + direction * step, min, max),
          };
          if (candidate[key] === best[key]) continue;
          const score = calibrationCandidateScore(target, referenceSample, liveSample, candidate);
          if (score + 0.0001 < bestScore) {
            best = candidate;
            bestScore = score;
            improved = true;
          }
        }
      }
    }
  }

  return {
    brightness: best.brightness,
    contrast: best.contrast,
    saturation: best.saturation,
    temperature: best.temperature,
    whiteBalance: best.whiteBalance,
    red: best.red,
    green: best.green,
    blue: best.blue,
    gamma: best.gamma,
  };
};

const loadImageElement = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Cannot load reference image."));
    image.src = url;
  });

export default function Home() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [storageHandle, setStorageHandle] = useState<FileSystemDirectoryHandle | null>(null);
  const [storageLabel, setStorageLabel] = useState("");
  const [storageMessage, setStorageMessage] = useState("ยังไม่ได้เลือกปลายทางบันทึก");
  const [storageBusy, setStorageBusy] = useState(false);

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraMessage, setCameraMessage] = useState("เชื่อมต่อกล้องเพื่อเริ่ม preview");
  const [liveResolution, setLiveResolution] = useState("ยังไม่เริ่มกล้อง");

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(SEED_PRESETS[0]?.id ?? null);
  const [presetName, setPresetName] = useState(SEED_PRESETS[0]?.name ?? "");
  const [serialNumber, setSerialNumber] = useState(SEED_PRESETS[0]?.serialNumber ?? "");
  const [description, setDescription] = useState(SEED_PRESETS[0]?.description ?? "");
  const [values, setValues] = useState<CameraPresetValues>(cloneValues(SEED_PRESETS[0]?.values ?? DEFAULT_VALUES));

  const [captures, setCaptures] = useState<CaptureRecord[]>([]);
  const [selectedCaptureId, setSelectedCaptureId] = useState<string | null>(null);
  const [selectedCaptureUrl, setSelectedCaptureUrl] = useState<string | null>(null);
  const [capturePreviewUrls, setCapturePreviewUrls] = useState<Record<string, string>>({});
  const [captureMessage, setCaptureMessage] = useState("ภาพที่ถ่ายจะถูกเก็บเป็น PNG พร้อมไฟล์ JSON ของ preset");
  const [captureBusy, setCaptureBusy] = useState(false);
  const [persistBusy, setPersistBusy] = useState(false);
  const [pendingCaptureCount, setPendingCaptureCount] = useState(0);
  const [referenceImageUrl, setReferenceImageUrl] = useState<string | null>(null);
  const [calibrationStatus, setCalibrationStatus] = useState<string | null>(null);
  const [calibrating, setCalibrating] = useState(false);

  const capturesRef = useRef<CaptureRecord[]>([]);
  const captureQueueRef = useRef(0);
  const persistQueueRef = useRef<PersistCaptureJob[]>([]);
  const processingCaptureQueueRef = useRef(false);
  const processingPersistQueueRef = useRef(false);
  const queueCaptureRequestRef = useRef<() => void>(() => {});
  const selectedCapture = captures.find((item) => item.id === selectedCaptureId) ?? null;
  const previewFilter = useMemo(
    () =>
      buildCameraFilterString({
        brightness: values.brightness,
        contrast: values.contrast,
        saturation: values.saturation,
        temperature: values.temperature,
        whiteBalance: values.whiteBalance,
        red: values.red,
        green: values.green,
        blue: values.blue,
        gamma: values.gamma,
      }),
    [values]
  );
  const previewCropClip = useMemo(
    () =>
      buildCameraCropClip({
        cropLeft: values.cropLeft,
        cropRight: values.cropRight,
        cropTop: values.cropTop,
        cropBottom: values.cropBottom,
      }),
    [values]
  );

  const replaceSelectedCaptureUrl = useCallback((nextUrl: string | null) => {
    setSelectedCaptureUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return nextUrl;
    });
  }, []);

  const syncPresetForm = useCallback((preset: CameraPreset | null) => {
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setPresetName(preset.name);
    setSerialNumber(preset.serialNumber);
    setDescription(preset.description);
    setValues(cloneValues(preset.values));
  }, []);

  const hydrateStorage = useCallback(
    async (directory: FileSystemDirectoryHandle, label: string) => {
      setStorageBusy(true);
      try {
        await ensureStorageShape(directory);

        const rawPresets = await readJsonFile<unknown[]>(directory, "presets.json", SEED_PRESETS);
        const rawCaptures = await readJsonFile<unknown[]>(directory, "manifest.json", []);
        const nextPresets = normalizePresetList(rawPresets);
        const nextCaptures = normalizeCaptureList(rawCaptures);
        const presetToLoad =
          nextPresets.find((preset) => preset.id === selectedPresetId) ?? nextPresets[0] ?? SEED_PRESETS[0];

        setStorageHandle(directory);
        setStorageLabel(label);
        setStorageMessage(`พร้อมบันทึกลง ${label}`);
        syncPresetForm(presetToLoad);
        capturesRef.current = nextCaptures;
        setCaptures(nextCaptures);
        replaceSelectedCaptureUrl(null);
        setSelectedCaptureId(nextCaptures[0]?.id ?? null);
      } catch {
        setStorageMessage("เปิดโฟลเดอร์เดิมไม่สำเร็จ กรุณาเลือกปลายทางใหม่อีกครั้ง");
      } finally {
        setStorageBusy(false);
      }
    },
    [replaceSelectedCaptureUrl, selectedPresetId, syncPresetForm]
  );

  async function refreshStorage() {
    if (!storageHandle) return;
    await hydrateStorage(storageHandle, storageLabel || storageHandle.name);
  }

  async function connectStorage() {
    if (!window.showDirectoryPicker) {
      setStorageMessage("เบราว์เซอร์นี้ไม่รองรับการเลือกโฟลเดอร์ ใช้ Chrome หรือ Edge บน localhost");
      return;
    }

    setStorageBusy(true);
    try {
      const parentDirectory = await window.showDirectoryPicker({ mode: "readwrite" });
      const demoCaptureDirectory = await parentDirectory.getDirectoryHandle("democapture", {
        create: true,
      });
      const label = `${parentDirectory.name}/democapture`;

      await idbSet(HANDLE_STORAGE_KEY, demoCaptureDirectory);
      await idbSet(LABEL_STORAGE_KEY, label);
      await hydrateStorage(demoCaptureDirectory, label);
    } catch (error) {
      if ((error as Error).name !== "AbortError") {
        setStorageMessage("ไม่สามารถเชื่อมต่อโฟลเดอร์ปลายทางได้");
      }
    } finally {
      setStorageBusy(false);
    }
  }

  const refreshDevices = useCallback(async () => {
    try {
      const nextDevices = await listVideoInputs();
      setDevices(nextDevices);
      setSelectedDeviceId((current) => current || nextDevices[0]?.deviceId || "");
    } catch {
      setCameraMessage("อ่านรายการกล้องไม่สำเร็จ");
    }
  }, []);

  async function startCamera(deviceId = selectedDeviceId) {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraMessage("เบราว์เซอร์นี้ไม่รองรับการเข้าถึงกล้อง");
      return;
    }

    try {
      stopTracks(streamRef.current);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            }
          : {
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
      });

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      const track = stream.getVideoTracks()[0];
      const settings = track.getSettings();
      if (settings.deviceId) setSelectedDeviceId(settings.deviceId);
      if (settings.width && settings.height) {
        setLiveResolution(`${settings.width} x ${settings.height}`);
      } else {
        setLiveResolution("กำลังอ่านความละเอียด");
      }

      setCameraReady(true);
      setCameraMessage("กล้องพร้อมใช้งาน");
      await refreshDevices();
    } catch {
      setCameraReady(false);
      setCameraMessage("เปิดกล้องไม่สำเร็จ ตรวจสอบสิทธิ์หรืออุปกรณ์อีกครั้ง");
    }
  }

  function stopCamera() {
    stopTracks(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setLiveResolution("หยุดกล้องแล้ว");
    setCameraMessage("กล้องถูกหยุดแล้ว");
  }

  const handleReferenceImageUpload = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;

      const video = videoRef.current;
      if (!video || !video.videoWidth || !video.videoHeight) {
        setCalibrationStatus("เปิดกล้องก่อน calibrate");
        return;
      }

      if (referenceImageUrl) {
        URL.revokeObjectURL(referenceImageUrl);
      }

      const nextUrl = URL.createObjectURL(file);
      setReferenceImageUrl(nextUrl);
      setCalibrating(true);
      setCalibrationStatus("Calibrating...");

      try {
        const image = await loadImageElement(nextUrl);
        const referenceSample = samplePixels(image, image.naturalWidth, image.naturalHeight);
        const liveSample = samplePixels(video, video.videoWidth, video.videoHeight);
        const nextValues = calibratePresetValues(referenceSample, liveSample, values);

        setValues((current) => ({ ...current, ...nextValues }));
        setCalibrationStatus(
          `Matched ${file.name}: B ${nextValues.brightness}%, C ${nextValues.contrast}%, S ${nextValues.saturation}%, RGB ${nextValues.red}/${nextValues.green}/${nextValues.blue}`
        );
        setCaptureMessage("calibrate สำเร็จแล้ว ค่าถูกอัปเดตบน preset ปัจจุบัน");
      } catch (error) {
        setCalibrationStatus(error instanceof Error ? error.message : "Calibration failed.");
      } finally {
        setCalibrating(false);
      }
    },
    [referenceImageUrl, values]
  );

  const captureStill = useCallback(async (): Promise<CaptureResult> => {
    if (!storageHandle) {
      const message = "เลือกปลายทางบันทึกก่อนถ่ายภาพ";
      setStorageMessage(message);
      return { ok: false, message };
    }

    if (!videoRef.current || !cameraReady) {
      const message = "เริ่มกล้องก่อนถ่ายภาพ";
      setCaptureMessage(message);
      return { ok: false, message };
    }

    setCaptureBusy(true);
    try {
      const video = videoRef.current;
      const canvas = document.createElement("canvas");
      const width = video.videoWidth || 1280;
      const height = video.videoHeight || 720;
      canvas.width = width;
      canvas.height = height;

      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) {
        const message = "สร้างภาพสำหรับบันทึกไม่สำเร็จ";
        setCaptureMessage(message);
        return { ok: false, message };
      }

      const cropLeft = clamp((width * values.cropLeft) / 100, 0, width - 1);
      const cropRight = clamp((width * values.cropRight) / 100, 0, width - 1);
      const cropTop = clamp((height * values.cropTop) / 100, 0, height - 1);
      const cropBottom = clamp((height * values.cropBottom) / 100, 0, height - 1);
      const sourceX = Math.round(cropLeft);
      const sourceY = Math.round(cropTop);
      const sourceWidth = Math.max(1, Math.round(width - cropLeft - cropRight));
      const sourceHeight = Math.max(1, Math.round(height - cropTop - cropBottom));

      context.drawImage(video, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, width, height);
      applyCameraAdjustmentsToCanvas(context, width, height, values);

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png", 1));
      if (!blob) {
        const message = "แปลงภาพเป็นไฟล์ PNG ไม่สำเร็จ";
        setCaptureMessage(message);
        return { ok: false, message };
      }

      const id = buildId("capture");
      const stamp = fileStamp();
      const fileName = `capture-${stamp}.png`;
      const metadataFileName = `capture-${stamp}.json`;
      const record: CaptureRecord = {
        id,
        fileName,
        metadataFileName,
        capturedAt: new Date().toISOString(),
        cameraLabel:
          devices.find((device) => device.deviceId === selectedDeviceId)?.label || "Default Camera",
        presetId: selectedPresetId,
        presetName: presetName.trim() || "Untitled preset",
        serialNumber: serialNumber.trim(),
        description: description.trim(),
        values: cloneValues(values),
        width,
        height,
      };

      // Persistence is handled by a separate queue so rapid-fire capture
      // stays limited by frame encoding instead of file system writes.
      setCaptureMessage(`Queued capture: ${fileName}`);
      setCaptureMessage(`บันทึกภาพแล้ว: ${fileName}`);
      return { ok: true, fileName, capture: { blob, record } };
    } catch {
      const message = "บันทึกภาพไม่สำเร็จ";
      setCaptureMessage(message);
      return { ok: false, message };
    } finally {
      setCaptureBusy(false);
    }
  }, [
    cameraReady,
    description,
    devices,
    presetName,
    selectedDeviceId,
    selectedPresetId,
    serialNumber,
    storageHandle,
    values,
  ]);

  const handleCaptureRequest = useCallback(async () => {
    queueCaptureRequestRef.current();
    return;

    /*
    if (captureBusy) return;

    const result = await captureStill();
    if (result.ok) {
      await Swal.fire({
        toast: true,
        position: "top-end",
        icon: "success",
        title: "บันทึกภาพแล้ว",
        text: result.fileName,
        showConfirmButton: false,
        timer: 1800,
        timerProgressBar: true,
      });
      return;
    }

    await Swal.fire({
      icon: "warning",
      title: "ถ่ายภาพไม่สำเร็จ",
      text: result.message,
      confirmButtonText: "ตกลง",
    });
    */
  }, []);

  const persistCapturedFrame = useCallback(
    async ({ blob, record }: PersistCaptureJob) => {
      if (!storageHandle) {
        return { ok: false as const, message: "เลือกปลายทางบันทึกก่อนถ่ายภาพ" };
      }

      const capturesDirectory = await storageHandle.getDirectoryHandle("captures", { create: true });
      const metadataDirectory = await storageHandle.getDirectoryHandle("meta", { create: true });
      await writeBlobFile(capturesDirectory, record.fileName, blob);
      await writeJsonFile(metadataDirectory, record.metadataFileName, record);

      const nextCaptures = sortCaptures([record, ...capturesRef.current]);
      capturesRef.current = nextCaptures;
      setCaptures(nextCaptures);
      setSelectedCaptureId(record.id);
      await writeJsonFile(storageHandle, "manifest.json", nextCaptures);
      setCaptureMessage(`Saved: ${record.fileName}`);
      return { ok: true as const, fileName: record.fileName };
    },
    [storageHandle]
  );

  const flushPersistQueue = useCallback(async () => {
    if (processingPersistQueueRef.current) return;

    processingPersistQueueRef.current = true;
    setPersistBusy(true);
    try {
      while (persistQueueRef.current.length > 0) {
        const next = persistQueueRef.current.shift();
        setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));
        if (!next) continue;

        try {
          const result = await persistCapturedFrame(next);
          if (result.ok) {
            void Swal.fire({
              toast: true,
              position: "top-end",
              icon: "success",
              title: "บันทึกภาพแล้ว",
              text: result.fileName,
              showConfirmButton: false,
              timer: 700,
              timerProgressBar: true,
            });
            continue;
          }

          captureQueueRef.current = 0;
          persistQueueRef.current = [];
          setPendingCaptureCount(0);
          await Swal.fire({
            icon: "warning",
            title: "ถ่ายภาพไม่สำเร็จ",
            text: result.message,
            confirmButtonText: "ตกลง",
          });
        } catch {
          captureQueueRef.current = 0;
          persistQueueRef.current = [];
          setPendingCaptureCount(0);
          await Swal.fire({
            icon: "warning",
            title: "ถ่ายภาพไม่สำเร็จ",
            text: "บันทึกภาพไม่สำเร็จ",
            confirmButtonText: "ตกลง",
          });
        }
      }
    } finally {
      processingPersistQueueRef.current = false;
      setPersistBusy(false);
      setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));
    }
  }, [persistCapturedFrame]);

  const runQueuedCaptures = useCallback(async () => {
    if (processingCaptureQueueRef.current) return;

    processingCaptureQueueRef.current = true;
    try {
      while (captureQueueRef.current > 0) {
        captureQueueRef.current -= 1;
        setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));

        const result = await captureStill();
        if (result.ok) {
          persistQueueRef.current.push(result.capture);
          setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));
          void flushPersistQueue();
          continue;
          /*
          void Swal.fire({
            toast: true,
            position: "top-end",
            icon: "success",
            title: "บันทึกภาพแล้ว",
            text: result.fileName,
            showConfirmButton: false,
            timer: 900,
            timerProgressBar: true,
          });
          continue;
          */
        }

        captureQueueRef.current = 0;
        persistQueueRef.current = [];
        setPendingCaptureCount(0);
        await Swal.fire({
          icon: "warning",
          title: "ถ่ายภาพไม่สำเร็จ",
          text: result.message,
          confirmButtonText: "ตกลง",
        });
      }
    } finally {
      processingCaptureQueueRef.current = false;
      setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));
    }
  }, [captureStill, flushPersistQueue]);

  const queueCaptureRequest = useCallback(() => {
    captureQueueRef.current += 1;
    setPendingCaptureCount(countPendingCaptures(captureQueueRef.current, persistQueueRef.current.length));
    void runQueuedCaptures();
  }, [runQueuedCaptures]);

  useEffect(() => {
    queueCaptureRequestRef.current = queueCaptureRequest;
  }, [queueCaptureRequest]);

  function applyCapturePreset(record: CaptureRecord) {
    setSelectedPresetId(record.presetId);
    setPresetName(record.presetName);
    setSerialNumber(record.serialNumber);
    setDescription(record.description);
    setValues(cloneValues(record.values));
    setCaptureMessage("โหลดค่า preset จากภาพนี้กลับมาแล้ว");
  }

  const handleDeleteCapture = useCallback(
    async (record: CaptureRecord) => {
      if (!storageHandle) return;

      const confirm = await Swal.fire({
        icon: "warning",
        title: "ลบภาพนี้?",
        text: record.fileName,
        showCancelButton: true,
        confirmButtonText: "ลบ",
        cancelButtonText: "ยกเลิก",
        reverseButtons: true,
      });

      if (!confirm.isConfirmed) return;

      try {
        const capturesDirectory = await storageHandle.getDirectoryHandle("captures");
        const metadataDirectory = await storageHandle.getDirectoryHandle("meta");
        await Promise.allSettled([
          capturesDirectory.removeEntry(record.fileName),
          metadataDirectory.removeEntry(record.metadataFileName),
        ]);

        const nextCaptures = capturesRef.current.filter((capture) => capture.id !== record.id);
        capturesRef.current = nextCaptures;
        setCaptures(nextCaptures);
        await writeJsonFile(storageHandle, "manifest.json", nextCaptures);
        setCaptureMessage(`ลบภาพแล้ว: ${record.fileName}`);

        setCapturePreviewUrls((current) => {
          const next = { ...current };
          if (next[record.id]) {
            URL.revokeObjectURL(next[record.id]);
            delete next[record.id];
          }
          return next;
        });

        if (selectedCaptureId === record.id) {
          replaceSelectedCaptureUrl(null);
          setSelectedCaptureId(nextCaptures[0]?.id ?? null);
        }

        await Swal.fire({
          toast: true,
          position: "top-end",
          icon: "success",
          title: "ลบภาพแล้ว",
          showConfirmButton: false,
          timer: 1600,
          timerProgressBar: true,
        });
      } catch {
        await Swal.fire({
          icon: "error",
          title: "ลบภาพไม่สำเร็จ",
          text: record.fileName,
          confirmButtonText: "ตกลง",
        });
      }
    },
    [replaceSelectedCaptureUrl, selectedCaptureId, storageHandle]
  );

  useEffect(() => {
    let active = true;
    void (async () => {
      await refreshDevices();

      const storedHandle = await idbGet<FileSystemDirectoryHandle>(HANDLE_STORAGE_KEY);
      const storedLabel = (await idbGet<string>(LABEL_STORAGE_KEY)) ?? "democapture";

      if (!active || !storedHandle) return;

      if (await canUseDirectory(storedHandle)) {
        await hydrateStorage(storedHandle, storedLabel);
      } else {
        setStorageMessage("เจอโฟลเดอร์เดิมแล้ว แต่ต้องกดเลือกปลายทางใหม่เพื่อยืนยันสิทธิ์อีกครั้ง");
        setStorageLabel(storedLabel);
      }
    })();

    return () => {
      active = false;
      stopTracks(streamRef.current);
    };
  }, [hydrateStorage, refreshDevices]);

  useEffect(() => {
    if (!storageHandle || !selectedCaptureId) return;

    const target = captures.find((capture) => capture.id === selectedCaptureId);
    if (!target) return;

    let cancelled = false;
    void (async () => {
      try {
        const capturesDirectory = await storageHandle.getDirectoryHandle("captures");
        const fileHandle = await capturesDirectory.getFileHandle(target.fileName);
        const file = await fileHandle.getFile();
        const nextUrl = URL.createObjectURL(file);
        if (cancelled) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        replaceSelectedCaptureUrl(nextUrl);
      } catch {
        replaceSelectedCaptureUrl(null);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [captures, replaceSelectedCaptureUrl, selectedCaptureId, storageHandle]);

  useEffect(() => {
    return () => {
      if (selectedCaptureUrl) URL.revokeObjectURL(selectedCaptureUrl);
    };
  }, [selectedCaptureUrl]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!storageHandle || captures.length === 0) {
        if (cancelled) return;
        setCapturePreviewUrls((current) => {
          Object.values(current).forEach((url) => URL.revokeObjectURL(url));
          return {};
        });
        return;
      }

      const nextUrls: Record<string, string> = {};

      for (const record of captures) {
        try {
          const capturesDirectory = await storageHandle.getDirectoryHandle("captures");
          const fileHandle = await capturesDirectory.getFileHandle(record.fileName);
          const file = await fileHandle.getFile();
          nextUrls[record.id] = URL.createObjectURL(file);
        } catch {
          continue;
        }
      }

      if (cancelled) {
        Object.values(nextUrls).forEach((url) => URL.revokeObjectURL(url));
        return;
      }

      setCapturePreviewUrls((current) => {
        Object.entries(current).forEach(([id, url]) => {
          if (nextUrls[id] !== url) URL.revokeObjectURL(url);
        });
        return nextUrls;
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [captures, storageHandle]);

  useEffect(() => {
    capturesRef.current = captures;
  }, [captures]);

  useEffect(() => {
    return () => {
      if (referenceImageUrl) URL.revokeObjectURL(referenceImageUrl);
    };
  }, [referenceImageUrl]);

  useEffect(() => {
    return () => {
      Object.values(capturePreviewUrls).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [capturePreviewUrls]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      if (shouldIgnoreCaptureShortcut(event.target)) return;

      event.preventDefault();
      event.stopPropagation();
      void handleCaptureRequest();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleCaptureRequest]);

  return (
    <div className={styles.page}>
      <div className={styles.bgGlowOne} />
      <div className={styles.bgGlowTwo} />

      <main className={styles.shell}>
        <section className={styles.workspace}>
          <CameraColorFilterDefs
            values={{
              temperature: values.temperature,
              whiteBalance: values.whiteBalance,
              red: values.red,
              green: values.green,
              blue: values.blue,
              gamma: values.gamma,
            }}
          />

          <div className={styles.workspaceHeader}>
            <div className={styles.workspaceHeaderActions}>
              <div className={styles.statusChip}>LOCAL</div>
              <button type="button" className={styles.primaryChip} onClick={connectStorage} disabled={storageBusy}>
                {storageBusy ? "กำลังเชื่อมต่อ..." : storageHandle ? "เปลี่ยนปลายทาง" : "เลือกปลายทาง"}
              </button>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={refreshStorage}
                disabled={!storageHandle || storageBusy}
              >
                รีโหลดข้อมูล
              </button>
              <button
                type="button"
                className={styles.primaryButton}
                onClick={() => void handleCaptureRequest()}
                disabled={!cameraReady || !storageHandle}
                title={
                  pendingCaptureCount > 0
                    ? `Queued: ${pendingCaptureCount}`
                    : captureBusy || persistBusy
                      ? "Saving capture"
                      : undefined
                }
              >
                {captureBusy || persistBusy ? "กำลังบันทึก..." : "ถ่ายภาพ"}
              </button>
            </div>
          </div>

          <div className={styles.storageBanner}>
            <div className={styles.storageBannerMeta}>
              <span>{storageHandle ? storageLabel || "democapture" : "ยังไม่ได้เลือกปลายทางบันทึก"}</span>
              <span>{storageHandle ? `${captures.length} captures` : "Not connected"}</span>
            </div>
            <div className={styles.noteBox}>{storageMessage}</div>
          </div>

          <div className={styles.mainGrid}>
            <section className={styles.panel}>
              <div className={styles.panelHeader}>
                <div>
                  <div className={styles.cardEyebrow}>Live Preview</div>
                  <h2>Camera</h2>
                </div>
                <div className={styles.inlineActions}>
                  <button type="button" className={styles.secondaryButton} onClick={() => startCamera()}>
                    เริ่มกล้อง
                  </button>
                  <button type="button" className={styles.ghostButton} onClick={stopCamera}>
                    หยุดกล้อง
                  </button>
                </div>
              </div>

              <label className={styles.fieldLabel}>
                <span>เลือกกล้อง</span>
                <select
                  className={styles.input}
                  value={selectedDeviceId}
                  onChange={async (event) => {
                    const nextId = event.target.value;
                    setSelectedDeviceId(nextId);
                    if (cameraReady) {
                      await startCamera(nextId);
                    }
                  }}
                >
                  <option value="">Default Camera</option>
                  {devices.map((device) => (
                    <option key={device.deviceId} value={device.deviceId}>
                      {device.label || `Camera ${device.deviceId.slice(0, 6)}`}
                    </option>
                  ))}
                </select>
              </label>

              <div
                className={`${styles.previewFrame} ${cameraReady && storageHandle ? styles.previewFrameCapture : ""}`}
                role="button"
                tabIndex={0}
                aria-label="คลิกเพื่อถ่ายภาพ"
                onClick={() => void handleCaptureRequest()}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void handleCaptureRequest();
                  }
                }}
              >
                <video
                  ref={videoRef}
                  className={styles.previewVideo}
                  style={{
                    filter: previewFilter,
                    WebkitFilter: previewFilter,
                    clipPath: previewCropClip,
                    WebkitClipPath: previewCropClip,
                  }}
                  autoPlay
                  muted
                  playsInline
                />
                {!cameraReady && (
                  <div className={styles.previewEmpty}>
                    <span className={styles.previewIcon}>CAM</span>
                    <strong>Preview พร้อมเมื่อเปิดกล้อง</strong>
                    <small>ใช้ Chrome หรือ Edge เพื่อเข้าถึงกล้องและ filesystem API บน localhost</small>
                  </div>
                )}
              </div>

              <div className={styles.previewFooter}>
                <div>
                  <div className={styles.cardEyebrow}>Status</div>
                  <strong>{cameraMessage}</strong>
                </div>
                <div>
                  <div className={styles.cardEyebrow}>Resolution</div>
                  <strong>{liveResolution}</strong>
                </div>
              </div>

              <div className={styles.referencePanel}>
                <div className={styles.referencePanelHeader}>
                  <div>
                    <div className={styles.cardEyebrow}>Reference Image</div>
                    <strong>อัปโหลดภาพอ้างอิงเพื่อ calibrate ค่าอัตโนมัติ</strong>
                    {calibrationStatus && <div className={styles.referenceStatus}>{calibrationStatus}</div>}
                  </div>
                  <label className={styles.referenceUploadButton}>
                    {calibrating ? "Calibrating" : "Upload"}
                    <input
                      type="file"
                      accept="image/*"
                      className={styles.hiddenInput}
                      onChange={(event) => void handleReferenceImageUpload(event)}
                      disabled={calibrating}
                    />
                  </label>
                </div>

                {referenceImageUrl ? (
                  <div className={styles.referencePreviewFrame}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={referenceImageUrl}
                      alt="Reference calibration"
                      className={styles.referencePreviewImage}
                    />
                  </div>
                ) : (
                  <div className={styles.referenceEmpty}>
                    อัปโหลดภาพที่ต้องการให้ live preview match แล้วระบบจะคำนวณ Brightness / Contrast /
                    Saturation / RGB / Gamma ให้อัตโนมัติ
                  </div>
                )}
              </div>
            </section>

            <section className={`${styles.panel} ${styles.adjustPanel}`}>
              <div className={styles.sliderStack}>
                {CAMERA_SLIDERS.map((slider) => (
                  <Slider
                    key={slider.key}
                    label={slider.label}
                    value={values[slider.key]}
                    min={slider.min}
                    max={slider.max}
                    suffix={slider.suffix}
                    onChange={(nextValue) =>
                      setValues((current) => ({
                        ...current,
                        [slider.key]: clamp(nextValue, slider.min, slider.max),
                      }))
                    }
                  />
                ))}
              </div>
            </section>
          </div>

          <section className={styles.historyPanel}>
            <div className={styles.panelHeader}>
              <div>
                <div className={styles.cardEyebrow}>Capture History</div>
                <h2>{captures.length ? `${captures.length} files` : "ยังไม่มีภาพที่ถ่าย"}</h2>
              </div>
              <div className={styles.captureHint}>{captureMessage}</div>
            </div>

            <div className={styles.historyGrid}>
              <div className={styles.historyList}>
                {captures.length === 0 && (
                  <div className={styles.emptyState}>
                    ถ้ายังไม่เคยถ่ายภาพ ระบบจะยังไม่มีรายการใน `manifest.json`
                  </div>
                )}

                {captures.map((record) => (
                  <article
                    key={record.id}
                    className={record.id === selectedCaptureId ? styles.historyCardActive : styles.historyCard}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      replaceSelectedCaptureUrl(null);
                      setSelectedCaptureId(record.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        replaceSelectedCaptureUrl(null);
                        setSelectedCaptureId(record.id);
                      }
                    }}
                  >
                    <div className={styles.historyCardMedia}>
                      {capturePreviewUrls[record.id] ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          className={styles.historyCardImage}
                          src={capturePreviewUrls[record.id]}
                          alt={record.fileName}
                        />
                      ) : (
                        <div className={styles.historyCardPlaceholder}>PNG</div>
                      )}
                    </div>

                    <div className={styles.historyCardBody}>
                      <div className={styles.historyCardButton}>
                        <div>
                          <strong>{record.presetName}</strong>
                          <small>{formatDateTime(record.capturedAt)}</small>
                        </div>
                        <span>{record.cameraLabel}</span>
                      </div>

                      <div className={styles.historyCardMeta}>
                        <span>{record.fileName}</span>
                        <span>
                          {record.width} x {record.height}
                        </span>
                      </div>

                      <div className={styles.historyCardActions}>
                        <button
                          type="button"
                          className={styles.ghostButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            applyCapturePreset(record);
                          }}
                        >
                          ใช้ค่านี้
                        </button>
                        <button
                          type="button"
                          className={styles.dangerButton}
                          onClick={(event) => {
                            event.stopPropagation();
                            void handleDeleteCapture(record);
                          }}
                        >
                          ลบ
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>

              <div className={styles.historyDetail}>
                <div className={styles.snapshotFrame}>
                  {selectedCaptureUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className={styles.snapshotImage} src={selectedCaptureUrl} alt="Captured preview" />
                  ) : (
                    <div className={styles.previewEmpty}>
                      <span className={styles.previewIcon}>PNG</span>
                      <strong>เลือกรายการภาพเพื่อดูรายละเอียด</strong>
                      <small>ภาพจริงถูกอ่านจากไฟล์ในโฟลเดอร์ democapture/captures</small>
                    </div>
                  )}
                </div>

                <div className={styles.detailCard}>
                  <div className={styles.cardEyebrow}>Preset Snapshot</div>
                  {selectedCapture ? (
                    <>
                      <div className={styles.detailGrid}>
                        <div>
                          <span>Preset</span>
                          <strong>{selectedCapture.presetName}</strong>
                        </div>
                        <div>
                          <span>SN</span>
                          <strong>{selectedCapture.serialNumber || "-"}</strong>
                        </div>
                        <div>
                          <span>Captured</span>
                          <strong>{formatDateTime(selectedCapture.capturedAt)}</strong>
                        </div>
                        <div>
                          <span>Camera</span>
                          <strong>{selectedCapture.cameraLabel}</strong>
                        </div>
                      </div>

                      <p className={styles.detailDescription}>
                        {selectedCapture.description || "ไม่มีคำอธิบาย preset"}
                      </p>

                      <div className={styles.snapshotValues}>
                        {CAMERA_SLIDERS.map((slider) => (
                          <div key={slider.key} className={styles.snapshotValue}>
                            <span>{slider.label}</span>
                            <strong>
                              {selectedCapture.values[slider.key]}
                              {slider.suffix}
                            </strong>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className={styles.detailDescription}>
                      เมื่อเลือกภาพ ระบบจะแสดงค่าที่ใช้ตอนถ่ายจากไฟล์ JSON คู่นั้นทันที
                    </p>
                  )}
                </div>
              </div>
            </div>
          </section>
        </section>
      </main>
    </div>
  );
}
