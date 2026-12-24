/**
 * Pure state derivation for stealth mouse pass-through and content protection.
 *
 * Background (measured on Windows 11, 2026-12-24):
 * Even with WDA_EXCLUDEFROMCAPTURE hiding every pixel of the overlay, a cursor
 * moving over the window's invisible rectangle still belongs to our HWND unless
 * mouse events pass through:
 *   - hovering buttons / inputs changes HCURSOR from arrow → hand / I-beam
 *     (visible on a shared screen over an apparently empty desktop);
 *   - forwarding WM_MOUSEMOVE (setIgnoreMouseEvents(true, { forward: true }))
 *     still triggers Chromium's native tooltip window (its own unprotected HWND);
 *   - some capture paths draw an opaque square over the cursor above an
 *     excluded window.
 *
 * With pass-through ON (`setIgnoreMouseEvents(true, { forward: false })`), OS
 * hit-testing goes straight to the app underneath: cursor shape is decided by
 * the underlying app, no hover ever reaches our DOM, and clicks never land on
 * invisible controls. The user switches to interact mode explicitly (global
 * hotkey / tray menu) and returns to pass-through automatically on blur/hide.
 */

export interface OverlayProtectionInput {
  /** ui.stealth preference */
  stealthSetting: boolean;
  /** meeting transcription active (auto content-protection) */
  capturing: boolean;
  /** ui.passThroughInStealth preference (default true) */
  passThroughSetting: boolean;
  /** runtime user override: true while user explicitly operates the overlay */
  interactMode: boolean;
}

export interface OverlayProtectionState {
  contentProtection: boolean;
  passThrough: boolean;
}

export function computeOverlayProtection(input: OverlayProtectionInput): OverlayProtectionState {
  const contentProtection = !!input.stealthSetting || !!input.capturing;
  const passThrough =
    contentProtection && input.passThroughSetting !== false && !input.interactMode;
  return { contentProtection, passThrough };
}
