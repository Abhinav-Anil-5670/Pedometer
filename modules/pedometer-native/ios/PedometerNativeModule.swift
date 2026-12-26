import ExpoModulesCore
import CoreMotion
import Foundation
import UIKit

/**
 * Expo Modules API bridge for Apple Core Motion (CMPedometer).
 *
 * Design rules:
 * 1. Uses Core Motion's hardware motion coprocessor and historical queries
 *    rather than claiming continuous JavaScript background execution.
 * 2. Emits normalized cumulative observations with explicit range start/end
 *    timestamps so the JS reconciliation engine can combine historical and
 *    live CMPedometer data without double counting.
 * 3. Respects Core Motion's ~7-day historical query limit and reports
 *    unavailable/clamped states explicitly.
 * 4. Requires NSMotionUsageDescription in Info.plist.
 *
 * Note: Not compiled on the Phase 1 authoring host (Xcode is not installed).
 * Must be built and validated on macOS with Xcode or via EAS Build.
 */
public class PedometerNativeModule: Module {
  private static let eventStepObservation = "onStepObservation"
  private static let eventLifecycleChange = "onLifecycleChange"
  private static let eventSensorError = "onSensorError"
  private static let sourceId = "ios_cm_pedometer"
  private static let maxHistoricalWindowSeconds: TimeInterval = 7 * 24 * 60 * 60

  private let pedometer = CMPedometer()
  private let stateQueue = DispatchQueue(label: "com.pedometer.nativeengine.state")

  private var isTrackingActive = false
  private var currentSessionId: String? = nil
  private var trackingAnchorDate: Date? = nil
  private var lastReading: [String: Any?]? = nil
  private var lastError: String? = nil
  private var lifecycleState = "idle"

