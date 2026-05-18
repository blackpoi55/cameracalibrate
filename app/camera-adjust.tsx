"use client";

export type CameraPresetValues = {
  brightness: number;
  contrast: number;
  saturation: number;
  sharpness: number;
  temperature: number;
  whiteBalance: number;
  red: number;
  green: number;
  blue: number;
  gamma: number;
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
};

export const CAMERA_COLOR_FILTER_ID = "demo-camera-color-adjust-filter";

export const DEFAULT_CAMERA_VALUES: CameraPresetValues = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  sharpness: 50,
  temperature: 100,
  whiteBalance: 100,
  red: 100,
  green: 100,
  blue: 100,
  gamma: 100,
  cropLeft: 0,
  cropRight: 0,
  cropTop: 0,
  cropBottom: 0,
};

export const CAMERA_SLIDERS: Array<{
  key: keyof CameraPresetValues;
  label: string;
  min: number;
  max: number;
  suffix: string;
}> = [
  { key: "brightness", label: "Brightness", min: 0, max: 200, suffix: "%" },
  { key: "contrast", label: "Contrast", min: 50, max: 200, suffix: "%" },
  { key: "saturation", label: "Saturation", min: 50, max: 200, suffix: "%" },
  { key: "sharpness", label: "Sharpness", min: 0, max: 100, suffix: "" },
  { key: "temperature", label: "Temperature", min: 0, max: 200, suffix: "%" },
  { key: "whiteBalance", label: "White Balance", min: 0, max: 200, suffix: "%" },
  { key: "red", label: "R", min: 0, max: 200, suffix: "%" },
  { key: "green", label: "G", min: 0, max: 200, suffix: "%" },
  { key: "blue", label: "B", min: 0, max: 200, suffix: "%" },
  { key: "gamma", label: "Gamma", min: 10, max: 300, suffix: "%" },
  { key: "cropLeft", label: "Crop L", min: 0, max: 40, suffix: "%" },
  { key: "cropRight", label: "Crop R", min: 0, max: 40, suffix: "%" },
  { key: "cropTop", label: "Crop T", min: 0, max: 40, suffix: "%" },
  { key: "cropBottom", label: "Crop B", min: 0, max: 40, suffix: "%" },
];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const clampChannel = (value: number) => Math.min(255, Math.max(0, value));

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const toNumber = (value: unknown, fallback: number) => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
};

export function normalizeCameraPresetValues(raw: unknown): CameraPresetValues {
  const source = isRecord(raw) ? raw : {};
  const warmthValue = typeof source.warmth === "number" ? source.warmth : undefined;

  return {
    brightness: toNumber(source.brightness ?? source.bright, DEFAULT_CAMERA_VALUES.brightness),
    contrast: toNumber(source.contrast, DEFAULT_CAMERA_VALUES.contrast),
    saturation: toNumber(source.saturation ?? source.saturate, DEFAULT_CAMERA_VALUES.saturation),
    sharpness: toNumber(source.sharpness, DEFAULT_CAMERA_VALUES.sharpness),
    temperature: toNumber(
      source.temperature ?? source.temp ?? (typeof warmthValue === "number" ? 100 + warmthValue : undefined),
      DEFAULT_CAMERA_VALUES.temperature
    ),
    whiteBalance: toNumber(
      source.whiteBalance ?? source.white_balance ?? source.whitebalance ?? source.wb,
      DEFAULT_CAMERA_VALUES.whiteBalance
    ),
    red: toNumber(source.red ?? source.r, DEFAULT_CAMERA_VALUES.red),
    green: toNumber(source.green ?? source.g, DEFAULT_CAMERA_VALUES.green),
    blue: toNumber(source.blue ?? source.b, DEFAULT_CAMERA_VALUES.blue),
    gamma: toNumber(source.gamma, DEFAULT_CAMERA_VALUES.gamma),
    cropLeft: toNumber(source.cropLeft ?? source.crop_left ?? source.cropleft, DEFAULT_CAMERA_VALUES.cropLeft),
    cropRight: toNumber(source.cropRight ?? source.crop_right ?? source.cropright, DEFAULT_CAMERA_VALUES.cropRight),
    cropTop: toNumber(source.cropTop ?? source.crop_top ?? source.croptop, DEFAULT_CAMERA_VALUES.cropTop),
    cropBottom: toNumber(
      source.cropBottom ?? source.crop_bottom ?? source.cropbottom,
      DEFAULT_CAMERA_VALUES.cropBottom
    ),
  };
}

export function getCameraColorFilterParams(
  values: Pick<CameraPresetValues, "temperature" | "whiteBalance" | "red" | "green" | "blue" | "gamma">
) {
  const temperatureShift = clamp((values.temperature - 100) / 100, -1, 1);
  const whiteBalanceShift = clamp((values.whiteBalance - 100) / 100, -1, 1);
  const combinedWarmth = clamp(temperatureShift * 0.75 + whiteBalanceShift * 0.6, -1, 1);
  const redSlope = clamp((values.red / 100) * (1 + combinedWarmth * 0.28), 0, 2);
  const greenSlope = clamp((values.green / 100) * (1 + combinedWarmth * 0.06), 0, 2);
  const blueSlope = clamp((values.blue / 100) * (1 - combinedWarmth * 0.28), 0, 2);
  const gammaValue = clamp(values.gamma / 100, 0.1, 3);
  const gammaExponent = 1 / gammaValue;
  const hasColorAdjust =
    Math.abs(redSlope - 1) > 0.001 ||
    Math.abs(greenSlope - 1) > 0.001 ||
    Math.abs(blueSlope - 1) > 0.001 ||
    Math.abs(gammaExponent - 1) > 0.001;

  return { redSlope, greenSlope, blueSlope, gammaExponent, hasColorAdjust };
}

