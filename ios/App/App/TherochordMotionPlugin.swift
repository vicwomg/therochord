import Foundation
import CoreMotion
import Capacitor

@objc(TherochordMotionPlugin)
public class TherochordMotionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TherochordMotionPlugin"
    public let jsName = "TherochordMotion"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    private let motionManager = CMMotionManager()
    private let queue = OperationQueue()

    override public func load() {
        queue.name = "com.vicwomg.therochord.motion"
        queue.maxConcurrentOperationCount = 1
    }

    @objc func start(_ call: CAPPluginCall) {
        guard motionManager.isDeviceMotionAvailable else {
            call.reject("Device motion is not available on this device")
            return
        }

        motionManager.stopDeviceMotionUpdates()
        motionManager.deviceMotionUpdateInterval = 1.0 / 60.0

        motionManager.startDeviceMotionUpdates(to: queue) { [weak self] motion, error in
            guard let self = self, let motion = motion, error == nil else { return }
            // attitude.pitch in radians -> degrees matches DeviceOrientationEvent.beta
            let beta = motion.attitude.pitch * 180.0 / .pi
            DispatchQueue.main.async {
                self.notifyListeners("tilt", data: ["beta": beta])
            }
        }

        call.resolve()
    }

    @objc func stop(_ call: CAPPluginCall) {
        motionManager.stopDeviceMotionUpdates()
        call.resolve()
    }

    deinit {
        motionManager.stopDeviceMotionUpdates()
    }
}
