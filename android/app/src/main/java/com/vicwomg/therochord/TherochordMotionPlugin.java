package com.vicwomg.therochord;

import android.content.Context;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "TherochordMotion")
public class TherochordMotionPlugin extends Plugin implements SensorEventListener {
    private SensorManager sensorManager;
    private Sensor rotationSensor;
    private Sensor accelerometerSensor;
    private boolean isListening = false;

    private final float[] rotationMatrix = new float[9];
    private final float[] orientationAngles = new float[3];

    @Override
    public void load() {
        sensorManager = (SensorManager) getContext().getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            rotationSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GAME_ROTATION_VECTOR);
            accelerometerSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
        }
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (sensorManager == null) {
            call.reject("SensorManager unavailable");
            return;
        }

        Sensor activeSensor = rotationSensor != null ? rotationSensor : accelerometerSensor;
        if (activeSensor == null) {
            call.reject("No motion sensor available on this device");
            return;
        }

        if (isListening) {
            sensorManager.unregisterListener(this);
        }

        sensorManager.registerListener(this, activeSensor, SensorManager.SENSOR_DELAY_GAME);
        isListening = true;
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        stopSensors();
        call.resolve();
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        double beta;

        if (event.sensor.getType() == Sensor.TYPE_GAME_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values);
            SensorManager.getOrientation(rotationMatrix, orientationAngles);
            // orientationAngles[1] is negative when top of phone tilts up; negate to match iOS beta
            beta = -Math.toDegrees(orientationAngles[1]);
        } else if (event.sensor.getType() == Sensor.TYPE_ACCELEROMETER) {
            float ay = event.values[1];
            float az = event.values[2];
            beta = Math.toDegrees(Math.atan2(ay, az));
        } else {
            return;
        }

        JSObject data = new JSObject();
        data.put("beta", beta);
        notifyListeners("tilt", data);
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // Not needed
    }

    private void stopSensors() {
        if (sensorManager != null && isListening) {
            sensorManager.unregisterListener(this);
            isListening = false;
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopSensors();
        super.handleOnDestroy();
    }
}
