"use client";

import { Camera, Sparkles, X } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";
import type { VisionClient } from "@/lib/vision/runtime/client";
import type { VisionResult } from "@/lib/vision/runtime/engine";
import type { MirrorGarment, PartsReader } from "@/lib/vision/mirror/garment-source";

// Live mirror: the camera, shown like a mirror, with the garment drawn on the customer as they move.
// Everything runs on this device: the body and outline models run in a worker in this tab, the garment
// picture is prepared here, and nothing is recorded or uploaded. A captured photo stays on the device
// unless the customer chooses to use it for the realistic (AI) try-on.

/** The person outline runs on every 2nd frame; the body on every frame. */
const MASK_EVERY = 2;
/** The body-parts model (hair in front of the garment) runs on every PARTS_EVERY-th frame: it's the slowest. */
const PARTS_EVERY = 6;

type Phase = { kind: "intro" } | { kind: "starting" } | { kind: "running" } | { kind: "error"; message: string };
type Capture = { mirroredUrl: string; plain: Blob; width: number; height: number };
const clock = () => performance.now();

export function LiveMirror({
  loadGarment,
  noun,
  onClose,
  onUsePhoto,
}: {
  /**
   * Prepares the garment picture (cut out and measured); called when the camera starts, with a reader for
   * the body-parts model (it fills what the colour-based cut-out misses of a pale garment).
   */
  loadGarment: (readParts: PartsReader) => Promise<MirrorGarment>;
  noun: string;
  onClose: () => void;
  /** Hands the plain camera frame (without the garment) to the realistic try-on. */
  onUsePhoto?: (photo: Blob) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const visionRef = useRef<VisionClient | null>(null);
  const runningRef = useRef(false);
  /** Where the person is (camera pixels), to crop a portrait photo around them. */
  const centreRef = useRef<number | null>(null);
  /** "Realistic": LiveRender repaints the garment so it looks worn (only offered when it loaded: WebGPU). */
  const realisticRef = useRef(false);
  const [canRealistic, setCanRealistic] = useState(false);
  const [realistic, setRealistic] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });
  const [hint, setHint] = useState<string | null>(null);
  const [capture, setCapture] = useState<Capture | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      runningRef.current = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      visionRef.current?.dispose();
    };
  }, [onClose]);

  useEffect(() => () => {
    if (capture) URL.revokeObjectURL(capture.mirroredUrl);
  }, [capture]);

  async function start() {
    if (!window.isSecureContext || !navigator.mediaDevices) {
      setPhase({ kind: "error", message: "The live mirror needs a secure (https) page to use the camera." });
      return;
    }
    setPhase({ kind: "starting" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    } catch {
      setPhase({ kind: "error", message: "The camera couldn't be opened. Check that this site may use it, then try again." });
      return;
    }
    streamRef.current = stream;
    const { VisionClient } = await import("@/lib/vision/runtime/client");
    const vision = new VisionClient(["body", "mask", "matte", "parts", "render"]);
    visionRef.current = vision;
    const readParts: PartsReader = async (picture: HTMLCanvasElement) => {
      const bitmap = await createImageBitmap(picture);
      return (await vision.analyse(bitmap, { parts: { left: 0, top: 0, width: picture.width, height: picture.height } })).parts;
    };
    let garment: MirrorGarment;
    try {
      await vision.ready;
      garment = await loadGarment(readParts);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      setPhase({ kind: "error", message: `The live mirror couldn't start for this ${noun} on this device.` });
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    await video.play();
    setPhase({ kind: "running" });
    runningRef.current = true;
    void loop(video, vision, garment);
  }

  async function loop(video: HTMLVideoElement, vision: VisionClient, garment: MirrorGarment) {
    const { MirrorFrame } = await import("@/lib/vision/mirror/frame");
    const mirror = new MirrorFrame(garment);
    const { LiveRenderer } = await import("@/lib/vision/mirror/live-render-draw");
    const renderer = new LiveRenderer((f, c, p) => vision.render(f, c, p));
    setCanRealistic(vision.canRender);
    let tick = 0;
    let lastHint: string | null = "";
    while (runningRef.current) {
      if (video.readyState < 2) {
        await new Promise((r) => requestAnimationFrame(r));
        continue;
      }
      const canvas = canvasRef.current;
      const context = canvas?.getContext("2d");
      if (!canvas || !context) break;
      const width = video.videoWidth;
      const height = video.videoHeight;
      const bitmap = await createImageBitmap(video);
      const frame = await createImageBitmap(bitmap);
      // Hair is read around where the person was last seen (the region needs the pose from before).
      const partsAt = tick % PARTS_EVERY === 1 ? (mirror.partsRegion(bitmap.width, bitmap.height) ?? undefined) : undefined;
      const result: VisionResult | null = await vision.analyse(bitmap, { pose: true, mask: tick % MASK_EVERY === 0, parts: partsAt }).catch(() => null);
      tick += 1;
      if (!result) {
        frame.close();
        break;
      }
      const { pose, body } = mirror.draw(context, frame, width, height, result, partsAt !== undefined, clock());
      // Realistic: the garment repainted so it looks worn. If it fails, the frame stays as drawn.
      if (body && realisticRef.current) await renderer.apply(context, mirror.coverage).catch(() => renderer.reset());
      else renderer.reset();
      centreRef.current = body ? (body.leftShoulder.x + body.rightShoulder.x + body.leftHip.x + body.rightHip.x) / 4 : null;
      frame.close();
      const nextHint = body ? null : pose && pose.leftShoulder.score > 0.3 && pose.leftShoulder.x <= pose.rightShoulder.x ? "Turn to face the camera." : "Step back until your shoulders and hips are in view.";
      if (nextHint !== lastHint) {
        lastHint = nextHint;
        setHint(nextHint);
      }
    }
  }

  /** The mirror as seen (flipped, with the garment) and a plain 3:4 portrait of the person. */
  async function frames(): Promise<{ mirrored: Blob; plain: Blob; width: number; height: number } | null> {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video) return null;
    // As seen in the mirror (flipped), and the plain camera frame for the realistic try-on.
    const flipped = document.createElement("canvas");
    flipped.width = canvas.width;
    flipped.height = canvas.height;
    const fc = flipped.getContext("2d");
    // Try-on photos are portrait: a 3:4 crop of the camera frame around the person.
    const plainCanvas = document.createElement("canvas");
    plainCanvas.height = video.videoHeight;
    plainCanvas.width = Math.min(video.videoWidth, Math.round((video.videoHeight * 3) / 4));
    const pc = plainCanvas.getContext("2d");
    if (!fc || !pc) return null;
    fc.translate(flipped.width, 0);
    fc.scale(-1, 1);
    fc.drawImage(canvas, 0, 0);
    const centre = centreRef.current ?? video.videoWidth / 2;
    const left = Math.min(Math.max(0, Math.round(centre - plainCanvas.width / 2)), video.videoWidth - plainCanvas.width);
    pc.drawImage(video, left, 0, plainCanvas.width, plainCanvas.height, 0, 0, plainCanvas.width, plainCanvas.height);
    const toBlob = (c: HTMLCanvasElement) => new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/jpeg", 0.9));
    const [mirrored, plain] = await Promise.all([toBlob(flipped), toBlob(plainCanvas)]);
    if (!mirrored || !plain) return null;
    return { mirrored, plain, width: flipped.width, height: flipped.height };
  }

  async function takePhoto() {
    const shot = await frames();
    if (shot) setCapture({ mirroredUrl: URL.createObjectURL(shot.mirrored), plain: shot.plain, width: shot.width, height: shot.height });
  }

  // Rendered at the top of the page, above any sticky panels of the screen that opened it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label="Live mirror" data-testid="live-mirror">
      <div className="flex items-center justify-between gap-3 px-4 pt-[calc(env(safe-area-inset-top,0px)+12px)] pb-3">
        <p className="text-sm text-white/80">Live mirror · your camera stays on this device; nothing is recorded or uploaded.</p>
        <Button variant="secondary" size="icon" aria-label="Close the live mirror" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <video ref={videoRef} className="hidden" playsInline muted />
        <canvas ref={canvasRef} className={phase.kind === "running" ? "max-h-full max-w-full -scale-x-100" : "hidden"} data-testid="live-mirror-canvas" />
        {phase.kind === "intro" && (
          <div className="flex max-w-md flex-col items-center gap-4 px-6 text-center">
            <Camera className="size-10 text-white/70" />
            <h2 className="text-xl font-semibold">See this {noun} on you, live</h2>
            <p className="text-sm text-white/80">
              Stand 1–3 m from the camera so you&apos;re visible from your shoulders to your knees, facing it. The {noun} follows you as you move. It&apos;s a
              quick fit guide; for a realistic photo, use Try on.
            </p>
            <Button onClick={() => void start()}>Start camera</Button>
          </div>
        )}
        {phase.kind === "starting" && <p className="text-sm text-white/80">Starting the camera and the on-device models (about 13 MB the first time)…</p>}
        {phase.kind === "error" && (
          <p className="max-w-md px-6 text-center text-sm" role="alert">
            {phase.message}
          </p>
        )}
        {phase.kind === "running" && hint && (
          <p className="absolute top-4 left-1/2 -translate-x-1/2 rounded-full bg-black/70 px-4 py-2 text-sm" data-testid="live-mirror-hint">
            {hint}
          </p>
        )}
      </div>

      {phase.kind === "running" && (
        <div className="flex flex-wrap items-center justify-center gap-3 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+16px)]">
          {canRealistic && (
            <Button
              variant={realistic ? "default" : "secondary"}
              aria-pressed={realistic}
              onClick={() => {
                realisticRef.current = !realisticRef.current;
                setRealistic(realisticRef.current);
              }}
            >
              <Sparkles className="size-4" />
              Realistic (beta)
            </Button>
          )}
          <Button onClick={() => void takePhoto()}>
            Take photo
          </Button>
        </div>
      )}

      {capture && (
        <div className="absolute inset-x-4 bottom-24 mx-auto flex max-w-md flex-col gap-3 rounded-2xl bg-card p-4 text-foreground shadow-lg" data-testid="live-mirror-capture">
          <Image
            src={capture.mirroredUrl}
            alt={`You in this ${noun} (live mirror)`}
            width={capture.width}
            height={capture.height}
            unoptimized
            className="h-auto max-h-60 w-auto self-center rounded-lg object-contain"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              onClick={() => {
                const link = document.createElement("a");
                link.href = capture.mirroredUrl;
                link.download = "clothseeker-mirror.jpg";
                link.click();
              }}
            >
              Save picture
            </Button>
            {onUsePhoto && (
              <Button
                variant="outline"
                onClick={() => {
                  onUsePhoto(capture.plain);
                  onClose();
                }}
              >
                Use for the realistic try-on
              </Button>
            )}
            <Button variant="ghost" onClick={() => setCapture(null)}>
              Back to the mirror
            </Button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
