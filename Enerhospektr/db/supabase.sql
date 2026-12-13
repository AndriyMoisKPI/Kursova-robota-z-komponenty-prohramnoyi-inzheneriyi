BEGIN;
CREATE SCHEMA IF NOT EXISTS enerhospektr;

    CREATE TABLE IF NOT EXISTS enerhospektr.users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('ADMINISTRATOR','OPERATOR','ANALYST','ENGINEER','PROGRAMMER')),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), created_at TEXT NOT NULL, email TEXT UNIQUE, email_enabled INTEGER NOT NULL DEFAULT 0 CHECK(email_enabled IN (0,1))
    );
    CREATE TABLE IF NOT EXISTS enerhospektr.equipment (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL,
      location TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'NORMAL' CHECK(state IN ('NORMAL','WARNING','EMERGENCY')), updated_at TEXT, serial_number TEXT, manufactured_on TEXT, installed_on TEXT, commissioned_on TEXT, retirement_on TEXT
    );
    CREATE TABLE IF NOT EXISTS enerhospektr.rules (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, equipment_id TEXT,
      metric TEXT NOT NULL,
      comparison TEXT NOT NULL CHECK(comparison IN ('gt','lt')),
      warning_value DOUBLE PRECISION NOT NULL, emergency_value DOUBLE PRECISION NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), updated_at TEXT NOT NULL,
      CHECK ((comparison='gt' AND emergency_value>warning_value) OR (comparison='lt' AND emergency_value<warning_value)),
      CHECK (metric NOT IN ('vibration','voltage') OR (warning_value>=0 AND emergency_value>=0)),
      FOREIGN KEY(equipment_id) REFERENCES enerhospektr.equipment(id)
    );
    CREATE TABLE IF NOT EXISTS enerhospektr.telemetry (
      id TEXT PRIMARY KEY, equipment_id TEXT NOT NULL,
      timestamp TEXT NOT NULL, temperature DOUBLE PRECISION,
      vibration DOUBLE PRECISION, voltage DOUBLE PRECISION, state TEXT NOT NULL CHECK(state IN ('NORMAL','WARNING','EMERGENCY')),
      values_json TEXT,
      FOREIGN KEY(equipment_id) REFERENCES enerhospektr.equipment(id)
    );
    CREATE INDEX IF NOT EXISTS idx_telemetry_equipment_time ON enerhospektr.telemetry(equipment_id, timestamp DESC);
    CREATE TABLE IF NOT EXISTS enerhospektr.events (
      id TEXT PRIMARY KEY, equipment_id TEXT NOT NULL,
      timestamp TEXT NOT NULL, event_type TEXT NOT NULL CHECK(event_type IN ('NORMAL','WARNING','EMERGENCY')), metric TEXT,
      value DOUBLE PRECISION, description TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','acknowledged','closed')), acknowledged_by TEXT, acknowledged_at TEXT,
      closed_by TEXT, closed_at TEXT,
      FOREIGN KEY(equipment_id) REFERENCES enerhospektr.equipment(id)
    );
    CREATE INDEX IF NOT EXISTS idx_events_time ON enerhospektr.events(timestamp DESC);
    CREATE TABLE IF NOT EXISTS enerhospektr.notifications (
      id TEXT PRIMARY KEY, event_id TEXT NOT NULL, channel TEXT NOT NULL,
      delivery_status TEXT NOT NULL, created_at TEXT NOT NULL,
      dispatched_at TEXT, details TEXT,
      FOREIGN KEY(event_id) REFERENCES enerhospektr.events(id)
    );
    CREATE TABLE IF NOT EXISTS enerhospektr.audit (
      id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, username TEXT NOT NULL,
      action TEXT NOT NULL, target TEXT, details TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_audit_time ON enerhospektr.audit(timestamp DESC);
  
    CREATE TABLE IF NOT EXISTS enerhospektr.sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES enerhospektr.users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON enerhospektr.sessions(expires_at);

CREATE TABLE IF NOT EXISTS enerhospektr.equipment_parameters (
 equipment_id TEXT NOT NULL REFERENCES enerhospektr.equipment(id), metric TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL,
 min_value DOUBLE PRECISION NOT NULL, max_value DOUBLE PRECISION NOT NULL, nominal DOUBLE PRECISION NOT NULL,
 PRIMARY KEY(equipment_id,metric), CHECK(min_value<max_value AND nominal>=min_value AND nominal<=max_value)
);
CREATE TABLE IF NOT EXISTS enerhospektr.event_comments (
 id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES enerhospektr.events(id), username TEXT NOT NULL, timestamp TEXT NOT NULL, comment TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS enerhospektr.notification_reads (
 user_id TEXT NOT NULL REFERENCES enerhospektr.users(id) ON DELETE CASCADE, event_id TEXT NOT NULL REFERENCES enerhospektr.events(id), PRIMARY KEY(user_id,event_id)
);

REVOKE ALL ON SCHEMA enerhospektr FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA enerhospektr FROM PUBLIC, anon, authenticated;
COMMIT;
