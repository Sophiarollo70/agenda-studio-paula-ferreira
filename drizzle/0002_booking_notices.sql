CREATE TABLE IF NOT EXISTS booking_notices (
  professional TEXT PRIMARY KEY,
  total INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT OR IGNORE INTO booking_notices (professional, total)
  SELECT 'emilly', COUNT(*) FROM bookings
  WHERE service <> 'Bloqueado' AND datetime(day || ' ' || hour) >= datetime('now', '-3 hours');
--> statement-breakpoint
INSERT OR IGNORE INTO booking_notices (professional, total)
  SELECT 'paula', COUNT(*) FROM paula_bookings
  WHERE service <> 'Bloqueado' AND datetime(day || ' ' || hour) >= datetime('now', '-3 hours');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS emilly_booking_notice
AFTER INSERT ON bookings WHEN NEW.service <> 'Bloqueado'
BEGIN
  UPDATE booking_notices SET total = total + 1 WHERE professional = 'emilly';
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS paula_booking_notice
AFTER INSERT ON paula_bookings WHEN NEW.service <> 'Bloqueado'
BEGIN
  UPDATE booking_notices SET total = total + 1 WHERE professional = 'paula';
END;
