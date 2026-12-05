CREATE TABLE IF NOT EXISTS monthly_booking_notices (
  professional TEXT NOT NULL,
  month TEXT NOT NULL,
  total INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (professional, month)
);
--> statement-breakpoint
INSERT OR IGNORE INTO monthly_booking_notices (professional, month, total)
SELECT 'emilly', SUBSTR(day, 1, 7), COUNT(*) FROM (
  SELECT day FROM bookings WHERE service <> 'Bloqueado'
  ORDER BY rowid DESC
  LIMIT (SELECT total - seen FROM booking_notices WHERE professional = 'emilly')
) GROUP BY SUBSTR(day, 1, 7);
--> statement-breakpoint
INSERT OR IGNORE INTO monthly_booking_notices (professional, month, total)
SELECT 'paula', SUBSTR(day, 1, 7), COUNT(*) FROM (
  SELECT day FROM paula_bookings WHERE service <> 'Bloqueado'
  ORDER BY rowid DESC
  LIMIT (SELECT total - seen FROM booking_notices WHERE professional = 'paula')
) GROUP BY SUBSTR(day, 1, 7);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS emilly_monthly_notice
AFTER INSERT ON bookings WHEN NEW.service <> 'Bloqueado'
BEGIN
  INSERT INTO monthly_booking_notices (professional, month, total) VALUES ('emilly', SUBSTR(NEW.day, 1, 7), 1)
  ON CONFLICT(professional, month) DO UPDATE SET total = total + 1;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS paula_monthly_notice
AFTER INSERT ON paula_bookings WHEN NEW.service <> 'Bloqueado'
BEGIN
  INSERT INTO monthly_booking_notices (professional, month, total) VALUES ('paula', SUBSTR(NEW.day, 1, 7), 1)
  ON CONFLICT(professional, month) DO UPDATE SET total = total + 1;
END;
