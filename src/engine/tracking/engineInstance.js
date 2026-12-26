import { getDatabase } from '@/database/client';
import { createTrackingEngine } from '@/engine/tracking/trackingEngine';
import { useActivityStore } from '@/stores/useActivityStore';

let engineSingleton = null;

export function getTrackingEngine() {
  if (!engineSingleton) {
    engineSingleton = createTrackingEngine({
      getDb: getDatabase,
      onSnapshot: (snapshot) => {
        useActivityStore.getState().applyEngineSnapshot(snapshot);
      },
    });
  }
  return engineSingleton;
}
