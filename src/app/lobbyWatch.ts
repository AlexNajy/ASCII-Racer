import type { Camera } from '../render/camera.ts';

// A lobby player without a car (a guest before its car's join tick, while resyncing, after its link dropped, or a
// ninth member) watches: no car, headlights, speedometer or engine of its own, the camera on a fixed pose over the
// spawn junction, the panel saying why. App flow and drawing only.

export const WATCH_HEIGHT = 14; // m above the road, over street lights and signal arms
export const WATCH_BACK = 42; // m south of the junction, looking north over it and its spawn spots
export const WATCH_LOOK_HEIGHT = 1; // m: the camera aims at this point over the junction's centre

export function watchCamera(junction: { x: number; z: number }): Camera {
  return {
    position: [junction.x, WATCH_HEIGHT, junction.z + WATCH_BACK],
    yaw: 0,
    pitch: -Math.atan2(WATCH_HEIGHT - WATCH_LOOK_HEIGHT, WATCH_BACK),
  };
}

// Whether the player has a car to drive, see and hear: always outside a lobby, in one only with a slot.
export function ownCarShown(inLobby: boolean, ownSlot: number): boolean {
  return !inLobby || ownSlot >= 0;
}

export const SYNCING_TEXT = 'syncing...';
export const FULL_TEXT = 'lobby full: watching';

// The panel's status line for a guest whose link to the host is open: nothing while it drives, else why it watches or,
// held behind the host (`LobbyGuest.held`), that it waits.
export function watchText(running: boolean, held: boolean, ownSlot: number, slots: readonly (string | null)[]): string | null {
  if (held) return SYNCING_TEXT;
  if (running && ownSlot >= 0) return null;
  return running && slots.every((peer) => peer !== null) ? FULL_TEXT : SYNCING_TEXT;
}