  public func definition() -> ModuleDefinition {
    Name("PedometerNative")

    Events(
      Self.eventStepObservation,
      Self.eventLifecycleChange,
      Self.eventSensorError
    )

    OnDestroy {
      self.stopUpdatesInternal()
    }

    AsyncFunction("getCapabilities") { () -> [String: Any?] in
      let stepAvailable = CMPedometer.isStepCountingAvailable()
      let distanceAvailable = CMPedometer.isDistanceAvailable()
      let cadenceAvailable = CMPedometer.isCadenceAvailable()
      let paceAvailable = CMPedometer.isPaceAvailable()
      let floorAvailable = CMPedometer.isFloorCountingAvailable()
      let authStatus = self.authorizationStatusString()

      var limitations: [String] = [
        "iOS suspends background JavaScript execution; use historical CMPedometer queries on foreground return rather than continuous background timers.",
        "Core Motion retains approximately 7 days of historical pedometer data on device."
      ]
      if !stepAvailable {
        limitations.insert("CMPedometer.isStepCountingAvailable() returned false on this device.", at: 0)
      }

      return [
        "linked": true,
        "platform": "ios",
        "osVersion": UIDevice.current.systemVersion,
        "model": UIDevice.current.model,
        "stepCounterAvailable": stepAvailable,
        "stepDetectorAvailable": false,
        "accelerometerAvailable": CMMotionManager().isAccelerometerAvailable,
        "gyroscopeAvailable": CMMotionManager().isGyroAvailable,
        "distanceAvailable": distanceAvailable,
        "cadenceAvailable": cadenceAvailable,
        "paceAvailable": paceAvailable,
        "floorCountingAvailable": floorAvailable,
        "historicalQuerySupported": stepAvailable,
        "foregroundServiceSupported": false,
        "permissionStatus": authStatus,
        "limitations": limitations
      ]
    }

    AsyncFunction("getPermissionStatus") { () -> [String: Any?] in
      let status = self.authorizationStatusString()
      return [
        "status": status,
        "motion": status,
        "canAskAgain": status == "undetermined"
      ]
    }

    AsyncFunction("requestPermission") { (promise: Promise) in
      guard CMPedometer.isStepCountingAvailable() else {
        promise.resolve([
          "status": "unavailable",
          "canAskAgain": false,
          "reason": "step_counting_unavailable"
        ])
        return
      }

      let currentStatus = CMPedometer.authorizationStatus()
      if currentStatus == .authorized {
        promise.resolve([
          "status": "granted",
          "motion": "granted",
          "canAskAgain": false
        ])
        return
      }
      if currentStatus == .denied || currentStatus == .restricted {
        let mapped = self.authorizationStatusString()
        promise.resolve([
          "status": mapped,
          "motion": mapped,
          "canAskAgain": false
        ])
        return
      }

      // Core Motion prompts for Motion & Fitness permission on the first query.
      let now = Date()
      let start = now.addingTimeInterval(-60)
      self.pedometer.queryPedometerData(from: start, to: now) { [weak self] _, error in
        guard let self = self else { return }
        if let nsError = error as NSError?, nsError.domain == CMErrorDomain,
           nsError.code == Int(CMErrorMotionActivityNotAuthorized.rawValue) {
          promise.resolve([
            "status": "denied",
            "motion": "denied",
            "canAskAgain": false
          ])
          return
        }
        let updated = self.authorizationStatusString()
        promise.resolve([
          "status": updated,
          "motion": updated,
          "canAskAgain": updated == "undetermined"
        ])
      }
    }

    AsyncFunction("startTracking") { (options: [String: Any?]) -> [String: Any?] in
      guard CMPedometer.isStepCountingAvailable() else {
        self.stateQueue.sync {
          self.lifecycleState = "unavailable"
          self.lastError = "CMPedometer step counting is unavailable on this device."
        }
        return [
          "started": false,
          "reason": "sensor_unavailable",
          "source": "none"
        ]
      }

      let auth = CMPedometer.authorizationStatus()
      if auth == .denied || auth == .restricted {
        self.stateQueue.sync {
          self.lifecycleState = "permission_denied"
          self.lastError = "Motion & Fitness permission denied."
        }
        self.sendEvent(Self.eventSensorError, [
          "code": "permission_denied",
          "message": "Motion & Fitness permission denied.",
          "source": Self.sourceId,
          "timestampMs": self.nowMs()
        ])
        return [
          "started": false,
          "reason": "permission_denied",
          "source": "none"
        ]
      }

      let sessionId = options["sessionId"] as? String
      let anchorMs = (options["startTimestampMs"] as? NSNumber)?.doubleValue
      let anchorDate = anchorMs != nil ? Date(timeIntervalSince1970: anchorMs! / 1000.0) : Date()

      var alreadyRunning = false
      self.stateQueue.sync {
        if self.isTrackingActive {
          alreadyRunning = true
          if let sessionId = sessionId {
            self.currentSessionId = sessionId
          }
        } else {
          self.isTrackingActive = true
          self.currentSessionId = sessionId
          self.trackingAnchorDate = anchorDate
          self.lifecycleState = "tracking"
          self.lastError = nil
        }
      }

      if alreadyRunning {
        return [
          "started": true,
          "alreadyRunning": true,
          "source": Self.sourceId,
          "anchorTimestampMs": (self.stateQueue.sync { self.trackingAnchorDate?.timeIntervalSince1970 ?? anchorDate.timeIntervalSince1970 }) * 1000.0
        ]
      }

      self.pedometer.startUpdates(from: anchorDate) { [weak self] data, error in
        guard let self = self else { return }
        if let error = error {
          let nsError = error as NSError
          let isDenied = nsError.domain == CMErrorDomain &&
            nsError.code == Int(CMErrorMotionActivityNotAuthorized.rawValue)
          self.stateQueue.sync {
            self.lastError = error.localizedDescription
            if isDenied {
              self.lifecycleState = "permission_revoked"
              self.isTrackingActive = false
            }
          }
          self.sendEvent(Self.eventSensorError, [
            "code": isDenied ? "permission_revoked" : "pedometer_error",
            "message": error.localizedDescription,
            "source": Self.sourceId,
            "timestampMs": self.nowMs()
          ])
          return
        }

        guard let data = data else { return }
        let wallMs = self.nowMs()
        let monotonicMs = ProcessInfo.processInfo.systemUptime * 1000.0
        let payload: [String: Any?] = [
          "providerId": Self.sourceId,
          "sourceClassification": "os_pedometer_cumulative",
          "cumulativeValue": data.numberOfSteps.intValue,
          "stepDelta": nil,
          "rangeStartWallMs": data.startDate.timeIntervalSince1970 * 1000.0,
          "rangeEndWallMs": data.endDate.timeIntervalSince1970 * 1000.0,
          "sensorTimestampMs": data.endDate.timeIntervalSince1970 * 1000.0,
          "wallClockMs": wallMs,
          "elapsedRealtimeMs": monotonicMs,
          "distanceMeters": data.distance?.doubleValue,
          "currentCadenceStepsPerSec": data.currentCadence?.doubleValue,
          "currentPaceSecPerMeter": data.currentPace?.doubleValue,
          "floorsAscended": data.floorsAscended?.intValue,
          "floorsDescended": data.floorsDescended?.intValue,
          "sessionId": self.stateQueue.sync { self.currentSessionId }
        ]
        self.stateQueue.sync {
          self.lastReading = payload
        }
        self.sendEvent(Self.eventStepObservation, payload)
      }

      self.sendEvent(Self.eventLifecycleChange, [
        "state": "tracking",
        "source": Self.sourceId,
        "active": true,
        "foregroundServiceRunning": false,
        "timestampMs": self.nowMs()
      ])

      return [
        "started": true,
        "alreadyRunning": false,
        "source": Self.sourceId,
        "anchorTimestampMs": anchorDate.timeIntervalSince1970 * 1000.0
      ]
    }

    AsyncFunction("stopTracking") { () -> [String: Any?] in
      self.stopUpdatesInternal()
      return ["stopped": true]
    }

    AsyncFunction("flushSensors") { () -> [String: Any?] in
      return ["flushed": false, "reason": "not_applicable_on_ios"]
    }

    AsyncFunction("getLastReading") { () -> [String: Any?]? in
      return self.stateQueue.sync { self.lastReading }
    }

    AsyncFunction("getTrackingState") { () -> [String: Any?] in
      return self.stateQueue.sync {
        [
          "active": self.isTrackingActive,
          "source": self.isTrackingActive ? Self.sourceId : "none",
          "lifecycleState": self.lifecycleState,
          "foregroundServiceRunning": false,
          "sessionId": self.currentSessionId,
          "anchorTimestampMs": self.trackingAnchorDate.map { $0.timeIntervalSince1970 * 1000.0 },
          "elapsedRealtimeMs": ProcessInfo.processInfo.systemUptime * 1000.0,
          "lastError": self.lastError
        ]
      }
    }

    AsyncFunction("drainPendingObservations") { () -> [[String: Any?]] in
      // iOS recovers suspended intervals via CMPedometer historical queries.
      return []
    }


    AsyncFunction("queryHistoricalSteps") { (startMs: Double, endMs: Double, promise: Promise) in
      guard CMPedometer.isStepCountingAvailable() else {
        promise.resolve([
          "supported": false,
          "steps": nil,
          "reason": "step_counting_unavailable"
        ])
        return
      }

      let endDate = Date(timeIntervalSince1970: endMs / 1000.0)
      let requestedStart = Date(timeIntervalSince1970: startMs / 1000.0)
      let earliestAllowed = Date().addingTimeInterval(-Self.maxHistoricalWindowSeconds)
      let clamped = requestedStart < earliestAllowed
      let effectiveStart = clamped ? earliestAllowed : requestedStart

      if effectiveStart >= endDate {
        promise.resolve([
          "supported": true,
          "steps": 0,
          "clamped": clamped,
          "rangeStartWallMs": effectiveStart.timeIntervalSince1970 * 1000.0,
          "rangeEndWallMs": endDate.timeIntervalSince1970 * 1000.0
        ])
        return
      }

      self.pedometer.queryPedometerData(from: effectiveStart, to: endDate) { data, error in
        if let error = error {
          promise.resolve([
            "supported": true,
            "steps": nil,
            "error": error.localizedDescription,
            "clamped": clamped,
            "rangeStartWallMs": effectiveStart.timeIntervalSince1970 * 1000.0,
            "rangeEndWallMs": endDate.timeIntervalSince1970 * 1000.0
          ])
          return
        }

        guard let data = data else {
          promise.resolve([
            "supported": true,
            "steps": nil,
            "reason": "empty_response",
            "clamped": clamped
          ])
          return
        }

        promise.resolve([
          "supported": true,
          "steps": data.numberOfSteps.intValue,
          "distanceMeters": data.distance?.doubleValue,
          "floorsAscended": data.floorsAscended?.intValue,
          "floorsDescended": data.floorsDescended?.intValue,
          "averageActivePaceSecPerMeter": data.averageActivePace?.doubleValue,
          "clamped": clamped,
          "rangeStartWallMs": data.startDate.timeIntervalSince1970 * 1000.0,
          "rangeEndWallMs": data.endDate.timeIntervalSince1970 * 1000.0
        ])
      }
    }
  }

  private func stopUpdatesInternal() {
    var wasActive = false
    self.stateQueue.sync {
      wasActive = self.isTrackingActive
      self.isTrackingActive = false
      self.lifecycleState = "stopped"
    }
    if wasActive {
      self.pedometer.stopUpdates()
    }
    self.sendEvent(Self.eventLifecycleChange, [
      "state": "stopped",
      "source": "none",
      "active": false,
      "foregroundServiceRunning": false,
      "timestampMs": self.nowMs()
    ])
  }

  private func authorizationStatusString() -> String {
    guard CMPedometer.isStepCountingAvailable() else {
      return "unavailable"
    }
    switch CMPedometer.authorizationStatus() {
    case .authorized:
      return "granted"
    case .denied:
      return "denied"
    case .restricted:
      return "restricted"
    case .notDetermined:
      return "undetermined"
    @unknown default:
      return "undetermined"
    }
  }

  private func nowMs() -> Double {
    return Date().timeIntervalSince1970 * 1000.0
  }
}
