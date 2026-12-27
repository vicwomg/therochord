import { Capacitor, registerPlugin } from "@capacitor/core";
import { App } from "@capacitor/app";

const TherochordMotion = registerPlugin("TherochordMotion");

export const isNativePlatform = Capacitor.isNativePlatform();
export const platform = Capacitor.getPlatform();

let tiltListenerHandle = null;

export async function startNativeTilt(onTilt) {
  if (!isNativePlatform) return false;

  try {
    if (tiltListenerHandle) {
      await tiltListenerHandle.remove();
      tiltListenerHandle = null;
    }

    tiltListenerHandle = await TherochordMotion.addListener("tilt", (data) => {
      if (data && typeof data.beta === "number") {
        onTilt({ beta: data.beta });
      }
    });

    await TherochordMotion.start();
    return true;
  } catch (err) {
    console.warn("TherochordMotion unavailable, falling back to Web DeviceOrientation:", err);
    return false;
  }
}

export async function stopNativeTilt() {
  if (!isNativePlatform) return;

  try {
    if (tiltListenerHandle) {
      await tiltListenerHandle.remove();
      tiltListenerHandle = null;
    }
    await TherochordMotion.stop();
  } catch (err) {
    console.warn("Error stopping TherochordMotion:", err);
  }
}

export function onAppResume(callback) {
  if (!isNativePlatform) return;

  App.addListener("appStateChange", ({ isActive }) => {
    if (isActive) {
      callback();
    }
  });
}
