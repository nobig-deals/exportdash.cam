import assert from 'node:assert/strict';
import test from 'node:test';
import { telemetryAt, timeSamples } from '../src/lib/telemetry-time.ts';

const sample = (frameIndex, speed) => ({ frameIndex, sei: { vehicle_speed_mps: speed } });
test('24 fps intro and 36 fps driving clip use separate clocks', () => {
  const intro = timeSamples([], Array(1440).fill(1000 / 24), 0, 60);
  const driving = timeSamples([sample(0, 20), sample(1440, 0), sample(1441, 1)],
    Array(2082).fill(1000 / 36), 60, 57.8);
  const full = [...intro, ...driving];
  assert.equal(telemetryAt(full, 59), null);
  assert.equal(telemetryAt(full, 60).vehicle_speed_mps, 20);
  assert.equal(telemetryAt(full, 100.01).vehicle_speed_mps, 0);
  assert.equal(telemetryAt(full, 100.04).vehicle_speed_mps, 1);
});

test('variable durations, gaps and clip boundaries', () => {
  const data = timeSamples([sample(0, 1), sample(2, 2), sample(3, 3)], [20, 80, 50, 30], 3, 0.16);
  assert.equal(telemetryAt(data, 3.019).vehicle_speed_mps, 1);
  assert.equal(telemetryAt(data, 3.02), null);
  assert.equal(telemetryAt(data, 3.1).vehicle_speed_mps, 2);
  assert.equal(telemetryAt(data, 3.15).vehicle_speed_mps, 3);
  assert.equal(telemetryAt(data, 3.16), null);
});

test('GPS interpolates across north without blending speed', () => {
  const data = [359, 1].map((heading_deg, time) => ({
    time, endTime: time + 1,
    sei: { heading_deg, latitude_deg: 40 + time, longitude_deg: -80, vehicle_speed_mps: time },
  }));
  const middle = telemetryAt(data, 0.5);
  assert.equal(middle.heading_deg, 0);
  assert.equal(middle.latitude_deg, 40.5);
  assert.equal(middle.vehicle_speed_mps, 0);
});