export function buildCameraFilterString(
  values: Pick<
    CameraPresetValues,
    "brightness" | "contrast" | "saturation" | "temperature" | "whiteBalance" | "red" | "green" | "blue" | "gamma"
  >
) {
  const baseFilter = [
    `brightness(${Math.max(0, values.brightness)}%)`,
    `contrast(${Math.max(0, values.contrast)}%)`,
    `saturate(${Math.max(0, values.saturation)}%)`,
  ].join(" ");

  const { hasColorAdjust } = getCameraColorFilterParams(values);
  if (!hasColorAdjust) return baseFilter;
  return `url(#${CAMERA_COLOR_FILTER_ID}) ${baseFilter}`;
}

export function buildCameraCropClip(values: Pick<CameraPresetValues, "cropLeft" | "cropRight" | "cropTop" | "cropBottom">) {
  return `inset(${values.cropTop}% ${values.cropRight}% ${values.cropBottom}% ${values.cropLeft}%)`;
}

export function applyCameraAdjustmentsToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  values: CameraPresetValues
) {
  const image = ctx.getImageData(0, 0, width, height);
  const src = image.data;
  const transformed = new Uint8ClampedArray(src.length);
  const { redSlope, greenSlope, blueSlope, gammaExponent } = getCameraColorFilterParams(values);
  const brightness = Math.max(0, values.brightness) / 100;
  const contrast = Math.max(0, values.contrast) / 100;
  const saturation = Math.max(0, values.saturation) / 100;

  for (let i = 0; i < src.length; i += 4) {
    let nr = Math.pow(Math.min(1, Math.max(0, (src[i] / 255) * redSlope)), gammaExponent) * 255;
    let ng = Math.pow(Math.min(1, Math.max(0, (src[i + 1] / 255) * greenSlope)), gammaExponent) * 255;
    let nb = Math.pow(Math.min(1, Math.max(0, (src[i + 2] / 255) * blueSlope)), gammaExponent) * 255;

    nr *= brightness;
    ng *= brightness;
    nb *= brightness;

    nr = (nr - 128) * contrast + 128;
    ng = (ng - 128) * contrast + 128;
    nb = (nb - 128) * contrast + 128;

    const sr = (0.213 + 0.787 * saturation) * nr + (0.715 - 0.715 * saturation) * ng + (0.072 - 0.072 * saturation) * nb;
    const sg = (0.213 - 0.213 * saturation) * nr + (0.715 + 0.285 * saturation) * ng + (0.072 - 0.072 * saturation) * nb;
    const sb = (0.213 - 0.213 * saturation) * nr + (0.715 - 0.715 * saturation) * ng + (0.072 + 0.928 * saturation) * nb;

    transformed[i] = clampChannel(sr);
    transformed[i + 1] = clampChannel(sg);
    transformed[i + 2] = clampChannel(sb);
    transformed[i + 3] = src[i + 3];
  }

  const sharpnessBoost = Math.max(0, values.sharpness - 50) / 50;
  if (sharpnessBoost > 0.001) {
    const sharpened = new Uint8ClampedArray(transformed);
    const mix = Math.min(1, sharpnessBoost * 0.65);

    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const index = (y * width + x) * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          const current = transformed[index + channel];
          const left = transformed[index - 4 + channel];
          const right = transformed[index + 4 + channel];
          const top = transformed[index - width * 4 + channel];
          const bottom = transformed[index + width * 4 + channel];
          const kernel = current * 5 - left - right - top - bottom;
          sharpened[index + channel] = clampChannel(current * (1 - mix) + kernel * mix);
        }
      }
    }

    image.data.set(sharpened);
    ctx.putImageData(image, 0, 0);
    return;
  }

  image.data.set(transformed);
  ctx.putImageData(image, 0, 0);
}

export function CameraColorFilterDefs({
  values,
}: {
  values: Pick<CameraPresetValues, "temperature" | "whiteBalance" | "red" | "green" | "blue" | "gamma">;
}) {
  const { redSlope, greenSlope, blueSlope, gammaExponent } = getCameraColorFilterParams(values);

  return (
    <svg
      aria-hidden="true"
      width="0"
      height="0"
      focusable="false"
      style={{ position: "absolute", pointerEvents: "none", overflow: "hidden" }}
    >
      <defs>
        <filter id={CAMERA_COLOR_FILTER_ID} colorInterpolationFilters="sRGB">
          <feComponentTransfer in="SourceGraphic" result="channelAdjusted">
            <feFuncR type="linear" slope={redSlope} intercept="0" />
            <feFuncG type="linear" slope={greenSlope} intercept="0" />
            <feFuncB type="linear" slope={blueSlope} intercept="0" />
            <feFuncA type="identity" />
          </feComponentTransfer>
          <feComponentTransfer in="channelAdjusted">
            <feFuncR type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
            <feFuncG type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
            <feFuncB type="gamma" amplitude="1" exponent={gammaExponent} offset="0" />
            <feFuncA type="identity" />
          </feComponentTransfer>
        </filter>
      </defs>
    </svg>
  );
}
