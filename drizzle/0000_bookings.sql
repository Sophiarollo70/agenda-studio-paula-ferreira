CREATE TABLE bookings (
  day TEXT NOT NULL,
  hour TEXT NOT NULL,
  name TEXT NOT NULL,
  service TEXT NOT NULL,
  PRIMARY KEY (day, hour)
);
