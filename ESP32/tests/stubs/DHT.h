#pragma once
constexpr int DHT11 = 11;
struct DHT {
  DHT(int, int) {}
  void begin() {}
  float temperature = 28.0f;
  float humidity = 70.0f;
  float readTemperature() { return temperature; }
  float readHumidity() { return humidity; }
};
