# Feel vs Real: early extension trainer (prototype)

A browser app that measures swing faults from a down-the-line phone camera and compares
them with how each swing *felt*. Faults: **early extension**, **trail elbow stuck vs in front**, and **head dips / head rises in the backswing**.

## How a session works
1. **Setup:** put the phone behind you, down the line. Live checks cover body in frame,
   distance, room above your head, angle, camera height, level, light and impact sound,
   with voice prompts. Once everything is green for about 2 s, it starts on its own.
2. **Baseline:** hit 5 normal swings (the number is a setting). Each swing is captured
   automatically: address → backswing → impact → finish.
3. **Practice:** after each swing, rate the feel against baseline (−2 … +2). The app shows the real
   change, measured in units of your own baseline variation.
4. **Clips:** every swing's video and pose data are saved on the phone (IndexedDB), so any past
   swing can be replayed with its overlays and its felt vs real result, or saved to Photos.
   **Compare** plays a swing side by side with your most typical baseline swing (or any other),
   synced by swing position: address, top, delivery and impact line up even when tempos differ.
5. **Insights:** a felt-vs-real chart, your feel-to-real ratio, how often your feel got the
   direction right, and blind spots. Export as JSON (including per-frame keypoints) or CSV.

## What "real" is

### Early extension
- **Hip thrust:** how far the mid-hip moves toward the ball from address to impact, in torso
  lengths (shown in cm or inches if you enter your height).
- **Spine angle lost:** forward tilt at address minus forward tilt at impact, in degrees.

### Trail elbow
- **Elbow gap at delivery:** on the way down, at the moment the hands drop to hip height, the trail
  elbow's position relative to the trail hip, toward the ball, in torso lengths. Positive means in front;
  negative means stuck behind. The two frames around that moment are interpolated. Right-handed
  golfers (facing right on screen) use the right elbow and hip.

### Head dips / rises
- **Head point:** the average of whichever of nose, eyes and ears are clearly visible.
- **Dip (or rise):** the largest downward (or upward) movement of the head from address to the top,
  smoothed over 3 frames, in torso lengths. Head height at the top and forward/back movement are
  also recorded.

### Scoring
- A **score** of 1 means one baseline standard deviation better (less extension, elbow more in front, or less head dip/rise).
  Bands: under 1 = same, 1–2 = ±1, over 2 = ±2.

## Files
- `core.js`: pure logic covering the swing state machine, metrics, scoring and calibration.
  Unit tests: `node --test swing/test/core.test.mjs`
- `clips.js`: saves clips on the device and reads them back.
- `app.js`: camera, MediaPipe Pose, audio impact detection, clip recording, setup assistant, UI.
- `index.html`, `style.css`

## Notes
- Everything runs on the device. MediaPipe Tasks Vision 1.2.3 loads from jsDelivr, and the
  pose model from Google's model storage.
- The camera needs HTTPS: GitHub Pages works, a local `file://` page does not.
- On iPhone, Safari gives 30–60 fps, not slo-mo. That's fine for hip and spine measurements.
