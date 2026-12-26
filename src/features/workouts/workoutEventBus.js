/**
 * Extension point for future Phase 4 dedicated walking workouts.
 *
 * Subscribes consumers to accepted normalized activity events emitted by the
 * daily tracking engine. Consuming events here NEVER mutates daily totals,
 * preventing double-counting between daily activity and workout sessions.
 */
class WorkoutEventBus {
  constructor() {
    this.subscribers = new Set();
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  emitAcceptedActivity(acceptedEvent) {
    if (this.subscribers.size === 0) return;
    for (const listener of this.subscribers) {
      try {
        listener(acceptedEvent);
      } catch {
        // Isolate workout subscriber errors from daily tracking integrity
      }
    }
  }

  getSubscriberCount() {
    return this.subscribers.size;
  }
}

export const workoutEventBus = new WorkoutEventBus();
