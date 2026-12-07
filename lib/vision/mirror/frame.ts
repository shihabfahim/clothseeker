import type { BodyParts } from "../models/parts";
import type { Pose } from "../models/movenet";
import { maskAtSmooth, type PersonMask } from "../models/segment";
import type { VisionResult } from "../runtime/engine";

import { ClothSway, WidthSmoother } from "./cloth";
import { FrameCleaner, GarmentCompositor, PersonLayer } from "./draw";
import type { MirrorGarment } from "./garment-source";
import { ARM_WIDTH, bodyAnchors, exposedArm, fitToOutline, garmentMesh, headInFront, measureOutline, partsRegion, sleeveMesh, type BodyAnchors, type Point } from "./mirror";
import { bodySmoother } from "./smooth";

// One live-mirror frame, drawn (browser only): the camera frame, the person's own clothes cleaned where
// the garment won't cover them, the garment fitted to the body and relit, then arms, head and hair drawn
// back in front. It keeps what carries over between frames (smoothing, the hem's swing, the last outline
// and hair). Used by the live mirror (app/(shop)/_try-on/live-mirror.tsx) and by the LiveRender training
// data, which feeds it still photos (ml/live-render), so both draw exactly the same picture.

const centreOf = (pose: Pose): Point => ({
  x: (pose.leftShoulder.x + pose.rightShoulder.x + pose.leftHip.x + pose.rightHip.x) / 4,
  y: (pose.leftShoulder.y + pose.rightShoulder.y + pose.leftHip.y + pose.rightHip.y) / 4,
});

export class MirrorFrame {
  private readonly smoother = bodySmoother();
  private readonly compositor = new GarmentCompositor();
  private readonly cleaner = new FrameCleaner();
  private readonly sway = new ClothSway();
  private readonly widthSmoother = new WidthSmoother();
  private readonly layer = new PersonLayer();
  private mask: PersonMask | null = null;
  /** Where the body was (unsmoothed) when hair was last read, and the latest body. */
  private partsCentre: Point | null = null;
  private lastCentre: Point | null = null;
  private lastBody: BodyAnchors | null = null;
  /** Where the body was in the frame the person mask was made from. */
  private maskCentre: Point | null = null;

  constructor(private readonly garment: MirrorGarment) {}

  /** Where to read hair in a frame of this size: around where the person was last seen (null before that). */
  partsRegion(width: number, height: number): BodyParts["region"] | null {
    return this.lastBody ? partsRegion(this.lastBody, width, height) : null;
  }

  /** The garment as last drawn, before it was laid on the frame: its alpha is where it covers. */
  get coverage(): HTMLCanvasElement {
    return this.compositor.coverage;
  }

  /**
   * Draws `frame` with the garment into `context` (sized to the frame). `result` is the vision models'
   * answer for this frame; `partsRead` says whether it was asked for hair (`parts`). Returns the smoothed
   * pose and the body the garment hangs from (null when it can't be placed).
   */
  draw(context: CanvasRenderingContext2D, frame: CanvasImageSource, width: number, height: number, result: VisionResult, partsRead: boolean, timeMs: number): { pose: Pose | null; body: BodyAnchors | null } {
    if (result.mask) {
      this.layer.setMask(result.mask);
      this.mask = result.mask;
      this.maskCentre = null;
    }
    if (partsRead) {
      this.layer.setParts(result.parts);
      this.partsCentre = this.lastCentre;
    }
    const canvas = context.canvas;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.drawImage(frame, 0, 0, width, height);
    const pose = result.pose ? this.smoother.next(result.pose, timeMs) : null;
    const body = pose ? bodyAnchors(pose) : null;
    if (!pose || !body) {
      this.sway.reset();
      this.widthSmoother.reset();
      return { pose, body };
    }
    const { garment } = this;
    const span = Math.hypot(body.leftShoulder.x - body.rightShoulder.x, body.leftShoulder.y - body.rightShoulder.y);
    // Measured on the unsmoothed pose: the mask is exactly where the person was in its own frame.
    const centre = centreOf(result.pose ?? pose);
    this.maskCentre ??= centre;
    this.lastCentre = centre;
    this.lastBody = body;
    // The outline model runs on every other frame: in between, its mask is moved along with the body.
    const seenMask = this.mask;
    const shift = { x: centre.x - this.maskCentre.x, y: centre.y - this.maskCentre.y };
    const person = seenMask ? (x: number, y: number) => maskAtSmooth(seenMask, x - shift.x, y - shift.y) : null;
    // Fitted to the person's outline (when the outline model has run), the hem swinging behind the hips.
    const outline = person ? measureOutline(garment.fit, body, person) : null;
    const drape = {
      widths: outline ? this.widthSmoother.next(fitToOutline(garment.fit, body, outline)) : null,
      sway: this.sway.next({ x: (body.leftHip.x + body.rightHip.x) / 2, y: (body.leftHip.y + body.rightHip.y) / 2 }, span, timeMs),
    };
    // Their own clothes where the garment won't cover them become skin or backdrop.
    const clean = this.cleaner.run(frame, width, height, body, person);
    if (clean !== frame) context.drawImage(clean, 0, 0, width, height);
    // The body, then each sleeve bent along its arm; then the arms the garment doesn't cover, in front.
    const pieces = [
      { image: garment.body, triangles: garmentMesh(garment.fit, body, undefined, undefined, drape) },
      ...garment.sleeves.map((s) => ({ image: s.image, triangles: sleeveMesh(garment.fit, s.fit, body, undefined, undefined, drape) })),
    ];
    this.compositor.draw(context, frame, width, height, pieces, span);
    const sleeveOn = (side: "left" | "right") => garment.sleeves.find((s) => s.fit.side === side)?.fit ?? null;
    const arms = (["left", "right"] as const).map((side) => exposedArm(garment.fit, body, side, sleeveOn(side)));
    // About an arm's width: wider would redraw the person's own clothes beside the arm. The head too,
    // so a collar never covers the chin.
    const partsCentre = this.partsCentre;
    const hairShift = partsCentre ? { x: centre.x - partsCentre.x, y: centre.y - partsCentre.y } : { x: 0, y: 0 };
    this.layer.drawInFront(context, clean, width, height, arms, span * ARM_WIDTH, shift, headInFront(body), hairShift);
    return { pose, body };
  }
}
