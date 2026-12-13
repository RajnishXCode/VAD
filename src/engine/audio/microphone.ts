/** PCM audio capture settings, mirroring the defaults of `@ricky0123/vad-web`. */
export interface MicrophoneConstraints {
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
}

export const DEFAULT_MICROPHONE_CONSTRAINTS: MicrophoneConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

export type MicrophoneErrorCode =
  /** The page cannot use `getUserMedia` at all (unsupported browser or insecure context). */
  | "not-supported"
  /** The user denied the prompt, or the browser blocked access by policy. */
  | "permission-denied"
  /** No microphone input device is present. */
  | "not-found"
  /** A device exists but could not be opened (in use by another app, hardware error). */
  | "not-readable"
  /** The requested constraints cannot be satisfied. */
  | "overconstrained"
  | "unknown";

export class MicrophoneError extends Error {
  readonly code: MicrophoneErrorCode;

  constructor(code: MicrophoneErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "MicrophoneError";
    this.code = code;
  }
}

function toMicrophoneError(error: unknown): MicrophoneError {
  if (error instanceof MicrophoneError) {
    return error;
  }
  const name = error instanceof DOMException || error instanceof Error ? error.name : "";
  const detail = error instanceof Error ? error.message : String(error);
  const messages: Record<string, [MicrophoneErrorCode, string]> = {
    NotAllowedError: ["permission-denied", "Microphone permission was denied."],
    PermissionDeniedError: ["permission-denied", "Microphone permission was denied."],
    SecurityError: ["permission-denied", "Microphone access is blocked by the browser."],
    NotFoundError: ["not-found", "No microphone device was found."],
    DevicesNotFoundError: ["not-found", "No microphone device was found."],
    NotReadableError: ["not-readable", "The microphone could not be opened."],
    TrackStartError: ["not-readable", "The microphone could not be opened."],
    OverconstrainedError: ["overconstrained", "The microphone does not satisfy the requested constraints."],
    ConstraintNotSatisfiedError: ["overconstrained", "The microphone does not satisfy the requested constraints."],
  };
  const [code, message] = messages[name] ?? ["unknown", "Microphone capture failed."];
  return new MicrophoneError(code, `${message}${detail ? ` (${name || "Error"}: ${detail})` : ""}`, {
    cause: error,
  });
}

export function isMicrophoneCaptureSupported(): boolean {
  // getUserMedia only exists in secure contexts (HTTPS or localhost).
  return typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia !== undefined;
}

/** Lists audio input devices. Labels are empty until the user grants permission once. */
export async function listMicrophoneDevices(): Promise<MediaDeviceInfo[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "audioinput");
  } catch {
    // Some browsers cannot enumerate before permission; getUserMedia reports the real error.
    return [];
  }
}

/**
 * Requests microphone access and returns a live stream.
 *
 * The caller owns the stream and must release it with
 * {@link releaseMicrophoneStream}.
 */
export async function requestMicrophoneStream(
  constraints: MicrophoneConstraints = DEFAULT_MICROPHONE_CONSTRAINTS,
): Promise<MediaStream> {
  if (!isMicrophoneCaptureSupported()) {
    throw new MicrophoneError(
      "not-supported",
      "Microphone capture is not available. Use a supported browser over HTTPS or localhost.",
    );
  }

  const devices = await listMicrophoneDevices();
  if (devices.length === 0) {
    throw new MicrophoneError("not-found", "No microphone device was found.");
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, ...constraints },
    });
    if (stream.getAudioTracks().length === 0) {
      releaseMicrophoneStream(stream);
      throw new MicrophoneError("not-found", "No microphone device was found.");
    }
    return stream;
  } catch (error) {
    throw toMicrophoneError(error);
  }
}

/** Stops every track of a stream. Safe to call more than once. */
export function releaseMicrophoneStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

/** The microphone's native sample rate, if the browser reports it. */
export function getMicrophoneSampleRate(stream: MediaStream): number | null {
  const settings = stream.getAudioTracks()[0]?.getSettings();
  return typeof settings?.sampleRate === "number" ? settings.sampleRate : null;
}
